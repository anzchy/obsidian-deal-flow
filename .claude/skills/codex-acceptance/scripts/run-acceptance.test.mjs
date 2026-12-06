import test from "node:test";
import assert from "node:assert/strict";
process.env.ACCEPTANCE_TEST_IMPORT = "1";
const { parseRollout, verdictOf, tickDecision, sendFailure, sendOutcome } = await import("./run-acceptance.mjs");
const L = (o) => JSON.stringify(o);
const user = (t) => L({ timestamp: new Date().toISOString(), type: "response_item", payload: { type: "message", role: "user", content: t, internal_chat_message_metadata_passthrough: { turn_id: "t1" } } });
const done = (m) => L({ type: "event_msg", payload: { type: "task_complete", last_agent_message: m, turn_id: "t1" } });
test("ignores a task_complete from before our prompt", () => {
  const t = [user("old"), done("OLD"), user("Run ID: acc-1"), L({ type: "response_item", payload: { type: "function_call" } })].join("\n");
  assert.deepEqual(parseRollout(t, "acc-1"), { state: "running", message: "", tools: 1 });
});
test("returns the report after our prompt", () => {
  const t = [user("Run ID: acc-1"), done("R\nALL PASS")].join("\n");
  assert.equal(parseRollout(t, "acc-1").message, "R\nALL PASS");
});
test("reports abort and waiting states", () => {
  assert.equal(parseRollout([user("Run ID: acc-1"), L({ type: "event_msg", payload: { type: "turn_aborted", turn_id: "t1" } })].join("\n"), "acc-1").state, "aborted");
  assert.equal(parseRollout(user("other"), "acc-1").state, "waiting-prompt");
});
test("verdict only counts as the last line", () => {
  assert.equal(verdictOf("x\n\nALL PASS\n"), "ALL PASS");
  assert.equal(verdictOf("HAS FAILURES\nbut then more"), null);
  assert.equal(verdictOf("a\n**HAS FAILURES**"), "HAS FAILURES");
});

// ---- 与监听器联动(假 orca + 假 Codex 会话文件;数据虚构)----
import { writeFileSync as wf, readFileSync as rf, existsSync as ex, appendFileSync as af, utimesSync as ut } from "node:fs";
import { join as pj, dirname as dn } from "node:path";
import { fileURLToPath as f2p } from "node:url";
import { makeEnv, killGroup, until, userPrompt, taskComplete, taskAborted, taskStarted, toolCall } from "../../delegator-listener/scripts/fixtures/harness.mjs";
import { spawnSync } from "node:child_process";
const RUN = pj(dn(f2p(import.meta.url)), "run-acceptance.mjs");
const PANE = "term_codex-demo";
const T = { timeout: 30000 };
const prompt = (id) => `Run ID: ${id} | Read the file`;

function acceptance(t, runId, extra = [], orcaPatch = {}, before = null, root = null) {
  const h = makeEnv(t);
  const pane = { handle: PANE, tabId: "tab-c", leafId: "leaf-c", incarnationId: "inc-c", worktreePath: h.dir, connected: true, writable: true, title: "Codex 电脑使用测试(虚构)" };
  h.setOrca({ terminals: [h.terminal, pane], screens: {}, idle: { [PANE]: true }, ...orcaPatch });
  const spec = pj(h.dir, "t97-spec.md");
  wf(spec, "# 虚构的验收清单\n最后一行写 ALL PASS 或 HAS FAILURES\n");
  if (before) before(h);
  const args = ["--spec", spec, "--pane", PANE, "--run-id", runId, "--sessions-dir", h.sessions, "--state-root", (typeof root === "function" ? root(h) : root) ?? h.root, "--poll-s", "0.05", ...extra];
  if (!extra.includes("--with-clear")) args.splice(4, 0, "--no-clear"); else args.splice(args.indexOf("--with-clear"), 1);
  const child = h.spawnNode(RUN, args, { ACCEPTANCE_TEST_IMPORT: "" });
  const promptSent = () => until(() => h.sends().some((a) => a.join(" ").includes(`Run ID: ${runId} |`)), 8000, "prompt sent");
  return { h, spec, child, promptSent };
}

