// 监听器端到端测试:真的起脱离的 worker 进程,用假的 orca 和假的 Codex 会话文件,只看磁盘上的事件目录。
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, utimesSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeEnv, until, sleep, killGroup, claudeScreen, userPrompt, taskComplete, toolCall } from './fixtures/harness.mjs';

const FAST = ['--interval', '0.05'];
const reportArgs = (h, ev, report, extra = []) => ['start', '--event', ev, '--task', ev, '--poll', 'report', '--report', report, ...FAST, ...extra];
const orcaRoute = (h) => ['--route', 'orca-terminal', '--terminal', h.terminal.handle, '--cwd', h.cwd];
const TYPING_FAST = ['--typing-retry-seconds', '0.05', '--typing-slow-retry-seconds', '0.05'];

test('新事件必须显式选路线;未知路线、缺目的地都拒绝,且不留下事件目录', { timeout: 20000 }, (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'r.md');
  for (const extra of [[], ['--route', 'carrier-pigeon'], ['--route', 'orca-terminal']]) {
    const r = h.cli(reportArgs(h, 'ev-noroute', rep, extra));
    assert.equal(r.code, 2, r.err);
    assert.equal(existsSync(h.eventDir('ev-noroute')), false);
  }
  assert.equal(h.cli(reportArgs(h, 'bad;id', rep, ['--route', 'none'])).code, 2, '事件 ID 不许有 shell 元字符');
});

test('幂等:同一事件 ID 同样参数复用;换目的地或换任务报错,config.json 不变', { timeout: 20000 }, (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'r.md');
  const first = h.cli(reportArgs(h, 'ev-idem', rep, ['--route', 'none', '--max-minutes', '0.05']));
  assert.equal(first.code, 0, first.err);
  const before = h.text('ev-idem', 'config.json');
  const again = h.cli(reportArgs(h, 'ev-idem', rep, ['--route', 'none', '--max-minutes', '0.05']));
  assert.equal(again.code, 0, again.err);
  const other = h.cli(reportArgs(h, 'ev-idem', rep, [...orcaRoute(h), '--max-minutes', '0.05']));
  assert.equal(other.code, 2);
  assert.match(other.err, /different|不同/);
  const otherTask = h.cli(['start', '--event', 'ev-idem', '--task', 'ev-other', '--poll', 'report', '--report', rep, '--route', 'none', ...FAST, '--max-minutes', '0.05']);
  assert.equal(otherTask.code, 2);
  assert.equal(h.text('ev-idem', 'config.json'), before);
});

test('事故回放:等待者被杀,Codex 之后完成,通知仍落盘;status 报「没人等」,wait 重新接上后标为已送达', { timeout: 20000 }, async (t) => {
  const h = makeEnv(t);
  const ev = 'acc-demo1';
  const waiter = h.spawnCli(['start', '--event', ev, '--task', 'T99 真机验收(虚构)', '--route', 'exit-notify', '--poll', 'codex-rollout',
    '--sessions-dir', h.sessions, ...FAST, '--max-minutes', '1']);
  await until(() => h.has(ev, 'waiter.pid') && h.has(ev, 'worker.pid'), 8000, 'waiter and worker');
  await killGroup(waiter);
  // 杀掉之后,Codex 才写完报告
  h.writeRollout('t99', [userPrompt(`Run ID: ${ev}. Read the spec`), toolCall(), taskComplete('| 步骤 | 结果 |\n| S1 | PASS |\nALL PASS')]);
  await until(() => h.has(ev, 'notification.txt'), 8000, 'notification.txt');
  const note = h.text(ev, 'notification.txt');
  assert.match(note, /acc-demo1/);
  assert.match(note, /ALL PASS/);
  assert.equal(h.json(ev, 'poll-result.json').verdict, 'ALL PASS');
  assert.equal(h.has(ev, 'receipt.json'), false);

  const st = h.cli(['status']);
  assert.equal(st.code, 3, st.out);
  assert.match(st.out, /^attention .*acc-demo1.*no-waiter/m);

  const w = h.cli(['wait', '--event', ev]);
  assert.equal(w.code, 0, w.err);
  assert.match(w.out, /ALL PASS/);
  assert.equal(h.status(ev).state, 'delivered');
  assert.equal(h.json(ev, 'receipt.json').route, 'exit-notify');
  const st2 = h.cli(['status']);
  assert.equal(st2.code, 0);
  assert.match(st2.out, /delivered .*acc-demo1/);

  assert.equal(h.cli(['ack', '--event', ev]).code, 0);
  assert.equal(h.has(ev, 'ack.json'), true);
  assert.doesNotMatch(h.cli(['status']).out, /acc-demo1/);
});

