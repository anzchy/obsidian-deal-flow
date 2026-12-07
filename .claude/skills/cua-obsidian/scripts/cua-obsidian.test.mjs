// node --test。每次运行都在一个临时 HOME 里:默认驱动路径(~/.local/bin/cua-driver)放假驱动,默认注册表放虚构注册表,
// 默认允许路径建成临时目录。所以「什么环境变量都不设」的真实默认路径也能测,且绝不会碰真实 Obsidian / Cua / obsidian.json。
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync, symlinkSync, chmodSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TOOL_POLICY, checkDriverCall, makeDriver, isVaultAllowed, isPathAllowed, resolveTitle, labelOf, ancestryProblem, loadRegistry,
  hasDuplicateKeys, sanitize, actionConfirmedByDriver, overridesOf, main, DEFAULT_ALLOWED_PATH_IN_HOME,
} from './cua-obsidian.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, 'cua-obsidian.mjs');
const FAKE = join(here, 'fixtures/fake-cua-driver.mjs');
const REGISTRY_FIXTURE = join(here, 'fixtures/registry.fake.json');
const realWindows = JSON.parse(readFileSync(join(here, 'fixtures/list-windows.real.json'), 'utf8')).windows;
const noteWindow = JSON.parse(readFileSync(join(here, 'fixtures/note-window.real.json'), 'utf8'));
const extra = JSON.parse(readFileSync(join(here, 'fixtures/dialog.extra.json'), 'utf8'));

/** 真机笔记窗口的元素(窗口子树 → 构造的对话框 → 真机菜单栏 → 菜单栏下的同名按钮)。 */
function dialogElements() {
  const real = structuredClone(noteWindow.elements).map(({ element_token, frame, ...e }) => e);
  const menuBarAt = real.findIndex((e) => e.role === 'AXMenuBar');
  return [...real.slice(0, menuBarAt), ...extra.beforeDialog, ...extra.dialog, ...real.slice(menuBarAt), ...extra.afterMenuBar].map((e) => structuredClone(e));
}

const win = (title, window_id = 79822, pid = 68877) => ({ ...realWindows[0], title, window_id, pid });
const DENIED_WIN = win('投资纪要 - Obsidian_2026 - Obsidian 1.15.1', 5555);
const DEMO_WIN = win('笔记 - demo - Obsidian 1.15.1', 6666);
const PRIVATE_WIN = win('客户甲尽调 - 私人库 - Obsidian 1.15.1', 7777); // 真实库风格、未注册

// ---- 独立于生产代码的白名单:每个工具一份最小允许键集合 + 值约束;每个用例结束后检查假驱动收到的每一次调用 ----
const TOKEN = /^s[0-9a-f]{8}:\d+$/;
const INDEPENDENT_WHITELIST = {
  list_windows: { keys: ['app', 'session'], ok: (a) => a.app === 'Obsidian' },
  get_window_state: { keys: ['pid', 'window_id', 'include_screenshot', 'tree_format', 'max_elements', 'query', 'session'], ok: (a) => a.tree_format === 'elements' && a.include_screenshot === false },
  set_value: { keys: ['pid', 'window_id', 'element_token', 'value', 'ui_tree_revision', 'session'], ok: (a) => TOKEN.test(a.element_token ?? '') && typeof a.value === 'string' && Number.isSafeInteger(a.ui_tree_revision) },
  click: { keys: ['pid', 'window_id', 'element_token', 'action', 'ui_tree_revision', 'delivery_mode', 'session'], ok: (a) => a.action === 'press' && a.delivery_mode === 'background' && TOKEN.test(a.element_token ?? '') && Number.isSafeInteger(a.ui_tree_revision) },
  press_key: { keys: ['pid', 'window_id', 'key', 'delivery_mode', 'session'], ok: (a) => ['escape', 'return', 'tab'].includes(a.key) && a.delivery_mode === 'background' },
};
let runsThisTest = [];
function checkRuns() {
  const runs = runsThisTest;
  runsThisTest = []; // 先清空,断言失败也不会连带下一个用例
  for (const calls of runs) {
    assert.ok(new Set(calls.map((c) => c.args.session)).size <= 1, 'one run used several sessions');
    for (const c of calls) {
      assert.equal(c.sub, 'call', JSON.stringify(c));
      const w = INDEPENDENT_WHITELIST[c.tool];
      assert.ok(w, `driver got non-whitelisted tool ${c.tool}`);
      for (const k of Object.keys(c.args)) assert.ok(w.keys.includes(k), `driver got argument ${k} for ${c.tool}: ${JSON.stringify(c)}`);
      assert.ok(w.ok(c.args), `driver got non-whitelisted arguments ${JSON.stringify(c)}`);
      assert.match(String(c.args.session), /^cua-obsidian-[0-9a-f]{12}$/);
    }
  }
}
const suite = (name, fn) => describe(name, () => { afterEach(checkRuns); fn(); });

