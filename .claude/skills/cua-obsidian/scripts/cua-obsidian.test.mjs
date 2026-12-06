// node --test。全部用假的 cua-driver(fixtures/fake-cua-driver.mjs)、录好的真机夹具与虚构注册表,
// 不依赖真实 Obsidian / Cua Driver,也不读真实的 obsidian.json。
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TOOL_POLICY, checkDriverCall, makeDriver, isVaultAllowed, isPathAllowed, resolveTitle, labelOf, ancestryProblem, loadRegistry, main,
} from './cua-obsidian.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, 'cua-obsidian.mjs');
const FAKE = join(here, 'fixtures/fake-cua-driver.mjs');
const REGISTRY = join(here, 'fixtures/registry.fake.json');
const ALLOW_PATH = '/fake/vaults/vault';
const realWindows = JSON.parse(readFileSync(join(here, 'fixtures/list-windows.real.json'), 'utf8')).windows;
const noteWindow = JSON.parse(readFileSync(join(here, 'fixtures/note-window.real.json'), 'utf8'));
const extra = JSON.parse(readFileSync(join(here, 'fixtures/dialog.extra.json'), 'utf8'));
const realRegistry = JSON.parse(readFileSync(REGISTRY, 'utf8'));

/** 真机笔记窗口的元素(窗口子树 → 构造的对话框 → 真机菜单栏 → 菜单栏下的同名按钮)。 */
function dialogElements() {
  const real = structuredClone(noteWindow.elements).map(({ element_token, frame, ...e }) => e);
  const menuBarAt = real.findIndex((e) => e.role === 'AXMenuBar');
  return [...real.slice(0, menuBarAt), ...extra.beforeDialog, ...extra.dialog, ...real.slice(menuBarAt), ...extra.afterMenuBar].map((e) => structuredClone(e));
}

const win = (title, window_id = 79822, pid = 68877) => ({ ...realWindows[0], title, window_id, pid });
const DENIED_WIN = win('日记 - Obsidian_2026 - Obsidian 1.15.1', 5555);
const DEMO_WIN = win('笔记 - demo - Obsidian 1.15.1', 6666);

// ---- 独立于生产代码的白名单:每个用例结束后检查假驱动收到的每一次调用(约束 3)----
const TOKEN = /^s[0-9a-f]{8}:\d+$/;
const INDEPENDENT_WHITELIST = {
  list_windows: (a) => a.app === 'Obsidian',
  get_window_state: (a) => a.tree_format === 'elements' && a.include_screenshot === false,
  set_value: (a) => TOKEN.test(a.element_token ?? '') && typeof a.value === 'string',
  click: (a) => a.action === 'press' && TOKEN.test(a.element_token ?? ''),
  press_key: (a) => ['escape', 'return', 'tab'].includes(a.key) && a.element_token === undefined,
};
const BANNED_ARGS = ['delivery_mode', 'modifier', 'modifiers', 'x', 'y', 'button', 'count', 'scope', 'locked_input', 'from_zoom', 'target', 'capture_id'];
let runsThisTest = [];
function checkRuns() {
  for (const calls of runsThisTest) {
    const sessions = new Set(calls.map((c) => c.args.session));
    assert.ok(sessions.size <= 1, `one run used several sessions: ${[...sessions]}`);
    for (const c of calls) {
      assert.equal(c.sub, 'call', JSON.stringify(c));
      assert.ok(Object.hasOwn(INDEPENDENT_WHITELIST, c.tool), `driver got non-whitelisted tool ${c.tool}`);
      assert.ok(INDEPENDENT_WHITELIST[c.tool](c.args), `driver got non-whitelisted arguments ${JSON.stringify(c)}`);
      for (const k of BANNED_ARGS) assert.ok(!Object.hasOwn(c.args, k), `driver got banned argument ${k}: ${JSON.stringify(c)}`);
      assert.match(String(c.args.session), /^cua-obsidian-[0-9a-f]{12}$/);
    }
  }
  runsThisTest = [];
}
const suite = (name, fn) => describe(name, () => { afterEach(checkRuns); fn(); });

