// 完成信号、Run ID、输入框判断的单元测试(纯函数 + 临时文件 + 注入的假依赖)。数据全部虚构。
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, appendFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { parseRollout, runIdField, findSession, SessionLocator, RolloutTracker } from './rollout.mjs';
import { classifyInput, checkIdentity, identityProblem } from './orca.mjs';
import { reportState, reportBaseline, makePoller, idlePoller } from './poll.mjs';
import { renderNotification, NOTIFICATION_MAX_CHARS } from './listen-notify.mjs';
import { makeEnv, RULE, claudeScreen, userPrompt, taskComplete, taskStarted, toolCall } from './fixtures/harness.mjs';

const J = (o) => JSON.stringify(o);
const assistant = (t) => ({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: t }] } });

// ---------- Run ID ----------
test('Run ID 只认完整字段:后面是空白、|、行尾,或「. 再接空白/行尾」(旧提示词);acc-1..z、acc-1.z 不算 acc-1', () => {
  const f = runIdField('acc-1');
  assert.equal(f.test('Run ID: acc-1 | Read the file'), true);
  assert.equal(f.test('Run ID: acc-1|Read'), true);
  assert.equal(f.test('Run ID: acc-1'), true);
  assert.equal(f.test('Run ID: acc-1. Read /tmp/x.md in full'), true, '旧提示词格式');
  assert.equal(f.test('Run ID: acc-1.'), true);
  assert.equal(f.test('Run ID: acc-10 | x'), false);
  assert.equal(f.test('Run ID: acc-1..z'), false);
  assert.equal(f.test('Run ID: acc-1.z'), false);
  assert.equal(f.test('Run ID: acc-1-b | x'), false);
  assert.equal(f.test('只提到 acc-1 但没有字段'), false);
  assert.equal(f.test('xRun ID: acc-1 y'), false);
});

test('旧提示词原样(Run ID: acc-xxx. Read …):能定位并取到结论', () => {
  const old = 'Run ID: acc-mq2x9k-ab12. Read the file /tmp/demo/T99-spec.md in full and execute it exactly as written. End with ALL PASS or HAS FAILURES.';
  const t = [J(userPrompt(old)), J(toolCall()), J(taskComplete('旧格式的报告(虚构)\nALL PASS'))].join('\n');
  assert.equal(parseRollout(t, 'acc-mq2x9k-ab12').message, '旧格式的报告(虚构)\nALL PASS');
  assert.equal(parseRollout(t, 'acc-mq2x9k-ab1').state, 'waiting-prompt', '前缀不算');
});

test('结论归属:只认我们那条用户消息所在回合(turn_id)的 task_complete;别的回合的 ALL PASS 不算', () => {
  const ours = [J(taskStarted('turn-ours')), J(userPrompt('Run ID: acc-1 | go', { turn: 'turn-ours' }))];
  const other = J(taskComplete('别的回合\nALL PASS', { turn: 'turn-other' }));
  assert.equal(parseRollout([...ours, other].join('\n'), 'acc-1').state, 'running');
  const done = [...ours, other, J(taskComplete('本回合\nHAS FAILURES', { turn: 'turn-ours' }))];
  assert.equal(parseRollout(done.join('\n'), 'acc-1').message, '本回合\nHAS FAILURES');
  // 用户消息没带 turn_id:取它之前开始的回合
  const noMeta = [J(taskStarted('t1')), J(userPrompt('Run ID: acc-1 | go', { turn: null })), J(taskComplete('别的\nALL PASS', { turn: 't9' }))];
  assert.equal(parseRollout(noMeta.join('\n'), 'acc-1').state, 'running');
  assert.equal(parseRollout([...noMeta, J(taskComplete('t1 的\nALL PASS', { turn: 't1' }))].join('\n'), 'acc-1').message, 't1 的\nALL PASS');
  // 之前的回合已结束、提示词之后才开始新回合:认那个新回合
  const later = [J(taskStarted('t0')), J(taskComplete('t0\nALL PASS', { turn: 't0' })), J(userPrompt('Run ID: acc-1 | go', { turn: null })), J(taskStarted('t2')),
    J(taskComplete('t7\nALL PASS', { turn: 't7' }))];
  assert.equal(parseRollout(later.join('\n'), 'acc-1').state, 'running');
  assert.equal(parseRollout([...later, J(taskComplete('t2 的\nHAS FAILURES', { turn: 't2' }))].join('\n'), 'acc-1').message, 't2 的\nHAS FAILURES');
});