const DEFAULT_VAULTS = ['vault', 'Obsidian_2026', 'obsidian-vault', 'demo'];
/** 建临时 HOME:假驱动在默认位置、注册表在默认位置、库目录真实存在(vault 在默认允许路径)。 */
function makeHome({ vaults = DEFAULT_VAULTS, registry } = {}) {
  const h = realpathSync(mkdtempSync(join(tmpdir(), 'cua-obsidian-home-')));
  mkdirSync(join(h, '.local/bin'), { recursive: true });
  writeFileSync(join(h, '.local/bin/cua-driver'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`);
  chmodSync(join(h, '.local/bin/cua-driver'), 0o755);
  const pathOf = (name) => (name === 'vault' ? join(h, DEFAULT_ALLOWED_PATH_IN_HOME) : join(h, 'vaults', name));
  const entries = {};
  vaults.forEach((name, i) => { mkdirSync(pathOf(name), { recursive: true }); entries[`${String(i + 1).padStart(16, '0')}`] = { path: pathOf(name), ts: i }; });
  const regDir = join(h, 'Library/Application Support/obsidian');
  mkdirSync(regDir, { recursive: true });
  const text = typeof registry === 'function' ? registry(h, entries) : JSON.stringify({ vaults: entries });
  if (text !== null) writeFileSync(join(regDir, 'obsidian.json'), text);
  return { home: h, registryFile: join(regDir, 'obsidian.json'), pathOf };
}

function run(argv, scenarioOver = {}, env = {}, homeOpts = {}) {
  const { home } = makeHome(homeOpts);
  try {
    const scenario = { windowLists: [realWindows], elements: dialogElements(), setValue: 'error-applied', ...scenarioOver };
    writeFileSync(join(home, 'scenario.json'), JSON.stringify(scenario));
    const fullEnv = { PATH: process.env.PATH, HOME: home, CUA_OBSIDIAN_READBACK_MS: '0', FAKE_CUA_SCENARIO: join(home, 'scenario.json'), FAKE_CUA_STATE: join(home, 'state.json') };
    for (const [k, v] of Object.entries(env)) {
      const val = typeof v === 'function' ? v(home) : v;
      if (val === undefined) delete fullEnv[k]; else fullEnv[k] = val;
    }
    const r = spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: 'utf8', env: fullEnv, timeout: 20_000 }); // 卡住(例如读命名管道)算失败
    const lines = r.stdout.trim().split('\n').filter(Boolean);
    const state = existsSync(join(home, 'state.json')) ? JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')) : { calls: [], elements: scenario.elements };
    let json = null;
    try { json = JSON.parse(lines.at(-1) ?? 'null'); } catch { /* 留给断言 */ }
    runsThisTest.push(state.calls);
    return { code: r.status, json, lines, stdout: r.stdout, stderr: r.stderr, calls: state.calls, elements: state.elements, home };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
const tools = (calls) => calls.map((c) => c.tool);
const UI_TOOLS = ['set_value', 'click', 'press_key'];
const uiCalls = (r) => tools(r.calls).filter((t) => UI_TOOLS.includes(t));
const valueOf = (elements, idx) => elements.find((e) => e.element_index === idx)?.value;
const SELECT = ['select', '--vault', 'vault', '--label', '类型', '--value', '决策'];
const PRESS = ['press', '--vault', 'vault', '--label', '预览'];
const KEY = ['key', '--vault', 'vault', '--key', 'escape'];
const GET = ['get', '--vault', 'vault', '--label', '类型'];
const regPath = (h) => join(h, 'Library/Application Support/obsidian/obsidian.json');

suite('输出形态与覆盖项', () => {
  test('默认(不设任何覆盖):一行 JSON,四个元信息字段都是 default,stderr 没有提示', () => {
    const r = run(['windows']);
    assert.equal(r.lines.length, 1);
    assert.equal(r.code, 0);
    assert.deepEqual({ driver: r.json.driver, registry: r.json.registry, allow: r.json.allow, allow_path: r.json.allow_path }, { driver: 'default', registry: 'default', allow: 'default', allow_path: 'default' });
    assert.equal(r.stderr, '');
  });
  test('每个覆盖项都在元信息里标 custom,并在 stderr 醒目提示', () => {
    assert.deepEqual(overridesOf({ CUA_DRIVER_BIN: 'x', CUA_OBSIDIAN_REGISTRY: 'y', CUA_OBSIDIAN_ALLOW: '', CUA_OBSIDIAN_ALLOW_PATH: 'z' }), { driver: 'custom', registry: 'custom', allow: 'custom', allow_path: 'custom' });
    const r = run(GET, {}, { CUA_OBSIDIAN_ALLOW: 'demo' });
    assert.equal(r.json.allow, 'custom');
    assert.match(r.stderr, /allow is overridden .*NOT real-device evidence/);
  });
  test('用法错误:退出码 2,一行 JSON,不调驱动(含 constructor 之类的名字)', () => {
    for (const argv of [['select', '--vault', 'vault', '--label', '类型'], ['get', '--vault', 'vault', '--label', '  '], ['bogus'], ['constructor'], ['toString'], ['__proto__'], []]) {
      const r = run(argv);
      assert.equal(r.code, 2, argv.join(' '));
      assert.equal(r.json.error.code, 'usage');
      assert.deepEqual(r.calls, []);
    }
  });
  test('CUA_OBSIDIAN_READBACK_MS 必须是 0–10000 的有限数', () => {
    for (const v of ['abc', 'Infinity', '20000', '-1', '']) {
      const r = run(GET, {}, { CUA_OBSIDIAN_READBACK_MS: v });
      assert.equal(r.code, 2, v);
      assert.deepEqual(r.calls, []);
    }
  });
});

suite('覆盖了认库依据却用真实(默认)驱动:不许动界面', () => {
  for (const [name, env] of [
    ['注册表', { CUA_OBSIDIAN_REGISTRY: regPath }],
    ['允许名单', { CUA_OBSIDIAN_ALLOW: 'demo' }],
    ['允许路径', { CUA_OBSIDIAN_ALLOW_PATH: (h) => join(h, DEFAULT_ALLOWED_PATH_IN_HOME) }],
  ]) {
    for (const argv of [SELECT, PRESS, KEY]) {
      test(`覆盖${name} + 默认驱动:${argv[0]} 拒绝,一次驱动调用都不发`, () => {
        const r = run(argv, {}, env);
        assert.equal(r.code, 1);
        assert.equal(r.json.error.code, 'overrides_need_fake_driver');
        assert.deepEqual(r.calls, []);
      });
    }
    test(`覆盖${name} + 默认驱动:只读子命令可以`, () => {
      const r = run(GET, {}, env);
      assert.equal(r.code, 0, JSON.stringify(r.json));
    });
  }
  test('覆盖注册表 + 自定义驱动:可以动(测试用法)', () => {
    const r = run(SELECT, {}, { CUA_OBSIDIAN_REGISTRY: regPath, CUA_DRIVER_BIN: FAKE });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(r.json.driver, 'custom');
  });
});

suite('windows(只读)', () => {
  test('只输出允许名单里的库的标题;其它窗口只给类别', () => {
    const r = run(['windows'], { windowLists: [[...realWindows, DENIED_WIN, DEMO_WIN, PRIVATE_WIN]] });
    assert.equal(r.code, 0);
    assert.deepEqual(r.json.windows, [
      { vault: 'vault', title: realWindows[0].title }, { status: 'denied' }, { status: 'other_vault' }, { status: 'unrecognised' },
    ]);
    assert.deepEqual(tools(r.calls), ['list_windows']);
  });
});

suite('约束 1:只操作允许的库(名单精确匹配 + 按路径绑定)', () => {
  test('允许名单精确匹配;拒绝名单不分大小写且优先', () => {
    assert.equal(isVaultAllowed('vault', {}), true);
    for (const n of ['Vault', 'VAULT', ' vault', 'vault ', 'demo']) assert.equal(isVaultAllowed(n, {}), false, n);
    assert.equal(isVaultAllowed('demo', { CUA_OBSIDIAN_ALLOW: 'demo, other' }), true);
    assert.equal(isVaultAllowed('Demo', { CUA_OBSIDIAN_ALLOW: 'demo' }), false);
    for (const bad of ['Obsidian_2026', 'obsidian-vault', 'OBSIDIAN_2026', ' obsidian-vault ']) {
      assert.equal(isVaultAllowed(bad, { CUA_OBSIDIAN_ALLOW: `${bad},Obsidian_2026,obsidian-vault` }), false, bad);
    }
  });
  test('--vault Vault 不能命中一个真实存在、名叫 Vault 的库', () => {
    const r = run(['get', '--vault', 'Vault', '--label', '类型'], { windowLists: [[win('n - Vault - Obsidian 1.15.1')]] }, {}, { vaults: ['Vault'] });
    assert.equal(r.json.error.code, 'vault_not_allowed');
    assert.deepEqual(r.calls, []);
  });
  for (const argv of [
    ['select', '--vault', 'Obsidian_2026', '--label', '类型', '--value', '决策'],
    ['key', '--vault', 'Obsidian_2026', '--key', 'escape'],
    ['get', '--vault', 'obsidian-vault', '--label', '类型'],
    ['snapshot', '--vault', 'Obsidian_2026'],
  ]) {
    test(`拒绝名单的库即使在 CUA_OBSIDIAN_ALLOW 里也拒绝,一次驱动调用都不发:${argv.join(' ')}`, () => {
      const r = run(argv, { windowLists: [[DENIED_WIN]] }, { CUA_DRIVER_BIN: FAKE, CUA_OBSIDIAN_ALLOW: 'Obsidian_2026,obsidian-vault' });
      assert.equal(r.json.error.code, 'vault_not_allowed');
      assert.deepEqual(r.calls, []);
    });
  }
  test('CUA_OBSIDIAN_ALLOW + CUA_OBSIDIAN_ALLOW_PATH 扩展后可以读', () => {
    const r = run(['get', '--vault', 'demo', '--label', '类型'], { windowLists: [[DEMO_WIN]] }, { CUA_OBSIDIAN_ALLOW: 'demo', CUA_OBSIDIAN_ALLOW_PATH: (h) => join(h, 'vaults/demo') });
    assert.equal(r.code, 0, JSON.stringify(r.json));
  });
  test('main(argv, env) 的 env 一路传到窗口校验(不回落到 process.env)', () => {
    const { home } = makeHome();
    const saved = { ...process.env };
    try {
      writeFileSync(join(home, 'scenario.json'), JSON.stringify({ windowLists: [[DEMO_WIN]], elements: dialogElements() }));
      Object.assign(process.env, { FAKE_CUA_SCENARIO: join(home, 'scenario.json'), FAKE_CUA_STATE: join(home, 'state.json') });
      delete process.env.CUA_OBSIDIAN_ALLOW;
      const env = { HOME: home, CUA_OBSIDIAN_ALLOW: 'demo', CUA_OBSIDIAN_ALLOW_PATH: join(home, 'vaults/demo'), CUA_OBSIDIAN_READBACK_MS: '0' };
      const { code, output } = main(['get', '--vault', 'demo', '--label', '类型'], env, () => {});
      runsThisTest.push(JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).calls);
      assert.equal(code, 0, JSON.stringify(output));
    } finally {
      for (const k of ['FAKE_CUA_SCENARIO', 'FAKE_CUA_STATE', 'CUA_OBSIDIAN_ALLOW']) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
      rmSync(home, { recursive: true, force: true });
    }
  });
  test('按路径绑定:注册表里叫 vault 的库不在默认允许路径(别处另一个 vault)→ 拒绝,不动界面', () => {
    const r = run(SELECT, {}, {}, { registry: (h, entries) => { const p = join(h, 'elsewhere/vault'); mkdirSync(p, { recursive: true }); return JSON.stringify({ vaults: { a: { path: p } } }); } });
    assert.equal(r.json.error.code, 'vault_path_not_allowed');
    assert.deepEqual(uiCalls(r), []);
  });
  test('isPathAllowed:规范化(首尾空白、尾斜杠)后比较;不存在、相对路径、含符号链接都不放行', () => {
    const { home } = makeHome();
    try {
      const v = join(home, DEFAULT_ALLOWED_PATH_IN_HOME);
      assert.equal(isPathAllowed(v, { HOME: home }), true);
      assert.equal(isPathAllowed(`  ${v}/ `, { HOME: home }), true);
      assert.equal(isPathAllowed(v, { CUA_OBSIDIAN_ALLOW_PATH: ` ${v}// ` }), true);
      assert.equal(isPathAllowed(join(home, 'vaults/demo'), { HOME: home }), false);
      assert.equal(isPathAllowed(join(home, 'nope/vault'), { CUA_OBSIDIAN_ALLOW_PATH: join(home, 'nope/vault') }), false);
      assert.equal(isPathAllowed('vault', { CUA_OBSIDIAN_ALLOW_PATH: 'vault' }), false);
      assert.equal(isPathAllowed(v, { CUA_OBSIDIAN_ALLOW_PATH: '' }), false);
      // 注册的路径是指向允许目录的链接
      symlinkSync(v, join(home, 'link-to-vault'));
      assert.equal(isPathAllowed(join(home, 'link-to-vault'), { HOME: home }), false);
      // 允许路径本身是指向别处(另一个库)的链接
      const fakeHome = join(home, 'h2');
      mkdirSync(join(fakeHome, dirname(DEFAULT_ALLOWED_PATH_IN_HOME)), { recursive: true });
      symlinkSync(join(home, 'vaults/demo'), join(fakeHome, DEFAULT_ALLOWED_PATH_IN_HOME));
      assert.equal(isPathAllowed(join(home, 'vaults/demo'), { HOME: fakeHome }), false);
      assert.equal(isPathAllowed(join(fakeHome, DEFAULT_ALLOWED_PATH_IN_HOME), { HOME: fakeHome }), false);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

suite('注册表:只读、fail-closed、内容绝不输出', () => {
  const unreadable = [
    ['不是 JSON', () => 'not json'],
    ['vaults 是数组', () => JSON.stringify({ vaults: [] })],
    ['没有 vaults', () => '{}'],
    ['条目没有 path', () => JSON.stringify({ vaults: { a: { nopath: 1 } } })],
    ['相对路径', () => JSON.stringify({ vaults: { a: { path: 'vaults/vault' } } })],
    ['重复键(会被静默覆盖)', (h) => `{"vaults":{"a":{"path":"${join(h, DEFAULT_ALLOWED_PATH_IN_HOME)}"},"a":{"path":"/fake/other/vault"}}}`],
    ['过大', (h) => JSON.stringify({ vaults: { a: { path: join(h, DEFAULT_ALLOWED_PATH_IN_HOME) } }, pad: 'x'.repeat(1024 * 1024 + 10) })],
    ['不存在', () => null],
  ];
  for (const [name, text] of unreadable) {
    test(`注册表${name} → registry_unreadable,不调驱动`, () => {
      const r = run(GET, {}, {}, { registry: text });
      assert.equal(r.json.error.code, 'registry_unreadable', JSON.stringify(r.json));
      assert.deepEqual(r.calls, []);
    });
  }
  test('注册表是命名管道(读它会卡住)→ registry_unreadable,不读、不调驱动', () => {
    const r = run(GET, {}, {}, { registry: (h) => { const f = join(h, 'Library/Application Support/obsidian/obsidian.json'); assert.equal(spawnSync('mkfifo', [f]).status, 0); return null; } });
    assert.equal(r.json?.error?.code, 'registry_unreadable', r.stdout);
    assert.deepEqual(r.calls, []);
  });
  test('注册表路径是目录 → registry_unreadable', () => {
    const r = run(GET, {}, { CUA_OBSIDIAN_REGISTRY: (h) => h });
    assert.equal(r.json.error.code, 'registry_unreadable');
  });
  test('hasDuplicateKeys 只看同一对象内的键,字符串里的引号与转义不干扰', () => {
    assert.equal(hasDuplicateKeys('{"a":1,"b":{"a":2}}'), false);
    assert.equal(hasDuplicateKeys('{"a":1,"a":2}'), true);
    assert.equal(hasDuplicateKeys('{"a":"x\\"y","b":["a","a"]}'), false);
    assert.equal(hasDuplicateKeys('{"v":{"k":{"p":"a"},"k" : {"p":"b"}}}'), true);
    assert.equal(hasDuplicateKeys('{"\\u0061":1,"a":2}'), true);
  });
  test('loadRegistry 不依赖 open 字段;虚构夹具可读', () => {
    const reg = loadRegistry({ CUA_OBSIDIAN_REGISTRY: REGISTRY_FIXTURE });
    assert.deepEqual(reg.map((r) => r.name).sort(), ['Obsidian_2026', 'demo', 'obsidian-vault', 'vault']);
    const r = run(GET, {}, {}, { registry: (h, entries) => JSON.stringify({ vaults: Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, { path: v.path }])) }) });
    assert.equal(r.code, 0, JSON.stringify(r.json));
  });
  test('任何输出里都不出现注册表的路径、id、标题里没有的库名', () => {
    const outs = [
      run(['windows'], { windowLists: [[...realWindows, DENIED_WIN, win('x - Obsidian 1.15.1', 7)]] }),
      run(SELECT, {}, {}, { registry: (h) => { const p = join(h, 'elsewhere/vault'); mkdirSync(p, { recursive: true }); return JSON.stringify({ vaults: { secretid0000000001: { path: p } } }); } }),
      run(SELECT, { windowLists: [[win('Work - vault - Obsidian 1.15.1')]] }, {}, { vaults: ['vault', 'Work - vault'] }),
      run(['snapshot', '--vault', 'vault']),
      run(SELECT, { setValue: 'ok-unchanged' }),
    ];
    for (const o of outs) {
      assert.ok(!(o.stdout + o.stderr).includes(o.home), o.stdout);
      assert.doesNotMatch(o.stdout + o.stderr, /secretid|000000000000000|demo|\/Users\/|\/var\/folders|\/private\//, o.stdout);
    }
  });
});

suite('约束 2:窗口唯一且匹配,动作前后都重新校验', () => {
  const reg = (...names) => names.map((name) => ({ name, path: `/fake/vaults/${name}` }));
  test('标题解析:以 " - Obsidian <版本>" 结尾、候选与注册表恰好一个命中', () => {
    const r1 = reg('vault', 'demo');
    assert.equal(resolveTitle('2026-W49-测试员未 - vault - Obsidian 1.15.1', r1).vault, 'vault');
    assert.equal(resolveTitle('vault - Obsidian 1.15.1', r1).vault, 'vault');
    assert.equal(resolveTitle('a - vault - b - vault - Obsidian 1.15.1', r1).vault, 'vault');
    assert.equal(resolveTitle('note - vault - Chrome', r1).vault, null);
    assert.equal(resolveTitle('note - vault - Obsidian', r1).vault, null);
    assert.equal(resolveTitle('note - unknown - Obsidian 1.15.1', r1).vault, null);
  });
  test('Work - vault 两义、两个同名目录:认不出,拒绝', () => {
    assert.equal(resolveTitle('Work - vault - Obsidian 1.15.1', reg('vault', 'Work - vault')).vault, null);
    assert.equal(resolveTitle('n - vault - Obsidian 1.15.1', [{ name: 'vault', path: '/a/vault' }, { name: 'vault', path: '/b/vault' }]).vault, null);
    const r = run(GET, { windowLists: [[win('Work - vault - Obsidian 1.15.1')]] }, {}, { vaults: ['vault', 'Work - vault'] });
    assert.equal(r.json.error.code, 'window_not_found');
  });
  test('标题里任何一段命中拒绝名单 → 拒绝(含没有版本号的标题)', () => {
    const r1 = reg('vault');
    for (const t of ['x - Obsidian_2026 - Obsidian 1.15.1', 'Obsidian_2026 - vault - Obsidian 1.15.1', 'a - OBSIDIAN-VAULT - vault - Obsidian 1.15.1', '日记 - Obsidian_2026', 'obsidian-vault']) {
      assert.equal(resolveTitle(t, r1).denied, true, t);
    }
  });
  test('没有匹配窗口:拒绝,只给其它窗口的数量与类别,不给标题', () => {
    const r = run(GET, { windowLists: [[DEMO_WIN, DENIED_WIN, PRIVATE_WIN]] });
    assert.equal(r.json.error.code, 'window_not_found');
    assert.deepEqual({ n: r.json.error.other_windows, d: r.json.error.denied, u: r.json.error.unrecognised }, { n: 3, d: 1, u: 1 });
    assert.doesNotMatch(r.stdout, /笔记|投资纪要|客户甲|私人库/);
  });
  test('两个同库窗口:拒绝', () => {
    const r = run(GET, { windowLists: [[realWindows[0], win('另一篇 - vault - Obsidian 1.15.1', 79823)]] });
    assert.equal(r.json.error.code, 'window_ambiguous');
  });
  test('窗口的 pid / window_id 不是正整数 → 拒绝', () => {
    for (const bad of [{ pid: 0 }, { pid: '68877' }, { window_id: -1 }, { window_id: 1.5 }, { pid: undefined }]) {
      const r = run(GET, { windowLists: [[{ ...realWindows[0], ...bad }]] });
      assert.equal(r.json.error.code, 'driver_error', JSON.stringify(bad));
      assert.deepEqual(tools(r.calls), ['list_windows']);
    }
  });
  test('读树回包的标题、pid、window_id、app_name 不符,或被拒 → 拒绝,不动界面', () => {
    for (const [over, code] of [
      [{ stateTitle: '日记 - Obsidian_2026 - Obsidian 1.15.1' }, 'window_mismatch'], [{ stateOverrides: { pid: 1 } }, 'window_mismatch'],
      [{ stateOverrides: { window_id: 1 } }, 'window_mismatch'], [{ stateOverrides: { app_name: null } }, 'window_mismatch'],
      [{ stateOverrides: { status: 'refused' } }, 'driver_error'], [{ stateOverrides: { error: 'boom' } }, 'driver_error'],
    ]) {
      const r = run(SELECT, over);
      assert.equal(r.json.error.code, code, JSON.stringify(over));
      assert.deepEqual(uiCalls(r), []);
    }
  });
  for (const [cmd, argv] of [['select', SELECT], ['press', PRESS]]) {
    test(`${cmd}:读树之后、动作之前窗口被切换 → 拒绝,不动界面`, () => {
      const r = run(argv, { windowLists: [realWindows, [DEMO_WIN]] });
      assert.equal(r.json.error.code, 'window_not_found');
      assert.deepEqual(uiCalls(r), []);
    });
    test(`${cmd}:动作后窗口变成别的库 → 报失败,不再读回`, () => {
      const r = run(argv, { windowLists: [realWindows, realWindows, [DEMO_WIN]], pressChangesTree: true });
      assert.equal(r.json.error.code, 'window_changed_after_action');
      assert.equal(uiCalls(r).length, 1);
      assert.deepEqual(tools(r.calls).slice(-1), ['list_windows']);
    });
  }
  test('key:动作后窗口变了 → 报失败', () => {
    const r = run(KEY, { windowLists: [realWindows, [DEMO_WIN]] });
    assert.equal(r.json.error.code, 'window_changed_after_action');
    assert.equal(uiCalls(r).length, 1);
  });
  test('调用顺序:select 读窗口 → 读树 → 再读窗口 → set_value → 再读窗口 → 读回;key 读窗口 → press_key → 再读窗口', () => {
    assert.deepEqual(tools(run(SELECT).calls), ['list_windows', 'get_window_state', 'list_windows', 'set_value', 'list_windows', 'get_window_state']);
    const k = run(KEY);
    assert.deepEqual(tools(k.calls), ['list_windows', 'press_key', 'list_windows']);
    assert.deepEqual(k.calls[1].args, { pid: 68877, window_id: 79822, key: 'escape', delivery_mode: 'background', session: k.calls[0].args.session });
  });
});

suite('动界面时只能开着这一个 Obsidian 窗口', () => {
  const others = [
    ['别的已注册库', DEMO_WIN], ['拒绝名单库', DENIED_WIN], ['未注册库', PRIVATE_WIN],
    ['未知 kind 的窗口', { ...realWindows[0], window_id: 8888, kind: 'utility_panel' }],
    ['同一窗口 id 但带未知 kind', { ...realWindows[0], window_id: 8889, kind: 'something_new' }],
    ['app_name 不同的窗口', { ...realWindows[0], app_name: 'Obsidian Helper', window_id: 1 }],
  ];
  for (const argv of [SELECT, PRESS, KEY]) {
    for (const [name, other] of others) {
      test(`${argv[0]}:旁边有${name} → 拒绝,只报数量,不动界面`, () => {
        const r = run(argv, { windowLists: [[realWindows[0], other]] });
        assert.equal(r.json.error.code, 'other_windows_open', name);
        assert.equal(r.json.error.other_windows, 1);
        assert.deepEqual(uiCalls(r), []);
        assert.ok(!r.stdout.includes(other.title) || other.title === realWindows[0].title);
      });
    }
  }
  test('屏幕共享指示器不算邻窗', () => {
    const r = run(KEY, { windowLists: [[realWindows[0], { ...realWindows[0], window_id: 2, kind: 'window_sharing_indicator' }]] });
    assert.equal(r.code, 0, JSON.stringify(r.json));
  });
  test('只读子命令不要求独占(旁边有未知 kind 窗口也能 get)', () => {
    const r = run(GET, { windowLists: [[realWindows[0], { ...realWindows[0], window_id: 8888, kind: 'utility_panel' }]] });
    assert.equal(r.code, 0, JSON.stringify(r.json));
  });
});

suite('约束 3:只调用白名单里的 Cua 工具', () => {
  test('白名单正好是这五个工具', () => {
    assert.deepEqual(Object.keys(TOOL_POLICY).sort(), ['click', 'get_window_state', 'list_windows', 'press_key', 'set_value']);
  });
  const S = 'cua-obsidian-000000000000';
  const VALID = {
    list_windows: { app: 'Obsidian', session: S },
    get_window_state: { pid: 1, window_id: 2, include_screenshot: false, tree_format: 'elements', max_elements: 700, session: S },
    set_value: { pid: 1, window_id: 2, element_token: 's00000001:1', value: 'x', ui_tree_revision: 5, session: S },
    click: { pid: 1, window_id: 2, element_token: 's00000001:1', action: 'press', ui_tree_revision: 5, delivery_mode: 'background', session: S },
    press_key: { pid: 1, window_id: 2, key: 'tab', delivery_mode: 'background', session: S },
  };
  test('每个工具的合法参数通过;多任何一个键都拒绝', () => {
    for (const [t, a] of Object.entries(VALID)) {
      assert.equal(checkDriverCall(t, a), null, t);
      for (const k of ['modifiers', 'modifier', 'x', 'y', 'scope', 'target', 'button', 'count', 'text', 'locked_input', 'screenshot_out_file', 'post_action_wait', 'extra']) {
        assert.ok(checkDriverCall(t, { ...a, [k]: 1 }), `${t} + ${k}`);
      }
      if (!('delivery_mode' in a)) assert.ok(checkDriverCall(t, { ...a, delivery_mode: 'background' }), `${t} + delivery_mode`);
    }
  });
  test('值约束:click 只 press、只 background;press_key 只三键、只 background;需要 revision;需要 session', () => {
    for (const [t, over] of [
      ['click', { action: 'cancel' }], ['click', { delivery_mode: 'foreground' }], ['click', { delivery_mode: undefined }], ['click', { ui_tree_revision: null }],
      ['press_key', { key: 'down' }], ['press_key', { delivery_mode: 'foreground' }], ['press_key', { delivery_mode: undefined }],
      ['set_value', { ui_tree_revision: 1.5 }], ['set_value', { element_token: '262' }], ['get_window_state', { tree_format: 'markdown' }],
      ['list_windows', { app: undefined }], ['press_key', { session: undefined }], ['click', { pid: 0 }],
    ]) {
      const a = { ...VALID[t], ...over };
      for (const k of Object.keys(over)) if (over[k] === undefined) delete a[k];
      assert.ok(checkDriverCall(t, a), `${t} ${JSON.stringify(over)}`);
    }
  });
  test('执行出口本身拦截:白名单外的工具与参数到不了驱动', () => {
    const { home } = makeHome();
    const saved = { ...process.env };
    try {
      writeFileSync(join(home, 'scenario.json'), JSON.stringify({ windowLists: [realWindows], elements: [] }));
      Object.assign(process.env, { FAKE_CUA_SCENARIO: join(home, 'scenario.json'), FAKE_CUA_STATE: join(home, 'state.json') });
      const call = makeDriver({ HOME: home }, S);
      const bad = [
        ['kill_app', { pid: 68877 }], ['launch_app', {}], ['type_text', { text: 'x' }], ['hotkey', {}], ['clipboard_read', {}],
        ['click', { ...VALID.click, action: 'cancel', session: undefined }],
        ['click', { ...VALID.click, delivery_mode: 'foreground', session: undefined }],
        ['press_key', { ...VALID.press_key, delivery_mode: 'foreground', session: undefined }],
        ['press_key', { ...VALID.press_key, modifiers: ['cmd'], session: undefined }],
        ['press_key', { ...VALID.press_key, key: 'down', session: undefined }],
        ['set_value', { ...VALID.set_value, extra: 1, session: undefined }],
        ['list_windows', {}],
      ];
      for (const [t, a] of bad) { delete a.session; assert.throws(() => call(t, a), (e) => e.code === 'tool_not_allowed', `${t} ${JSON.stringify(a)}`); }
      assert.equal(existsSync(join(home, 'state.json')), false, 'a blocked call reached the driver');
      call('list_windows', { app: 'Obsidian' });
      assert.equal(JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).calls.length, 1);
    } finally {
      for (const k of ['FAKE_CUA_SCENARIO', 'FAKE_CUA_STATE']) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
      rmSync(home, { recursive: true, force: true });
    }
  });
  test('key 子命令只接受 escape/return/tab,其它键不调驱动', () => {
    for (const k of ['down', 'cmd+q', 'space']) {
      const r = run(['key', '--vault', 'vault', '--key', k]);
      assert.equal(r.code, 2, k);
      assert.deepEqual(r.calls, []);
    }
  });
});

