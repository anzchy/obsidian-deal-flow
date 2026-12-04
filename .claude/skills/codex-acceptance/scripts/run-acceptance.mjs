#!/usr/bin/env node
// Drive a fixed Codex pane (Orca) to run an acceptance spec, then wait for the
// result by watching Codex's own session JSONL for the turn-complete event.
// No dependencies. Local files + the local `orca` CLI only (no network).
import { execFileSync } from "node:child_process";
import { readdirSync, statSync, readFileSync, writeFileSync, openSync, readSync, closeSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const flag = (n) => argv.includes(`--${n}`);

if (flag("help") || argv.length === 0) {
  console.log(`usage: run-acceptance.mjs --spec <abs path> [--pane <orca terminal handle>]
         [--timeout-s 3600] [--stall-s 900] [--no-clear] [--out <file>] [--sessions-dir <dir>]
       run-acceptance.mjs --session <codex rollout.jsonl>   (read an existing run; sends nothing)
pane: --pane, else $CODEX_ACCEPT_PANE, else skill dir file pane.local.txt
exit: 0 ALL PASS | 1 HAS FAILURES | 2 timeout | 3 finished without a verdict | 4 stalled | 5 aborted | 6 setup error`);
  process.exit(0);
}

const SESSIONS = opt("sessions-dir", join(homedir(), ".codex", "sessions"));
const TIMEOUT_MS = Number(opt("timeout-s", 3600)) * 1000;
const STALL_MS = Number(opt("stall-s", 900)) * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.error(`[acceptance ${new Date().toTimeString().slice(0, 8)}] ${m}`);
const die = (code, m) => { console.error(m); process.exit(code); };
const ORCA = process.env.ORCA_CLI_COMMAND || "orca";
const orca = (args) => execFileSync(ORCA, args, { encoding: "utf8", timeout: 60000 });

function* walk(dir) {
  let ents; try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p); else if (e.name.endsWith(".jsonl")) yield p;
  }
}
const head = (p, n = 400000) => {
  const fd = openSync(p, "r"); try { const b = Buffer.alloc(n); const r = readSync(fd, b, 0, n, 0); return b.toString("utf8", 0, r); } finally { closeSync(fd); }
};

// Pure: find the final report in a rollout's text. `runId` (optional) anchors to our prompt.
export function parseRollout(text, runId) {
  let started = !runId, promptSeen = !runId, tools = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const p = o.payload || {};
    if (!promptSeen) { if (line.includes(runId) && o.type === "response_item" && p.role === "user") promptSeen = true; continue; }
    if (p.type === "function_call" || p.type === "custom_tool_call") tools++;
    if (o.type === "event_msg" && p.type === "task_complete") return { state: "complete", message: p.last_agent_message || "", tools };
    if (o.type === "event_msg" && (p.type === "turn_aborted" || p.type === "task_aborted")) return { state: "aborted", message: "", tools };
  }
  return { state: promptSeen ? "running" : "waiting-prompt", message: "", tools };
}
export function verdictOf(message) {
  const last = message.split("\n").map((s) => s.trim()).filter(Boolean).pop() || "";
  if (/^\W*ALL PASS\W*$/i.test(last)) return "ALL PASS";
  if (/^\W*HAS FAILURES\W*$/i.test(last)) return "HAS FAILURES";
  return null;
}
if (process.env.ACCEPTANCE_TEST_IMPORT) { /* imported by tests */ } else main();

async function main() {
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

  const runId = `acc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const t0 = Date.now();
  const send = (text, wait) => orca(["terminal", "send", "--terminal", pane, "--text", text, "--enter", "--wait-submit", String(wait), "--json"]);

  if (!flag("no-clear")) { log("sending /clear"); send("/clear", 8); await sleep(2500); }
  const prompt = `Run ID: ${runId}. Read the file ${specAbs} in full and execute it exactly as written. Follow its safety rules. Report the final table in Chinese and end your final message with a line that is exactly ALL PASS or HAS FAILURES.`;
  log(`sending task (${runId})`); send(prompt, 25);

  // --- locate this run's session file (new file containing the Run ID)
  let file = null;
  const deadline = t0 + TIMEOUT_MS;
  while (!file && Date.now() < Math.min(deadline, t0 + 180000)) {
    for (const f of walk(SESSIONS)) {
      try { if (statSync(f).mtimeMs >= t0 - 5000 && head(f).includes(runId)) { file = f; break; } } catch {}
    }
    if (!file) await sleep(2000);
  }
  if (!file) die(6, "could not find a Codex session containing the Run ID within 3 min (did the prompt get submitted?)");
  log(`session: ${file}`);

  // --- wait for completion
  let lastSize = -1, lastGrow = Date.now(), lastNote = 0, r;
  for (;;) {
    const st = statSync(file);
    if (st.size !== lastSize) { lastSize = st.size; lastGrow = Date.now(); }
    r = parseRollout(readFileSync(file, "utf8"), runId);
    if (r.state === "complete" || r.state === "aborted") break;
    if (Date.now() > deadline) { log("timeout"); finish(2, `TIMEOUT after ${TIMEOUT_MS / 1000}s; session ${file}; tools so far ${r.tools}`); }
    if (Date.now() - lastGrow > STALL_MS) { log("stalled"); finish(4, `STALLED: no session activity for ${STALL_MS / 1000}s (likely waiting for an approval prompt in the pane); session ${file}`); }
    if (Date.now() - lastNote > 120000) { lastNote = Date.now(); log(`running, ${r.tools} tool calls so far`); }
    await sleep(5000);
  }
  if (r.state === "aborted") finish(5, `ABORTED: Codex turn was interrupted; session ${file}`);
  writeFileSync(out, r.message + "\n");
  log(`result written to ${out}`);
  console.log(r.message);
  const v = verdictOf(r.message);
  console.error(`VERDICT: ${v || "none"}`);
  process.exit(v === "ALL PASS" ? 0 : v === "HAS FAILURES" ? 1 : 3);

  function finish(code, msg) { writeFileSync(out, msg + "\n"); console.log(msg); process.exit(code); }
}
