// cua-bounded.mjs 端到端测试:真的跑脚本,用假的 cua-driver(CUA_DRIVER_BIN)与临时状态目录,只看磁盘与退出码。
// 每次 run() 都断言:调用的子命令都在白名单里、每次 call 都带 --socket(成功、失败、回滚分支都查)。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync, copyFileSync, mkdirSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isTempVaultTitle, parseStatus } from './cua-bounded.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, 'cua-bounded.mjs');
const FAKE_SRC = join(here, 'fixtures/fake-cua-driver.mjs');
const VAULT_WIN = { window_id: 1, pid: 10, app_name: 'Obsidian', title: 'Fake Note - vault - Obsidian 1.15.1' };
const OTHER_WIN = { window_id: 2, pid: 10, app_name: 'Obsidian', title: 'Secret Plan - Obsidian_2026 - Obsidian 1.15.1' };
const ALLOWED = new Set(['status', 'stop', 'serve', 'permissions', 'call']);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

function assertWhitelisted(calls) {
  for (const c of calls) {
    assert.ok(ALLOWED.has(c[0]), `不允许的调用:${c.join(' ')}`);
    if (c[0] === 'call') { assert.equal(c[1], 'list_windows', c.join(' ')); assert.ok(c.includes('--socket'), `call 没带 --socket:${c.join(' ')}`); }
    if (c[0] === 'permissions') assert.equal(c[1], 'status');
  }
}

function env(t, state = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cua-bounded-'));
  const fake = join(dir, 'fake-cua-driver.mjs');
  copyFileSync(FAKE_SRC, fake);
  chmodSync(fake, 0o755);
  const stateFile = join(dir, 'fake.json');
  const stateDir = join(dir, 'state');
  const manifest = join(dir, 'm.yaml');
  writeFileSync(manifest, 'version: 3\n');
  writeFileSync(stateFile, JSON.stringify({ windows: [VAULT_WIN], ...state }));
  const sock = join(stateDir, 'cua.sock');
  const read = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  const write = (s) => writeFileSync(stateFile, JSON.stringify(s));
  t.after(() => {
    const pid = existsSync(stateFile) ? read().servePid : undefined;
    if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  });
  const run = (args, extraEnv = {}) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], {
      encoding: 'utf8', env: { ...process.env, CUA_DRIVER_BIN: fake, FAKE_CUA_STATE: stateFile, ...extraEnv },
    });
    if (existsSync(stateFile)) assertWhitelisted(read().calls ?? []);
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const cmd = (c, ...more) => run([c, '--state-dir', stateDir, '--manifest', manifest, '--start-timeout-s', '2', '--stop-timeout-s', '1', '--driver-timeout-s', '1', ...more]);
  const setDaemon = (k, d) => { const s = read(); s.daemons = { ...(s.daemons ?? {}), [k]: d }; write(s); };
  const patch = (p) => write({ ...read(), ...p });
  const record = join(stateDir, 'bounded-start.json');
  return { dir, fake, stateDir, sock, manifest, record, read, patch, run, cmd, setDaemon };
}

const T = { timeout: 60000 };

// ---------- 纯函数 ----------

test('标题判断:锚定结尾、拒绝真实库名、笔记名含 " - vault - " 不受骗', () => {
  for (const ok of ['Fake Note - vault - Obsidian 1.15.1', 'Fake Note - vault - Obsidian', 'a - vault - b - vault - Obsidian v1.16.0']) assert.equal(isTempVaultTitle(ok), true, ok);
  for (const bad of ['X - vault - Obsidian - 真实库 - Obsidian 1.15.1', 'X - vault - Obsidian - 真实库 - Obsidian', 'a - vault - b - realvault - Obsidian 1.15.1',
    'Obsidian_2026 - vault - Obsidian 1.15.1', 'obsidian-vault - vault - Obsidian', 'Fake - myvault - Obsidian 1.15.1', 'vault - Obsidian', '']) {
    assert.equal(isTempVaultTitle(bad), false, bad);
  }
});

test('status 三态:只有明确的 not running + 退出码 1 才算 not-running', () => {
  assert.equal(parseStatus(1, 'Cua Driver daemon is not running').state, 'not-running');
  assert.equal(parseStatus(0, 'Cua Driver daemon is not running').state, 'unknown');
  assert.equal(parseStatus(null, '').state, 'unknown');
  assert.equal(parseStatus(3, 'internal error').state, 'unknown');
  assert.equal(parseStatus(0, '¿qué?').state, 'unknown');
  assert.equal(parseStatus(0, 'Cua Driver daemon is running\n  permission mode: bounded').state, 'running');
});

// ---------- 用法 ----------