suite('约束 4:只按「角色 + 标签(+ --nth)」定位;祖先链必须走到窗口根', () => {
  test('标签:description > title > label(label 只是值的回显时不算);空白不算', () => {
    assert.equal(labelOf({ description: '类型', value: '进展', label: '类型' }), '类型');
    assert.equal(labelOf({ title: '预览', label: '预览' }), '预览');
    assert.equal(labelOf({ label: '跟进', value: '自动归到' }), '跟进');
    assert.equal(labelOf({ value: '主基金', label: '主基金' }), null);
    assert.equal(labelOf({ description: ' ', label: ' ' }), null);
    assert.equal(labelOf({ description: '  ', title: '预览' }), '预览');
  });
  test('只有 label 没有 description 的下拉框也能设值(跟进)', () => {
    const r = run(['select', '--vault', 'vault', '--label', '跟进', '--value', '新的跟进'], { setValue: 'ok-applied' });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(valueOf(r.elements, 207), '新的跟进');
  });
  test('标签精确匹配:--label 保存 不命中 保存周报;--label Obsidian 不命中菜单栏项与窗口', () => {
    const a = run(['press', '--vault', 'vault', '--label', '保存']);
    assert.equal(a.json.error.code, 'not_found');
    const b = run(['press', '--vault', 'vault', '--label', 'Obsidian']);
    assert.equal(b.json.error.code, 'forbidden_target');
    assert.deepEqual(b.json.error.candidates.map((c) => c.role), ['AXMenuBarItem']);
    for (const r of [a, b]) assert.deepEqual(uiCalls(r), []);
  });
  test('真机夹具:菜单栏(第二个根)的每一项都不能按', () => {
    for (const label of ['Apple', 'Obsidian', 'File', 'Help']) {
      const r = run(['press', '--vault', 'vault', '--label', label]);
      assert.equal(r.json.error.code, 'forbidden_target', label);
      assert.deepEqual(uiCalls(r), []);
    }
  });
  test('ancestryProblem:走到 0 号 AXWindow 才放行;菜单、缺节点、成环、根不对都拒绝', () => {
    const els = dialogElements();
    const by = new Map(els.map((e) => [e.element_index, e]));
    const get = (i) => by.get(i);
    assert.equal(ancestryProblem(get(208), by), null);
    assert.match(ancestryProblem(get(86), by), /AXMenuBarItem/);
    assert.match(ancestryProblem(get(215), by), /inside AXMenuBar/);
    assert.match(ancestryProblem(get(213), by), /inside AXMenu/);
    const noMenu = new Map(by); noMenu.delete(212);
    assert.match(ancestryProblem(get(213), noMenu), /missing/);
    const cyc = new Map(by); cyc.set(200, { ...get(200), parent_index: 208 });
    assert.match(ancestryProblem(get(208), cyc), /cycle/);
    const badRoot = new Map(by); badRoot.set(0, { ...get(0), role: 'AXGroup' });
    assert.match(ancestryProblem(get(208), badRoot), /root/);
    const otherRoot = new Map(by); otherRoot.set(200, { ...get(200), parent_index: undefined });
    assert.match(ancestryProblem(get(208), otherRoot), /root is AXGroup #200/);
  });
  test('删掉夹具里的 AXMenu 父节点:菜单里的按钮仍然不能按(fail-closed)', () => {
    const r = run(['press', '--vault', 'vault', '--label', '菜单里的按钮'], { elements: dialogElements().filter((e) => e.element_index !== 212) });
    assert.equal(r.json.error.code, 'forbidden_target');
    assert.match(r.json.error.candidates[0].reason, /missing/);
    assert.deepEqual(uiCalls(r), []);
  });
  test('祖先链成环 / 根不是窗口:拒绝', () => {
    const cyc = dialogElements().map((e) => (e.element_index === 200 ? { ...e, parent_index: 208 } : e));
    const orphanRoot = dialogElements().map((e) => (e.element_index === 200 ? (({ parent_index, ...r }) => r)(e) : e));
    for (const elements of [cyc, orphanRoot]) {
      const r = run(PRESS, { elements });
      assert.equal(r.json.error.code, 'forbidden_target');
      assert.deepEqual(uiCalls(r), []);
    }
  });
  test('select 只用于 AXPopUpButton;press 只用于 AXButton(菜单里、三色、禁用、下拉框都拒绝)', () => {
    for (const [cmd, label] of [['select', '预览'], ['select', '内容'], ['press', '菜单里的按钮'], ['press', '关闭'], ['press', '类型'], ['press', '已禁用']]) {
      const argv = cmd === 'select' ? ['select', '--vault', 'vault', '--label', label, '--value', 'x'] : ['press', '--vault', 'vault', '--label', label];
      const r = run(argv);
      assert.equal(r.json.error.code, 'forbidden_target', `${cmd} ${label}`);
      assert.deepEqual(uiCalls(r), []);
    }
  });
  test('菜单栏下同名按钮被排除:press 保存周报 只命中对话框里那个,用树里返回的令牌', () => {
    const r = run(['press', '--vault', 'vault', '--label', '保存周报'], { pressChangesTree: true });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(r.calls.find((c) => c.tool === 'click').args.element_token, 's00000001:209');
  });
  test('树里没给 element_token → 拒绝,不自己拼', () => {
    const r = run(SELECT, { omitTokens: true });
    assert.equal(r.json.error.code, 'driver_error');
    assert.deepEqual(uiCalls(r), []);
  });
  test('无标签的下拉框按它的值找不到', () => {
    const r = run(['select', '--vault', 'vault', '--label', '主基金', '--value', '其他']);
    assert.equal(r.json.error.code, 'not_found');
  });
  test('同标签多个且没给 --nth:拒绝并列出候选(不含被禁止的)', () => {
    const r = run(['select', '--vault', 'vault', '--label', '公司', '--value', '样例生物']);
    assert.equal(r.json.error.code, 'ambiguous');
    assert.deepEqual(r.json.error.candidates.map((c) => c.value), ['示例科技', '样例生物']);
    assert.deepEqual(uiCalls(r), []);
  });
  test('--nth 只在允许的同名控件里数:菜单里排在前面的同名下拉框不占位', () => {
    const r = run(['select', '--vault', 'vault', '--label', '公司', '--nth', '1', '--value', '另一家'], { setValue: 'ok-applied' });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(r.calls.find((c) => c.tool === 'set_value').args.element_token, 's00000001:201');
    assert.equal(valueOf(r.elements, 216), '菜单里的公司');
  });
  test('--nth 2 写到磁盘状态里的是第二个;--nth 超出范围拒绝', () => {
    const r = run(['select', '--vault', 'vault', '--label', '公司', '--nth', '2', '--value', '另一家'], { setValue: 'ok-applied' });
    assert.equal(valueOf(r.elements, 206), '另一家');
    assert.equal(valueOf(r.elements, 201), '示例科技');
    assert.equal(run(['get', '--vault', 'vault', '--label', '公司', '--nth', '3']).json.error.code, 'not_found');
  });
  test('命令行不接受行号/令牌', () => {
    for (const argv of [['press', '--vault', 'vault', '--index', '252'], ['press', '--vault', 'vault', '--token', 's0000000a:252'], [...PRESS, '--row', '252']]) {
      const r = run(argv);
      assert.equal(r.code, 2, argv.join(' '));
      assert.deepEqual(r.calls, []);
    }
  });
});

suite('约束 5:不信 set_value 的返回值,读回为准', () => {
  test('真机行为:set_value 报错但实际已改 → confirmed(读回为准)', () => {
    const r = run(SELECT, { setValue: 'error-applied' });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(r.json.result, 'confirmed');
    assert.equal(valueOf(r.elements, 202), '决策');
    assert.match(r.json.set_value_raw.stderr, /exposed no options/);
  });
  test('set_value 报成功但值没变 / 报错且值没变 → 失败,带读回值与原始返回', () => {
    const a = run(SELECT, { setValue: 'ok-unchanged' });
    assert.equal(a.json.error.code, 'readback_mismatch');
    assert.equal(a.json.error.readback, '进展');
    assert.match(a.json.error.set_value_raw.stdout, /"status": "ok"/);
    const b = run(SELECT, { setValue: 'error-unchanged' });
    assert.equal(b.json.error.code, 'readback_mismatch');
    assert.match(b.json.error.set_value_raw.stderr, /exposed no options/);
  });
  test('原值已等于期望值:返回 unchanged(退出码 3,不是 ok),不调 set_value', () => {
    const r = run(['select', '--vault', 'vault', '--label', '类型', '--value', '进展'], { setValue: 'error-unchanged' });
    assert.equal(r.code, 3);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.result, 'unchanged');
    assert.deepEqual(uiCalls(r), []);
  });
  test('同名控件在动作后换了位置 → 失败(不按数组位置误报)', () => {
    const r = run(['select', '--vault', 'vault', '--label', '公司', '--nth', '1', '--value', '样例生物'], { setValue: 'ok-unchanged', swapAfterSet: [201, 206] });
    assert.equal(r.json.error.code, 'readback_mismatch', JSON.stringify(r.json));
    assert.match(r.json.error.message, /reordered/);
  });
  test('目标被挪到别的容器里的同标签新控件替换(值恰好是期望值)→ 失败', () => {
    const moved = { element_index: 400, role: 'AXPopUpButton', description: '类型', label: '类型', value: '决策', parent_index: 1, depth: 3, enabled: true, actions: ['AXPress'] };
    const r = run(SELECT, { setValue: 'ok-unchanged', mutateAfterSet: { remove: [202, 203], add: [moved] } });
    assert.equal(r.json.error.code, 'readback_mismatch', JSON.stringify(r.json));
  });
  test('目标所在组多出一个同身份控件(值恰好是期望值)→ 失败', () => {
    const twin = { element_index: 401, role: 'AXPopUpButton', description: '类型', label: '类型', value: '决策', parent_index: 200, depth: 4, enabled: true, actions: ['AXPress'] };
    const r = run(SELECT, { setValue: 'ok-unchanged', mutateAfterSet: { add: [twin] } });
    assert.equal(r.json.error.code, 'readback_mismatch', JSON.stringify(r.json));
  });
  test('读回的树截断:加大 max_elements 重读;一直截断:失败,不动界面', () => {
    const r = run(GET, { elementsNeeded: 1000 });
    assert.deepEqual(r.calls.filter((c) => c.tool === 'get_window_state').map((c) => c.args.max_elements), [700, 2000]);
    const t = run(SELECT, { alwaysTruncated: true });
    assert.equal(t.json.error.code, 'tree_truncated');
    assert.deepEqual(uiCalls(t), []);
  });
});

