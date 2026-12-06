// 监听器端到端测试:真的起脱离的 worker 进程,用假的 orca 和假的 Codex 会话文件,只看磁盘上的事件目录。
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, utimesSync, existsSync, readFileSync, mkdirSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { makeEnv, until, sleep, killGroup, claudeScreen, userPrompt, taskComplete, toolCall } from './fixtures/harness.mjs';

const T = { timeout: 30000 };
const FAST = ['--interval', '0.05'];
const reportArgs = (h, ev, report, extra = []) => ['start', '--event', ev, '--task', ev, '--poll', 'report', '--report', report, ...FAST, ...extra];
const orcaRoute = (h) => ['--route', 'orca-terminal', '--terminal', h.terminal.handle, '--cwd', h.cwd, '--experimental'];
const TYPING_FAST = ['--typing-retry-seconds', '0.05', '--typing-slow-retry-seconds', '0.05'];
const tokenOf = (send) => send[send.indexOf('--text') + 1];
const statusIs = (h, ev, state) => h.has(ev, 'status.json') && h.status(ev).state === state;

// ---------- 登记 ----------
test('新事件必须显式选路线;实验性路线/轮询要 --experimental;不合法都不留事件目录', T, (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'r.md');
  for (const extra of [[], ['--route', 'carrier-pigeon'], ['--route', 'orca-terminal', '--experimental'],
    ['--route', 'orca-terminal', '--terminal', h.terminal.handle, '--cwd', h.cwd]]) {
    const r = h.cli(reportArgs(h, 'ev-noroute', rep, extra));
    assert.equal(r.code, 2, `${extra.join(' ')}: ${r.err}`);
    assert.equal(existsSync(h.eventDir('ev-noroute')), false);
  }
  const idle = h.cli(['start', '--event', 'ev-idle0', '--task', 'ev-idle0', '--poll', 'orca-idle', '--watch', h.terminal.handle, '--marker', 'X', '--route', 'none']);
  assert.equal(idle.code, 2);
  assert.match(idle.err, /实验性/);
  assert.equal(h.cli(reportArgs(h, 'bad;id', rep, ['--route', 'none'])).code, 2, '事件 ID 不许有 shell 元字符');
});

test('幂等:同一事件 ID 同样参数复用;换目的地或换任务报错,config.json 不变;--task 两端空白被去掉', T, (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'r.md');
  const first = h.cli(reportArgs(h, 'ev-idem', rep, ['--route', 'none', '--max-minutes', '0.05']));
  assert.equal(first.code, 0, first.err);
  const before = h.text('ev-idem', 'config.json');
  assert.equal(h.cli(reportArgs(h, 'ev-idem', rep, ['--route', 'none', '--max-minutes', '0.05'])).code, 0);
  const spaced = h.cli(['start', '--event', 'ev-idem', '--task', ' ev-idem ', '--poll', 'report', '--report', rep, '--route', 'none', ...FAST, '--max-minutes', '0.05']);
  assert.equal(spaced.code, 0, '去掉空白后是同一个任务');
  const other = h.cli(reportArgs(h, 'ev-idem', rep, [...orcaRoute(h), '--max-minutes', '0.05']));
  assert.equal(other.code, 2);
  assert.match(other.err, /different|不同/);
  const otherTask = h.cli(['start', '--event', 'ev-idem', '--task', 'ev-other', '--poll', 'report', '--report', rep, '--route', 'none', ...FAST, '--max-minutes', '0.05']);
  assert.equal(otherTask.code, 2);
  assert.equal(h.text('ev-idem', 'config.json'), before);
});