test('用法错误退出码 2:不认识的子命令、Infinity/0 秒、空路径、清单是目录', T, (t) => {
  const h = env(t);
  assert.equal(h.cmd('launch').code, 2);
  for (const v of ['Infinity', '0', '-1', 'abc', '601']) assert.equal(h.cmd('start', '--start-timeout-s', v).code, 2, v);
  assert.equal(h.run(['check', '--state-dir', '', '--manifest', h.manifest]).code, 2);
  assert.equal(h.run(['check', '--state-dir', h.stateDir, '--manifest', h.dir]).code, 2);
  assert.equal(h.read().calls, undefined, '用法错误时不调用 cua-driver');
});

test('设了 CUA_DRIVER_BIN 却没给 --state-dir(或给的是默认目录)时拒绝', T, (t) => {
  const h = env(t);
  assert.equal(h.run(['start', '--manifest', h.manifest]).code, 2);
  const home = join(h.dir, 'home');
  mkdirSync(home);
  assert.equal(h.run(['start', '--manifest', h.manifest, '--state-dir', join(home, '.deal-flow/cua')], { HOME: home }).code, 2);
  assert.equal(h.read().calls, undefined);
});

// ---------- check ----------

test('check:全部满足时通过;受限守护进程没跑时窗口检查标 SKIP 且不调用 list_windows;输出标 driver: custom', T, (t) => {
  const h = env(t);
  const r = h.cmd('check');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /SKIP R5/);
  assert.match(r.out, /driver: custom/);
  assert.match(r.out, /sha256=[0-9a-f]{64}/);
  assert.equal(h.read().calls.some((c) => c[0] === 'call'), false);
});

test('check:cua-driver 不存在时失败', T, (t) => {
  const h = env(t);
  const r = h.run(['check', '--state-dir', h.stateDir, '--manifest', h.manifest], { CUA_DRIVER_BIN: join(h.dir, 'no-such-driver') });
  assert.equal(r.code, 1);
  assert.match(r.out, /cua-driver 不存在/);
});

test('check:没有辅助功能或屏幕录制权限时失败', T, (t) => {
  for (const permissions of [{ accessibility: false, screen_recording: true }, { accessibility: true, screen_recording: false }]) {
    const h = env(t, { permissions });
    const r = h.cmd('check');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /缺少权限/);
  }
});

test('check:清单文件不存在时失败', T, (t) => {
  const h = env(t);
  rmSync(h.manifest);
  const r = h.cmd('check');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /清单不存在/);
});

test('check:默认 socket 状态判断不了(超时、非零退出、输出认不出)时失败;受限 socket 判断不了也失败', T, (t) => {
  for (const mode of ['timeout', 'error', 'garbled']) {
    const h = env(t, { statusMode: { default: mode } });
    const r = h.cmd('check');
    assert.equal(r.code, 1, `${mode}: ${r.out}`);
    assert.match(r.out, /无法确认默认 socket/);
  }
  const h = env(t);
  h.patch({ statusMode: { [h.sock]: 'garbled' } });
  const r = h.cmd('check');
  assert.equal(r.code, 1);
  assert.match(r.out, /状态 unknown/);
});

test('check:受限守护进程在跑时做窗口检查,之后再查一次默认 socket', T, (t) => {
  const h = env(t);
  assert.equal(h.cmd('start').code, 0);
  const n = h.read().calls.length;
  assert.equal(h.cmd('check').code, 0);
  const after = h.read().calls.slice(n);
  const iCall = after.findIndex((c) => c[0] === 'call');
  assert.ok(iCall >= 0);
  assert.ok(after.slice(iCall + 1).some((c) => c[0] === 'status' && !c.includes('--socket')), 'list_windows 之后要再查默认 socket');
});

// ---------- start ----------

test('start:默认 socket 上有守护进程,或状态判断不了时拒绝启动,不调用 serve', T, (t) => {
  for (const state of [{ daemons: { default: { mode: 'standard' } } }, { statusMode: { default: 'timeout' } }, { statusMode: { default: 'error' } }]) {
    const h = env(t, state);
    const r = h.cmd('start');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /拒绝启动/);
    assert.match(r.out, state.daemons ? /默认 socket 上有守护进程在跑/ : /无法确认默认 socket/);
    assert.equal(h.read().calls.some((c) => c[0] === 'serve'), false);
  }
});

test('start:正常启动——bounded、窗口唯一,写启动记录(0600)、状态目录 0700;serve 参数完整', T, (t) => {
  const h = env(t, { serve: { mode: 'bounded', sha: 'abc123' } });
  const r = h.cmd('start');
  assert.equal(r.code, 0, r.out);
  const serve = h.read().calls.find((c) => c[0] === 'serve');
  for (const a of ['--permission-mode', 'bounded', '--capability-manifest', h.manifest, '--approve-capability-manifest', '--socket', h.sock, '--pid-file']) {
    assert.ok(serve.includes(a), `serve 缺参数 ${a}`);
  }
  const rec = JSON.parse(readFileSync(h.record, 'utf8'));
  assert.equal(rec.daemonManifestSha256, 'abc123');
  assert.match(rec.manifestSha256, /^[0-9a-f]{64}$/);
  assert.equal(statSync(h.stateDir).mode & 0o777, 0o700);
  assert.equal(statSync(h.record).mode & 0o777, 0o600);
  assert.equal(statSync(join(h.stateDir, 'serve.log')).mode & 0o777, 0o600);
});