suite('约束 6:session 与 ui_tree_revision', () => {
  test('所有调用带同一个标签;令牌来自紧邻的读取,并带它的 ui_tree_revision', () => {
    const r = run(SELECT);
    const set = r.calls.find((c) => c.tool === 'set_value');
    assert.equal(set.args.element_token, 's00000001:202');
    assert.equal(set.args.ui_tree_revision, 1001);
  });
  test('两次运行用不同的标签', () => {
    assert.notEqual(run(['windows']).calls[0].args.session, run(['windows']).calls[0].args.session);
  });
  for (const rev of [null, 'x', 1.5, -1]) {
    test(`读树回包的 ui_tree_revision 为 ${JSON.stringify(rev)} → 不动作`, () => {
      for (const argv of [SELECT, PRESS]) {
        const r = run(argv, { stateOverrides: { ui_tree_revision: rev } });
        assert.equal(r.json.error.code, 'driver_error', argv[0]);
        assert.deepEqual(uiCalls(r), []);
      }
    });
  }
  test('读树回包没有 ui_tree_revision → 不动作', () => {
    const r = run(PRESS, { stateOmit: ['ui_tree_revision'] });
    assert.equal(r.json.error.code, 'driver_error');
    assert.deepEqual(uiCalls(r), []);
  });
});