test('事件目录整体发布:0700/0600,暂存目录不出现在 status 里', T, (t) => {
  const h = makeEnv(t);
  assert.equal(h.cli(reportArgs(h, 'ev-perm', join(h.dir, 'r.md'), ['--route', 'none', '--max-minutes', '1'])).code, 0);
  assert.equal(statSync(h.eventDir('ev-perm')).mode & 0o777, 0o700);
  assert.equal(statSync(h.file('ev-perm', 'config.json')).mode & 0o777, 0o600);
  assert.equal(statSync(h.file('ev-perm', 'status.json')).mode & 0o777, 0o600);
  assert.equal(readdirSync(h.root).filter((n) => n.startsWith('.staging-')).length, 0, '登记成功后没有留下暂存目录');
  mkdirSync(join(h.root, '.staging-ev-x-1234'));
  assert.doesNotMatch(h.cli(['status']).out, /staging/);
});

// ---------- worker 所有权 ----------
test('并发 start:五个同时启动只会有一个 worker 取得所有权', T, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'r.md');
  const args = reportArgs(h, 'ev-race', rep, ['--route', 'none', '--max-minutes', '1']);
  const kids = Array.from({ length: 5 }, () => h.spawnCli(args));
  const codes = await Promise.all(kids.map((k) => k.done));
  assert.ok(codes.every((c) => c.code === 0), JSON.stringify(codes));
  await until(() => h.logCount('ev-race', /worker acquired/g) >= 1, 8000, 'one worker');
  await sleep(1500);
  assert.equal(h.logCount('ev-race', /worker acquired/g), 1);
});

test('worker 被杀:status 报 worker-stopped;同样的 start 续跑并完成', T, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'r.md');
  const args = reportArgs(h, 'ev-kill', rep, ['--route', 'none', '--max-minutes', '1']);
  assert.equal(h.cli(args).code, 0);
  await until(() => h.workerPid('ev-kill'), 8000, 'worker lock');
  process.kill(h.workerPid('ev-kill'), 'SIGKILL');
  writeFileSync(h.file('ev-kill', 'spawned.json'), JSON.stringify({ pid: 999999, at: new Date(0).toISOString() })); // 跳过「刚拉起」的宽限
  await sleep(200);
  const s = h.cli(['status']);
  assert.equal(s.code, 3);
  assert.match(s.out, /ev-kill.*worker-stopped/);
  assert.equal(h.cli(args).code, 0);
  writeFileSync(rep, '结论\nReport-Task: ev-kill\n');
  await until(() => h.has('ev-kill', 'notification.txt'), 8000, 'notification after resume');
});

test('pid 被复用:锁里的 pid 还活着但启动时间对不上,当作陈旧锁接管', T, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'r.md');
  const args = reportArgs(h, 'ev-reuse', rep, ['--route', 'none', '--max-minutes', '1']);
  assert.equal(h.cli(args).code, 0);
  await until(() => h.workerPid('ev-reuse'), 8000, 'worker');
  process.kill(h.workerPid('ev-reuse'), 'SIGKILL');
  // 伪造:锁指向一个活着的进程(测试进程自己),但启动时间不对
  writeFileSync(h.file('ev-reuse', 'worker.lock'), JSON.stringify({ pid: process.pid, start: 'Thu Jan  1 00:00:00 1970', token: 'stale', role: 'worker' }));
  writeFileSync(h.file('ev-reuse', 'spawned.json'), JSON.stringify({ pid: 999999, at: new Date(0).toISOString() }));
  assert.equal(h.cli(args).code, 0);
  await until(() => h.workerPid('ev-reuse') && h.workerPid('ev-reuse') !== process.pid, 8000, 'new worker took over');
  writeFileSync(rep, '结论\nReport-Task: ev-reuse\n');
  await until(() => h.has('ev-reuse', 'notification.txt'), 8000, 'notification');
});

