// 监听器端到端测试:真的起脱离的 worker 进程,用假的 orca 和假的 Codex 会话文件,只看磁盘上的事件目录。
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, utimesSync, existsSync, readFileSync, mkdirSync, statSync, readdirSync, chmodSync, rmSync } from 'node:fs';
import { tryLock, procInfo, ownerStatus, selfOwner, removeIfToken, breakStale, BREAKER_STALE_MS } from './proc.mjs';
import { workerState, atomicWrite, registerEvent, ensureWorker, tighten } from './listen-notify.mjs';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { LISTEN, makeEnv, until, sleep, killGroup, claudeScreen, userPrompt, taskComplete, toolCall } from './fixtures/harness.mjs';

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

test('已有的目录与文件被收紧:根目录与事件目录 0700、文件 0600(复用登记与 worker 启动时)', T, async (t) => {
  const h = makeEnv(t);
  const args = reportArgs(h, 'ev-loose', join(h.dir, 'r.md'), ['--route', 'none', '--max-minutes', '1']);
  assert.equal(h.cli(args).code, 0);
  await until(() => h.logCount('ev-loose', /worker acquired/g) >= 1, 8000, 'worker started');
  chmodSync(h.root, 0o755);
  chmodSync(h.eventDir('ev-loose'), 0o755);
  chmodSync(h.file('ev-loose', 'config.json'), 0o644);
  writeFileSync(h.file('ev-loose', 'extra.txt'), 'x', { mode: 0o644 });
  chmodSync(h.file('ev-loose', 'extra.txt'), 0o644);
  assert.equal(h.cli(args).code, 0, '复用');
  assert.equal(statSync(h.root).mode & 0o777, 0o700);
  assert.equal(statSync(h.eventDir('ev-loose')).mode & 0o777, 0o700);
  assert.equal(statSync(h.file('ev-loose', 'config.json')).mode & 0o777, 0o600);
  assert.equal(statSync(h.file('ev-loose', 'extra.txt')).mode & 0o777, 0o600);
});

// ---------- worker 所有权 ----------
test('并发 start:八个同时启动,实际只拉起一个 worker 进程(spawned 计数 = 1),也只有一个取得所有权', T, async (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'r.md');
  const args = reportArgs(h, 'ev-race', rep, ['--route', 'none', '--max-minutes', '1']);
  const kids = Array.from({ length: 8 }, () => h.spawnCli(args));
  const codes = await Promise.all(kids.map((k) => k.done));
  assert.ok(codes.every((c) => c.code === 0), JSON.stringify(codes));
  await until(() => h.logCount('ev-race', /worker acquired/g) >= 1, 8000, 'one worker');
  await sleep(1500);
  assert.equal(h.logCount('ev-race', /spawned worker pid=/g), 1, '实际 spawn 的进程数');
  assert.equal(h.logCount('ev-race', /worker acquired/g), 1);
  assert.equal(h.logCount('ev-race', /another worker holds the lock/g), 0, '没有多余的 worker 被拉起又退出');
});

// pid 1(launchd/init)属于 root:对它 kill(0) 是 EPERM。以 root 跑测试时没有 EPERM,跳过。
const foreignSkip = process.getuid?.() === 0 ? 'running as root: no EPERM' : false;
test('锁:持有者是别的用户的进程(EPERM)不算陈旧,不接管;workerState 报 foreign 而不是 alive', { ...T, skip: foreignSkip }, (t) => {
  const h = makeEnv(t);
  const dir = join(h.dir, 'lockdir');
  mkdirSync(dir);
  const lock = join(dir, 'worker.lock');
  const foreign = { pid: 1, start: procInfo(1)?.start ?? 'unknown', token: 'foreign-token', role: 'worker' };
  writeFileSync(lock, JSON.stringify(foreign));
  assert.equal(ownerStatus(foreign), 'foreign');
  assert.equal(tryLock(lock, selfOwner('worker')), 'held');
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).token, 'foreign-token', '锁没有被拆');
  assert.equal(workerState(dir), 'foreign');
  // 启动时间对不上也一样:EPERM 判断不了,不接管
  writeFileSync(lock, JSON.stringify({ ...foreign, start: 'Thu Jan  1 00:00:00 1970' }));
  assert.equal(tryLock(lock, selfOwner('worker')), 'held');
  // 刚拉起的 pid 是别的用户的进程:不算「正在启动」
  const dir2 = join(h.dir, 'lockdir2');
  mkdirSync(dir2);
  writeFileSync(join(dir2, 'spawned.json'), JSON.stringify({ pid: 1, at: new Date().toISOString() }));
  assert.equal(workerState(dir2), 'dead');
});