suite('press / key:只有驱动明确成功才算;如实报告', () => {
  test('树变了 → changed:true;只转述 status/effect/route', () => {
    const r = run(PRESS, { pressChangesTree: true });
    assert.equal(r.code, 0);
    assert.equal(r.json.changed, true);
    assert.deepEqual(r.json.driver_result, { status: 'ok', effect: 'unverifiable', route: 'ax_action' });
  });
  test('树没变 → changed:false,effect suspected_noop 原样报告;只是序号漂移也算没变', () => {
    assert.equal(run(PRESS).json.driver_result.effect, 'suspected_noop');
    const r = run(PRESS, { pressRenumbers: true });
    assert.equal(r.json.changed, false);
  });
  test('actionConfirmedByDriver:只认 退出码 0 + status ok + 无 error/refusal + effect 不是 refused', () => {
    const j = (json, exit = 0) => ({ exit, json });
    assert.equal(actionConfirmedByDriver(j({ status: 'ok', effect: 'unverifiable' })), true);
    for (const x of [j({ status: 'ok' }, 1), j({}), j({ status: 'error' }), j({ status: 'ok', error: 'x' }), j({ status: 'ok', refusal: {} }), j({ status: 'ok', effect: 'refused' }), j(null), j({ status: 'success' })]) {
      assert.equal(actionConfirmedByDriver(x), false, JSON.stringify(x));
    }
  });
  const results = [
    ['退出码非 0', { json: { status: 'ok' }, exit: 1 }], ['refusal', { json: { refusal: { code: 'stale_revision' } } }],
    ['status refused', { json: { status: 'refused' } }], ['effect refused', { json: { status: 'ok', effect: 'refused' } }],
    ['空对象', { json: {} }], ['status error', { json: { status: 'error' } }], ['带 error', { json: { status: 'ok', error: 'x' } }],
  ];
  for (const [name, res] of results) {
    test(`press:驱动${name} → action_refused,不再做任何调用`, () => {
      const r = run(PRESS, { clickResult: res, pressChangesTree: true });
      assert.equal(r.json.error.code, 'action_refused');
      assert.deepEqual(tools(r.calls).slice(-1), ['click']);
    });
    test(`key:驱动${name} → action_refused,不再做任何调用`, () => {
      const r = run(KEY, { keyResult: res });
      assert.equal(r.json.error.code, 'action_refused');
      assert.deepEqual(tools(r.calls).slice(-1), ['press_key']);
    });
  }
});