// ---------- exit-notify ----------
test('事故回放:等待者(整个进程组)被杀,Codex 之后完成,通知仍落盘;status 报「没人等」,wait 接上后标为已送达', T, async (t) => {
  const h = makeEnv(t);
  const ev = 'acc-demo1';
  const waiter = h.spawnCli(['start', '--event', ev, '--task', 'T99 真机验收(虚构)', '--route', 'exit-notify', '--poll', 'codex-rollout',
    '--sessions-dir', h.sessions, ...FAST, '--max-minutes', '1']);
  await until(() => h.waiterFiles(ev) === 1 && h.workerPid(ev), 8000, 'waiter and worker');
  await killGroup(waiter);
  h.writeRollout('t99', [userPrompt(`Run ID: ${ev} | Read the spec`), toolCall(), taskComplete('| 步骤 | 结果 |\n| S1 | PASS |\nALL PASS')]);
  await until(() => h.has(ev, 'notification.txt'), 8000, 'notification.txt');
  assert.match(h.text(ev, 'notification.txt'), /ALL PASS/);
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
  assert.match(st2.out, /unacked delivered acc-demo1/);
  assert.equal(h.cli(['ack', '--event', ev]).code, 0);
  assert.doesNotMatch(h.cli(['status']).out, /acc-demo1/);
});

test('exit-notify 等待者活着时:打印通知并以 0 退出;两个等待者各有自己的文件', T, async (t) => {
  const h = makeEnv(t);
  const ev = 'acc-demo2';
  const waiter = h.spawnCli(['start', '--event', ev, '--task', 'T98(虚构)', '--route', 'exit-notify', '--poll', 'codex-rollout',
    '--sessions-dir', h.sessions, ...FAST, '--max-minutes', '1']);
  await until(() => h.waiterFiles(ev) === 1, 8000, 'waiter');
  const second = h.spawnCli(['wait', '--event', ev]);
  await until(() => h.waiterFiles(ev) === 2, 8000, 'second waiter');
  h.writeRollout('t98', [userPrompt(`Run ID: ${ev} | go`), taskComplete('S1 FAIL\nHAS FAILURES')]);
  const [a, b] = await Promise.all([waiter.done, second.done]);
  assert.equal(a.code, 0, waiter.errText);
  assert.equal(b.code, 0, second.errText);
  assert.match(waiter.outText, /HAS FAILURES/);
  assert.equal(h.status(ev).state, 'delivered');
  assert.equal(h.waiterFiles(ev), 0, '等待者退出时删掉自己的文件');
});

test('wait --appear-seconds:事件登记之前就能挂上,登记并完成后打印', T, async (t) => {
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

// ---------- report / 时限 ----------
test('报告在登记前就写好(过期)不算,被 touch 也不算;登记后内容变了才完成;长报告在 poll-result 里完整', T, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'report.md');
  writeFileSync(rep, '旧结论\nReport-Task: ev-fresh\n');
  const past = (Date.now() - 120_000) / 1000;
  utimesSync(rep, past, past);
  assert.equal(h.cli(reportArgs(h, 'ev-fresh', rep, ['--route', 'none', '--max-minutes', '1'])).code, 0);
  await sleep(300);
  const now = Date.now() / 1000;
  utimesSync(rep, now, now);
  await sleep(500);
  assert.equal(h.has('ev-fresh', 'poll-result.json'), false);
  assert.equal(h.status('ev-fresh').state, 'polling');
  const long = '新结论(虚构)\n' + 'z'.repeat(50000) + '\nReport-Task: ev-fresh\n';
  writeFileSync(rep, long);
  await until(() => h.has('ev-fresh', 'notification.txt'), 8000, 'notification');
  assert.equal(h.status('ev-fresh').state, 'ready');
  assert.equal(h.json('ev-fresh', 'poll-result.json').message, long);
  assert.ok(h.text('ev-fresh', 'notification.txt').length < long.length);
});

test('到总时限还没完成:写 timeout,通知「需要检查」,不标成功', T, async (t) => {
  const h = makeEnv(t);
  assert.equal(h.cli(reportArgs(h, 'ev-timeout', join(h.dir, 'never.md'), ['--route', 'none', '--max-minutes', '0.01'])).code, 0);
  await until(() => h.has('ev-timeout', 'notification.txt'), 8000, 'notification');
  assert.equal(h.json('ev-timeout', 'poll-result.json').outcome, 'timeout');
  assert.match(h.text('ev-timeout', 'notification.txt'), /需要检查/);
});