test('start:状态目录或 serve.log 是符号链接时拒绝', T, (t) => {
  const h = env(t);
  const real = join(h.dir, 'elsewhere');
  mkdirSync(real);
  symlinkSync(real, h.stateDir);
  assert.equal(h.cmd('start').code, 1);
  assert.equal(h.read().calls.some((c) => c[0] === 'serve'), false);

  const h2 = env(t);
  mkdirSync(h2.stateDir);
  symlinkSync(join(h2.dir, 'target.log'), join(h2.stateDir, 'serve.log'));
  assert.equal(h2.cmd('start').code, 1);
  assert.equal(existsSync(join(h2.dir, 'target.log')), false, '不能跟随符号链接写日志');
});

test('start:启动后模式不是 bounded 时回滚,两边都停、不留启动记录与 pid 文件', T, (t) => {
  for (const serve of [{ mode: 'standard' }, { mode: 'unrestricted' }, { mode: 'bounded', manifestValid: false }]) {
    const h = env(t, { serve });
    const r = h.cmd('start');
    assert.equal(r.code, 1, `${JSON.stringify(serve)}: ${r.out}`);
    assert.deepEqual(h.read().daemons, {}, '必须回滚(停掉)');
    assert.equal(existsSync(h.record), false);
    assert.match(r.out, /已确认停掉/);
  }
});

test('start:窗口数不是 1、或标题欺骗时回滚,只报数量不报标题', T, (t) => {
  const spoof = { window_id: 5, pid: 10, title: 'X - vault - Obsidian - Obsidian_2026 - Obsidian 1.15.1' };
  for (const windows of [[], [VAULT_WIN, OTHER_WIN], [OTHER_WIN], [spoof]]) {
    const h = env(t, { windows });
    const r = h.cmd('start');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, new RegExp(`窗口数=${windows.length}`));
    assert.doesNotMatch(r.out, /Secret Plan|Obsidian_2026|X - vault/);
    assert.deepEqual(h.read().daemons, {}, '必须回滚');
  }
});

test('start:list_windows 出错时失败且不回显它的输出(其中可能有标题)', T, (t) => {
  const h = env(t, { listError: 'Permission denied: window "Secret Plan - Obsidian_2026 - Obsidian" expired' });
  const r = h.cmd('start');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /list_windows 调用失败/);
  assert.doesNotMatch(r.out, /Secret Plan|Obsidian_2026|expired/);
});

test('start:窗口检查忽略共享指示器,兼容数组与 structuredContent 形状', T, (t) => {
  const share = { window_id: 3, pid: 10, title: '', kind: 'window_sharing_indicator' };
  for (const windowsShape of ['array', 'structured']) {
    const h = env(t, { windowsShape, windows: [VAULT_WIN, share] });
    const r = h.cmd('start');
    assert.equal(r.code, 0, `${windowsShape}: ${r.out}`);
  }
});

test('start:启动后默认 socket 上冒出守护进程时回滚,两边(含默认 socket 上的无限制守护进程)都停掉', T, (t) => {
  const h = env(t, { serve: { mode: 'bounded', alsoDefault: true } });
  const r = h.cmd('start');
  assert.equal(r.code, 1, r.out);
  assert.equal(h.read().daemons[h.sock], undefined);
  assert.equal(h.read().daemons.default, undefined, '默认 socket 上的无限制守护进程也要停掉');
});

test('start:回滚时停不掉就报「停止未确认」,不说已停掉', T, (t) => {
  const h = env(t, { serve: { mode: 'standard' } });
  h.patch({ stopFails: [h.sock] });
  const r = h.cmd('start');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /停止未确认/);
  assert.doesNotMatch(r.out, /已确认停掉/);
});

test('start:启动超时时杀掉后台 serve 子进程并回滚', T, (t) => {
  const h = env(t, { serve: { hang: true } });
  const r = h.cmd('start');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /内没起来/);
  const pid = h.read().servePid;
  assert.ok(pid, 'serve 应该被调用');
  assert.equal(alive(pid), false, '后台 serve 子进程必须被杀掉');
  assert.match(r.out, /已确认停掉/);
});