test('只有用户消息里的 Run ID 才是起点;助手消息里提到不算', () => {
  const t = [J(assistant('Run ID: acc-1 我记住了')), J(taskComplete('不是我们的\nALL PASS'))].join('\n');
  assert.equal(parseRollout(t, 'acc-1').state, 'waiting-prompt');
  const arr = { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Run ID: acc-1 | go' }] } };
  assert.equal(parseRollout([J(arr), J(taskComplete('R\nALL PASS'))].join('\n'), 'acc-1').message, 'R\nALL PASS');
});

test('同一个 Run ID 重发:以最后一轮为准', () => {
  const first = [J(userPrompt('Run ID: acc-1 | go')), J(taskComplete('旧一轮\nHAS FAILURES'))];
  assert.equal(parseRollout(first.join('\n'), 'acc-1').message, '旧一轮\nHAS FAILURES');
  const again = [...first, J(userPrompt('Run ID: acc-1 | go')), J(toolCall())];
  assert.equal(parseRollout(again.join('\n'), 'acc-1').state, 'running');
  const done = [...again, J(taskComplete('新一轮\nALL PASS'))];
  assert.equal(parseRollout(done.join('\n'), 'acc-1').message, '新一轮\nALL PASS');
});

test('回合归属无法确认时不给结论:完成事件不带 turn_id,或本回合 ID 无从得知 → unattributed(报告原样带上)', () => {
  // 已知本回合,但完成事件不带 turn_id
  const a = [J(taskStarted('t1')), J(userPrompt('Run ID: acc-1 | go', { turn: 't1' })), J(taskComplete('不知道是谁的\nALL PASS', { turn: null }))];
  assert.deepEqual(parseRollout(a.join('\n'), 'acc-1'), { state: 'unattributed', message: '不知道是谁的\nALL PASS', ended: 'task_complete', tools: 0 });
  // 本回合 ID 无从得知(提示词没带、之前之后都没有 task_started),完成事件带着某个 turn_id
  const b = [J(userPrompt('Run ID: acc-1 | go', { turn: null })), J(taskComplete('别的回合?\nALL PASS', { turn: 't9' }))];
  assert.equal(parseRollout(b.join('\n'), 'acc-1').state, 'unattributed');
  // 完全没有 turn_id 的旧格式
  const c = [J(userPrompt('Run ID: acc-1 | go', { turn: null })), J(taskComplete('旧格式\nALL PASS', { turn: null }))];
  assert.equal(parseRollout(c.join('\n'), 'acc-1').state, 'unattributed');
  // 中断事件同理
  const d = [J(taskStarted('t1')), J(userPrompt('Run ID: acc-1 | go', { turn: 't1' })), J({ type: 'event_msg', payload: { type: 'turn_aborted' } })];
  assert.equal(parseRollout(d.join('\n'), 'acc-1').state, 'unattributed');
  // 只读模式(不给 Run ID)照旧取第一个结束事件
  assert.equal(parseRollout(J(taskComplete('只读\nALL PASS', { turn: null })), null).state, 'complete');
});

test('rollout 轮询器:回合归属无法确认 → outcome unattributed,verdict 为空,自称的结论另记', (t) => {
  const h = makeEnv(t);
  const since = Date.now() - 1000;
  h.writeRollout('ua', [taskStarted('t1'), userPrompt('Run ID: acc-ua | go', { turn: 't1' }), taskComplete('报告\nALL PASS', { turn: null })]);
  const p = makePoller({ kind: 'codex-rollout', run_id: 'acc-ua', sessions_dir: h.sessions, since_ms: since, locate_seconds: 60, stall_seconds: 60 }, { createdMs: since });
  const r = p.step();
  assert.equal(r.done, true);
  assert.equal(r.result.outcome, 'unattributed');
  assert.equal(r.result.verdict, null);
  assert.equal(r.result.claimed_verdict, 'ALL PASS');
  assert.equal(r.result.message, '报告\nALL PASS');
});

test('增量解析:任意切开喂入,结果与整段解析相同', () => {
  const text = [J(userPrompt('Run ID: acc-9 | go')), J(toolCall()), J(taskComplete('报告\nALL PASS'))].join('\n') + '\n';
  const tr = new RolloutTracker('acc-9');
  for (let i = 0; i < text.length; i += 7) tr.feed(text.slice(i, i + 7));
  assert.deepEqual(tr.state(), parseRollout(text, 'acc-9'));
});

test('会话定位:不只读前 400KB;候选必须有登记后的 Run ID 用户消息;多个候选按那条消息的时间取最新,不看 mtime', (t) => {
  const h = makeEnv(t);
  const since = Date.now() - 2000;
  const filler = Array.from({ length: 3000 }, (_, i) => J(assistant(`填充 ${i} ${'x'.repeat(200)}`)));
  const big = h.writeRollout('big', [...filler.map((l) => JSON.parse(l)), userPrompt('Run ID: acc-7 | go', { at: since + 100 })]);
  // 旧文件:Run ID 消息早于登记,但文件刚被改过(mtime 新)——不是候选
  const old = h.writeRollout('old', [userPrompt('Run ID: acc-7 | go', { at: since - 3600_000 }), taskComplete('旧的\nALL PASS')]);
  assert.equal(findSession(h.sessions, 'acc-7', since), big);
  // 提示词更晚、但文件 mtime 更早的候选胜出
  const newer = h.writeRollout('newer', [userPrompt('Run ID: acc-7 | go', { at: since + 900 })]);
  const earlier = (since - 1000) / 1000;
  utimesSync(newer, earlier, earlier);
  appendFileSync(big, J(toolCall()) + '\n');
  const loc = new SessionLocator(h.sessions, 'acc-7', since);
  const s = loc.scan();
  assert.equal(s.path, newer);
  assert.equal(s.candidates, 2, '旧文件不算候选');
  assert.equal(s.prompt_at, new Date(since + 900).toISOString());
  utimesSync(old, Date.now() / 1000, Date.now() / 1000);
  assert.equal(new SessionLocator(h.sessions, 'acc-7', since).scan().candidates, 2);
  // 没有 timestamp 的提示词不算
  const noTs = h.writeRollout('nots', [{ type: 'response_item', payload: { type: 'message', role: 'user', content: 'Run ID: acc-8 | go' } }]);
  assert.equal(findSession(h.sessions, 'acc-8', since), null, noTs);
  const tr = new RolloutTracker('acc-8', { sinceMs: since });
  tr.feed(J({ type: 'response_item', payload: { type: 'message', role: 'user', content: 'Run ID: acc-8 | go' } }) + '\n');
  assert.equal(tr.state().state, 'waiting-prompt', '给了登记时刻时,没有 timestamp 的提示词不算');
  tr.feed(J(userPrompt('Run ID: acc-8 | go', { at: since - 1 })) + '\n');
  assert.equal(tr.state().state, 'waiting-prompt', '早于登记的不算');
  tr.feed(J(userPrompt('Run ID: acc-8 | go', { at: since })) + '\n');
  assert.equal(tr.state().state, 'running');
});

test('会话定位是增量的:同一文件追加后能看到完成;--no-clear 时旧会话里早先的别的回合不算', (t) => {
  const h = makeEnv(t);
  const f = h.writeRollout('shared', [userPrompt('Run ID: acc-old | go'), taskComplete('上一次的\nALL PASS')]);
  const loc = new SessionLocator(h.sessions, 'acc-new', Date.now() - 1000);
  assert.equal(loc.scan(), null);
  appendFileSync(f, J(userPrompt('Run ID: acc-new | go')) + '\n');
  assert.equal(loc.scan().state.state, 'running');
  appendFileSync(f, J(taskComplete('这一次的\nHAS FAILURES')) + '\n');
  assert.equal(loc.scan().state.message, '这一次的\nHAS FAILURES');
});

// ---------- 输入框 ----------
test('输入框:空、正在输入、续行、对话框、读不懂、Orca 草稿', () => {
  const lines = (s) => s.split('\n');
  assert.equal(classifyInput(lines(claudeScreen('❯ '))), 'empty');
  assert.equal(classifyInput(lines(claudeScreen('❯'))), 'empty');
  assert.equal(classifyInput(lines(claudeScreen('❯ 帮我看一下'))), 'typing');
  assert.equal(classifyInput(lines(claudeScreen(['❯ ', '  第二行还没发']))), 'typing');
  assert.equal(classifyInput(lines(claudeScreen('❯ [Pasted text #1 +20 lines]'))), 'typing');
  assert.equal(classifyInput(lines(claudeScreen('! ls'))), 'unknown', 'shell 模式的提示符读不懂');
  assert.equal(classifyInput(lines('只有普通输出\n没有输入框')), 'unknown');
  assert.equal(classifyInput([]), 'unknown');
  const top = `${'─'.repeat(40)} implementor ─`;
  assert.equal(classifyInput(lines([top, '❯ ', RULE, '  ? for shortcuts'].join('\n'))), 'empty', '上边框可以带标签');
  const dialog = ['⏺ 问题(虚构)', RULE, ' 选一个颜色', '❯ 1. 红', '  2. 蓝', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
  assert.equal(classifyInput(lines(dialog)), 'dialog');
  assert.equal(classifyInput(lines(claudeScreen('❯ ')), '草稿'), 'typing', 'Orca 草稿非空也算在输入');
  assert.equal(classifyInput(lines(claudeScreen('❯ ')), '  '), 'empty');
});

test('输入框:没有正向证据就是 unknown——旧的空框下面压着换了措辞的授权对话框', () => {
  const lines = (s) => s.split('\n');
  const oldBoxThenDialog = [RULE, '❯ ', RULE, '  [Opus] │ demo', '', ' Allow Codex to run `rm -rf build`?', '❯ 1. Yes', '  2. No', 'Press Enter to approve · Esc to deny'].join('\n');
  assert.equal(classifyInput(lines(oldBoxThenDialog)), 'unknown');
  const promptBelow = [RULE, '❯ ', RULE, '  [Opus] │ demo', 'Do you want to proceed? [y/N]'].join('\n');
  assert.equal(classifyInput(lines(promptBelow)), 'unknown', '下边框之后有不缩进的提问');
  const twoBlankLines = [RULE, '❯ ', '   ', RULE, '  ? for shortcuts'].join('\n');
  assert.equal(classifyInput(lines(twoBlankLines)), 'unknown', '空框应恰好一行');
  const tooLong = [RULE, '❯ ', RULE, ...Array.from({ length: 8 }, () => '  ⏵⏵ auto mode on')].join('\n');
  assert.equal(classifyInput(lines(tooLong)), 'unknown', '下边框之后行数过多');
  const real = ['✳ Hyperspacing… (2m 44s · ↓ 3.2k tokens)', `${'─'.repeat(120)} implementor ─`, '❯', '─'.repeat(130),
    '  [Opus 5.5] │ listener git:(feat/delegator-listener)', '  Context █░░░░░░░░░ 7%', '  ⏵⏵ auto mode on · 1 shell · esc to interrupt · ← 11 agents · ↓ to manage'];
  assert.equal(classifyInput(real), 'empty', '本机 Claude Code 窗格的真实取样');
});

test('输入框白名单:下边框之后只允许认得的 Claude 状态行;旧空框 + 缩进的授权页脚(换措辞)一律 unknown', () => {
  const box = (footer) => [RULE, '❯ ', RULE, ...footer];
  for (const footer of [
    ['  Permission required', '  Allow once', '  Dismiss'],
    ['  需要授权:允许 Codex 运行命令', '  允许一次', '  关闭'],
    ['  [Opus] │ demo', '  Approve this action', '  Deny'],
    ['  ⏵⏵ auto mode on', '  Waiting for approval'],
    ['  Context █░░░ 7%', '  Context window almost full: compact now'],
    // 捏造的、借用状态行外形的授权页脚(第 3 轮复核)
    ['  [Allow once] │ Deny'],
    ['  [Opus] │ Permission required: allow?'],
    ['  ⏵⏵ allow this command?'],
    ['  ⏵⏵ auto mode on · Approve?'],
    ['    ⏵⏵ auto mode on'],
    ['  Context ███ 30%'],
  ]) assert.equal(classifyInput(box(footer)), 'unknown', footer.join(' / '));
  for (const footer of [
    [],
    ['  [Opus] │ demo-wt', '  ⏵⏵ auto mode on'],
    ['  [Sonnet 5.5] │ m1-taxonomy git:(m1-taxonomy)', '  Context ███████░░░ 66%', '  ⏵⏵ auto mode on (shift+tab to cycle) · ← 11 agents · PR #2'],
    ['  ? for shortcuts'],
  ]) assert.equal(classifyInput(box(footer)), 'empty', footer.join(' / '));
});

// ---------- 身份 ----------
test('身份检查 fail-closed:字段不全、connected/writable 不为 true、leafId 变了都不通过', () => {
  const t = { handle: 'term_a', tabId: 't', leafId: 'l', incarnationId: 'i', worktreePath: '/w', connected: true, writable: true };
  const snap = { handle: 'term_a', tabId: 't', leafId: 'l', incarnationId: 'i', worktreePath: '/w' };
  const dest = { terminal: 'term_a', cwd: '/w' };
  assert.equal(checkIdentity([t], dest, snap).ok, true);
  assert.equal(checkIdentity([{ ...t, connected: false }], dest, snap).ok, false);
  assert.equal(checkIdentity([{ ...t, connected: undefined }], dest, snap).ok, false);
  assert.equal(checkIdentity([{ ...t, writable: false }], dest, snap).ok, false);
  assert.equal(checkIdentity([{ ...t, leafId: 'l2' }], dest, snap).ok, false);
  const { incarnationId, ...noInc } = t;
  assert.match(identityProblem(noInc), /incarnationId/);
  assert.equal(checkIdentity([noInc], dest, snap).ok, false);
  const { leafId, ...snapNoLeaf } = snap;
  assert.equal(checkIdentity([t], dest, snapNoLeaf).ok, false, '登记时的快照不全也不发');
});

// ---------- 报告 ----------
test('报告:整份报告恰有一行 Report-Task 且整行 ID 相等、内容相对登记时有变化才算', (t) => {
  const h = makeEnv(t);
  const p = join(h.dir, 'report.md');
  const since = Date.now() - 1000;
  assert.equal(reportState(p, 'issue7-r1', since).state, 'missing');
  writeFileSync(p, '结论\nReport-Task: issue7-r10\n');
  assert.equal(reportState(p, 'issue7-r1', since).state, 'no-marker', '前缀相同的别的回合不算');
  writeFileSync(p, 'Report-Task: issue7-r1\n结论\nReport-Task: issue7-r1\n');
  assert.equal(reportState(p, 'issue7-r1', since).state, 'duplicate');
  writeFileSync(p, 'Report-Task: issue7-r1\n结论\nReport-Task: issue7-r2\n');
  assert.equal(reportState(p, 'issue7-r1', since).state, 'duplicate', '一行本任务 + 一行别的任务也不行');
  writeFileSync(p, '结论(虚构)\nReport-Task: issue7-r1\n');
  assert.equal(reportState(p, 'issue7-r1', since).state, 'ok');
  const past = (since - 60_000) / 1000;
  utimesSync(p, past, past);
  assert.equal(reportState(p, 'issue7-r1', since).state, 'stale', '登记之前就写好的报告是过期的');
});

test('报告:旧报告被 touch 不算新;1 秒精度的 mtime 落在登记的同一秒里不误判', (t) => {
  const h = makeEnv(t);
  const p = join(h.dir, 'report.md');
  writeFileSync(p, '旧结论\nReport-Task: issue7-r1\n');
  const base = reportBaseline(p);
  const since = Date.now();
  const now = Date.now() / 1000 + 1;
  utimesSync(p, now, now);
  assert.equal(reportState(p, 'issue7-r1', since, base).state, 'stale');
  writeFileSync(p, '新结论\nReport-Task: issue7-r1\n');
  const sameSecond = Math.floor(since / 1000);
  utimesSync(p, sameSecond, sameSecond);
  assert.equal(reportState(p, 'issue7-r1', since, base).state, 'ok');
});

test('report 轮询器:第一次看到合格报告不完成,内容不变的下一次才完成;返回完整报告', (t) => {
  const h = makeEnv(t);
  const p = join(h.dir, 'report.md');
  const poller = makePoller({ kind: 'report', report: p, task: 'issue7-r1' }, { createdMs: Date.now() - 1000 });
  assert.equal(poller.step().done, false);
  const long = 'x'.repeat(50000) + '\nReport-Task: issue7-r1\n';
  writeFileSync(p, long);
  assert.equal(poller.step().done, false);
  const r = poller.step();
  assert.equal(r.done, true);
  assert.equal(r.result.message, long, '不截断');
});

test('通知:长报告只在通知里截断展示', () => {
  const msg = 'y'.repeat(50000) + '\nALL PASS';
  const n = renderNotification('/tmp/ev', { event: 'ev', task: 't', route: 'none' }, { outcome: 'complete', verdict: 'ALL PASS', message: msg, finished_at: 'x' });
  assert.ok(n.length < msg.length);
  assert.match(n, new RegExp(`前 ${NOTIFICATION_MAX_CHARS} 字符`));
  assert.match(n, /Verdict: ALL PASS/);
});

// ---------- orca-idle ----------
function fakeIdle(script) {
  // script:每一步 { lines: [...], idle: bool, cursor? }
  let i = 0, cur = 10;
  const calls = { idle: 0 };
  return {
    calls,
    deps: {
      readStream: () => { const s = script[Math.min(i, script.length - 1)]; i++; cur = s.cursor ?? cur + s.lines.length; return { lines: s.lines, nextCursor: 'raw' in s ? s.raw : String(cur), truncated: !!s.truncated }; },
      waitIdle: () => { calls.idle++; return script[Math.min(i - 1, script.length - 1)].idle; },
    },
  };
}
const M = 'Report-Task: impl-r1';
const runSteps = (p, n) => { let r; for (let k = 0; k < n; k++) { r = p.step(); if (r.done) return { r, k }; } return { r, k: n }; };

test('orca-idle:标记出现后要连续两次空闲才完成,一次不够', () => {
  const f = fakeIdle([{ lines: ['做完了', M], idle: true }, { lines: [], idle: true }, { lines: [], idle: true }, { lines: [], idle: true }]);
  const p = idlePoller({ watch: 'term_x', marker: M }, { baseline: { cursor: '10' }, deps: f.deps });
  assert.equal(p.step().done, false, '刚看到标记那一步不算');
  assert.equal(p.step().done, false, '一次空闲不够');
  const r = p.step();
  assert.equal(r.done, true);
  assert.equal(r.result.auxiliary, true);
});

test('orca-idle:空闲/不空闲翻转会重新计数;空闲之间有新输出也重新计数', () => {
  const f = fakeIdle([{ lines: [M], idle: true }, { lines: [], idle: true }, { lines: [], idle: false }, { lines: [], idle: true },
    { lines: ['又输出了一行'], idle: true }, { lines: [], idle: true }, { lines: [], idle: true }]);
  const p = idlePoller({ watch: 'term_x', marker: M }, { baseline: { cursor: '10' }, deps: f.deps });
  const { r, k } = runSteps(p, 10);
  assert.equal(r.done, true);
  assert.equal(k, 6, '只有最后两次连续空闲才完成');
});

test('orca-idle:等授权(空闲但没有标记)永不完成;工具输出里回显的标记不算', () => {
  const f = fakeIdle([{ lines: ['Allow command? [y/N]'], idle: true }, { lines: [], idle: true }]);
  const p = idlePoller({ watch: 'term_x', marker: M }, { baseline: { cursor: '10' }, deps: f.deps });
  assert.equal(runSteps(p, 8).r.done, false);
  const g = fakeIdle([{ lines: [`  ⎿  ${M}`, `> ${M}`, `     ${M}`, `\t${M}`], idle: true }, { lines: [], idle: true }]);
  const q = idlePoller({ watch: 'term_x', marker: M }, { baseline: { cursor: '10' }, deps: g.deps });
  assert.equal(runSteps(q, 8).r.done, false, '工具输出的续行(缩进 5 格)也不算');
  for (const line of [`⏺ ${M}`, `  ${M}`, M]) {
    const ok = fakeIdle([{ lines: [line], idle: true }, { lines: [], idle: true }]);
    assert.equal(runSteps(idlePoller({ watch: 'term_x', marker: M }, { baseline: { cursor: '10' }, deps: ok.deps }), 5).r.done, true, line);
  }
});

test('orca-idle:游标倒退(终端重启)报 interim,之前的标记作废', () => {
  const f = fakeIdle([{ lines: [M], idle: true }, { lines: [], idle: true, cursor: 2 }, { lines: [], idle: true }, { lines: [], idle: true }]);
  const p = idlePoller({ watch: 'term_x', marker: M }, { baseline: { cursor: '10' }, deps: f.deps });
  p.step();
  assert.equal(p.step().interim, 'cursor-reset');
  assert.equal(runSteps(p, 5).r.done, false);
});

test('orca-idle:游标空白/负数/非整数报 cursor-invalid 且不完成;输出被截断(truncated)报 output-truncated 并重新计空闲', () => {
  for (const raw of ['', '  ', '-1', '3.5', 'abc', null]) {
    const f = fakeIdle([{ lines: [M], idle: true, raw }, { lines: [], idle: true, raw }]);
    const p = idlePoller({ watch: 'term_x', marker: M }, { baseline: { cursor: '10' }, deps: f.deps });
    assert.equal(p.step().interim, raw === null ? 'cursor-missing' : 'cursor-invalid', JSON.stringify(raw));
    assert.equal(runSteps(p, 6).r.done, false, JSON.stringify(raw));
  }
  // 没有游标那次读到的标记不算(不消费),之后游标恢复、标记不再出现 → 不完成
  const m = fakeIdle([{ lines: [M], idle: true, raw: null }, { lines: [], idle: true }, { lines: [], idle: true }, { lines: [], idle: true }]);
  assert.equal(runSteps(idlePoller({ watch: 'term_x', marker: M }, { baseline: { cursor: '10' }, deps: m.deps }), 6).r.done, false, '缺游标时读到的行不消费');
  const g = fakeIdle([{ lines: [M], idle: true }, { lines: [], idle: true }, { lines: [], idle: true, truncated: true }, { lines: [], idle: true }, { lines: [], idle: true }]);
  const q = idlePoller({ watch: 'term_x', marker: M }, { baseline: { cursor: '10' }, deps: g.deps });
  assert.equal(q.step().done, false);
  assert.equal(q.step().done, false, '一次空闲');
  assert.equal(q.step().interim, 'output-truncated');
  assert.equal(q.step().done, false, '截断之后空闲重新计数');
  assert.equal(q.step().done, true);
});