test('status:status.json 读不懂算 attention(退出码 3);通知写出之前 ack 一律拒绝', T, async (t) => {
  const h = makeEnv(t);
  assert.equal(h.cli(reportArgs(h, 'ev-bad', join(h.dir, 'never.md'), ['--route', 'none', '--max-minutes', '1'])).code, 0);
  const early = h.cli(['ack', '--event', 'ev-bad']);
  assert.equal(early.code, 2);
  assert.equal(h.has('ev-bad', 'ack.json'), false);
  await until(() => statusIs(h, 'ev-bad', 'polling'), 8000, 'polling');
  await sleep(300); // worker 只在状态变化时写 status.json
  writeFileSync(h.file('ev-bad', 'status.json'), '{ 坏的');
  const s = h.cli(['status']);
  assert.equal(s.code, 3);
  assert.match(s.out, /^attention invalid ev-bad/m);
});

test('cancel:取消后 worker 停下,status 不再列出;同一 ID 再 start 被拒绝', T, async (t) => {
  const h = makeEnv(t);
  const args = reportArgs(h, 'ev-cancel', join(h.dir, 'never.md'), ['--route', 'none', '--max-minutes', '1']);
  assert.equal(h.cli(args).code, 0);
  await until(() => h.workerPid('ev-cancel'), 8000, 'worker');
  const pid = h.workerPid('ev-cancel');
  assert.equal(h.cli(['cancel', '--event', 'ev-cancel']).code, 0);
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 8000, 'worker gone');
  assert.doesNotMatch(h.cli(['status']).out, /ev-cancel/);
  assert.equal(h.cli(args).code, 4);
});

test('prune:只删已 ack 且超期的事件;未 ack 的、刚 ack 的保留;attention.log 只留期限内的行', T, async (t) => {
  const h = makeEnv(t);
  for (const ev of ['ev-old', 'ev-new', 'ev-open']) {
    assert.equal(h.cli(reportArgs(h, ev, join(h.dir, `${ev}.md`), ['--route', 'none', '--max-minutes', '0.005'])).code, 0);
  }
  await until(() => ['ev-old', 'ev-new', 'ev-open'].every((e) => h.has(e, 'notification.txt')), 8000, 'all timed out');
  assert.equal(h.cli(['ack', '--event', 'ev-old']).code, 0);
  assert.equal(h.cli(['ack', '--event', 'ev-new']).code, 0);
  writeFileSync(h.file('ev-old', 'ack.json'), JSON.stringify({ acked_at: new Date(Date.now() - 40 * 86400000).toISOString() }));
  writeFileSync(join(h.root, 'attention.log'), `${new Date(Date.now() - 40 * 86400000).toISOString()} ev-x 旧的\n${new Date().toISOString()} ev-y 新的\n`);
  const r = h.cli(['prune', '--older-than', '30']);
  assert.equal(r.code, 0, r.err);
  assert.equal(existsSync(h.eventDir('ev-old')), false);
  assert.equal(existsSync(h.eventDir('ev-new')), true);
  assert.equal(existsSync(h.eventDir('ev-open')), true);
  const log = readFileSync(join(h.root, 'attention.log'), 'utf8');
  assert.doesNotMatch(log, /旧的/);
  assert.match(log, /新的/);
});

// ---------- orca-terminal(实验性)----------
test('输入保持:窗格输入框非空时不发送(waiting-user-typing),清空后才发一行令牌并写回执', T, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'report.md');
  h.patchOrca({ screens: { [h.terminal.handle]: claudeScreen('❯ 我正在打字(虚构)') } });
  assert.equal(h.cli(reportArgs(h, 'ev-typing', rep, [...orcaRoute(h), '--max-minutes', '1', ...TYPING_FAST])).code, 0);
  writeFileSync(rep, '结论\nReport-Task: ev-typing\n');
  await until(() => statusIs(h, 'ev-typing', 'waiting-user-typing'), 8000, 'waiting-user-typing');
  await sleep(300);
  assert.equal(h.sends().length, 0);
  assert.equal(h.status('ev-typing').input, 'typing');
  assert.equal(h.orca().screens[h.terminal.handle], claudeScreen('❯ 我正在打字(虚构)'), '不清空、不编辑用户的输入');
  h.patchOrca({ screens: { [h.terminal.handle]: claudeScreen('❯ ') } });
  await until(() => statusIs(h, 'ev-typing', 'delivered'), 8000, 'delivered');
  const sends = h.sends();
  assert.equal(sends.length, 1);
  assert.equal(tokenOf(sends[0]), ': DEAL_FLOW_LISTENER_EVENT_ev-typing');
  assert.ok(sends[0].includes('--enter'));
  assert.equal(h.json('ev-typing', 'receipt.json').route, 'orca-terminal');
  assert.match(h.text('ev-typing', 'notification.txt'), /Send held/);
});