test("验收通过:退出码 0,报告进 stdout 与 result.md;事件 ID = Run ID,通知落盘并标为已送达", T, async (t) => {
  const { h, spec, child, promptSent } = acceptance(t, "acc-t97a");
  await promptSent();
  assert.equal(h.has("acc-t97a", "config.json"), true, "发送前已登记监听事件");
  h.writeRollout("t97a", [userPrompt(prompt("acc-t97a")), toolCall(), taskComplete("| S1 | PASS |\nALL PASS")]);
  const { code } = await child.done;
  assert.equal(code, 0, child.errText);
  assert.match(child.outText, /ALL PASS/);
  assert.match(rf(spec.replace(/\.md$/, ".result.md"), "utf8"), /ALL PASS/);
  assert.equal(h.status("acc-t97a").state, "delivered");
  assert.match(h.text("acc-t97a", "notification.txt"), /ALL PASS/);
});

test("长报告(50000 字符,结论在末行):退出码仍是 0/1,result.md 与 stdout 是完整报告", T, async (t) => {
  for (const [id, last, want] of [["acc-long-p", "ALL PASS", 0], ["acc-long-f", "HAS FAILURES", 1]]) {
    const { h, spec, child, promptSent } = acceptance(t, id);
    await promptSent();
    const body = "| 步骤 | 结果 |\n" + "很长的证据(虚构)".repeat(6000) + `\n${last}`;
    assert.ok(body.length > 50000);
    h.writeRollout(id, [userPrompt(prompt(id)), taskComplete(body)]);
    const { code } = await child.done;
    assert.equal(code, want, child.errText);
    assert.equal(rf(spec.replace(/\.md$/, ".result.md"), "utf8"), body + "\n");
    assert.equal(child.outText, body + "\n");
    assert.equal(h.json(id, "poll-result.json").message, body);
  }
});

test("退出码语义不变:HAS FAILURES → 1,无 verdict → 3,中断 → 5", T, async (t) => {
  for (const [id, lines, want] of [
    ["acc-t97f", [taskComplete("S1 FAIL\nHAS FAILURES")], 1],
    ["acc-t97n", [taskComplete("说完了但没有结论")], 3],
    ["acc-t97x", [taskAborted()], 5],
  ]) {
    const { h, child, promptSent } = acceptance(t, id);
    await promptSent();
    h.writeRollout(id, [userPrompt(prompt(id)), ...lines]);
    const { code } = await child.done;
    assert.equal(code, want, `${id}: ${child.errText}`);
  }
});

test("--no-clear:同一个会话文件里早先的别的回合不算,取本回合的结论", T, async (t) => {
  const { h, child, promptSent } = acceptance(t, "acc-t97c");
  const f = h.writeRollout("shared", [userPrompt(prompt("acc-earlier")), taskComplete("上一次\nHAS FAILURES")]);
  await promptSent();
  af(f, [userPrompt(prompt("acc-t97c")), taskComplete("这一次\nALL PASS")].map((o) => JSON.stringify(o)).join("\n") + "\n");
  const { code } = await child.done;
  assert.equal(code, 0, child.errText);
  assert.match(child.outText, /这一次/);
});