suite('不回显驱动原文里的标题与路径', () => {
  test('sanitize 去掉看到过的标题、title 字段与绝对路径,并截断', () => {
    const s = sanitize('{"title": "a - b", "window_title":"x"} at /Users/someone/secret/vault and ~/x/y; 客户甲尽调 - 私人库 - Obsidian 1.15.1', new Set(['客户甲尽调 - 私人库 - Obsidian 1.15.1']));
    assert.doesNotMatch(s, /someone|secret|"a - b"|客户甲|私人库|~\/x/);
    assert.ok(sanitize('x'.repeat(5000)).length <= 1000);
  });
  test('press 被拒时附的原始返回里没有窗口标题与路径', () => {
    const leak = { json: { status: 'refused', summary: `window "${realWindows[0].title}" in /Users/someone/Vaults/secret`, title: '客户甲尽调' }, exit: 1 };
    const r = run(PRESS, { clickResult: leak });
    assert.equal(r.json.error.code, 'action_refused');
    assert.doesNotMatch(r.stdout + r.stderr, /someone|Vaults\/secret|客户甲尽调|2026-W49-测试员未/);
  });
  test('成功的 press 不原样转发驱动回包', () => {
    const r = run(PRESS, { clickResult: { json: { status: 'ok', effect: 'unverifiable', route: 'ax', summary: '/Users/someone/secret', title: '客户甲尽调' } } });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.doesNotMatch(r.stdout, /someone|客户甲尽调/);
  });
});