test('闸门读:第一次读是空的、紧接着的闸门读有字 → 不发;之后一直有字就一直不发', T, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'report.md');
  const typing = claudeScreen('❯ 刚开始打字');
  h.patchOrca({ screens: { [h.terminal.handle]: typing }, screenQueue: { [h.terminal.handle]: [claudeScreen('❯ '), typing] } });
  assert.equal(h.cli(reportArgs(h, 'ev-gate', rep, [...orcaRoute(h), '--max-minutes', '1', ...TYPING_FAST])).code, 0);
  writeFileSync(rep, '结论\nReport-Task: ev-gate\n');
  await until(() => statusIs(h, 'ev-gate', 'waiting-user-typing'), 8000, 'held after gate');
  await sleep(400);
  assert.equal(h.sends().length, 0);
  h.patchOrca({ screens: { [h.terminal.handle]: claudeScreen('❯ ') } });
  await until(() => statusIs(h, 'ev-gate', 'delivered'), 8000, 'delivered');
  assert.equal(h.sends().length, 1);
});

test('一直在输入:超过放弃时限后不发送、保留通知,status 报 attention 并退出码 3', T, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'report.md');
  h.patchOrca({ screens: { [h.terminal.handle]: claudeScreen('❯ 还没打完') } });
  assert.equal(h.cli(reportArgs(h, 'ev-giveup', rep, [...orcaRoute(h), '--max-minutes', '1', ...TYPING_FAST,
    '--typing-defer-seconds', '0.2', '--typing-give-up-seconds', '0.6'])).code, 0);
  writeFileSync(rep, '结论\nReport-Task: ev-giveup\n');
  await until(() => h.has('ev-giveup', 'status.json') && h.status('ev-giveup').retrying === false, 8000, 'give-up');
  assert.equal(h.status('ev-giveup').state, 'deferred-user-typing');
  assert.equal(h.sends().length, 0);
  assert.equal(h.has('ev-giveup', 'receipt.json'), false);
  assert.equal(h.has('ev-giveup', 'notification.txt'), true);
  const s = h.cli(['status']);
  assert.equal(s.code, 3);
  assert.match(s.out, /^attention deferred-user-typing ev-giveup/m);
});