test('锁:ps 失败(进程在,但读不到启动时间)算 unknown,不接管;进程确实不在(ESRCH)才接管', T, (t) => {
  const h = makeEnv(t);
  const dir = join(h.dir, 'lockdir');
  mkdirSync(dir);
  const bin = join(h.dir, 'badbin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'ps'), '#!/bin/sh\necho "ps: broken (fake)" >&2\nexit 2\n', { mode: 0o755 });
  const lock = join(dir, 'worker.lock');
  const live = selfOwner('worker'); // 真实的启动时间(在换掉 ps 之前取)
  writeFileSync(lock, JSON.stringify(live));
  const path0 = process.env.PATH;
  process.env.PATH = `${bin}:${path0}`;
  try {
    assert.equal(procInfo(process.pid).error !== undefined, true);
    assert.equal(ownerStatus(live), 'unknown');
    assert.equal(tryLock(lock, selfOwner('worker')), 'held');
    assert.equal(JSON.parse(readFileSync(lock, 'utf8')).token, live.token, '没有被接管');
    assert.equal(workerState(dir), 'unknown');
    writeFileSync(lock, JSON.stringify({ pid: 999999, start: 'x', token: 'gone' }));
    const me = selfOwner('worker');
    assert.equal(tryLock(lock, me), 'acquired', 'ESRCH 不需要 ps');
  } finally { process.env.PATH = path0; }
});

test('removeIfToken:先挪走再核对令牌;令牌不对原样放回;原处已有新锁时不覆盖', (t) => {
  const h = makeEnv(t);
  const p = join(h.dir, 'x.lock');
  writeFileSync(p, JSON.stringify({ token: 'A' }));
  assert.equal(removeIfToken(p, 'B', 'me'), 'mismatch');
  assert.equal(JSON.parse(readFileSync(p, 'utf8')).token, 'A', '放回原处');
  assert.equal(removeIfToken(p, 'A', 'me'), 'removed');
  assert.equal(existsSync(p), false);
  assert.equal(removeIfToken(p, 'A', 'me'), 'gone');
  assert.deepEqual(readdirSync(h.dir).filter((n) => n.startsWith('x.lock')), [], '不留中间文件');
});

test('拉起 worker 在 spawn.lock 里:别人持有 spawn.lock 时不 spawn;放开后才拉起', T, async (t) => {
  const h = makeEnv(t);
  const { dir } = registerEvent({ event: 'ev-spawnlock', task: 'ev-spawnlock', route: 'none', poll: 'report', report: join(h.dir, 'r.md'), max_minutes: '1' }, h.root);
  writeFileSync(join(dir, 'spawn.lock'), JSON.stringify(selfOwner('spawner')));
  assert.equal(ensureWorker(dir), 'already-running');
  assert.equal(existsSync(join(dir, 'spawned.json')), false, '没有拉起进程');
  rmSync(join(dir, 'spawn.lock'));
  assert.equal(ensureWorker(dir), 'started');
  assert.equal(h.logCount('ev-spawnlock', /spawned worker pid=/g), 1);
  await until(() => h.workerPid('ev-spawnlock'), 8000, 'worker');
  process.kill(h.workerPid('ev-spawnlock'), 'SIGKILL');
});

test('锁:拆锁短锁从不强拆——持有者活着算被持有;持有者已死且超过 10 秒报 lock-breaker-stuck,仍不动它', T, (t) => {
  const h = makeEnv(t);
  const rep = join(h.dir, 'r.md');
  const { dir } = registerEvent({ event: 'ev-breaker', task: 'ev-breaker', route: 'none', poll: 'report', report: rep, max_minutes: '1' }, h.root);
  const lock = join(dir, 'worker.lock'), breaker = `${lock}.break`;
  const stale = { pid: 999999, start: 'x', token: 'dead-worker', role: 'worker' };
  const old = (Date.now() - BREAKER_STALE_MS - 5000) / 1000;
  writeFileSync(lock, JSON.stringify(stale));
  const live = { ...selfOwner('breaker') };
  writeFileSync(breaker, JSON.stringify(live));
  utimesSync(breaker, old, old);
  assert.equal(tryLock(lock, selfOwner('worker')), 'held', '短锁的持有者还活着(启动时间相符)');
  assert.equal(JSON.parse(readFileSync(breaker, 'utf8')).token, live.token);
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).token, 'dead-worker');
  assert.doesNotMatch(h.cli(['status']).out, /lock-breaker-stuck/, '持有者活着不算卡住');
  writeFileSync(breaker, JSON.stringify({ ...live, pid: 999998, token: 'dead-breaker' }));
  utimesSync(breaker, old, old);
  assert.equal(breakStale(lock, 'dead-worker', selfOwner('worker')), 'breaker-stuck');
  assert.equal(tryLock(lock, selfOwner('worker')), 'held', '持有者已死也不强拆短锁');
  assert.equal(JSON.parse(readFileSync(breaker, 'utf8')).token, 'dead-breaker', '短锁原样留着');
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).token, 'dead-worker', '陈旧锁也没动');
  const st = h.cli(['status']);
  assert.equal(st.code, 3, st.out);
  assert.match(st.out, /ev-breaker.*why=.*lock-breaker-stuck:worker\.lock\.break/);
  assert.doesNotMatch(st.out, /spawn\.lock\.break/);
  // spawn.lock 的短锁卡住也报,并写明是哪个文件
  writeFileSync(join(dir, 'spawn.lock.break'), JSON.stringify({ ...live, pid: 999997, token: 'dead-spawn-breaker' }));
  utimesSync(join(dir, 'spawn.lock.break'), old, old);
  assert.match(h.cli(['status']).out, /ev-breaker.*why=.*lock-breaker-stuck:spawn\.lock\.break/);
  rmSync(join(dir, 'spawn.lock.break'));
  // 人删掉短锁后照常接管
  rmSync(breaker);
  const me = selfOwner('worker');
  assert.equal(tryLock(lock, me), 'acquired');
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).token, me.token);
  assert.equal(existsSync(breaker), false);
});