test('wait --appear-seconds:事件登记之前就能挂上,登记并完成后打印', { timeout: 20000 }, async (t) => {
  const h = makeEnv(t);
  assert.equal(h.cli(['wait', '--event', 'ev-early']).code, 2, '不等的话,没有这个事件就报错');
  const w = h.spawnCli(['wait', '--event', 'ev-early', '--appear-seconds', '10']);
  await sleep(400);
  const rep = join(h.dir, 'r.md');
  assert.equal(h.cli(reportArgs(h, 'ev-early', rep, ['--route', 'none', '--max-minutes', '1'])).code, 0);
  writeFileSync(rep, '结论(虚构)\nReport-Task: ev-early\n');
  const { code } = await w.done;
  assert.equal(code, 0, w.errText);
  assert.match(w.outText, /结论/);
});

test('exit-notify 等待者活着时:打印通知并以 0 退出', { timeout: 20000 }, async (t) => {
  const h = makeEnv(t);
  const ev = 'acc-demo2';
  const waiter = h.spawnCli(['start', '--event', ev, '--task', 'T98(虚构)', '--route', 'exit-notify', '--poll', 'codex-rollout',
    '--sessions-dir', h.sessions, ...FAST, '--max-minutes', '1']);
  await until(() => h.has(ev, 'worker.pid'), 8000, 'worker');
  h.writeRollout('t98', [userPrompt(`Run ID: ${ev}.`), taskComplete('S1 FAIL\nHAS FAILURES')]);
  const { code } = await waiter.done;
  assert.equal(code, 0, waiter.errText);
  assert.match(waiter.outText, /HAS FAILURES/);
  assert.equal(h.status(ev).state, 'delivered');
});

test('报告在登记前就写好(过期)不算;登记后新写的才完成', { timeout: 20000 }, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'report.md');
  writeFileSync(rep, '旧结论\nReport-Task: ev-fresh\n');
  const past = (Date.now() - 120_000) / 1000;
  utimesSync(rep, past, past);
  assert.equal(h.cli(reportArgs(h, 'ev-fresh', rep, ['--route', 'none', '--max-minutes', '1'])).code, 0);
  await sleep(500);
  assert.equal(h.has('ev-fresh', 'poll-result.json'), false);
  assert.equal(h.status('ev-fresh').state, 'polling');
  writeFileSync(rep, '新结论(虚构)\nReport-Task: ev-fresh\n');
  await until(() => h.has('ev-fresh', 'notification.txt'), 8000, 'notification');
  assert.equal(h.status('ev-fresh').state, 'ready');
  assert.match(h.text('ev-fresh', 'notification.txt'), /新结论/);
});

test('到总时限还没完成:写 timeout,通知「需要检查」,不标成功', { timeout: 20000 }, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'never.md');
  assert.equal(h.cli(reportArgs(h, 'ev-timeout', rep, ['--route', 'none', '--max-minutes', '0.01'])).code, 0);
  await until(() => h.has('ev-timeout', 'notification.txt'), 8000, 'notification');
  assert.equal(h.json('ev-timeout', 'poll-result.json').outcome, 'timeout');
  assert.match(h.text('ev-timeout', 'notification.txt'), /需要检查/);
});