test('对话框持续超过 attention 时限:attention.log 记一行,status.json 标 attention', T, async (t) => {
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

for (const [name, patch, why] of [
  ['重启过(incarnationId 变了)', { incarnationId: 'inc-2' }, /incarnationId/],
  ['不再 connected', { connected: false }, /connected/],
  ['不再 writable', { writable: false }, /writable/],
  ['leafId 变了', { leafId: 'leaf-9' }, /leafId/],
]) {
  test(`送前窗格${name}:什么也不发,delivery-failed,无回执`, T, async (t) => {
    const h = makeEnv(t);
    const rep = join(h.dir, 'report.md');
    const ev = 'ev-pre';
    assert.equal(h.cli(reportArgs(h, ev, rep, [...orcaRoute(h), '--max-minutes', '1', ...TYPING_FAST])).code, 0);
    h.patchOrca({ terminals: [{ ...h.terminal, ...patch }] });
    writeFileSync(rep, `结论\nReport-Task: ${ev}\n`);
    await until(() => statusIs(h, ev, 'delivery-failed'), 8000, 'delivery-failed');
    assert.equal(h.sends().length, 0);
    assert.equal(h.has(ev, 'receipt.json'), false);
    assert.match(h.status(ev).reason, why);
    assert.match(h.status(ev).reason, /nothing sent/);
  });
}

test('登记:窗格身份字段不全、或 worktree 与 --cwd 不一致,都拒绝登记', T, (t) => {
  const h = makeEnv(t);
  const { incarnationId, ...noInc } = h.terminal;
  h.patchOrca({ terminals: [noInc] });
  const r1 = h.cli(reportArgs(h, 'ev-reg', join(h.dir, 'r.md'), [...orcaRoute(h)]));
  assert.equal(r1.code, 2);
  assert.match(r1.err, /incarnationId/);
  h.patchOrca({ terminals: [h.terminal] });
  const r2 = h.cli(['start', '--event', 'ev-reg', '--task', 'ev-reg', '--poll', 'report', '--report', join(h.dir, 'r.md'),
    '--route', 'orca-terminal', '--terminal', h.terminal.handle, '--cwd', h.dir, '--experimental']);
  assert.equal(r2.code, 2);
  assert.equal(existsSync(h.eventDir('ev-reg')), false);
});

test('送后窗格身份变了:delivery-uncertain 并写明令牌已发出,无回执;start/wait 都拒绝,不重放', T, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'report.md');
  const args = reportArgs(h, 'ev-post', rep, [...orcaRoute(h), '--max-minutes', '1', ...TYPING_FAST]);
  assert.equal(h.cli(args).code, 0);
  h.patchOrca({ afterSend: { terminals: [{ ...h.terminal, tabId: 'tab-other' }] } });
  writeFileSync(rep, '结论\nReport-Task: ev-post\n');
  await until(() => statusIs(h, 'ev-post', 'delivery-uncertain') && /identity changed/.test(h.status('ev-post').reason), 8000, 'uncertain');
  assert.match(h.status('ev-post').reason, /token and Enter were sent/);
  assert.equal(h.sends().length, 1);
  assert.equal(h.has('ev-post', 'receipt.json'), false);
  assert.equal(h.cli(args).code, 4);
  assert.equal(h.cli(['wait', '--event', 'ev-post']).code, 4);
  await sleep(300);
  assert.equal(h.sends().length, 1, '不重放');
  assert.equal(h.cli(['status']).code, 3);
});

test('写回执失败(窗格身份仍匹配):状态停在 delivery-uncertain,再 start 不会第二次发令牌', T, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'report.md');
  const args = reportArgs(h, 'ev-receipt', rep, [...orcaRoute(h), '--max-minutes', '1', ...TYPING_FAST]);
  assert.equal(h.cli(args).code, 0);
  mkdirSync(h.file('ev-receipt', 'receipt.json'), { recursive: true }); // 注入:receipt.json 是目录,写不进去
  writeFileSync(rep, '结论\nReport-Task: ev-receipt\n');
  await until(() => h.has('ev-receipt', 'send-attempt.json') && !h.workerPid('ev-receipt'), 8000, 'worker finished after send');
  assert.equal(h.sends().length, 1);
  assert.equal(h.status('ev-receipt').state, 'delivery-uncertain');
  const again = h.cli(args);
  assert.equal(again.code, 4, again.err);
  assert.equal(h.cli(['wait', '--event', 'ev-receipt']).code, 4);
  // 就算有人绕过 start 直接再拉一次 worker,也不会再发
  h.cli(['run', '--event-dir', h.eventDir('ev-receipt')]);
  await sleep(400);
  assert.equal(h.sends().length, 1, '不重放');
  assert.equal(h.status('ev-receipt').state, 'delivery-uncertain');
  const s = h.cli(['status']);
  assert.equal(s.code, 3);
  assert.match(s.out, /attention delivery-uncertain ev-receipt/);
});

