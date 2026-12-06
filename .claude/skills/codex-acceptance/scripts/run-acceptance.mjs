#!/usr/bin/env node
// Drive a fixed Codex pane (Orca) to run an acceptance spec, then wait for the
// result by watching Codex's own session JSONL for the turn-complete event.
// The wait is owned by a detached delegator-listener worker (event ID = Run ID), so the
// result still lands in the event directory if this process or its caller is killed.
// No dependencies. Local files + the local `orca` CLI only (no network).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseRollout, verdictOf } from "../../delegator-listener/scripts/rollout.mjs";
import {
  buildConfig, registerEvent, ensureWorker, readStatus, markExitDelivered, awaitEvent, registerWaiter, cancelEvent,
  defaultStateRoot, EVENT_PATTERN, LISTEN_SCRIPT, UsageError,
} from "../../delegator-listener/scripts/listen-notify.mjs";
export { parseRollout, verdictOf };

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const flag = (n) => argv.includes(`--${n}`);


const SESSIONS = opt("sessions-dir", join(homedir(), ".codex", "sessions"));
const TIMEOUT_MS = Number(opt("timeout-s", 3600)) * 1000;
const STALL_MS = Number(opt("stall-s", 900)) * 1000;
const LOCATE_S = Number(opt("locate-s", 180));
const POLL_S = Number(opt("poll-s", 5));
const LISTEN_MAX_MIN = Number(opt("listen-max-min", Math.max(240, (2 * TIMEOUT_MS) / 60000)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.error(`[acceptance ${new Date().toTimeString().slice(0, 8)}] ${m}`);
const die = (code, m) => { console.error(m); process.exit(code); };
// stdout 是管道时写入是异步的:先等它写完再退出,否则长报告会被截断
const printAndExit = (text, code) => process.stdout.write(text + "\n", () => process.exit(code));
const ORCA = process.env.ORCA_CLI_COMMAND || "orca";
const orca = (args) => execFileSync(ORCA, args, { encoding: "utf8", timeout: 60000 });

// 每次等待时的判定(纯函数,便于测试):超时优先于停滞,与原版的检查顺序一致;
// 到超时还没找到会话,按原版语义算配置错误(6)。返回 null 或 { code, kind }
export function tickDecision(st, now, deadline) {
  if (st.interim === "no-session") return { code: 6, kind: "no-session" };
  if (now > deadline) return st.source ? { code: 2, kind: "timeout" } : { code: 6, kind: "no-session-before-timeout" };
  if (st.interim === "stalled") return { code: 4, kind: "stalled" };
  return null;
}
class Exiting extends Error {} // finish() 之后不再执行任何逻辑,等 stdout 写完退出
if (process.env.ACCEPTANCE_TEST_IMPORT) { /* imported by tests */ } else main().catch((e) => { if (!(e instanceof Exiting)) { console.error(e?.stack || e); process.exit(6); } });

// (usage lives in a function: importing this module from tests must not print or exit)
function usage() {
  console.log(`usage: run-acceptance.mjs --spec <abs path> [--pane <orca terminal handle>]
         [--timeout-s 3600] [--stall-s 900] [--no-clear] [--out <file>] [--sessions-dir <dir>]
         [--run-id <ID>] [--notify-route exit-notify|orca-terminal|none] [--notify-terminal <term_…> --notify-cwd <abs>]
         [--notify-experimental] [--state-root <dir>] [--listen-max-min <n>]
       run-acceptance.mjs --session <codex rollout.jsonl>   (read an existing run; sends nothing)
pane: --pane, else $CODEX_ACCEPT_PANE, else skill dir file pane.local.txt
listener: the run is registered as a delegator-listener event (ID = Run ID) before the task is sent.
  Default route exit-notify: this script is the waiter. If it exits early (2/4/6) or is killed, the
  listener keeps waiting; re-attach with listen-notify.mjs wait --event <Run ID>.
exit: 0 ALL PASS | 1 HAS FAILURES | 2 timeout | 3 finished without a verdict | 4 stalled | 5 aborted | 6 setup error`);
}

async function main() {
  if (flag("help") || argv.length === 0) { usage(); process.exit(0); }
  // --- read-only mode on an existing session
  if (opt("session")) {
    const r = parseRollout(readFileSync(opt("session"), "utf8"), null);
    if (r.state !== "complete") die(3, `session state: ${r.state}`);
    const v = verdictOf(r.message); printAndExit(r.message, v === "ALL PASS" ? 0 : v ? 1 : 3); return;
  }

  const spec = opt("spec"); if (!spec) die(6, "--spec required");
  const specAbs = resolve(spec); if (!existsSync(specAbs)) die(6, `spec not found: ${specAbs}`);
  const paneFile = join(HERE, "..", "pane.local.txt");
  const pane = opt("pane") || process.env.CODEX_ACCEPT_PANE || (existsSync(paneFile) ? readFileSync(paneFile, "utf8").trim() : "");
  if (!pane) die(6, "no pane: pass --pane, set CODEX_ACCEPT_PANE or write pane.local.txt");
  const out = opt("out", specAbs.replace(/\.md$/, "") + ".result.md");

  const runId = opt("run-id") || `acc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  if (!EVENT_PATTERN.test(runId)) die(6, `bad --run-id: ${runId}`);
  const t0 = Date.now();
  const stateRoot = opt("state-root") ? resolve(opt("state-root")) : defaultStateRoot();
  const route = opt("notify-route", "exit-notify");
  // 先校验监听参数(纯函数,不碰任何东西);不合法就什么也不发
  let listenConfig;
  try {
    listenConfig = buildConfig({
      event: runId, task: `codex-acceptance ${specAbs}`, route, terminal: opt("notify-terminal"), cwd: opt("notify-cwd"),
      experimental: flag("notify-experimental"), poll: "codex-rollout", run_id: runId, sessions_dir: SESSIONS, since_ms: String(t0),
      locate_seconds: String(LOCATE_S), stall_seconds: String(STALL_MS / 1000), interval: String(POLL_S), max_minutes: String(LISTEN_MAX_MIN),
    });
  } catch (e) { die(6, `listener options invalid: ${e instanceof UsageError ? e.message : e.stack}`); }

  let list; try { list = JSON.parse(orca(["terminal", "list", "--json"])).result.terminals; } catch (e) { die(6, `orca terminal list failed: ${e.message}`); }
  if (!list.some((t) => t.handle === pane)) die(6, `pane ${pane} is not a live Orca terminal`);
  try { orca(["terminal", "wait", "--terminal", pane, "--for", "tui-idle", "--timeout-ms", "8000"]); }
  catch { log("warning: pane did not report idle within 8s; continuing (it may be mid-task)"); }
  const send = (text, wait) => orca(["terminal", "send", "--terminal", pane, "--text", text, "--enter", "--wait-submit", String(wait), "--json"]);

  // /clear 在登记之前:它失败时还没有任何监听事件,不会留下残留 worker
  if (!flag("no-clear")) {
    try { log("sending /clear"); send("/clear", 8); } catch (e) { die(6, `orca send /clear failed: ${e.message}`); }
    await sleep(2500);
  }

  // 登记监听事件(事件 ID = Run ID)并拉起 worker,然后才发任务:完成信号不会没人接
  let dir;
  try { dir = registerEvent(null, stateRoot, listenConfig).dir; }
  catch (e) { die(6, `listener registration failed: ${e instanceof UsageError ? e.message : e.stack}`); }
  if (route === "exit-notify") registerWaiter(dir);
  if (ensureWorker(dir) === "launch-failed") die(6, `listener worker failed to start; see ${dir}`);
  const rootArg = opt("state-root") ? ` --state-root ${stateRoot}` : "";
  const reattach = `listener event ${runId} keeps waiting; result will be written to ${join(dir, "notification.txt")}; re-attach: node ${LISTEN_SCRIPT} wait --event ${runId}${rootArg}`;
  log(`listener event ${runId} registered (route ${route}): ${dir}`);

  const prompt = `Run ID: ${runId} | Read the file ${specAbs} in full and execute it exactly as written. Follow its safety rules. Report the final table in Chinese and end your final message with a line that is exactly ALL PASS or HAS FAILURES.`;
  try { log(`sending task (${runId})`); send(prompt, 25); }
  catch (e) { try { cancelEvent(dir, `task send failed: ${e.message}`); } catch {} die(6, `orca send failed (listener event cancelled): ${e.message}`); }

  // --- 等监听器的结果(worker 负责定位会话与观察)。超时与停滞同时到期时超时优先(2),与原版一致。
  const deadline = t0 + TIMEOUT_MS;
  let lastNote = 0, sessionNoted = false;
  const r0 = await awaitEvent(dir, { pollMs: Math.min(2000, POLL_S * 1000), onTick: () => {
    const st = readStatus(dir) || {};
    const d = tickDecision(st, Date.now(), deadline);
    if (d?.kind === "no-session") die(6, `could not find a Codex session containing the Run ID within ${LOCATE_S}s (did the prompt get submitted?)\n${reattach}`);
    if (d?.kind === "no-session-before-timeout") die(6, `could not find a Codex session containing the Run ID before the ${TIMEOUT_MS / 1000}s timeout (did the prompt get submitted?)\n${reattach}`);
    if (d?.kind === "timeout") { log("timeout"); finish(2, `TIMEOUT after ${TIMEOUT_MS / 1000}s; session ${st.source}\n${reattach}`); }
    if (d?.kind === "stalled") { log("stalled"); finish(4, `STALLED: no session activity for ${STALL_MS / 1000}s (likely waiting for an approval prompt in the pane); session ${st.source}\n${reattach}`); }
    if (!sessionNoted && st.source) { sessionNoted = true; log(`session: ${st.source}`); }
    if (Date.now() - lastNote > 120000) { lastNote = Date.now(); log(`waiting (listener ${st.state || "?"})`); }
  } });
  if (!r0.ready) die(6, `listener ended without a result (${Object.keys(r0).join(",")}); see ${dir}`);
  const r = JSON.parse(readFileSync(join(dir, "poll-result.json"), "utf8"));
  if (r.outcome === "timeout") finish(2, `TIMEOUT (listener deadline); session ${r.source}\n${reattach}`);
  if (r.outcome === "aborted") { delivered(); finish(5, `ABORTED: Codex turn was interrupted; session ${r.source}`); }
  // 完整报告(poll-result.json 里不截断);verdict 在完整报告上算
  writeFileSync(out, r.message + "\n");
  log(`result written to ${out}`);
  delivered();
  const v = r.verdict ?? verdictOf(r.message);
  console.error(`VERDICT: ${v || "none"}`);
  printAndExit(r.message, v === "ALL PASS" ? 0 : v === "HAS FAILURES" ? 1 : 3);
  await new Promise(() => {}); // 等 printAndExit 退出

  function delivered() { if (route === "exit-notify") markExitDelivered(dir); }
  function finish(code, msg) { writeFileSync(out, msg + "\n"); printAndExit(msg, code); throw new Exiting(); }
}