test('输入保持:窗格输入框非空时不发送(waiting-user-typing),清空后才发一行令牌并写回执', { timeout: 20000 }, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'report.md');
  h.patchOrca({ screens: { [h.terminal.handle]: claudeScreen('❯ 我正在打字(虚构)') } });
  const r = h.cli(reportArgs(h, 'ev-typing', rep, [...orcaRoute(h), '--max-minutes', '1', ...TYPING_FAST]));
  assert.equal(r.code, 0, r.err);
  writeFileSync(rep, '结论\nReport-Task: ev-typing\n');
  await until(() => h.has('ev-typing', 'status.json') && h.status('ev-typing').state === 'waiting-user-typing', 8000, 'waiting-user-typing');
  await sleep(300);
  assert.equal(h.sends().length, 0);
  assert.equal(h.status('ev-typing').input, 'typing');
  assert.equal(h.orca().screens[h.terminal.handle], claudeScreen('❯ 我正在打字(虚构)'), '不清空、不编辑用户的输入');
  h.patchOrca({ screens: { [h.terminal.handle]: claudeScreen('❯ ') } });
  await until(() => h.status('ev-typing').state === 'delivered', 8000, 'delivered');
  const sends = h.sends();
  assert.equal(sends.length, 1);
  const text = sends[0][sends[0].indexOf('--text') + 1];
  assert.equal(text, ': DEAL_FLOW_LISTENER_EVENT_ev-typing');
  assert.ok(sends[0].includes('--enter'));
  assert.equal(sends[0][sends[0].indexOf('--terminal') + 1], h.terminal.handle);
  assert.equal(h.json('ev-typing', 'receipt.json').route, 'orca-terminal');
  assert.match(h.text('ev-typing', 'notification.txt'), /Send held/);
});

test('一直在输入:超过放弃时限后不发送、保留通知,status 报 attention 并退出码 3', { timeout: 20000 }, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'report.md');
  h.patchOrca({ screens: { [h.terminal.handle]: claudeScreen('❯ 还没打完') } });
  assert.equal(h.cli(reportArgs(h, 'ev-giveup', rep, [...orcaRoute(h), '--max-minutes', '1', ...TYPING_FAST,
    '--typing-defer-seconds', '0.2', '--typing-give-up-seconds', '0.6'])).code, 0);
  writeFileSync(rep, '结论\nReport-Task: ev-giveup\n');
  await until(() => h.has('ev-giveup', 'status.json') && h.status('ev-giveup').retrying === false, 8000, 'give-up');
  const st = h.status('ev-giveup');
  assert.equal(st.state, 'deferred-user-typing');
  assert.equal(h.sends().length, 0);
  assert.equal(h.has('ev-giveup', 'receipt.json'), false);
  assert.equal(h.has('ev-giveup', 'notification.txt'), true);
  const s = h.cli(['status']);
  assert.equal(s.code, 3);
  assert.match(s.out, /^attention deferred-user-typing ev-giveup/m);
});

test('对话框持续超过 attention 时限:attention.log 记一行,status.json 标 attention', { timeout: 20000 }, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'report.md');
  const dialog = ['⏺ 问题(虚构)', '─'.repeat(60), '❯ 1. 红', '  2. 蓝', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
  h.patchOrca({ screens: { [h.terminal.handle]: dialog } });
  assert.equal(h.cli(reportArgs(h, 'ev-dialog', rep, [...orcaRoute(h), '--max-minutes', '1', ...TYPING_FAST,
    '--attention-after-seconds', '0.2', '--typing-defer-seconds', '60', '--typing-give-up-seconds', '60'])).code, 0);
  writeFileSync(rep, '结论\nReport-Task: ev-dialog\n');
  await until(() => h.has('ev-dialog', 'status.json') && h.status('ev-dialog').attention === true, 8000, 'attention');
  assert.equal(h.status('ev-dialog').input, 'dialog');
  assert.match(readFileSync(join(h.root, 'attention.log'), 'utf8'), /ev-dialog.*dialog/);
  assert.equal(h.sends().length, 0);
});

test('送前窗格身份变了(重启过):什么也不发,delivery-failed,无回执', { timeout: 20000 }, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'report.md');
  assert.equal(h.cli(reportArgs(h, 'ev-pre', rep, [...orcaRoute(h), '--max-minutes', '1', ...TYPING_FAST])).code, 0);
  h.patchOrca({ terminals: [{ ...h.terminal, incarnationId: 'inc-2' }] });
  writeFileSync(rep, '结论\nReport-Task: ev-pre\n');
  await until(() => h.has('ev-pre', 'status.json') && h.status('ev-pre').state === 'delivery-failed', 8000, 'delivery-failed');
  assert.equal(h.sends().length, 0);
  assert.equal(h.has('ev-pre', 'receipt.json'), false);
  assert.match(h.status('ev-pre').reason, /incarnationId/);
});