test("事故回放:调用验收脚本的会话(整个进程组)被杀,Codex 之后出 ALL PASS,结果仍写进事件目录,wait 能取回", T, async (t) => {
  const { h, child, promptSent } = acceptance(t, "acc-t97k");
  await promptSent();
  await until(() => h.workerPid("acc-t97k"), 8000, "worker");
  await killGroup(child);
  h.writeRollout("t97k", [userPrompt(prompt("acc-t97k")), toolCall(), taskComplete("全部通过(虚构)\nALL PASS")]);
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

test("停滞:脚本照旧以 4 退出,但监听器继续等,之后的结果仍落盘", T, async (t) => {
  const { h, child, promptSent } = acceptance(t, "acc-t97s", ["--stall-s", "0.4"]);
  await promptSent();
  const f = h.writeRollout("t97s", [userPrompt(prompt("acc-t97s")), toolCall()]);
  const { code } = await child.done;
  assert.equal(code, 4, child.errText);
  assert.match(child.outText, /listen-notify\.mjs wait --event acc-t97s/);
  assert.equal(h.has("acc-t97s", "notification.txt"), false);
  wf(f, rf(f, "utf8") + JSON.stringify(taskComplete("批准之后跑完了\nALL PASS")) + "\n");
  await until(() => h.has("acc-t97s", "notification.txt"), 8000, "notification after stall");
  assert.equal(h.json("acc-t97s", "poll-result.json").verdict, "ALL PASS");
});

test("等待判定:超时与停滞同时到期时超时优先(2);到超时还没找到会话算 6;只停滞是 4", () => {
  assert.deepEqual(tickDecision({ interim: "stalled", source: "/s" }, 10, 5), { code: 2, kind: "timeout" });
  assert.deepEqual(tickDecision({ interim: "stalled", source: "/s" }, 1, 5), { code: 4, kind: "stalled" });
  assert.deepEqual(tickDecision({}, 10, 5), { code: 6, kind: "no-session-before-timeout" });
  assert.deepEqual(tickDecision({ interim: "no-session" }, 1, 5), { code: 6, kind: "no-session" });
  assert.equal(tickDecision({ source: "/s" }, 1, 5), null);
});

test("超时(会话已找到、还没完成):退出码 2", T, async (t) => {
  const { h, child, promptSent } = acceptance(t, "acc-t97b", ["--timeout-s", "0.6", "--stall-s", "0.6"]);
  await promptSent();
  h.writeRollout("t97b", [userPrompt(prompt("acc-t97b")), toolCall()]);
  const { code } = await child.done;
  assert.equal(code, 2, child.errText);
});

test("找不到会话:定位时限到了退出 6;总超时比定位时限短、到期时还没找到会话也退出 6", T, async (t) => {
  const a = acceptance(t, "acc-t97z", ["--locate-s", "0.3"]);
  await a.promptSent();
  assert.equal((await a.child.done).code, 6, a.child.errText);
  const b = acceptance(t, "acc-t97y", ["--timeout-s", "0.5"]);
  await b.promptSent();
  const r = await b.child.done;
  assert.equal(r.code, 6, b.child.errText);
});

test("通知路线参数不合法、或 orca-terminal 没加 --notify-experimental:什么也不发,退出码 6", T, async (t) => {
  for (const extra of [["--notify-route", "orca-terminal"], ["--notify-route", "orca-terminal", "--notify-terminal", "term_demo-1", "--notify-cwd", "/tmp"]]) {
    const { h, child } = acceptance(t, "acc-t97r", extra);
    const { code } = await child.done;
    assert.equal(code, 6);
    assert.equal(h.sends().length, 0);
    assert.equal(ex(h.eventDir("acc-t97r")), false);
  }
});

test("顺序:登记不了(同一 ID 已用于别的任务)时什么也不发,连 /clear 也不发", T, async (t) => {
  const { h, child } = acceptance(t, "acc-t97o", ["--with-clear"], {}, (h) => {
    const pre = h.cli(["start", "--event", "acc-t97o", "--task", "别的任务(虚构)", "--route", "none", "--poll", "report", "--report", pj(h.dir, "x.md"), "--max-minutes", "1"]);
    assert.equal(pre.code, 0, pre.err);
  });
  const { code } = await child.done;
  assert.equal(code, 6, child.errText);
  assert.match(child.errText, /registration failed/);
  assert.equal(h.sends().length, 0, "没有任何 send(包括 /clear)");
});

test("/clear 被明确拒绝:登记之后才发 /clear;失败则取消事件、退出 6,任务没发", T, async (t) => {
  const { h, child } = acceptance(t, "acc-t97q", ["--with-clear"], { rejectSendIf: "/clear" });
  const { code } = await child.done;
  assert.equal(code, 6, child.errText);
  assert.equal(h.has("acc-t97q", "config.json"), true, "/clear 之前已经登记");
  assert.equal(h.has("acc-t97q", "cancel.json"), true);
  assert.equal(h.sends().some((a) => a.join(" ").includes("Run ID:")), false);
});

test("发送失败分类:只有能证明没送达的 orca 错误才算没发;其余一切都是不知道", () => {
  const err = (status, error, extra = {}) => ({ status, stdout: JSON.stringify({ ok: false, error }), ...extra });
  // 能证明没送达:真实 orca 对失效句柄的回应(调度者实测:退出 1 + terminal_handle_stale)
  assert.equal(sendFailure(err(1, { code: "terminal_handle_stale", data: { orchestrationRequestId: "req-1" } })).kind, "rejected");
  assert.equal(sendFailure(err(1, { code: "terminal_not_found" })).kind, "rejected");
  assert.equal(sendFailure(err(1, { code: "some_new_code", data: { requestSent: false } })).kind, "rejected");
  assert.equal(sendFailure(err(1, { code: "some_new_code", data: { effectsApplied: false } })).kind, "rejected");
  assert.equal(sendFailure({ code: "ENOENT" }).kind, "rejected");
  // 不知道:Orca 说「可能已被接受」的、未知错误码、terminal_gone、没有错误码、超时、信号、读不懂
  for (const code of ["runtime_timeout", "runtime_unavailable", "operation_unknown", "terminal_gone", "brand_new_code", undefined]) {
    assert.equal(sendFailure(err(1, { code, data: { orchestrationRequestId: "req-9" } })).kind, "unknown", String(code));
  }
  assert.equal(sendFailure(err(1, { code: "runtime_timeout", data: { orchestrationRequestId: "req-9" } })).retryRequest, "req-9");
  assert.equal(sendFailure({ code: "ETIMEDOUT", signal: "SIGTERM", status: null, stdout: "" }).kind, "unknown");
  assert.equal(sendFailure({ signal: "SIGKILL", status: null }).kind, "unknown");
  assert.equal(sendFailure({ status: 1, stdout: "garbage", stderr: "send failed" }).kind, "unknown");
  assert.equal(sendFailure({ status: 1, stdout: JSON.stringify({ ok: true, result: {} }) }).kind, "unknown");
  // 退出码 0:正常 → null;ok:false(哪怕是 terminal_handle_stale)或读不懂 → 不知道
  assert.equal(sendOutcome(JSON.stringify({ ok: true, result: { status: "accepted" } })), null);
  assert.equal(sendOutcome(JSON.stringify({ ok: false, error: { code: "terminal_handle_stale" } })).kind, "unknown");
  assert.equal(sendOutcome("not json").kind, "unknown");
});

test("任务被 orca 明确拒绝(退出 1 + terminal_handle_stale):退出 6,监听事件被取消,worker 停下", T, async (t) => {
  const { h, child } = acceptance(t, "acc-t97e", [], { rejectSendIf: "Run ID:", rejectCode: "terminal_handle_stale" });
  const { code } = await child.done;
  assert.equal(code, 6, child.errText);
  assert.equal(h.has("acc-t97e", "cancel.json"), true);
  await until(() => h.status("acc-t97e").state === "cancelled", 8000, "cancelled");
  assert.match(h.cli(["status"]).out, /^unacked cancelled acc-t97e/m);
});

test("任务发送超时(--wait-submit 等不到,但 Codex 其实收到了):不取消;退出 6 并给出取回命令;之后结果照样落盘并能取回", T, async (t) => {
  const { h, child } = acceptance(t, "acc-t97h", ["--send-timeout-s", "1"], { hangSendIf: "Run ID:", hangMs: 4000 });
  const { code } = await child.done;
  assert.equal(code, 6, child.errText);
  assert.match(child.errText, /事件 acc-t97h 仍在等待,取回命令:node .*listen-notify\.mjs wait --event acc-t97h/);
  assert.equal(h.has("acc-t97h", "cancel.json"), false, "没有取消");
  assert.equal(h.sends().some((a) => a.join(" ").includes("Run ID: acc-t97h |")), true, "提示词其实已经送到");
  h.writeRollout("t97h", [userPrompt(prompt("acc-t97h")), toolCall(), taskComplete("超时之后跑完了(虚构)\nALL PASS")]);
  await until(() => h.has("acc-t97h", "notification.txt"), 10000, "notification");
  const w = h.cli(["wait", "--event", "acc-t97h"]);
  assert.equal(w.code, 0, w.err);
  assert.match(w.out, /ALL PASS/);
  assert.equal(h.status("acc-t97h").state, "delivered");
});

test("监听器总时限先到、一直没找到会话:退出 6(与原版一致),不是 2", T, async (t) => {
  const { child, promptSent } = acceptance(t, "acc-t97d", ["--listen-max-min", "0.01", "--locate-s", "600"]);
  await promptSent();
  const { code } = await child.done;
  assert.equal(code, 6, child.errText);
  assert.match(child.outText + child.errText, /could not find a Codex session/);
});

test("stdout 被提前关掉:不以 0 退出,不写送达回执;完整报告在 result.md 与事件目录里,wait 仍能取回", T, async (t) => {
  const { h, spec, child, promptSent } = acceptance(t, "acc-t97p2");
  child.stdout.destroy();
  await promptSent();
  const body = "| 步骤 | 结果 |\n" + "证据(虚构)".repeat(20000) + "\nALL PASS";
  h.writeRollout("t97p2", [userPrompt(prompt("acc-t97p2")), taskComplete(body)]);
  const { code } = await child.done;
  assert.notEqual(code, 0, child.errText);
  assert.match(child.errText, /NOT marked delivered/);
  assert.equal(rf(spec.replace(/\.md$/, ".result.md"), "utf8"), body + "\n");
  assert.equal(h.json("acc-t97p2", "poll-result.json").message, body);
  assert.equal(h.has("acc-t97p2", "receipt.json"), false);
  assert.notEqual(h.status("acc-t97p2").state, "delivered");
  const w = h.cli(["wait", "--event", "acc-t97p2"]);
  assert.equal(w.code, 0, w.err);
  assert.match(w.out, /ALL PASS/);
});

for (const [name, patch] of [
  ["退出码 0 + ok:false", { rejectExit: 0, rejectCode: "terminal_handle_stale" }],
  ["未知错误码", { rejectCode: "brand_new_code" }],
  ["不确定的传输错误(runtime_timeout,带 retry-request ID)", { rejectCode: "runtime_timeout", rejectData: { orchestrationRequestId: "req-demo-7" } }],
]) {
  test(`任务发送出错但不能证明没送达(${name}):不取消、worker 继续等、退出 6 并给取回命令;记下 orca 的回应;结果之后照样能取回`, T, async (t) => {
    const id = `acc-u${Math.random().toString(36).slice(2, 7)}`;
    const { h, child } = acceptance(t, id, [], { rejectSendIf: "Run ID:", ...patch });
    const { code } = await child.done;
    assert.equal(code, 6, child.errText);
    assert.match(child.errText, new RegExp(`事件 ${id} 仍在等待,取回命令:node .*listen-notify\\.mjs wait --event ${id}`));
    assert.equal(h.has(id, "cancel.json"), false, "没有取消");
    const rec = h.json(id, "task-send.json");
    assert.equal(rec.sent, false);
    assert.equal(rec.kind, "unknown");
    if (patch.rejectData) { assert.equal(rec.retryRequest, "req-demo-7"); assert.match(child.errText, /req-demo-7/); }
    h.writeRollout(id, [userPrompt(prompt(id)), taskComplete("其实送到了(虚构)\nALL PASS")]);
    await until(() => h.has(id, "notification.txt"), 10000, "notification");
    const w = h.cli(["wait", "--event", id]);
    assert.equal(w.code, 0, w.err);
    assert.match(w.out, /ALL PASS/);
  });
}

test("取回命令里的路径带空格时有 shell 引用:原样复制到 sh 里能跑", T, async (t) => {
  const spOf = (h) => pj(h.dir, "state root 有空格");
  const { h, child } = acceptance(t, "acc-t97sr", ["--send-timeout-s", "1"], { hangSendIf: "Run ID:", hangMs: 3000 }, null, spOf);
  t.after(() => { for (const f of ["worker.lock", "spawned.json"]) { try { process.kill(JSON.parse(rf(pj(spOf(h), "acc-t97sr", f), "utf8")).pid, "SIGKILL"); } catch {} } });
  const r = await child.done;
  assert.equal(r.code, 6, child.errText);
  const cmd = child.errText.match(/取回命令:(.*)$/m)[1];
  assert.match(cmd, /--state-root '[^']*state root 有空格'/);
  h.writeRollout("t97sr", [userPrompt(prompt("acc-t97sr")), taskComplete("空格路径(虚构)\nALL PASS")]);
  await until(() => ex(pj(spOf(h), "acc-t97sr", "notification.txt")), 10000, "notification");
  const run = spawnSync("sh", ["-c", cmd], { env: h.env, encoding: "utf8", timeout: 20000 });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /ALL PASS/);
});

test("候选会话的时间下限是真正登记的时刻(不是检查窗格之前)", T, async (t) => {
  const started = Date.now();
  const { h, child, promptSent } = acceptance(t, "acc-t97w", [], { waitDelayMs: 1500 });
  await promptSent();
  const since = h.json("acc-t97w", "config.json").poll.since_ms;
  assert.ok(since >= started + 1400, `since_ms ${since - started}ms after start`);
  // 等窗格空闲那段时间里(登记之前)的同 ID 提示词不算;登记之后的才算
  h.writeRollout("t97w-early", [userPrompt(prompt("acc-t97w"), { at: since - 500 }), taskComplete("登记前的(虚构)\nHAS FAILURES")]);
  h.writeRollout("t97w", [userPrompt(prompt("acc-t97w"), { at: since + 10 }), taskComplete("登记后的(虚构)\nALL PASS")]);
  const { code } = await child.done;
  assert.equal(code, 0, child.errText);
  assert.match(child.outText, /登记后的/);
});

test("回合归属无法确认(完成事件不带 turn_id):不给结论,退出 3;报告照样输出;status 列为 attention", T, async (t) => {
  const { h, child, promptSent } = acceptance(t, "acc-t97u");
  await promptSent();
  h.writeRollout("t97u", [taskStarted("turn-demo"), userPrompt(prompt("acc-t97u")), taskComplete("自称通过(虚构)\nALL PASS", { turn: null })]);
  const { code } = await child.done;
  assert.equal(code, 3, child.errText);
  assert.match(child.outText, /^UNATTRIBUTED: 回合归属无法确认/);
  assert.match(child.outText, /自称通过/);
  assert.equal(h.json("acc-t97u", "poll-result.json").verdict, null);
  assert.match(h.text("acc-t97u", "notification.txt"), /回合归属无法确认/);
  const s = h.cli(["status"]);
  assert.equal(s.code, 3);
  assert.match(s.out, /^attention .*acc-t97u.*turn-unattributed/m);
});
