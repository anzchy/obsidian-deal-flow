import test from "node:test";
import assert from "node:assert/strict";
process.env.ACCEPTANCE_TEST_IMPORT = "1";
const { parseRollout, verdictOf } = await import("./run-acceptance.mjs");
const L = (o) => JSON.stringify(o);
const user = (t) => L({ type: "response_item", payload: { type: "message", role: "user", content: t } });
const done = (m) => L({ type: "event_msg", payload: { type: "task_complete", last_agent_message: m } });
test("ignores a task_complete from before our prompt", () => {
  const t = [user("old"), done("OLD"), user("Run ID: acc-1"), L({ type: "response_item", payload: { type: "function_call" } })].join("\n");
  assert.deepEqual(parseRollout(t, "acc-1"), { state: "running", message: "", tools: 1 });
});
test("returns the report after our prompt", () => {
  const t = [user("Run ID: acc-1"), done("R\nALL PASS")].join("\n");
  assert.equal(parseRollout(t, "acc-1").message, "R\nALL PASS");
});
test("reports abort and waiting states", () => {
  assert.equal(parseRollout([user("Run ID: acc-1"), L({ type: "event_msg", payload: { type: "turn_aborted" } })].join("\n"), "acc-1").state, "aborted");
  assert.equal(parseRollout(user("other"), "acc-1").state, "waiting-prompt");
});
test("verdict only counts as the last line", () => {
  assert.equal(verdictOf("x\n\nALL PASS\n"), "ALL PASS");
  assert.equal(verdictOf("HAS FAILURES\nbut then more"), null);
  assert.equal(verdictOf("a\n**HAS FAILURES**"), "HAS FAILURES");
});

// ---- 与监听器联动(假 orca + 假 Codex 会话文件;数据虚构)----
import { writeFileSync as wf, readFileSync as rf, existsSync as ex } from "node:fs";
import { join as pj, dirname as dn } from "node:path";
import { fileURLToPath as f2p } from "node:url";
import { makeEnv, killGroup, until, userPrompt, taskComplete, toolCall } from "../../delegator-listener/scripts/fixtures/harness.mjs";
const RUN = pj(dn(f2p(import.meta.url)), "run-acceptance.mjs");
const PANE = "term_codex-demo";

function acceptance(t, runId, extra = []) {
  const h = makeEnv(t);
  const pane = { handle: PANE, tabId: "tab-c", leafId: "leaf-c", incarnationId: "inc-c", worktreePath: h.dir, connected: true, writable: true, title: "Codex 电脑使用测试(虚构)" };
  h.setOrca({ terminals: [h.terminal, pane], screens: {}, idle: { [PANE]: true } });
  const spec = pj(h.dir, "t97-spec.md");
  wf(spec, "# 虚构的验收清单\n最后一行写 ALL PASS 或 HAS FAILURES\n");
  const env = { ACCEPTANCE_TEST_IMPORT: "" };
  const child = h.spawnNode(RUN, ["--spec", spec, "--pane", PANE, "--no-clear", "--run-id", runId, "--sessions-dir", h.sessions,
    "--state-root", h.root, "--poll-s", "0.05", ...extra], env);
  const promptSent = () => until(() => h.sends().some((a) => a.join(" ").includes(`Run ID: ${runId}.`)), 8000, "prompt sent");
  return { h, spec, child, promptSent };
}

test("验收通过:退出码 0,报告进 stdout 与 result.md;事件 ID = Run ID,通知落盘并标为已送达", { timeout: 20000 }, async (t) => {
  const { h, spec, child, promptSent } = acceptance(t, "acc-t97a");
  await promptSent();
  assert.equal(h.has("acc-t97a", "config.json"), true, "发送后已登记监听事件");
  h.writeRollout("t97a", [userPrompt("Run ID: acc-t97a. Read the file"), toolCall(), taskComplete("| S1 | PASS |\nALL PASS")]);
  const { code } = await child.done;
  assert.equal(code, 0, child.errText);
  assert.match(child.outText, /ALL PASS/);
  assert.match(rf(spec.replace(/\.md$/, ".result.md"), "utf8"), /ALL PASS/);
  assert.equal(h.status("acc-t97a").state, "delivered");
  assert.match(h.text("acc-t97a", "notification.txt"), /ALL PASS/);
});