function run(argv, scenarioOver = {}, env = {}, { registry } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cua-obsidian-test-'));
  try {
    const scenario = { windowLists: [realWindows], elements: dialogElements(), setValue: 'error-applied', ...scenarioOver };
    writeFileSync(join(dir, 'scenario.json'), JSON.stringify(scenario));
    let registryPath = REGISTRY;
    if (registry !== undefined) { registryPath = join(dir, 'registry.json'); writeFileSync(registryPath, typeof registry === 'string' ? registry : JSON.stringify(registry)); }
    const fullEnv = {
      PATH: process.env.PATH, CUA_DRIVER_BIN: FAKE, CUA_OBSIDIAN_READBACK_MS: '0', CUA_OBSIDIAN_REGISTRY: registryPath, CUA_OBSIDIAN_ALLOW_PATH: ALLOW_PATH,
      FAKE_CUA_SCENARIO: join(dir, 'scenario.json'), FAKE_CUA_STATE: join(dir, 'state.json'), ...env,
    };
    for (const k of Object.keys(fullEnv)) if (fullEnv[k] === undefined) delete fullEnv[k];
    const r = spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: 'utf8', env: fullEnv });
    const lines = r.stdout.trim().split('\n').filter(Boolean);
    const state = existsSync(join(dir, 'state.json')) ? JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) : { calls: [], elements: scenario.elements };
    let json = null;
    try { json = JSON.parse(lines.at(-1) ?? 'null'); } catch { /* 留给断言 */ }
    runsThisTest.push(state.calls);
    return { code: r.status, json, lines, stdout: r.stdout, stderr: r.stderr, calls: state.calls, elements: state.elements };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const tools = (calls) => calls.map((c) => c.tool);
const UI_TOOLS = ['set_value', 'click', 'press_key'];
const uiCalls = (r) => tools(r.calls).filter((t) => UI_TOOLS.includes(t));
const valueOf = (elements, idx) => elements.find((e) => e.element_index === idx)?.value;
const SELECT = ['select', '--vault', 'vault', '--label', '类型', '--value', '决策'];
const PRESS = ['press', '--vault', 'vault', '--label', '预览'];
const KEY = ['key', '--vault', 'vault', '--key', 'escape'];

suite('输出形态', () => {
  test('每条命令只输出一行 JSON,并标明驱动/注册表是不是自定义的(自定义时 stderr 醒目提示)', () => {
    const r = run(['windows']);
    assert.equal(r.lines.length, 1);
    assert.equal(r.code, 0);
    assert.equal(r.json.driver, 'custom');
    assert.equal(r.json.registry, 'custom');
    assert.match(r.stderr, /CUA_DRIVER_BIN is set .*NOT real-device evidence/);
  });
  test('没设 CUA_DRIVER_BIN 时标为 default,不打提示', () => {
    const warnings = [];
    const { output } = main(['nope'], {}, (s) => warnings.push(s));
    assert.equal(output.driver, 'default');
    assert.equal(output.registry, 'default');
    assert.deepEqual(warnings, []);
  });
  test('用法错误:退出码 2,一行 JSON,不调驱动', () => {
    for (const argv of [['select', '--vault', 'vault', '--label', '类型'], ['get', '--vault', 'vault', '--label', '  '], ['bogus']]) {
      const r = run(argv);
      assert.equal(r.code, 2, argv.join(' '));
      assert.deepEqual(r.calls, []);
    }
  });
  test('CUA_OBSIDIAN_READBACK_MS 必须是 0–10000 的有限数', () => {
    for (const v of ['abc', 'Infinity', '20000', '-1', '']) {
      const r = run(['get', '--vault', 'vault', '--label', '类型'], {}, { CUA_OBSIDIAN_READBACK_MS: v });
      assert.equal(r.code, 2, v);
      assert.deepEqual(r.calls, []);
    }
  });
});

suite('windows(只读)', () => {
  test('列出窗口与解析出的库名,只调用 list_windows;拒绝名单库的标题被隐藏', () => {
    const r = run(['windows'], { windowLists: [[...realWindows, DENIED_WIN]] });
    assert.equal(r.code, 0);
    assert.deepEqual(r.json.windows.map((w) => w.vault), ['vault', null]);
    assert.equal(r.json.windows[1].title, '(denied vault; title hidden)');
    assert.doesNotMatch(r.stdout, /日记/);
    assert.deepEqual(tools(r.calls), ['list_windows']);
  });
});

