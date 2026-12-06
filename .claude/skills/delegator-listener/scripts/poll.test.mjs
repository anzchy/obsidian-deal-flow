// 完成信号与输入框判断的单元测试(纯函数 + 临时文件)。数据全部虚构。
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { parseRollout, containsRunId, findSession } from './rollout.mjs';
import { classifyInput } from './orca.mjs';
import { reportState, makePoller } from './poll.mjs';
import { makeEnv, RULE, claudeScreen, userPrompt, taskComplete } from './fixtures/harness.mjs';

test('Run ID 按整词匹配:acc-1 不匹配 acc-10 的会话', () => {
  assert.equal(containsRunId('Run ID: acc-1. Read the file', 'acc-1'), true);
  assert.equal(containsRunId('Run ID: acc-10. Read the file', 'acc-1'), false);
  assert.equal(containsRunId('Run ID: acc-1x.', 'acc-1'), false);
  const t = [JSON.stringify(userPrompt('Run ID: acc-10.')), JSON.stringify(taskComplete('别人的报告\nALL PASS'))].join('\n');
  assert.equal(parseRollout(t, 'acc-1').state, 'waiting-prompt');
});

test('findSession 只认登记之后改过、含本 Run ID 的会话文件', (t) => {
  const h = makeEnv(t);
  const old = h.writeRollout('old', [userPrompt('Run ID: acc-7.'), taskComplete('旧的\nALL PASS')]);
  const past = (Date.now() - 3600_000) / 1000;
  utimesSync(old, past, past);
  assert.equal(findSession(h.sessions, 'acc-7', Date.now()), null);
  const other = h.writeRollout('other', [userPrompt('Run ID: acc-70.')]);
  assert.equal(findSession(h.sessions, 'acc-7', Date.now() - 1000), null, `不应匹配 ${other}`);
  const mine = h.writeRollout('mine', [userPrompt('Run ID: acc-7.')]);
  assert.equal(findSession(h.sessions, 'acc-7', Date.now() - 1000), mine);
});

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
  assert.equal(classifyInput(lines([top, '❯ ', RULE, '  状态行'].join('\n'))), 'empty', '上边框可以带标签');
  const dialog = ['⏺ 问题(虚构)', RULE, ' 选一个颜色', '❯ 1. 红', '  2. 蓝', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
  assert.equal(classifyInput(lines(dialog)), 'dialog');
  assert.equal(classifyInput(lines(claudeScreen('❯ ')), '草稿'), 'typing', 'Orca 草稿非空也算在输入');
  assert.equal(classifyInput(lines(claudeScreen('❯ ')), '  '), 'empty');
});

test('报告:恰有一行 Report-Task 且整行 ID 相等、新鲜、内容稳定才算', (t) => {
  const h = makeEnv(t);
  const p = join(h.dir, 'report.md');
  const since = Date.now() - 1000;
  assert.equal(reportState(p, 'issue7-r1', since).state, 'missing');
  writeFileSync(p, '结论\nReport-Task: issue7-r10\n');
  assert.equal(reportState(p, 'issue7-r1', since).state, 'no-marker', '前缀相同的别的回合不算');
  writeFileSync(p, 'Report-Task: issue7-r1\n结论\nReport-Task: issue7-r1\n');
  assert.equal(reportState(p, 'issue7-r1', since).state, 'duplicate');
  writeFileSync(p, '结论(虚构)\nReport-Task: issue7-r1\n');
  assert.equal(reportState(p, 'issue7-r1', since).state, 'ok');
  const past = (since - 60_000) / 1000;
  utimesSync(p, past, past);
  assert.equal(reportState(p, 'issue7-r1', since).state, 'stale', '登记之前就写好的报告是过期的');
});

test('report 轮询器:第一次看到合格报告不完成,内容不变的下一次才完成', (t) => {
  const h = makeEnv(t);
  const p = join(h.dir, 'report.md');
  const poller = makePoller({ kind: 'report', report: p, task: 'issue7-r1' }, { createdMs: Date.now() - 1000 });
  assert.equal(poller.step().done, false);
  writeFileSync(p, '结论(虚构)\nReport-Task: issue7-r1\n');
  assert.equal(poller.step().done, false);
  const r = poller.step();
  assert.equal(r.done, true);
  assert.equal(r.result.outcome, 'complete');
  assert.match(r.result.message, /Report-Task: issue7-r1/);
});
