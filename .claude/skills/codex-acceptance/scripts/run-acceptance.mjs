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
  defaultStateRoot, EVENT_PATTERN, LISTEN_SCRIPT, UsageError, atomicWrite, shellQuote,
} from "../../delegator-listener/scripts/listen-notify.mjs";
import { parseOrcaOutput, sendFailure, sendOutcome } from "../../delegator-listener/scripts/orca.mjs";
export { parseRollout, verdictOf, sendFailure, sendOutcome };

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

// 发送结果的分类在 orca.mjs(sendFailure / sendOutcome):只有能证明没送达的 orca 错误才算 'rejected'
// (此时取消监听事件);其余一切都是 'unknown'(不取消,worker 继续等,结果照样落进事件目录)。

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
  const ctx = prepare();          // 参数与监听配置校验(纯的,不碰任何东西)
  checkPane(ctx);                 // 窗格存在、尽量等它空闲
  registerListener(ctx);          // 登记事件(时间下限 = 真正登记的时刻);登记不了就什么也不发
  await clearAndStartWorker(ctx); // /clear → 拉起 worker
  sendTask(ctx);                  // 发任务;失败按「确定没发 / 不知道」分别处理
  await waitForResult(ctx);       // 等 worker 的结果,按原版退出码收尾
}

function prepare() {
  const spec = opt("spec"); if (!spec) die(6, "--spec required");
  const specAbs = resolve(spec); if (!existsSync(specAbs)) die(6, `spec not found: ${specAbs}`);
  const paneFile = join(HERE, "..", "pane.local.txt");
  const pane = opt("pane") || process.env.CODEX_ACCEPT_PANE || (existsSync(paneFile) ? readFileSync(paneFile, "utf8").trim() : "");
  if (!pane) die(6, "no pane: pass --pane, set CODEX_ACCEPT_PANE or write pane.local.txt");
  const out = opt("out", specAbs.replace(/\.md$/, "") + ".result.md");
  const runId = opt("run-id") || `acc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  if (!EVENT_PATTERN.test(runId)) die(6, `bad --run-id: ${runId}`);
  const route = opt("notify-route", "exit-notify");
  const stateRoot = opt("state-root") ? resolve(opt("state-root")) : defaultStateRoot();
  const configAt = (sinceMs) => buildConfig({
    event: runId, task: `codex-acceptance ${specAbs}`, route, terminal: opt("notify-terminal"), cwd: opt("notify-cwd"),
    experimental: flag("notify-experimental"), poll: "codex-rollout", run_id: runId, sessions_dir: SESSIONS, since_ms: String(sinceMs),
    locate_seconds: String(LOCATE_S), stall_seconds: String(STALL_MS / 1000), interval: String(POLL_S), max_minutes: String(LISTEN_MAX_MIN),
  });
  // 先校验一遍监听参数;不合法就什么也不发
  try { configAt(Date.now()); } catch (e) { die(6, `listener options invalid: ${e instanceof UsageError ? e.message : e.stack}`); }
  return { t0: Date.now(), specAbs, pane, out, runId, route, stateRoot, configAt };
}

function checkPane(ctx) {
  let list;
  try { const o = parseOrcaOutput(orca(["terminal", "list", "--json"])); if (!o?.ok || !Array.isArray(o.result.terminals)) throw new Error("unreadable orca output"); list = o.result.terminals; }
  catch (e) { die(6, `orca terminal list failed: ${e.message}`); }
  if (!list.some((t) => t.handle === ctx.pane)) die(6, `pane ${ctx.pane} is not a live Orca terminal`);
  try { orca(["terminal", "wait", "--terminal", ctx.pane, "--for", "tui-idle", "--timeout-ms", "8000"]); }
  catch { log("warning: pane did not report idle within 8s; continuing (it may be mid-task)"); }
}

function registerListener(ctx) {
  // 候选会话的时间下限取**真正登记**的时刻(不是检查窗格之前)
  try { ctx.dir = registerEvent(null, ctx.stateRoot, ctx.configAt(Date.now())).dir; }
  catch (e) { die(6, `listener registration failed (nothing sent): ${e instanceof UsageError ? e.message : e.stack}`); }
  const rootArg = opt("state-root") ? ` --state-root ${shellQuote(ctx.stateRoot)}` : "";
  ctx.retrieve = `node ${shellQuote(LISTEN_SCRIPT)} wait --event ${ctx.runId}${rootArg}`;
  ctx.reattach = `listener event ${ctx.runId} keeps waiting; result will be written to ${join(ctx.dir, "notification.txt")}; re-attach: ${ctx.retrieve}`;
  log(`listener event ${ctx.runId} registered (route ${ctx.route}): ${ctx.dir}`);
}

// 发送并分类:返回 null(回合已开始)或 { kind:'accepted'|'rejected'|'unknown', code, retryRequest, stages, why };
// 结果(含 orca 的 requestId)记进事件目录的 <what>-send.json
function trySend(ctx, what, text, wait) {
  let r;
  try { r = sendOutcome(orca(["terminal", "send", "--terminal", ctx.pane, "--text", text, "--enter", "--wait-submit", String(wait), "--json"], SEND_TIMEOUT_MS)); }
  catch (e) { log(`send error: ${String(e.message).split("\n")[0]}`); r = sendFailure(e); }
  try { atomicWrite(join(ctx.dir, `${what}-send.json`), JSON.stringify({ at: new Date().toISOString(), turn_started: !r, ...(r || {}) }, null, 2) + "\n"); } catch {}
  return r;
}
// 任务还没发:取消事件是安全的
function cancelAndDie(ctx, why) { try { cancelEvent(ctx.dir, why); } catch {} die(6, `${why} (listener event ${ctx.runId} cancelled; the task was not sent)`); }

async function clearAndStartWorker(ctx) {
  if (!flag("no-clear")) {
    log("sending /clear");
    const c = trySend(ctx, "clear", "/clear", 8);
    // /clear 不会开始回合:input_accepted(accepted)就算成功
    if (c && c.kind !== "accepted") cancelAndDie(ctx, `orca send /clear failed (${c.kind}${c.code ? ` ${c.code}` : ""})`);
    await sleep(2500);
  }
  if (ctx.route === "exit-notify") registerWaiter(ctx.dir);
  if (ensureWorker(ctx.dir) === "launch-failed") cancelAndDie(ctx, `listener worker failed to start; see ${ctx.dir}`);
}

function sendTask(ctx) {
  const prompt = `Run ID: ${ctx.runId} | Read the file ${ctx.specAbs} in full and execute it exactly as written. Follow its safety rules. Report the final table in Chinese and end your final message with a line that is exactly ALL PASS or HAS FAILURES.`;
  log(`sending task (${ctx.runId})`);
  const r = trySend(ctx, "task", prompt, 25);
  if (!r) return;
  if (r.kind === "rejected") cancelAndDie(ctx, `orca proved the task was not delivered (${r.code})`);
  // 窗格已换代(incarnation_replaced):Orca 的 terminal-format.js 明说不要用这个请求 ID 重试——不给重放提示
  const replaced = r.observation === "incarnation_replaced";
  const retry = replaced ? `\n窗格已换代(orca 报告 incarnation_replaced):不要用 --retry-request 重放;先人工核对窗格里的 Codex 是否收到了任务${r.retryRequest ? `(请求 ID ${r.retryRequest} 已记在 ${join(ctx.dir, "task-send.json")},仅供核对)` : ""}`
    : r.retryRequest ? `\norca 报告的请求 ID:${r.retryRequest}(已记在 ${join(ctx.dir, "task-send.json")};只有确认 Codex 没收到时,才用 orca terminal send … --retry-request ${r.retryRequest} 重放,它不会发两次)` : "";
  // 输入已被接受、但还没看到回合开始(--wait-submit 超时):Orca 说这是「未证实」不是「失败」——不取消,照常等;
  // 之后任何提前退出的提示里都带上 requestId
  if (r.kind === "accepted") {
    log(`task input accepted; turn start not observed yet (orca request ${r.retryRequest ?? "?"}); waiting for the session`);
    ctx.reattach += retry;
    return;
  }
  die(6, `orca send did not confirm the task (${r.why || r.kind}${r.code ? `, ${r.code}` : ""}); Codex may already have it. 事件 ${ctx.runId} 仍在等待,取回命令:${ctx.retrieve}${retry}`);
}

async function waitForResult(ctx) {
  const { dir, reattach } = ctx;
  // 超时与停滞同时到期时超时优先(2),与原版一致。
  const deadline = ctx.t0 + TIMEOUT_MS;
  let lastNote = 0, sessionNoted = false;
  const r0 = await awaitEvent(dir, { pollMs: Math.min(2000, POLL_S * 1000), onTick: () => {
    const st = readStatus(dir) || {};
    const d = tickDecision(st, Date.now(), deadline);
    if (d?.kind === "no-session") die(6, `could not find a Codex session containing the Run ID within ${LOCATE_S}s (did the prompt get submitted?)\n${reattach}`);
    if (d?.kind === "no-session-before-timeout") die(6, `could not find a Codex session containing the Run ID before the ${TIMEOUT_MS / 1000}s timeout (did the prompt get submitted?)\n${reattach}`);
    if (d?.kind === "timeout") { log("timeout"); finish(ctx, 2, `TIMEOUT after ${TIMEOUT_MS / 1000}s; session ${st.source}\n${reattach}`); }
    if (d?.kind === "stalled") { log("stalled"); finish(ctx, 4, `STALLED: no session activity for ${STALL_MS / 1000}s (likely waiting for an approval prompt in the pane); session ${st.source}\n${reattach}`); }
    if (!sessionNoted && st.source) { sessionNoted = true; log(`session: ${st.source}`); }
    if (Date.now() - lastNote > 120000) { lastNote = Date.now(); log(`waiting (listener ${st.state || "?"})`); }
  } });
  if (!r0.ready) die(6, `listener ended without a result (${Object.keys(r0).join(",")}); see ${dir}`);
  const r = JSON.parse(readFileSync(join(dir, "poll-result.json"), "utf8"));
  // 监听器到总时限:找到过会话算超时(2);一直没找到会话,按原版语义算配置错误(6)
  if (r.outcome === "timeout") finish(ctx, r.source ? 2 : 6, r.source ? `TIMEOUT (listener deadline); session ${r.source}\n${reattach}`
    : `could not find a Codex session containing the Run ID before the listener deadline (did the prompt get submitted?)\n${reattach}`);
  if (r.outcome === "aborted") finish(ctx, 5, `ABORTED: Codex turn was interrupted; session ${r.source}`, { receipt: true });
  // 回合归属无法确认:不给结论(退出 3),报告照样输出供核对;status 会把它列为 attention
  if (r.outcome === "unattributed") {
    console.error("VERDICT: none (turn attribution could not be confirmed; check the session file yourself)");
    finish(ctx, 3, `UNATTRIBUTED: 回合归属无法确认(完成事件缺 turn_id,或本回合 ID 未知);不给结论,请对照会话 ${r.source} 核对\n${r.message}`, { receipt: true });
  }
  // 完整报告(poll-result.json 里不截断);verdict 在完整报告上算
  const v = r.verdict ?? verdictOf(r.message);
  console.error(`VERDICT: ${v || "none"}`);
  finish(ctx, v === "ALL PASS" ? 0 : v === "HAS FAILURES" ? 1 : 3, r.message, { receipt: true });
}

// 输出顺序:① 完整内容写进 <spec>.result.md(事件目录里 worker 已写了 poll-result.json)→ ② 写 stdout 并等它写完 →
// ③ 只有前两步都成功才写送达回执。stdout 被提前关掉(EPIPE 等)时:不写回执、退出 6、stderr 指明报告在哪,
// 事件保持未送达,可以用 wait 取回。之后不再执行任何逻辑(抛 Exiting,等回调退出)。
function finish(ctx, code, text, { receipt = false } = {}) {
  const { out, dir, runId, reattach } = ctx;
  try { writeFileSync(out, text + "\n"); log(`result written to ${out}`); }
  catch (e) { die(6, `could not write ${out}: ${e.message}; full report stays in ${join(dir, "poll-result.json")}\n${reattach}`); }
  process.stdout.on("error", () => {}); // 错误交给下面的回调处理
  process.stdout.write(text + "\n", (err) => {
    if (err) {
      console.error(`stdout failed (${err.code || err.message}); the report is saved in ${out} and ${join(dir, "poll-result.json")}; event ${runId} NOT marked delivered.\n${reattach}`);
      process.exit(6);
    }
    if (receipt && ctx.route === "exit-notify") {
      try { markExitDelivered(dir); } catch (e) { console.error(`could not write the delivery receipt: ${e.message}; status will show no-waiter until you ack ${runId}`); }
    }
    process.exit(code);
  });
  throw new Exiting();
}