suite('约束 1:只操作允许的库(名单精确匹配 + 按路径绑定)', () => {
  test('允许名单精确匹配:大小写、空白不同都不放行;拒绝名单不分大小写且优先', () => {
    assert.equal(isVaultAllowed('vault', {}), true);
    for (const n of ['Vault', 'VAULT', ' vault', 'vault ', 'demo']) assert.equal(isVaultAllowed(n, {}), false, n);
    assert.equal(isVaultAllowed('demo', { CUA_OBSIDIAN_ALLOW: 'demo, other' }), true);
    assert.equal(isVaultAllowed('Demo', { CUA_OBSIDIAN_ALLOW: 'demo' }), false);
    for (const bad of ['Obsidian_2026', 'obsidian-vault', 'OBSIDIAN_2026', ' obsidian-vault ']) {
      assert.equal(isVaultAllowed(bad, { CUA_OBSIDIAN_ALLOW: `${bad},Obsidian_2026,obsidian-vault` }), false, bad);
    }
  });
  test('--vault Vault 不能命中一个真实存在、名叫 Vault 的库', () => {
    const reg = { vaults: { a: { path: '/fake/x/Vault' } } };
    const r = run(['press', '--vault', 'Vault', '--label', '预览'], { windowLists: [[win('n - Vault - Obsidian 1.15.1')]] }, { CUA_OBSIDIAN_ALLOW_PATH: '/fake/x/Vault' }, { registry: reg });
    assert.equal(r.json.error.code, 'vault_not_allowed');
    assert.deepEqual(r.calls, []);
  });
  for (const argv of [
    ['select', '--vault', 'Obsidian_2026', '--label', '类型', '--value', '决策'],
    ['press', '--vault', 'obsidian-vault', '--label', '预览'],
    ['key', '--vault', 'Obsidian_2026', '--key', 'escape'],
    ['get', '--vault', 'obsidian-vault', '--label', '类型'],
    ['snapshot', '--vault', 'Obsidian_2026'],
  ]) {
    test(`拒绝名单的库即使在 CUA_OBSIDIAN_ALLOW 里也拒绝,且一次驱动调用都不发:${argv.join(' ')}`, () => {
      const r = run(argv, { windowLists: [[DENIED_WIN]] }, { CUA_OBSIDIAN_ALLOW: 'Obsidian_2026,obsidian-vault', CUA_OBSIDIAN_ALLOW_PATH: '/fake/vaults/Obsidian_2026,/fake/vaults/obsidian-vault' });
      assert.equal(r.code, 1);
      assert.equal(r.json.error.code, 'vault_not_allowed');
      assert.deepEqual(r.calls, []);
    });
  }
  test('CUA_OBSIDIAN_ALLOW + CUA_OBSIDIAN_ALLOW_PATH 扩展后可以操作', () => {
    const r = run(['get', '--vault', 'demo', '--label', '类型'], { windowLists: [[DEMO_WIN]] }, { CUA_OBSIDIAN_ALLOW: 'demo', CUA_OBSIDIAN_ALLOW_PATH: '/fake/vaults/demo' });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(r.json.value, '进展');
  });
  test('main(argv, env) 的 env 一路传到窗口校验(不回落到 process.env)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cua-obsidian-env-'));
    const saved = { ...process.env };
    try {
      writeFileSync(join(dir, 'scenario.json'), JSON.stringify({ windowLists: [[DEMO_WIN]], elements: dialogElements() }));
      Object.assign(process.env, { FAKE_CUA_SCENARIO: join(dir, 'scenario.json'), FAKE_CUA_STATE: join(dir, 'state.json') });
      delete process.env.CUA_OBSIDIAN_ALLOW;
      const env = { CUA_DRIVER_BIN: FAKE, CUA_OBSIDIAN_REGISTRY: REGISTRY, CUA_OBSIDIAN_ALLOW: 'demo', CUA_OBSIDIAN_ALLOW_PATH: '/fake/vaults/demo', CUA_OBSIDIAN_READBACK_MS: '0' };
      const { code, output } = main(['get', '--vault', 'demo', '--label', '类型'], env, () => {});
      runsThisTest.push(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).calls);
      assert.equal(code, 0, JSON.stringify(output));
    } finally {
      for (const k of ['FAKE_CUA_SCENARIO', 'FAKE_CUA_STATE', 'CUA_OBSIDIAN_ALLOW']) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test('按路径绑定:注册表里同名的库不在允许路径 → 拒绝,不动界面', () => {
    const r = run(SELECT, {}, { CUA_OBSIDIAN_ALLOW_PATH: '/somewhere/else/vault' });
    assert.equal(r.json.error.code, 'vault_path_not_allowed');
    assert.deepEqual(uiCalls(r), []);
  });
  test('按路径绑定:默认允许路径不是注册表里那个 → 拒绝', () => {
    const r = run(['get', '--vault', 'vault', '--label', '类型'], {}, { CUA_OBSIDIAN_ALLOW_PATH: undefined });
    assert.equal(r.json.error.code, 'vault_path_not_allowed');
  });
  test('isPathAllowed:只认允许的路径(尾斜杠无关),环境变量覆盖默认值', () => {
    assert.equal(isPathAllowed('/fake/vaults/vault/', { CUA_OBSIDIAN_ALLOW_PATH: '/fake/vaults/vault' }), true);
    assert.equal(isPathAllowed('/fake/vaults/vault2', { CUA_OBSIDIAN_ALLOW_PATH: '/fake/vaults/vault' }), false);
    assert.equal(isPathAllowed('/fake/vaults/vault', {}), false);
    assert.equal(isPathAllowed('/fake/vaults/vault', { CUA_OBSIDIAN_ALLOW_PATH: '' }), false);
  });
});

