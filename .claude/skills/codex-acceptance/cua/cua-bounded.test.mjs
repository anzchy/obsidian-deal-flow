// cua-bounded.mjs 端到端测试:真的跑脚本,用假的 cua-driver(CUA_DRIVER_BIN)与临时状态目录,只看磁盘与退出码。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, 'cua-bounded.mjs');
const FAKE = join(here, 'fixtures/fake-cua-driver.mjs');
const VAULT_WIN = { window_id: 1, pid: 10, app_name: 'Obsidian', title: 'Fake Note - vault - Obsidian' };
const OTHER_WIN = { window_id: 2, pid: 10, app_name: 'Obsidian', title: 'Secret Plan - realvault - Obsidian' };
const ALLOWED = new Set(['status', 'stop', 'serve', 'permissions', 'call']);

function env(t, state = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cua-bounded-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  chmodSync(FAKE, 0o755);
  const stateFile = join(dir, 'fake.json');
  const stateDir = join(dir, 'state');
  const manifest = join(dir, 'm.yaml');
  writeFileSync(manifest, 'version: 3\n');
  writeFileSync(stateFile, JSON.stringify({ windows: [VAULT_WIN], ...state }));
  const sock = join(stateDir, 'cua.sock');
  const read = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  const run = (...args) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args, '--state-dir', stateDir, '--manifest', manifest, '--start-timeout-s', '3'], {
      encoding: 'utf8', env: { ...process.env, CUA_DRIVER_BIN: FAKE, FAKE_CUA_STATE: stateFile },
    });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const setDaemon = (k, d) => { const s = read(); s.daemons = { ...(s.daemons ?? {}), [k]: d }; writeFileSync(stateFile, JSON.stringify(s)); };
  return { dir, stateDir, sock, manifest, read, run, setDaemon };
}

const T = { timeout: 30000 };

test('脚本只调用白名单子命令,不调用任何动界面的工具;输出标明 driver: custom', T, (t) => {
  const h = env(t);
  for (const c of ['check', 'start', 'status', 'stop']) h.run(c);
  const calls = h.read().calls;
  assert.ok(calls.length > 0);
  for (const c of calls) {
    assert.ok(ALLOWED.has(c[0]), `不允许的调用:${c.join(' ')}`);
    if (c[0] === 'call') assert.equal(c[1], 'list_windows');
    if (c[0] === 'permissions') assert.equal(c[1], 'status');
  }
  assert.match(h.run('status').out, /driver: custom/);
});

test('check:全部满足时通过;受限守护进程没跑时窗口检查标「未执行」且不直接调用 list_windows', T, (t) => {
  const h = env(t);
  const r = h.run('check');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /未执行/);
  assert.equal(h.read().calls.some((c) => c[0] === 'call'), false);
  assert.match(r.out, /sha256/);
});

test('check:cua-driver 不存在时失败', T, (t) => {
  const h = env(t);
  const r = spawnSync(process.execPath, [SCRIPT, 'check', '--state-dir', h.stateDir, '--manifest', h.manifest], {
    encoding: 'utf8', env: { ...process.env, CUA_DRIVER_BIN: join(h.dir, 'no-such-driver') },
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /cua-driver 不存在/);
});

test('check:没有辅助功能或屏幕录制权限时失败', T, (t) => {
  for (const permissions of [{ accessibility: false, screen_recording: true }, { accessibility: true, screen_recording: false }]) {
    const h = env(t, { permissions });
    const r = h.run('check');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /权限/);
  }
});

test('check:清单文件不存在时失败', T, (t) => {
  const h = env(t);
  rmSync(h.manifest);
  const r = h.run('check');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /清单/);
});

test('start:默认 socket 上有(无限制)守护进程时拒绝启动,不调用 serve,提示先 stop', T, (t) => {
  const h = env(t, { daemons: { default: { mode: 'standard' } } });
  const r = h.run('start');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /stop/);
  assert.equal(h.read().calls.some((c) => c[0] === 'serve'), false);
  assert.equal(h.read().daemons[h.sock], undefined);
});

test('start:正常启动——bounded、窗口唯一,写启动记录;serve 参数完整', T, (t) => {
  const h = env(t, { serve: { mode: 'bounded', sha: 'abc123' } });
  const r = h.run('start');
  assert.equal(r.code, 0, r.out);
  const serve = h.read().calls.find((c) => c[0] === 'serve');
  for (const a of ['--permission-mode', 'bounded', '--capability-manifest', h.manifest, '--approve-capability-manifest', '--socket', h.sock, '--pid-file']) {
    assert.ok(serve.includes(a), `serve 缺参数 ${a}`);
  }
  assert.equal(h.read().daemons[h.sock].mode, 'bounded');
  const rec = JSON.parse(readFileSync(join(h.stateDir, 'bounded-start.json'), 'utf8'));
  assert.equal(rec.daemonManifestSha256, 'abc123');
  assert.match(rec.manifestSha256, /^[0-9a-f]{64}$/);
});