test('锁:三方竞态——A 看到陈旧锁 X,拿到短锁前 B 已换成自己的活锁:A 重新核对后什么也不移(锁文件 ctime 不变,不留中间文件)', T, (t) => {
  const h = makeEnv(t);
  const dir = join(h.dir, 'lockdir');
  mkdirSync(dir);
  const lock = join(dir, 'worker.lock');
  const b = selfOwner('worker'); // B:活着(本进程,启动时间相符)
  writeFileSync(lock, JSON.stringify(b));
  const before = statSync(lock);
  const a = selfOwner('worker');
  assert.equal(breakStale(lock, 'X-stale', a), 'changed', '令牌已不是 A 看到的陈旧令牌');
  // B 的锁里恰好仍是陈旧令牌、但持有者活着(例如 pid 被复用后又判活):也不移
  const reused = { ...b, token: 'X-stale' };
  writeFileSync(lock, JSON.stringify(reused));
  const before2 = statSync(lock);
  assert.equal(breakStale(lock, 'X-stale', a), 'changed', '持有者不再判为 dead');
  const after = statSync(lock);
  assert.equal(after.ctimeMs, before2.ctimeMs, 'rename 会改 ctime;没有被移开过');
  assert.equal(after.ino, before2.ino);
  assert.notEqual(before.ino, undefined);
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).token, 'X-stale');
  assert.deepEqual(readdirSync(dir).filter((n) => n !== 'worker.lock'), [], '没有 .aside/.stolen/.break 留下');
  // 锁已换成另一个(也已死的)令牌:不是 A 看到的那把,A 不碰它(交给下一次 tryLock 重新判断)
  writeFileSync(lock, JSON.stringify({ pid: 999999, start: 'x', token: 'Y-other' }));
  const before3 = statSync(lock);
  assert.equal(breakStale(lock, 'X-stale', a), 'changed');
  assert.equal(statSync(lock).ctimeMs, before3.ctimeMs, '令牌不符:没有被挪动过');
  assert.deepEqual(readdirSync(dir).filter((n) => n !== 'worker.lock'), []);
  // 真正陈旧(令牌相符、持有者已死)才移开
  writeFileSync(lock, JSON.stringify({ pid: 999999, start: 'x', token: 'X-stale' }));
  assert.equal(breakStale(lock, 'X-stale', a), 'retry');
  assert.equal(existsSync(lock), false);
  assert.deepEqual(readdirSync(dir), []);
});