test('start:受限 socket 上已有非 bounded 守护进程时停掉它并失败,不调用 serve', T, (t) => {
  const h = env(t);
  h.setDaemon(h.sock, { mode: 'standard' });
  const r = h.cmd('start');
  assert.equal(r.code, 1, r.out);
  assert.equal(h.read().calls.some((c) => c[0] === 'serve'), false);
  assert.equal(h.read().daemons[h.sock], undefined);
});

test('start:已有 bounded 守护进程且启动记录一致时只核对,不重起、不覆盖记录', T, (t) => {
  const h = env(t);
  assert.equal(h.cmd('start').code, 0);
  const before = readFileSync(h.record, 'utf8');
  const n = h.read().calls.filter((c) => c[0] === 'serve').length;
  const r = h.cmd('start');
  assert.equal(r.code, 0, r.out);
  assert.equal(h.read().calls.filter((c) => c[0] === 'serve').length, n);
  assert.equal(readFileSync(h.record, 'utf8'), before);
});

test('start:沿用已有守护进程后窗口检查不过时回滚,并删掉旧启动记录', T, (t) => {
  const h = env(t);
  assert.equal(h.cmd('start').code, 0);
  assert.ok(existsSync(h.record));
  h.patch({ windows: [] });
  const r = h.cmd('start');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /只做核对/);
  assert.deepEqual(h.read().daemons, {});
  assert.equal(existsSync(h.record), false, '回滚要删启动记录');
});

test('start:已有 bounded 守护进程但没有记录、记录损坏、清单变了、哈希变了时停掉重起', T, (t) => {
  const cases = {
    'no record': (h) => rmSync(h.record),
    corrupt: (h) => writeFileSync(h.record, '{oops'),
    'manifest changed': (h) => writeFileSync(h.manifest, 'version: 3\n# changed\n'),
    'daemon sha changed': (h) => h.setDaemon(h.sock, { mode: 'bounded', sha: 'beef' }),
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const h = env(t);
    assert.equal(h.cmd('start').code, 0);
    mutate(h);
    const r = h.cmd('start');
    assert.equal(r.code, 0, `${name}: ${r.out}`);
    assert.match(r.out, /将停掉重起/, name);
    assert.equal(h.read().calls.filter((c) => c[0] === 'serve').length, 2, `${name}: 应该重起`);
    const rec = JSON.parse(readFileSync(h.record, 'utf8'));
    assert.equal(rec.daemonManifestSha256, 'f00d', name);
  }
});

// ---------- stop ----------

test('stop:两个 socket 都停掉并确认 not running,删启动记录', T, (t) => {
  const h = env(t);
  assert.equal(h.cmd('start').code, 0);
  h.setDaemon('default', { mode: 'standard' });
  const r = h.cmd('stop');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(h.read().daemons, {});
  assert.match(r.out, /not running/);
  assert.equal(existsSync(h.record), false);
});

test('stop:任一边停不掉或状态判断不了就报「停止未确认」', T, (t) => {
  for (const which of ['default', 'bounded']) {
    const h = env(t, { daemons: { default: { mode: 'standard' } } });
    h.setDaemon(h.sock, { mode: 'bounded' });
    h.patch({ stopFails: [which === 'default' ? 'default' : h.sock] });
    const r = h.cmd('stop');
    assert.equal(r.code, 1, `${which}: ${r.out}`);
    assert.match(r.out, /停止未确认/);
  }
  const h = env(t, { statusMode: { default: 'error' } });
  const r = h.cmd('stop');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /停止未确认/);
});

// ---------- status ----------

test('status:受限 bounded + 默认 not running 时 0;默认在跑、状态判断不了时 1;两边都没跑时 0', T, (t) => {
  const h = env(t);
  assert.equal(h.cmd('status').code, 0, '两边都没跑');
  assert.equal(h.cmd('start').code, 0);
  const ok = h.cmd('status');
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /bounded/);
  h.setDaemon('default', { mode: 'standard' });
  assert.equal(h.cmd('status').code, 1);
  const h2 = env(t, { statusMode: { default: 'garbled' } });
  const r = h2.cmd('status');
  assert.equal(r.code, 1);
  assert.match(r.out, /无法确认/);
});

test('status:清单哈希与启动记录不同、启动记录损坏或缺失时失败', T, (t) => {
  const h = env(t, { serve: { mode: 'bounded', sha: 'aaa' } });
  assert.equal(h.cmd('start').code, 0);
  h.setDaemon(h.sock, { mode: 'bounded', sha: 'bbb' });
  assert.match(h.cmd('status').out, /哈希/);
  assert.equal(h.cmd('status').code, 1);
  h.setDaemon(h.sock, { mode: 'bounded', sha: 'aaa' });
  writeFileSync(h.record, '{oops');
  const r = h.cmd('status');
  assert.equal(r.code, 1);
  assert.match(r.out, /损坏/);
  rmSync(h.record);
  assert.equal(h.cmd('status').code, 1);
});