suite('get / snapshot(只读)', () => {
  test('get 读当前值,不调任何动界面的工具', () => {
    const r = run(['get', '--vault', 'vault', '--label', '跟进']);
    assert.equal(r.json.value, '自动归到:主基金 · 初聊');
    assert.deepEqual(tools(r.calls), ['list_windows', 'get_window_state']);
  });
  test('snapshot 输出控件摘要;--query 透传', () => {
    const r = run(['snapshot', '--vault', 'vault', '--query', '类型']);
    assert.equal(r.calls[1].args.query, '类型');
    assert.ok(r.json.controls.some((c) => c.role === 'AXPopUpButton' && c.label === '类型' && c.value === '进展'));
  });
});

suite('约束 7 / 8:不联网、不写文件、失败不补救', () => {
  const src = readFileSync(SCRIPT, 'utf8');
  test('源码里没有网络 API、没有写文件、没有改配置', () => {
    for (const re of [/\bfetch\s*\(/, /node:(http|https|net|dgram|tls|dns)/, /WebSocket/, /writeFile|appendFile|createWriteStream|mkdirSync|rmSync|unlink|renameSync|copyFile|symlink/, /set_config|telemetry/]) {
      assert.doesNotMatch(src, re);
    }
  });
  test('读回不一致时不再发任何动界面的调用', () => {
    const r = run(SELECT, { setValue: 'error-unchanged' });
    assert.equal(uiCalls(r).length, 1);
    assert.deepEqual(tools(r.calls).slice(-1), ['get_window_state']);
  });
});