test('发送报错:只试一次,delivery-uncertain,不重试', T, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'report.md');
  h.patchOrca({ failSend: true });
  assert.equal(h.cli(reportArgs(h, 'ev-sendfail', rep, [...orcaRoute(h), '--max-minutes', '1', ...TYPING_FAST])).code, 0);
  writeFileSync(rep, '结论\nReport-Task: ev-sendfail\n');
  await until(() => statusIs(h, 'ev-sendfail', 'delivery-uncertain') && /send error/.test(h.status('ev-sendfail').reason), 8000, 'uncertain');
  await sleep(400);
  assert.equal(h.sends().length, 1);
});

test('orca list 暂时失败会重试并送达;一直失败到次数上限则 delivery-failed,什么也没发', T, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'report.md');
  const fast = [...orcaRoute(h), '--max-minutes', '1', ...TYPING_FAST, '--initial-backoff-seconds', '0.01', '--max-delivery-attempts', '3'];
  assert.equal(h.cli(reportArgs(h, 'ev-flaky', rep, fast)).code, 0);
  h.patchOrca({ failListTimes: 2 });
  writeFileSync(rep, '结论\nReport-Task: ev-flaky\n');
  await until(() => statusIs(h, 'ev-flaky', 'delivered'), 8000, 'delivered after retries');
  assert.equal(h.sends().length, 1);

  const rep2 = join(h.dir, 'report2.md');
  assert.equal(h.cli(reportArgs(h, 'ev-down', rep2, fast)).code, 0);
  h.patchOrca({ failList: true });
  writeFileSync(rep2, '结论\nReport-Task: ev-down\n');
  await until(() => statusIs(h, 'ev-down', 'delivery-failed'), 8000, 'delivery-failed');
  assert.equal(h.sends().length, 1, '第二个事件什么也没发');
});

test('status:「sending」(闸门读,尚未发送)不是警报', T, async (t) => {
  const h = makeEnv(t);
  assert.equal(h.cli(reportArgs(h, 'ev-sending', join(h.dir, 'never.md'), ['--route', 'none', '--max-minutes', '1'])).code, 0);
  await until(() => h.workerPid('ev-sending'), 8000, 'worker');
  writeFileSync(h.file('ev-sending', 'status.json'), JSON.stringify({ event: 'ev-sending', state: 'sending', phase: 'gate' }));
  const s = h.cli(['status']);
  assert.equal(s.code, 0, s.out);
  assert.match(s.out, /^pending sending ev-sending/m);
});

// ---------- orca-idle(实验性)----------
test('orca-idle:登记之后出现完成标记且连续两次空闲才完成;之前的输出不算;没有 marker 或游标拒绝登记', T, async (t) => {
  const h = makeEnv(t);
  const watch = { ...h.terminal, handle: 'term_impl-1', worktreePath: h.dir, title: '实施(虚构)' };
  h.patchOrca({ terminals: [h.terminal, watch], streams: { [watch.handle]: ['Report-Task: ev-idle', '旧的输出'] }, idle: { [watch.handle]: true } });
  const args = ['start', '--event', 'ev-idle', '--task', 'ev-idle', '--poll', 'orca-idle', '--watch', watch.handle,
    '--marker', 'Report-Task: ev-idle', '--route', 'none', '--experimental', ...FAST, '--max-minutes', '1'];
  assert.equal(h.cli(['start', '--event', 'ev-idle-nomarker', '--task', 'x', '--poll', 'orca-idle', '--watch', watch.handle, '--route', 'none', '--experimental']).code, 2);
  h.patchOrca({ noCursor: true });
  assert.equal(h.cli(args).code, 2, '没有游标');
  h.patchOrca({ noCursor: false });
  assert.equal(h.cli(args).code, 0);
  await sleep(500);
  assert.equal(h.has('ev-idle', 'poll-result.json'), false, '登记前的标记不算');
  const o = h.orca();
  o.streams[watch.handle].push('完成了(虚构)', 'Report-Task: ev-idle');
  h.setOrca(o);
  await until(() => h.has('ev-idle', 'notification.txt'), 8000, 'notification');
  assert.equal(h.json('ev-idle', 'poll-result.json').auxiliary, true);
  assert.match(h.text('ev-idle', 'notification.txt'), /辅助信号/);
});