test("退出码语义不变:HAS FAILURES → 1,无 verdict → 3,中断 → 5", { timeout: 20000 }, async (t) => {
  for (const [id, lines, want] of [
    ["acc-t97f", [taskComplete("S1 FAIL\nHAS FAILURES")], 1],
    ["acc-t97n", [taskComplete("说完了但没有结论")], 3],
    ["acc-t97x", [{ type: "event_msg", payload: { type: "turn_aborted" } }], 5],
  ]) {
    const { h, child, promptSent } = acceptance(t, id);
    await promptSent();
    h.writeRollout(id, [userPrompt(`Run ID: ${id}.`), ...lines]);
    const { code } = await child.done;
    assert.equal(code, want, `${id}: ${child.errText}`);
  }
});

test("事故回放:调用验收脚本的会话被杀,Codex 之后出 ALL PASS,结果仍写进事件目录,wait 能取回", { timeout: 20000 }, async (t) => {
  const { h, child, promptSent } = acceptance(t, "acc-t97k");
  await promptSent();
  await until(() => h.has("acc-t97k", "worker.pid"), 8000, "worker");
  await killGroup(child);
  h.writeRollout("t97k", [userPrompt("Run ID: acc-t97k."), toolCall(), taskComplete("全部通过(虚构)\nALL PASS")]);
  await until(() => h.has("acc-t97k", "notification.txt"), 8000, "notification");
  assert.match(h.text("acc-t97k", "notification.txt"), /ALL PASS/);
  const s = h.cli(["status"]);
  assert.equal(s.code, 3);
  assert.match(s.out, /^attention .*acc-t97k.*no-waiter/m);
  const w = h.cli(["wait", "--event", "acc-t97k"]);
  assert.equal(w.code, 0);
  assert.match(w.out, /ALL PASS/);
  assert.equal(h.status("acc-t97k").state, "delivered");
});

test("停滞:脚本照旧以 4 退出,但监听器继续等,之后的结果仍落盘", { timeout: 20000 }, async (t) => {
  const { h, child, promptSent } = acceptance(t, "acc-t97s", ["--stall-s", "0.4"]);
  await promptSent();
  const f = h.writeRollout("t97s", [userPrompt("Run ID: acc-t97s."), toolCall()]);
  const { code } = await child.done;
  assert.equal(code, 4, child.errText);
  assert.match(child.outText, /listen-notify\.mjs wait --event acc-t97s/);
  assert.equal(h.has("acc-t97s", "notification.txt"), false);
  wf(f, rf(f, "utf8") + JSON.stringify(taskComplete("批准之后跑完了\nALL PASS")) + "\n");
  await until(() => h.has("acc-t97s", "notification.txt"), 8000, "notification after stall");
  assert.equal(h.json("acc-t97s", "poll-result.json").verdict, "ALL PASS");
});

test("找不到会话:脚本照旧以 6 退出", { timeout: 20000 }, async (t) => {
  const { child, promptSent } = acceptance(t, "acc-t97z", ["--locate-s", "0.3"]);
  await promptSent();
  const { code } = await child.done;
  assert.equal(code, 6, child.errText);
});

test("通知路线参数不合法:什么也不发,退出码 6", { timeout: 20000 }, async (t) => {
  const { h, child } = acceptance(t, "acc-t97r", ["--notify-route", "orca-terminal"]);
  const { code } = await child.done;
  assert.equal(code, 6);
  assert.equal(h.sends().length, 0);
  assert.equal(ex(h.eventDir("acc-t97r")), false);
});