suite('注册表:只读、fail-closed、内容绝不输出', () => {
  test('读不到或格式不对 → 拒绝,不调驱动', () => {
    for (const reg of ['not json', JSON.stringify({ vaults: [] }), JSON.stringify({}), JSON.stringify({ vaults: { a: { nopath: 1 } } })]) {
      const r = run(SELECT, {}, {}, { registry: reg });
      assert.equal(r.json.error.code, 'registry_unreadable', reg);
      assert.deepEqual(r.calls, []);
    }
    const r = run(SELECT, {}, { CUA_OBSIDIAN_REGISTRY: '/nonexistent/obsidian.json' });
    assert.equal(r.json.error.code, 'registry_unreadable');
    assert.doesNotMatch(r.stdout, /nonexistent/);
  });
  test('不依赖 open 字段', () => {
    const reg = structuredClone(realRegistry);
    for (const v of Object.values(reg.vaults)) delete v.open;
    const r = run(['get', '--vault', 'vault', '--label', '类型'], {}, {}, { registry: reg });
    assert.equal(r.code, 0, JSON.stringify(r.json));
  });
  test('任何输出里都不出现注册表的路径、id、标题里没有的库名', () => {
    const outs = [
      run(['windows'], { windowLists: [[...realWindows, DENIED_WIN, win('x - Obsidian 1.15.1', 7)]] }),
      run(SELECT, {}, { CUA_OBSIDIAN_ALLOW_PATH: '/elsewhere' }),
      run(SELECT, { windowLists: [[win('Work - vault - Obsidian 1.15.1')]] }, {}, { registry: { vaults: { ...realRegistry.vaults, w: { path: '/fake/vaults/Work - vault' } } } }),
      run(['snapshot', '--vault', 'vault']),
      run(SELECT, { setValue: 'ok-unchanged' }),
    ];
    for (const o of outs) {
      assert.doesNotMatch(o.stdout + o.stderr, /\/fake\/|0000000000000|demo|\/Users\//, o.stdout);
    }
  });
});

suite('约束 2:窗口唯一且匹配,动作前后都重新校验', () => {
  const reg = (...names) => ({ vaults: Object.fromEntries(names.map((n, i) => [`id${i}`, { path: `/fake/vaults/${n}` }])) });
  test('标题解析:以 " - Obsidian <版本>" 结尾、候选与注册表恰好一个命中', () => {
    const r1 = loadRegistry({ CUA_OBSIDIAN_REGISTRY: REGISTRY });
    assert.equal(resolveTitle('2026-W49-测试员未 - vault - Obsidian 1.15.1', r1).vault, 'vault');
    assert.equal(resolveTitle('vault - Obsidian 1.15.1', r1).vault, 'vault');
    assert.equal(resolveTitle('a - vault - b - vault - Obsidian 1.15.1', r1).vault, 'vault'); // 笔记名含 " - vault - "
    assert.equal(resolveTitle('note - vault - Chrome', r1).vault, null);
    assert.equal(resolveTitle('note - vault - Obsidian', r1).vault, null);
    assert.equal(resolveTitle('note - unknown - Obsidian 1.15.1', r1).reason, 'not_a_registered_vault');
  });
  test('Work - vault:注册表里两个候选都存在 → 认不出,拒绝', () => {
    const t = resolveTitle('Work - vault - Obsidian 1.15.1', ['vault', 'Work - vault'].map((name) => ({ name, path: `/fake/vaults/${name}` })));
    assert.equal(t.vault, null);
    assert.equal(t.reason, 'ambiguous_title');
    const r = run(SELECT, { windowLists: [[win('Work - vault - Obsidian 1.15.1')]] }, {}, { registry: reg('vault', 'Work - vault') });
    assert.equal(r.json.error.code, 'window_not_found');
    assert.deepEqual(uiCalls(r), []);
  });
  test('注册表里有两个目录名都叫 vault 的库 → 认不出,拒绝', () => {
    const t = resolveTitle('n - vault - Obsidian 1.15.1', [{ name: 'vault', path: '/a/vault' }, { name: 'vault', path: '/b/vault' }]);
    assert.equal(t.vault, null);
    assert.equal(t.reason, 'ambiguous_title');
  });
  test('标题里任何一段命中拒绝名单 → 拒绝', () => {
    const r1 = loadRegistry({ CUA_OBSIDIAN_REGISTRY: REGISTRY });
    for (const t of ['x - Obsidian_2026 - Obsidian 1.15.1', 'Obsidian_2026 - vault - Obsidian 1.15.1', 'a - OBSIDIAN-VAULT - vault - Obsidian 1.15.1']) {
      assert.equal(resolveTitle(t, r1).vault, null, t);
      assert.equal(resolveTitle(t, r1).denied, true, t);
    }
  });
  test('没有匹配窗口:拒绝并列出现有窗口,不动界面', () => {
    const r = run(SELECT, { windowLists: [[DEMO_WIN]] });
    assert.equal(r.json.error.code, 'window_not_found');
    assert.deepEqual(r.json.error.windows, [{ vault: 'demo', title: DEMO_WIN.title }]);
    assert.deepEqual(uiCalls(r), []);
  });
  test('两个同库窗口:拒绝,不动界面', () => {
    const r = run(PRESS, { windowLists: [[realWindows[0], win('另一篇 - vault - Obsidian 1.15.1', 79823)]] });
    assert.equal(r.json.error.code, 'window_ambiguous');
    assert.deepEqual(uiCalls(r), []);
  });
  test('非 Obsidian 应用与共享指示窗口不算', () => {
    const r = run(['get', '--vault', 'vault', '--label', '类型'], {
      windowLists: [[realWindows[0], { ...realWindows[0], app_name: 'Obsidian Helper', window_id: 1 }, { ...realWindows[0], kind: 'window_sharing_indicator', window_id: 2 }]],
    });
    assert.equal(r.code, 0);
  });
  test('窗口的 pid / window_id 不是正整数 → 拒绝', () => {
    for (const bad of [{ pid: 0 }, { pid: '68877' }, { window_id: -1 }, { window_id: 1.5 }, { pid: undefined }]) {
      const r = run(['get', '--vault', 'vault', '--label', '类型'], { windowLists: [[{ ...realWindows[0], ...bad }]] });
      assert.equal(r.json.error.code, 'driver_error', JSON.stringify(bad));
      assert.deepEqual(tools(r.calls), ['list_windows']);
    }
  });
  test('读树回包的标题、pid、app_name 不符 → 拒绝,不动界面', () => {
    for (const over of [{ stateTitle: '日记 - Obsidian_2026 - Obsidian 1.15.1' }, { stateOverrides: { pid: 1 } }, { stateOverrides: { window_id: 1 } }, { stateOverrides: { app_name: 'Other' } }, { stateOverrides: { app_name: null } }]) {
      const r = run(SELECT, over);
      assert.equal(r.json.error.code, 'window_mismatch', JSON.stringify(over));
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
  test('select 的调用顺序:读窗口 → 读树 → 再读窗口 → set_value → 再读窗口 → 读回', () => {
    const r = run(SELECT);
    assert.deepEqual(tools(r.calls), ['list_windows', 'get_window_state', 'list_windows', 'set_value', 'list_windows', 'get_window_state']);
  });
  test('key 的调用顺序:读窗口 → press_key → 再读窗口', () => {
    const r = run(KEY);
    assert.equal(r.code, 0);
    assert.deepEqual(tools(r.calls), ['list_windows', 'press_key', 'list_windows']);
    assert.deepEqual(r.calls[1].args, { pid: 68877, window_id: 79822, key: 'escape', session: r.calls[0].args.session });
  });
});

suite('多窗口同进程(按键与动作的目标未在真机验证,保守拒绝)', () => {
  test('key:还有任何其它 Obsidian 窗口(不论库名)→ 拒绝,不按键', () => {
    for (const other of [DEMO_WIN, DENIED_WIN, win('x', 9)]) {
      const r = run(KEY, { windowLists: [[realWindows[0], other]] });
      assert.equal(r.json.error.code, 'other_windows_open', other.title);
      assert.deepEqual(uiCalls(r), []);
    }
  });
  test('select / press:开着拒绝名单库或认不出的窗口 → 拒绝,不动界面', () => {
    for (const argv of [SELECT, PRESS]) {
      for (const other of [DENIED_WIN, win('无版本号的窗口', 9)]) {
        const r = run(argv, { windowLists: [[realWindows[0], other]] });
        assert.equal(r.json.error.code, 'unsafe_window_open', `${argv[0]} ${other.title}`);
        assert.deepEqual(uiCalls(r), []);
      }
    }
  });
  test('select:旁边开着一个已注册、不在拒绝名单的库窗口 → 允许', () => {
    const r = run(SELECT, { windowLists: [[realWindows[0], DEMO_WIN]] });
    assert.equal(r.code, 0, JSON.stringify(r.json));
  });
});

suite('约束 3:只调用白名单里的 Cua 工具', () => {
  test('白名单正好是这五个工具', () => {
    assert.deepEqual(Object.keys(TOOL_POLICY).sort(), ['click', 'get_window_state', 'list_windows', 'press_key', 'set_value']);
  });
  test('执行出口本身拦截:白名单外的工具与参数到不了驱动', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cua-obsidian-guard-'));
    const saved = { ...process.env };
    try {
      writeFileSync(join(dir, 'scenario.json'), JSON.stringify({ windowLists: [realWindows], elements: [] }));
      Object.assign(process.env, { FAKE_CUA_SCENARIO: join(dir, 'scenario.json'), FAKE_CUA_STATE: join(dir, 'state.json') });
      const call = makeDriver({ CUA_DRIVER_BIN: FAKE }, 'cua-obsidian-000000000000');
      const bad = [
        ['kill_app', { pid: 68877 }], ['launch_app', {}], ['type_text', { text: 'x' }], ['hotkey', {}], ['clipboard_read', {}],
        ['click', { pid: 68877, window_id: 79822, element_token: 's00000001:1', action: 'cancel' }],
        ['click', { pid: 68877, window_id: 79822, element_token: 's00000001:1', action: 'press', delivery_mode: 'foreground' }],
        ['press_key', { pid: 68877, window_id: 79822, key: 'down' }],
        ['press_key', { pid: 68877, window_id: 79822, key: 'return', modifiers: ['cmd'] }],
        ['list_windows', {}],
      ];
      for (const [t, a] of bad) assert.throws(() => call(t, a), (e) => e.code === 'tool_not_allowed', t);
      assert.equal(existsSync(join(dir, 'state.json')), false, 'a blocked call reached the driver');
      call('list_windows', { app: 'Obsidian' });
      assert.equal(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).calls.length, 1); // 拦截器之后确实能到驱动
    } finally {
      for (const k of ['FAKE_CUA_SCENARIO', 'FAKE_CUA_STATE']) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test('参数按工具列允许键:多一个键就拒绝', () => {
    const s = 'cua-obsidian-000000000000';
    assert.equal(checkDriverCall('press_key', { pid: 1, window_id: 2, key: 'tab', session: s }), null);
    assert.match(checkDriverCall('press_key', { pid: 1, window_id: 2, key: 'tab', session: s, element_token: 's00000001:1' }), /not allowed/);
    assert.match(checkDriverCall('press_key', { pid: 1, window_id: 2, key: 'tab', session: s, delivery_mode: 'background' }), /not allowed/);
    assert.match(checkDriverCall('get_window_state', { pid: 1, window_id: 2, tree_format: 'elements', include_screenshot: false, session: s, screenshot_out_file: '/tmp/x' }), /not allowed/);
    assert.ok(checkDriverCall('press_key', { pid: 1, window_id: 2, key: 'tab' }), 'session required');
    assert.ok(checkDriverCall('click', { pid: 0, window_id: 2, element_token: 's00000001:1', action: 'press', session: s }), 'pid must be positive');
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
  test('select 只用于 AXPopUpButton:对按钮/文本框拒绝', () => {
    for (const label of ['预览', '内容']) {
      const r = run(['select', '--vault', 'vault', '--label', label, '--value', 'x']);
      assert.equal(r.json.error.code, 'forbidden_target', label);
      assert.deepEqual(uiCalls(r), []);
    }
  });
  test('press 只用于 AXButton:菜单里的按钮、三色按钮、禁用按钮、下拉框都拒绝', () => {
    for (const label of ['菜单里的按钮', '关闭', '类型', '已禁用']) {
      const r = run(['press', '--vault', 'vault', '--label', label]);
      assert.equal(r.json.error.code, 'forbidden_target', label);
      assert.deepEqual(uiCalls(r), [], label);
    }
  });
  test('菜单栏下同名按钮被排除:press 保存周报 只命中对话框里那个,用树里返回的令牌', () => {
    const r = run(['press', '--vault', 'vault', '--label', '保存周报'], { pressChangesTree: true });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    const read = r.calls.find((c) => c.tool === 'get_window_state');
    assert.ok(read);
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
    assert.deepEqual(uiCalls(r), []);
  });
  test('同标签多个且没给 --nth:拒绝并列出候选(不含被禁止的),不猜', () => {
    const r = run(['select', '--vault', 'vault', '--label', '公司', '--value', '样例生物']);
    assert.equal(r.json.error.code, 'ambiguous');
    assert.deepEqual(r.json.error.candidates.map((c) => c.value), ['示例科技', '样例生物']);
    assert.deepEqual(uiCalls(r), []);
  });
  test('--nth 只在允许的同名控件里数:菜单里排在前面的同名下拉框不占位', () => {
    const r = run(['select', '--vault', 'vault', '--label', '公司', '--nth', '1', '--value', '另一家'], { setValue: 'ok-applied' });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(r.calls.find((c) => c.tool === 'set_value').args.element_token, 's00000001:201');
    assert.equal(valueOf(r.elements, 201), '另一家');
    assert.equal(valueOf(r.elements, 216), '菜单里的公司');
  });
  test('--nth 2 写到磁盘状态里的是第二个', () => {
    const r = run(['select', '--vault', 'vault', '--label', '公司', '--nth', '2', '--value', '另一家'], { setValue: 'ok-applied' });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(valueOf(r.elements, 206), '另一家');
    assert.equal(valueOf(r.elements, 201), '示例科技');
  });
  test('--nth 超出范围:拒绝', () => {
    const r = run(['get', '--vault', 'vault', '--label', '公司', '--nth', '3']);
    assert.equal(r.json.error.code, 'not_found');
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
  test('真机行为:set_value 报错但实际已改 → 成功(读回为准)', () => {
    const r = run(SELECT, { setValue: 'error-applied' });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(r.json.value, '决策');
    assert.equal(valueOf(r.elements, 202), '决策');
    assert.match(r.json.set_value_raw.stderr, /exposed no options/);
  });
  test('set_value 报成功但值没变 → 失败,带读回值与原始返回', () => {
    const r = run(SELECT, { setValue: 'ok-unchanged' });
    assert.equal(r.code, 1);
    assert.equal(r.json.error.code, 'readback_mismatch');
    assert.equal(r.json.error.readback, '进展');
    assert.match(r.json.error.set_value_raw.stdout, /"status": "ok"/);
    assert.equal(valueOf(r.elements, 202), '进展');
  });
  test('set_value 报错且值没变 → 失败,带原始报错文本', () => {
    const r = run(SELECT, { setValue: 'error-unchanged' });
    assert.equal(r.json.error.code, 'readback_mismatch');
    assert.match(r.json.error.set_value_raw.stderr, /exposed no options/);
  });
  test('同名控件在动作后换了位置:按位置读回会误报成功,这里必须失败', () => {
    // 公司#1=示例科技、公司#2=样例生物;要求 #1 设为「样例生物」,驱动没改,应用却把两者换了位置
    const r = run(['select', '--vault', 'vault', '--label', '公司', '--nth', '1', '--value', '样例生物'], { setValue: 'ok-unchanged', swapAfterSet: [201, 206] });
    assert.equal(r.code, 1, JSON.stringify(r.json));
    assert.equal(r.json.error.code, 'readback_mismatch');
    assert.match(r.json.error.message, /reordered/);
  });
  test('读回的树截断:加大 max_elements 重读', () => {
    const r = run(['get', '--vault', 'vault', '--label', '类型'], { elementsNeeded: 1000 });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.deepEqual(r.calls.filter((c) => c.tool === 'get_window_state').map((c) => c.args.max_elements), [700, 2000]);
  });
  test('一直截断:失败,不动界面', () => {
    const r = run(SELECT, { alwaysTruncated: true });
    assert.equal(r.json.error.code, 'tree_truncated');
    assert.deepEqual(uiCalls(r), []);
  });
});

suite('约束 6:同一个 session 标签,动作用最新读取的令牌与 ui_tree_revision', () => {
  test('所有调用带同一个标签;令牌来自紧邻的读取', () => {
    const r = run(SELECT);
    assert.equal(new Set(r.calls.map((c) => c.args.session)).size, 1);
    const set = r.calls.find((c) => c.tool === 'set_value');
    assert.equal(set.args.element_token, 's00000001:202');
    assert.equal(set.args.ui_tree_revision, 1001);
    assert.equal(r.code, 0);
  });
  test('两次运行用不同的标签', () => {
    assert.notEqual(run(['windows']).calls[0].args.session, run(['windows']).calls[0].args.session);
  });
});

suite('press / key:看驱动的结果,如实报告', () => {
  test('树变了 → changed:true;effect 原样报告', () => {
    const r = run(PRESS, { pressChangesTree: true });
    assert.equal(r.code, 0);
    assert.equal(r.json.changed, true);
    assert.equal(r.json.effect, 'unverifiable');
  });
  test('树没变 → changed:false,effect suspected_noop 原样报告,仍退出 0', () => {
    const r = run(PRESS);
    assert.equal(r.json.changed, false);
    assert.equal(r.json.effect, 'suspected_noop');
  });
  test('只是序号漂移、内容没变 → changed:false', () => {
    const r = run(PRESS, { pressRenumbers: true });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(r.json.changed, false);
  });
  for (const [name, res] of [['退出码非 0', { json: { status: 'ok' }, exit: 1 }], ['refusal', { json: { refusal: { code: 'stale_revision' } }, exit: 0 }], ['status refused', { json: { status: 'refused' }, exit: 0 }]]) {
    test(`press:驱动${name} → 失败,带原始返回,不再做任何调用`, () => {
      const r = run(PRESS, { clickResult: res, pressChangesTree: true });
      assert.equal(r.code, 1);
      assert.equal(r.json.error.code, 'action_refused');
      assert.ok(r.json.error.raw);
      assert.deepEqual(tools(r.calls).slice(-1), ['click']);
    });
    test(`key:驱动${name} → 失败,不再做任何调用`, () => {
      const r = run(KEY, { keyResult: res });
      assert.equal(r.json.error.code, 'action_refused');
      assert.deepEqual(tools(r.calls).slice(-1), ['press_key']);
    });
  }
});

suite('get / snapshot(只读)', () => {
  test('get 读当前值,不调任何动界面的工具', () => {
    const r = run(['get', '--vault', 'vault', '--label', '跟进']);
    assert.equal(r.json.value, '自动归到:主基金 · 初聊');
    assert.deepEqual(tools(r.calls), ['list_windows', 'get_window_state']);
  });
  test('snapshot 输出控件摘要;--query 透传', () => {
    const r = run(['snapshot', '--vault', 'vault', '--query', '类型']);
    assert.equal(r.code, 0);
    assert.equal(r.calls[1].args.query, '类型');
    assert.ok(r.json.controls.some((c) => c.role === 'AXPopUpButton' && c.label === '类型' && c.value === '进展'));
  });
});

suite('约束 7 / 8:不联网、不写文件、失败不补救', () => {
  const src = readFileSync(SCRIPT, 'utf8');
  test('源码里没有网络 API、没有写文件、没有改配置', () => {
    for (const re of [/\bfetch\s*\(/, /node:(http|https|net|dgram|tls|dns)/, /WebSocket/, /writeFile|appendFile|createWriteStream|mkdirSync|rmSync|unlink|renameSync|copyFile/, /set_config|telemetry/]) {
      assert.doesNotMatch(src, re);
    }
  });
  test('读回不一致时不再发任何动界面的调用', () => {
    const r = run(SELECT, { setValue: 'error-unchanged' });
    assert.equal(uiCalls(r).length, 1);
    assert.deepEqual(tools(r.calls).slice(-1), ['get_window_state']);
  });
});