test('ps 失败的各种形状都算判断不了:退出 1 但 stderr 有字不算「进程不在」;自己的启动时间读失败不缓存;没有启动时间的活 pid 不接管', T, (t) => {
  const h = makeEnv(t);
  const dir = join(h.dir, 'lockdir');
  mkdirSync(dir);
  const bin = join(h.dir, 'ps1bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'ps'), '#!/bin/sh\necho "ps: sysctl failed (fake)" >&2\nexit 1\n', { mode: 0o755 });
  const lock = join(dir, 'worker.lock');
  const live = selfOwner('worker');
  assert.ok(live.start, '换掉 ps 之前读到了启动时间');
  writeFileSync(lock, JSON.stringify(live));
  const path0 = process.env.PATH;
  process.env.PATH = `${bin}:${path0}`;
  try {
    assert.ok(procInfo(process.pid)?.error, '退出 1 + stderr:不是「没有这个进程」');
    assert.equal(ownerStatus(live), 'unknown');
    assert.equal(tryLock(lock, selfOwner('worker')), 'held');
    assert.equal(JSON.parse(readFileSync(lock, 'utf8')).token, live.token, '没有被接管');
  } finally { process.env.PATH = path0; }
  // 真实 ps:刚退出的(范围内的)pid 是退出 1 + 空输出 → 进程不在;pid 超出范围时 ps 在 stderr 报错 → 判断不了
  const gone = spawnSync('true').pid;
  assert.equal(procInfo(gone), null);
  // 「pid 超出范围 → ps 在 stderr 报错」只在 macOS 成立(pid 上限 99998);Linux 的 pid_max 通常是 4194304,
  // 999999 在范围内,ps 只是退出 1、无输出。所以这一条只在 macOS 上断言,其它平台明确跳过并说明。
  if (process.platform === 'darwin') {
    assert.ok(procInfo(999999)?.error, 'process id too large 不算「进程不在」(probe 先用 kill(0) 的 ESRCH 判死)');
  } else {
    t.diagnostic(`跳过「pid 超出范围时 ps 报错」的断言:依赖 macOS 的 pid 上限,当前平台 ${process.platform}`);
  }
  assert.equal(ownerStatus({ pid: process.pid, start: null, token: 'nostart' }), 'unknown', '没有启动时间、pid 还在:证明不了已死');
  assert.equal(ownerStatus({ pid: 999999, start: null, token: 'nostart' }), 'dead');
});

test('selfOwner:ps 失败时 start 为 null,且不把失败缓存下来(之后 ps 好了就读到)', T, (t) => {
  const h = makeEnv(t);
  const bin = join(h.dir, 'ps2bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'ps'), '#!/bin/sh\necho "ps: broken (fake)" >&2\nexit 2\n', { mode: 0o755 });
  const probe = (envPath) => spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { selfOwner } from ${JSON.stringify(new URL('./proc.mjs', import.meta.url).href)};
     const a = selfOwner('w'); process.env.PATH = ${JSON.stringify(process.env.PATH)}; const b = selfOwner('w');
     console.log(JSON.stringify([a.start, b.start]));`], { env: { ...process.env, PATH: envPath }, encoding: 'utf8' });
  const r = probe(`${bin}:${process.env.PATH}`);
  assert.equal(r.status, 0, r.stderr);
  const [a, b] = JSON.parse(r.stdout);
  assert.equal(a, null, 'ps 失败:start 为 null');
  assert.equal(typeof b, 'string', 'ps 恢复后:读到启动时间(失败没被缓存)');
  assert.ok(b.length > 0);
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

test('收紧权限失败不静默:记进 attention.log;tighten 返回失败清单', T, (t) => {
  const h = makeEnv(t);
  const { dir } = registerEvent({ event: 'ev-chmodfail', task: 'ev-chmodfail', route: 'none', poll: 'report', report: join(h.dir, 'r.md'), max_minutes: '1' }, h.root);
  const real = fs.chmodSync;
  fs.chmodSync = (p, ...rest) => { if (String(p).endsWith('config.json')) { const e = new Error('EPERM (injected)'); e.code = 'EPERM'; throw e; } return real(p, ...rest); };
  syncBuiltinESMExports();
  try {
    assert.deepEqual(tighten(dir).map((f) => f.error), ['EPERM']);
    registerEvent({ event: 'ev-chmodfail', task: 'ev-chmodfail', route: 'none', poll: 'report', report: join(h.dir, 'r.md'), max_minutes: '1' }, h.root);
  } finally { fs.chmodSync = real; syncBuiltinESMExports(); }
  assert.match(readFileSync(join(h.root, 'attention.log'), 'utf8'), /ev-chmodfail tighten-failed .*config\.json:EPERM/);
});

test('根目录收紧权限失败:记进 <根目录>/attention.log(status 读的位置),不写到根目录的上一级', T, (t) => {
  const h = makeEnv(t);
  const args = { event: 'ev-rootchmod', task: 'ev-rootchmod', route: 'none', poll: 'report', report: join(h.dir, 'r.md'), max_minutes: '1' };
  registerEvent(args, h.root);
  const real = fs.chmodSync;
  fs.chmodSync = (p, ...rest) => { if (String(p) === h.root) { const e = new Error('EPERM (injected)'); e.code = 'EPERM'; throw e; } return real(p, ...rest); };
  syncBuiltinESMExports();
  try { registerEvent(args, h.root); } finally { fs.chmodSync = real; syncBuiltinESMExports(); }
  assert.match(readFileSync(join(h.root, 'attention.log'), 'utf8'), /\(root\) tighten-failed .*listeners:EPERM/);
  assert.equal(existsSync(join(h.dir, 'attention.log')), false, '上一级没有 attention.log');
  // status 把根目录的问题报出来,并指向这个 attention.log
  chmodSync(h.root, 0o755);
  const st = h.cli(['status']);
  assert.equal(st.code, 3, st.out);
  assert.match(st.out, /^attention root-insecure \(root\) why=mode-755,see-.*attention\.log/m);
});

test('原子写:写到一半崩溃(注入:写出一半后抛错),目标文件仍是旧的完整内容,不会是半截', (t) => {
  const h = makeEnv(t);
  const target = join(h.dir, 'status.json');
  writeFileSync(target, JSON.stringify({ state: 'polling' }));
  const real = fs.writeFileSync;
  fs.writeFileSync = (p, data, ...rest) => { real(p, String(data).slice(0, 10), ...rest); throw new Error('crash mid write (injected)'); };
  syncBuiltinESMExports();
  try { assert.throws(() => atomicWrite(target, JSON.stringify({ state: 'ready', message: '新的完整内容(虚构)' })), /injected/); }
  finally { fs.writeFileSync = real; syncBuiltinESMExports(); }
  assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { state: 'polling' });
});

test('worker 在 rename 之前被杀(确定性注入:临时文件写全后、rename 前 SIGKILL):最终文件不出现、不会是半截;下一个 worker 清掉临时文件并完成', { timeout: 60000 }, async (t) => {
  const h = makeEnv(t);
  const ev = 'acc-midwrite';
  const r0 = h.cli(['start', '--event', ev, '--task', '写到一半被杀(虚构)', '--route', 'none', '--poll', 'codex-rollout', '--sessions-dir', h.sessions,
    '--interval', '0.05', '--max-minutes', '5']);
  assert.equal(r0.code, 0, r0.err);
  await until(() => h.workerPid(ev), 8000, 'first worker');
  process.kill(h.workerPid(ev), 'SIGKILL');
  const body = '| 步骤 | 结果 |\n' + '很长的证据(虚构)'.repeat(200_000) + '\nALL PASS';
  h.writeRollout('midwrite', [userPrompt(`Run ID: ${ev} | go`), taskComplete(body)]);
  const dir = h.eventDir(ev);
  const temps = (f) => readdirSync(dir).filter((n) => n.startsWith(`${f}.tmp-`));
  const intact = () => {
    for (const n of readdirSync(dir)) {
      if (n.includes('.tmp-') || n === 'waiters' || n.endsWith('.log')) continue;
      let text; try { text = readFileSync(join(dir, n), 'utf8'); } catch { continue; }
      if (n.endsWith('.json')) JSON.parse(text);
      if (n === 'notification.txt') assert.match(text, /----- 报告 -----/);
    }
  };
  const crashAt = async (file) => {
    const w = h.spawnNode(LISTEN, ['run', '--event-dir', dir], { DEAL_FLOW_LISTENER_TEST_CRASH_BEFORE_RENAME: file });
    const r = await w.done;
    assert.equal(r.sig, 'SIGKILL', `在 ${file} 的 rename 前被杀:${w.errText}`);
    assert.equal(temps(file).length, 1, `${file} 的临时文件写全了还留着`);
    assert.equal(readFileSync(join(dir, temps(file)[0]), 'utf8').length > 0, true);
    assert.equal(existsSync(join(dir, file)), false, `${file} 没有出现(不会是半截)`);
    intact();
  };
  await crashAt('poll-result.json');
  await crashAt('notification.txt');
  assert.equal(h.json(ev, 'poll-result.json').message, body, '上一轮已完成的文件是完整的');
  const last = h.spawnNode(LISTEN, ['run', '--event-dir', dir]);
  await last.done;
  intact();
  assert.deepEqual(readdirSync(dir).filter((n) => n.includes('.tmp-')), [], '被杀的 worker 留下的临时文件由下一个 worker 清掉');
  assert.equal(h.json(ev, 'poll-result.json').message, body);
  assert.match(h.text(ev, 'notification.txt'), /Verdict: ALL PASS/);
});

test('prune(orca-terminal):回执的 cwd 也要和登记的目的地一致;送达时间按路线取 sent_at(不看 delivered_at)', T, async (t) => {
  const h = makeEnv(t);
  h.patchOrca({ screens: { [h.terminal.handle]: claudeScreen('❯ ') } });
  const evs = ['ev-o-old', 'ev-o-cwd', 'ev-o-recent'];
  for (const ev of evs) {
    const rep = join(h.dir, `${ev}.md`);
    assert.equal(h.cli(reportArgs(h, ev, rep, [...orcaRoute(h), '--max-minutes', '1', ...TYPING_FAST])).code, 0);
    writeFileSync(rep, `结论\nReport-Task: ${ev}\n`);
  }
  await until(() => evs.every((ev) => statusIs(h, ev, 'delivered')), 10000, 'all delivered');
  await until(() => evs.every((ev) => !h.workerPid(ev) || workerState(h.eventDir(ev)) === 'dead'), 8000, 'workers exited');
  const old = new Date(Date.now() - 40 * 86400000).toISOString();
  const now = new Date().toISOString();
  const real = (ev) => h.json(ev, 'receipt.json');
  writeFileSync(h.file('ev-o-old', 'receipt.json'), JSON.stringify({ ...real('ev-o-old'), sent_at: old }));
  writeFileSync(h.file('ev-o-cwd', 'receipt.json'), JSON.stringify({ ...real('ev-o-cwd'), sent_at: old, cwd: join(h.dir, 'elsewhere') }));
  writeFileSync(h.file('ev-o-recent', 'receipt.json'), JSON.stringify({ ...real('ev-o-recent'), sent_at: now, delivered_at: old }));
  const r = h.cli(['prune', '--older-than', '30']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(evs.filter((e) => existsSync(h.eventDir(e))), ['ev-o-cwd', 'ev-o-recent']);
});

test('登记时同步的 Orca 查询很慢:候选会话的时间下限取在查询之后、发布之前(不早于查询结束)', T, async (t) => {
  const h = makeEnv(t);
  h.patchOrca({ listDelayMs: 1500 });
  const t0 = Date.now();
  const r = h.cli(['start', '--event', 'ev-slowreg', '--task', 'ev-slowreg', '--poll', 'codex-rollout', '--sessions-dir', h.sessions,
    ...orcaRoute(h), '--max-minutes', '0.05', ...FAST]);
  assert.equal(r.code, 0, r.err);
  const c = h.json('ev-slowreg', 'config.json');
  assert.ok(c.poll.since_ms >= t0 + 1400, `since_ms ${c.poll.since_ms - t0}ms after start`);
  assert.ok(c.created_ms >= t0 + 1400);
  assert.equal(c.created_at, new Date(c.created_ms).toISOString());
  await until(() => h.workerPid('ev-slowreg'), 8000, 'worker');
  process.kill(h.workerPid('ev-slowreg'), 'SIGKILL');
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

test('等待者的 stdout 被提前关掉:不写回执、不标已送达、退出 5;通知仍在事件目录,再 wait 能取回', T, async (t) => {
  const h = makeEnv(t);
  const ev = 'ev-closedout';
  const rep = join(h.dir, 'r.md');
  const waiter = h.spawnCli(reportArgs(h, ev, rep, ['--route', 'exit-notify', '--max-minutes', '1']));
  waiter.stdout.destroy();
  await until(() => h.has(ev, 'config.json') && h.waiterFiles(ev) === 1, 8000, 'waiter registered');
  writeFileSync(rep, '结论(虚构)\nReport-Task: ev-closedout\n');
  const { code } = await waiter.done;
  assert.equal(code, 5, waiter.errText);
  assert.match(waiter.errText, /not marked delivered/);
  assert.equal(h.has(ev, 'receipt.json'), false);
  assert.notEqual(h.status(ev).state, 'delivered');
  const w = h.cli(['wait', '--event', ev]);
  assert.equal(w.code, 0, w.err);
  assert.match(w.out, /Report-Task: ev-closedout/);
  assert.equal(h.status(ev).state, 'delivered');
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

test('cancel:取消后 worker 停下;status 列为 unacked(不是警报)直到 ack;同一 ID 再 start 被拒绝', T, async (t) => {
  const h = makeEnv(t);
  const args = reportArgs(h, 'ev-cancel', join(h.dir, 'never.md'), ['--route', 'none', '--max-minutes', '1']);
  assert.equal(h.cli(args).code, 0);
  await until(() => h.workerPid('ev-cancel'), 8000, 'worker');
  const pid = h.workerPid('ev-cancel');
  assert.equal(h.cli(['cancel', '--event', 'ev-cancel']).code, 0);
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 8000, 'worker gone');
  const s1 = h.cli(['status']);
  assert.equal(s1.code, 0, s1.out);
  assert.match(s1.out, /^unacked cancelled ev-cancel/m);
  assert.equal(h.cli(args).code, 4);
  assert.equal(h.cli(['ack', '--event', 'ev-cancel']).code, 0);
  assert.doesNotMatch(h.cli(['status']).out, /ev-cancel/);
});

test('prune:只删超期的「已 ack」与「已送达(回执结构完整且路线一致)」;取消未 ack、不确定送达、回执不合法、未 ack 就绪、刚 ack 的都保留', T, async (t) => {
  const h = makeEnv(t);
  const none = ['ev-acked', 'ev-recent', 'ev-ready', 'ev-cancelled', 'ev-uncertain', 'ev-wrongroute'];
  for (const ev of none) assert.equal(h.cli(reportArgs(h, ev, join(h.dir, `${ev}.md`), ['--route', 'none', '--max-minutes', '0.005'])).code, 0);
  // exit-notify:start 自己当等待者,到时限后打印通知并写真实回执
  for (const ev of ['ev-delivered', 'ev-badreceipt']) {
    const r = h.cli(reportArgs(h, ev, join(h.dir, `${ev}.md`), ['--route', 'exit-notify', '--max-minutes', '0.005']));
    assert.equal(r.code, 0, r.err);
    assert.equal(h.status(ev).state, 'delivered');
  }
  const evs = [...none, 'ev-delivered', 'ev-badreceipt'];
  await until(() => evs.every((e) => h.has(e, 'notification.txt')), 8000, 'all timed out');
  const old = new Date(Date.now() - 40 * 86400000).toISOString();
  assert.equal(h.cli(['ack', '--event', 'ev-acked']).code, 0);
  assert.equal(h.cli(['ack', '--event', 'ev-recent']).code, 0);
  writeFileSync(h.file('ev-acked', 'ack.json'), JSON.stringify({ acked_at: old }));
  const real = h.json('ev-delivered', 'receipt.json');
  writeFileSync(h.file('ev-delivered', 'receipt.json'), JSON.stringify({ ...real, delivered_at: old }));
  writeFileSync(h.file('ev-badreceipt', 'receipt.json'), JSON.stringify({ route: 'exit-notify', delivered_at: old })); // 缺 waiter_pid
  writeFileSync(h.file('ev-wrongroute', 'receipt.json'), JSON.stringify({ route: 'orca-terminal', delivered_at: old, waiter_pid: 1 })); // 路线对不上
  writeFileSync(h.file('ev-wrongroute', 'status.json'), JSON.stringify({ event: 'ev-wrongroute', state: 'delivered', updated_at: old }));
  writeFileSync(h.file('ev-cancelled', 'cancel.json'), JSON.stringify({ at: old, reason: '虚构' }));
  writeFileSync(h.file('ev-uncertain', 'send-attempt.json'), JSON.stringify({ at: old }));
  writeFileSync(h.file('ev-uncertain', 'receipt.json'), JSON.stringify({ delivered_at: old })); // 不合法的回执(没有 route)
  writeFileSync(h.file('ev-uncertain', 'status.json'), JSON.stringify({ event: 'ev-uncertain', state: 'delivered', updated_at: old }));
  writeFileSync(join(h.root, 'attention.log'), `${old} ev-x 旧的\n${new Date().toISOString()} ev-y 新的\n`);
  const dry = h.cli(['prune', '--older-than', '30', '--dry-run']);
  assert.equal(dry.code, 0, dry.err);
  assert.equal(evs.every((e) => existsSync(h.eventDir(e))), true, 'dry-run 什么也不删');
  const r = h.cli(['prune', '--older-than', '30']);
  assert.equal(r.code, 0, r.err);
  const left = evs.filter((e) => existsSync(h.eventDir(e)));
  assert.deepEqual(left, ['ev-recent', 'ev-ready', 'ev-cancelled', 'ev-uncertain', 'ev-wrongroute', 'ev-badreceipt']);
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
  // worker 启动时和第一轮轮询各写一次 polling,可能覆盖手写的 sending(CI 上出现过)。
  // 不靠固定等待:反复写 sending,直到它在三个轮询间隔(间隔 0.05s)之后仍然是 sending
  await until(async () => {
    writeFileSync(h.file('ev-sending', 'status.json'), JSON.stringify({ event: 'ev-sending', state: 'sending', phase: 'gate' }));
    await sleep(150);
    return statusIs(h, 'ev-sending', 'sending');
  }, 8000, 'sending 不再被 worker 覆盖');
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
  for (const bad of ['', '  ', '-1', '2.5']) {
    h.patchOrca({ noCursor: false, cursorOverride: bad });
    const r = h.cli(args);
    assert.equal(r.code, 2, `游标 ${JSON.stringify(bad)}: ${r.err}`);
    assert.equal(existsSync(h.eventDir('ev-idle')), false);
  }
  const o0 = h.orca(); delete o0.cursorOverride; h.setOrca(o0);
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