test('start:启动后模式不是 bounded 时停掉它并失败,不留启动记录', T, (t) => {
  for (const serve of [{ mode: 'standard' }, { mode: 'unrestricted' }, { mode: 'bounded', manifestValid: false }]) {
    const h = env(t, { serve });
    const r = h.run('start');
    assert.equal(r.code, 1, `${JSON.stringify(serve)}: ${r.out}`);
    assert.equal(h.read().daemons[h.sock], undefined, '必须回滚(停掉)');
    assert.ok(h.read().calls.some((c) => c[0] === 'stop' && c.includes(h.sock)));
    assert.equal(existsSync(join(h.stateDir, 'bounded-start.json')), false);
  }
});

test('start:Obsidian 窗口数不是 1 或不是 vault 时停掉并失败,只报数量不报其它窗口标题', T, (t) => {
  for (const windows of [[], [VAULT_WIN, OTHER_WIN], [OTHER_WIN]]) {
    const h = env(t, { windows });
    const r = h.run('start');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, new RegExp(`窗口数.*${windows.length}`));
    assert.doesNotMatch(r.out, /Secret Plan|realvault/);
    assert.equal(h.read().daemons[h.sock], undefined, '必须回滚');
  }
});

test('start:窗口检查忽略共享指示器,兼容数组形状;list_windows 出错时失败', T, (t) => {
  const h = env(t, { windowsShape: 'array', windows: [VAULT_WIN, { window_id: 3, pid: 10, title: '', kind: 'window_sharing_indicator' }] });
  assert.equal(h.run('start').code, 0);
  const h2 = env(t, { listError: 'Permission denied: authorization context expired' });
  const r = h2.run('start');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /authorization context expired/);
});

test('start:启动后默认 socket 上冒出守护进程时停掉受限守护进程并失败', T, (t) => {
  const h = env(t, { serve: { mode: 'bounded', alsoDefault: true } });
  const r = h.run('start');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /默认 socket/);
  assert.equal(h.read().daemons[h.sock], undefined);
});

test('start:受限 socket 上已有非 bounded 守护进程时停掉它并失败,不调用 serve;已有 bounded 的只做核对', T, (t) => {
  const h = env(t);
  h.setDaemon(h.sock, { mode: 'standard' });
  const r = h.run('start');
  assert.equal(r.code, 1, r.out);
  assert.equal(h.read().calls.some((c) => c[0] === 'serve'), false);
  assert.equal(h.read().daemons[h.sock], undefined, '占着受限 socket 的非 bounded 守护进程必须被停掉');

  const h2 = env(t);
  h2.setDaemon(h2.sock, { mode: 'bounded' });
  assert.equal(h2.run('start').code, 0);
  assert.equal(h2.read().calls.some((c) => c[0] === 'serve'), false);
});

test('stop:两个 socket 都停掉并确认 not running;有一边停不掉就失败', T, (t) => {
  const h = env(t, { daemons: { default: { mode: 'standard' } } });
  h.setDaemon(h.sock, { mode: 'bounded' });
  const r = h.run('stop');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(h.read().daemons, {});
  assert.match(r.out, /not running/);

  const h2 = env(t, { stopFails: ['default'], daemons: { default: { mode: 'standard' } } });
  const r2 = h2.run('stop');
  assert.equal(r2.code, 1, r2.out);
});

test('status:受限 socket bounded + 默认 socket not running 时 0;默认 socket 在跑时 1', T, (t) => {
  const h = env(t);
  assert.equal(h.run('start').code, 0);
  const ok = h.run('status');
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /bounded/);
  h.setDaemon('default', { mode: 'standard' });
  assert.equal(h.run('status').code, 1);
});

test('status:守护进程报告的清单哈希与启动记录不同时报警并失败', T, (t) => {
  const h = env(t, { serve: { mode: 'bounded', sha: 'aaa' } });
  assert.equal(h.run('start').code, 0);
  h.setDaemon(h.sock, { mode: 'bounded', sha: 'bbb' });
  const r = h.run('status');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /哈希/);
});

test('用法错误退出码 2', T, (t) => {
  const h = env(t);
  assert.equal(h.run('launch').code, 2);
});