test('送后窗格身份变了:delivery-uncertain,无成功回执;同样的 start 再跑也不重放', { timeout: 20000 }, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'report.md');
  const args = reportArgs(h, 'ev-post', rep, [...orcaRoute(h), '--max-minutes', '1', ...TYPING_FAST]);
  assert.equal(h.cli(args).code, 0);
  h.patchOrca({ afterSend: { terminals: [{ ...h.terminal, tabId: 'tab-other' }] } });
  writeFileSync(rep, '结论\nReport-Task: ev-post\n');
  await until(() => h.has('ev-post', 'status.json') && h.status('ev-post').state === 'delivery-uncertain' && !h.has('ev-post', 'worker.pid'), 8000, 'uncertain');
  assert.equal(h.sends().length, 1);
  assert.equal(h.has('ev-post', 'receipt.json'), false);
  const again = h.cli(args);
  assert.equal(again.code, 4, again.err);
  await sleep(300);
  assert.equal(h.sends().length, 1, '不重放');
  assert.equal(h.cli(['status']).code, 3);
});

test('登记时窗格的 worktree 与 --cwd 不一致:拒绝登记', { timeout: 20000 }, (t) => {
  const h = makeEnv(t);
  const r = h.cli(['start', '--event', 'ev-cwd', '--task', 'ev-cwd', '--poll', 'report', '--report', join(h.dir, 'r.md'),
    '--route', 'orca-terminal', '--terminal', h.terminal.handle, '--cwd', h.dir]);
  assert.equal(r.code, 2);
  assert.equal(existsSync(h.eventDir('ev-cwd')), false);
});

test('status:status.json 读不懂算 attention(退出码 3);ack 之前通知必须已写出', { timeout: 20000 }, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'r.md');
  assert.equal(h.cli(reportArgs(h, 'ev-bad', rep, ['--route', 'none', '--max-minutes', '0.02'])).code, 0);
  const early = h.cli(['ack', '--event', 'ev-bad']);
  if (!h.has('ev-bad', 'notification.txt')) {
    assert.equal(early.code, 2, '没有通知时不许 ack');
    assert.equal(h.has('ev-bad', 'ack.json'), false);
  }
  await until(() => h.has('ev-bad', 'notification.txt') && !h.has('ev-bad', 'worker.pid'), 8000, 'done');
  writeFileSync(h.file('ev-bad', 'status.json'), '{ 坏的');
  const s = h.cli(['status']);
  assert.equal(s.code, 3);
  assert.match(s.out, /^attention invalid ev-bad/m);
});

test('orca-idle:登记之后出现完成标记且连续两次空闲才完成;之前的输出不算', { timeout: 20000 }, async (t) => {
  const h = makeEnv(t);
  const watch = { ...h.terminal, handle: 'term_impl-1', worktreePath: h.dir, title: '实施(虚构)' };
  h.patchOrca({ terminals: [h.terminal, watch], streams: { [watch.handle]: ['Report-Task: ev-idle', '旧的输出'] }, idle: { [watch.handle]: true } });
  assert.equal(h.cli(['start', '--event', 'ev-idle', '--task', 'ev-idle', '--poll', 'orca-idle', '--watch', watch.handle,
    '--marker', 'Report-Task: ev-idle', '--route', 'none', ...FAST, '--max-minutes', '1']).code, 0);
  await sleep(500);
  assert.equal(h.has('ev-idle', 'poll-result.json'), false, '登记前的标记不算');
  const o = h.orca();
  o.streams[watch.handle].push('完成了(虚构)', 'Report-Task: ev-idle');
  h.setOrca(o);
  await until(() => h.has('ev-idle', 'notification.txt'), 8000, 'notification');
  assert.equal(h.json('ev-idle', 'poll-result.json').outcome, 'complete');
});
