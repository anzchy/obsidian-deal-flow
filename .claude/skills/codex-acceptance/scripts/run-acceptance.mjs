#!/usr/bin/env node
// Drive a fixed Codex pane (Orca) to run an acceptance spec, then wait for the
// result by watching Codex's own session JSONL for the turn-complete event.
// The wait is owned by a detached delegator-listener worker (event ID = Run ID), so the
// result still lands in the event directory if this process or its caller is killed.
// No dependencies. Local files + the local `orca` CLI only (no network).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseRollout, verdictOf } from "../../delegator-listener/scripts/rollout.mjs";
import {
  buildConfig, registerEvent, ensureWorker, readStatus, markExitDelivered, pidAlive,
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
const ORCA = process.env.ORCA_CLI_COMMAND || "orca";
const orca = (args) => execFileSync(ORCA, args, { encoding: "utf8", timeout: 60000 });

if (process.env.ACCEPTANCE_TEST_IMPORT) { /* imported by tests */ } else main();

// (usage lives in a function: importing this module from tests must not print or exit)
function usage() {
  console.log(`usage: run-acceptance.mjs --spec <abs path> [--pane <orca terminal handle>]
         [--timeout-s 3600] [--stall-s 900] [--no-clear] [--out <file>] [--sessions-dir <dir>]
         [--run-id <ID>] [--notify-route exit-notify|orca-terminal|none] [--notify-terminal <term_…> --notify-cwd <abs>]
         [--state-root <dir>] [--listen-max-min <n>]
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
    console.log(r.message);
    const v = verdictOf(r.message); process.exit(v === "ALL PASS" ? 0 : v ? 1 : 3);
  }

  const spec = opt("spec"); if (!spec) die(6, "--spec required");
  const specAbs = resolve(spec); if (!existsSync(specAbs)) die(6, `spec not found: ${specAbs}`);
  const paneFile = join(HERE, "..", "pane.local.txt");
  const pane = opt("pane") || process.env.CODEX_ACCEPT_PANE || (existsSync(paneFile) ? readFileSync(paneFile, "utf8").trim() : "");
  if (!pane) die(6, "no pane: pass --pane, set CODEX_ACCEPT_PANE or write pane.local.txt");
  const out = opt("out", specAbs.replace(/\.md$/, "") + ".result.md");

  let list; try { list = JSON.parse(orca(["terminal", "list", "--json"])).result.terminals; } catch (e) { die(6, `orca terminal list failed: ${e.message}`); }
  if (!list.some((t) => t.handle === pane)) die(6, `pane ${pane} is not a live Orca terminal`);
  try { orca(["terminal", "wait", "--terminal", pane, "--for", "tui-idle", "--timeout-ms", "8000"]); }
  catch { log("warning: pane did not report idle within 8s; continuing (it may be mid-task)"); }

  const runId = opt("run-id") || `acc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  if (!EVENT_PATTERN.test(runId)) die(6, `bad --run-id: ${runId}`);
  const t0 = Date.now();
  const send = (text, wait) => orca(["terminal", "send", "--terminal", pane, "--text", text, "--enter", "--wait-submit", String(wait), "--json"]);

  // --- register the listener event before anything is sent, so no completion can go unreceived
  const stateRoot = opt("state-root") ? resolve(opt("state-root")) : defaultStateRoot();
  const route = opt("notify-route", "exit-notify");
  const listenOpts = {
    event: runId, task: `codex-acceptance ${specAbs}`, route, terminal: opt("notify-terminal"), cwd: opt("notify-cwd"),
    poll: "codex-rollout", run_id: runId, sessions_dir: SESSIONS, since_ms: String(t0), locate_seconds: String(LOCATE_S),
    stall_seconds: String(STALL_MS / 1000), interval: String(POLL_S), max_minutes: String(LISTEN_MAX_MIN),
  };
  let dir;
  try { buildConfig(listenOpts); dir = registerEvent(listenOpts, stateRoot).dir; }
  catch (e) { die(6, `listener registration failed: ${e instanceof UsageError ? e.message : e.stack}`); }
  const waiterFile = join(dir, "waiter.pid");
  if (route === "exit-notify") writeFileSync(waiterFile, String(process.pid));
  const releaseWaiter = () => { try { if (readFileSync(waiterFile, "utf8").trim() === String(process.pid)) unlinkSync(waiterFile); } catch {} };
  process.on("exit", releaseWaiter);
  if (ensureWorker(dir) === "launch-failed") die(6, `listener worker failed to start; see ${dir}`);
  const rootArg = opt("state-root") ? ` --state-root ${stateRoot}` : "";
  const reattach = `listener event ${runId} keeps waiting; result will be written to ${join(dir, "notification.txt")}; re-attach: node ${LISTEN_SCRIPT} wait --event ${runId}${rootArg}`;
  log(`listener event ${runId} registered (route ${route}): ${dir}`);

  try {
    if (!flag("no-clear")) { log("sending /clear"); send("/clear", 8); await sleep(2500); }
    const prompt = `Run ID: ${runId}. Read the file ${specAbs} in full and execute it exactly as written. Follow its safety rules. Report the final table in Chinese and end your final message with a line that is exactly ALL PASS or HAS FAILURES.`;
    log(`sending task (${runId})`); send(prompt, 25);
  } catch (e) { die(6, `orca send failed: ${e.message}\n${reattach}`); }

  // --- wait for the listener's result (the detached worker locates the session and watches it)
  const deadline = t0 + TIMEOUT_MS;
  let lastNote = 0, respawns = 0, r = null, sessionNoted = false;
  for (;;) {
    if (existsSync(join(dir, "notification.txt")) && existsSync(join(dir, "poll-result.json"))) { r = JSON.parse(readFileSync(join(dir, "poll-result.json"), "utf8")); break; }
    const st = readStatus(dir) || {};
    if (st.interim === "no-session") die(6, `could not find a Codex session containing the Run ID within ${LOCATE_S}s (did the prompt get submitted?)\n${reattach}`);
    if (st.interim === "stalled") { log("stalled"); finish(4, `STALLED: no session activity for ${STALL_MS / 1000}s (likely waiting for an approval prompt in the pane)\n${reattach}`); }
    if (Date.now() > deadline) { log("timeout"); finish(2, `TIMEOUT after ${TIMEOUT_MS / 1000}s\n${reattach}`); }
    if (!sessionNoted && st.source) { sessionNoted = true; log(`session: ${st.source}`); }
    const wpid = Number((() => { try { return readFileSync(join(dir, "worker.pid"), "utf8"); } catch { return 0; } })());
    if (!(wpid && pidAlive(wpid)) && !existsSync(join(dir, "poll-result.json"))) {
      if (respawns++ >= 3) die(6, `listener worker keeps dying; see ${join(dir, "listener.log")}`);
      ensureWorker(dir);
    }
    if (Date.now() - lastNote > 120000) { lastNote = Date.now(); log(`waiting (listener ${st.state || "?"})`); }
    await sleep(Math.min(2000, POLL_S * 1000));
  }
  if (r.outcome === "timeout") finish(2, `TIMEOUT (listener deadline); session ${r.source}\n${reattach}`);
  if (r.outcome === "aborted") { delivered(); finish(5, `ABORTED: Codex turn was interrupted; session ${r.source}`); }
  writeFileSync(out, r.message + "\n");
  log(`result written to ${out}`);
  console.log(r.message);
  delivered();
  const v = verdictOf(r.message);
  console.error(`VERDICT: ${v || "none"}`);
  process.exit(v === "ALL PASS" ? 0 : v === "HAS FAILURES" ? 1 : 3);

  function delivered() { if (route === "exit-notify") markExitDelivered(dir); }
  function finish(code, msg) { writeFileSync(out, msg + "\n"); console.log(msg); process.exit(code); }
}
