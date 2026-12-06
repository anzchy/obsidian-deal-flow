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
const SEND_TIMEOUT_MS = Number(opt("send-timeout-s", 60)) * 1000;
const LISTEN_MAX_MIN = Number(opt("listen-max-min", Math.max(240, (2 * TIMEOUT_MS) / 60000)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.error(`[acceptance ${new Date().toTimeString().slice(0, 8)}] ${m}`);
const die = (code, m) => { console.error(m); process.exit(code); };
// stdout 是管道时写入是异步的:先等它写完再退出,否则长报告会被截断(--session 只读模式用)
const printAndExit = (text, code) => process.stdout.write(text + "\n", () => process.exit(code));
const ORCA = process.env.ORCA_CLI_COMMAND || "orca";
const orca = (args, timeout = 60000) => execFileSync(ORCA, args, { encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] });

// 发送失败分两种(纯函数,便于测试):
//   'rejected' —— 肯定没发:orca 正常退出、退出码非 0,且输出是 { ok:false } 的 JSON;或 orca 根本起不来(ENOENT/EACCES);
//   'unknown'  —— 不知道发没发:超时(--wait-submit 等不到,但 Codex 可能已经收到)、被信号杀掉、输出读不懂。
// 只有 rejected 才取消监听事件;unknown 时 worker 继续等,结果照样会落进事件目录。
export function sendFailureKind(e) {
  if (e?.code === "ENOENT" || e?.code === "EACCES") return "rejected";
  if (e?.signal || e?.code === "ETIMEDOUT") return "unknown";
  if (Number.isInteger(e?.status) && e.status !== 0) {
    try { const o = JSON.parse(String(e.stdout ?? "").trim()); if (o && typeof o === "object" && o.ok === false) return "rejected"; } catch {}
  }
  return "unknown";
}
// 退出码 0 的发送也要读得懂:{ ok:false } 算明确拒绝,读不懂算 unknown,正常的返回 null
export function sendOutputProblem(stdout) {
  let o; try { o = JSON.parse(String(stdout ?? "").trim()); } catch { return "unknown"; }
  if (o && typeof o === "object" && o.ok === false) return "rejected";
  return o && typeof o === "object" && o.ok === true ? null : "unknown";
}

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
         [--notify-experimental] [--state-root <dir>] [--listen-max-min <n>] [--send-timeout-s 60]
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
  const send = (text, wait) => orca(["terminal", "send", "--terminal", pane, "--text", text, "--enter", "--wait-submit", String(wait), "--json"], SEND_TIMEOUT_MS);
  // 发送并分类:返回 null(发出去了)| 'rejected'(肯定没发)| 'unknown'(不知道)
  const trySend = (text, wait) => {
    try { return sendOutputProblem(send(text, wait)); }
    catch (e) { log(`send error: ${e.message.split("\n")[0]}`); return sendFailureKind(e); }
  };

  // 顺序:先登记监听事件(登记不了就什么也不发,连 /clear 也不发)→ /clear → 拉起 worker → 发任务
  let dir;
  try { dir = registerEvent(null, stateRoot, listenConfig).dir; }
  catch (e) { die(6, `listener registration failed (nothing sent): ${e instanceof UsageError ? e.message : e.stack}`); }
  const rootArg = opt("state-root") ? ` --state-root ${stateRoot}` : "";
  const retrieve = `node ${LISTEN_SCRIPT} wait --event ${runId}${rootArg}`;
  const reattach = `listener event ${runId} keeps waiting; result will be written to ${join(dir, "notification.txt")}; re-attach: ${retrieve}`;
  log(`listener event ${runId} registered (route ${route}): ${dir}`);
  // 任务还没发,/clear 不管成败(包括超时)都可以安全地取消事件
  const cancelAndDie = (why) => { try { cancelEvent(dir, why); } catch {} die(6, `${why} (listener event ${runId} cancelled; the task was not sent)`); };
  if (!flag("no-clear")) {
    log("sending /clear");
    const c = trySend("/clear", 8);
    if (c) cancelAndDie(`orca send /clear failed (${c})`);
    await sleep(2500);
  }
  if (route === "exit-notify") registerWaiter(dir);
  if (ensureWorker(dir) === "launch-failed") cancelAndDie(`listener worker failed to start; see ${dir}`);

  const prompt = `Run ID: ${runId} | Read the file ${specAbs} in full and execute it exactly as written. Follow its safety rules. Report the final table in Chinese and end your final message with a line that is exactly ALL PASS or HAS FAILURES.`;
  log(`sending task (${runId})`);
  const sent = trySend(prompt, 25);
  if (sent === "rejected") cancelAndDie("orca send rejected the task");
  if (sent === "unknown") die(6, `orca send did not confirm the task (timeout/killed/unreadable output); Codex may already have it. 事件 ${runId} 仍在等待,取回命令:${retrieve}`);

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
  // 监听器到总时限:找到过会话算超时(2);一直没找到会话,按原版语义算配置错误(6)
  if (r.outcome === "timeout") finish(r.source ? 2 : 6, r.source ? `TIMEOUT (listener deadline); session ${r.source}\n${reattach}`
    : `could not find a Codex session containing the Run ID before the listener deadline (did the prompt get submitted?)\n${reattach}`);
  if (r.outcome === "aborted") finish(5, `ABORTED: Codex turn was interrupted; session ${r.source}`, { receipt: true });
  // 完整报告(poll-result.json 里不截断);verdict 在完整报告上算
  const v = r.verdict ?? verdictOf(r.message);
  console.error(`VERDICT: ${v || "none"}`);
  finish(v === "ALL PASS" ? 0 : v === "HAS FAILURES" ? 1 : 3, r.message, { receipt: true });

  // 输出顺序:① 完整内容写进 <spec>.result.md(事件目录里 worker 已写了 poll-result.json)→ ② 写 stdout 并等它写完 →
  // ③ 只有前两步都成功才写送达回执。stdout 被提前关掉(EPIPE 等)时:不写回执、退出 6、stderr 指明报告在哪,
  // 事件保持未送达,可以用 wait 取回。之后不再执行任何逻辑(抛 Exiting,等回调退出)。
  // (main 没有拆小:「可能已发送」的判断与这里的落盘顺序放在一处,审计时更容易对照。)
  function finish(code, text, { receipt = false } = {}) {
    try { writeFileSync(out, text + "\n"); log(`result written to ${out}`); }
    catch (e) { die(6, `could not write ${out}: ${e.message}; full report stays in ${join(dir, "poll-result.json")}\n${reattach}`); }
    process.stdout.on("error", () => {}); // 错误交给下面的回调处理
    process.stdout.write(text + "\n", (err) => {
      if (err) {
        console.error(`stdout failed (${err.code || err.message}); the report is saved in ${out} and ${join(dir, "poll-result.json")}; event ${runId} NOT marked delivered.\n${reattach}`);
        process.exit(6);
      }
      if (receipt && route === "exit-notify") {
        try { markExitDelivered(dir); } catch (e) { console.error(`could not write the delivery receipt: ${e.message}; status will show no-waiter until you ack ${runId}`); }
      }
      process.exit(code);
    });
    throw new Exiting();
  }
}
