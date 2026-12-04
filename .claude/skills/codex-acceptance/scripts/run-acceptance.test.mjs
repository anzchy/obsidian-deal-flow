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
