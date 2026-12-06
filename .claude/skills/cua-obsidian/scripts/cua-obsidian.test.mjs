// node --test。全部用假的 cua-driver(fixtures/fake-cua-driver.mjs)与录好的夹具,不依赖真实 Obsidian / Cua Driver。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOL_POLICY, checkDriverCall, isVaultAllowed, parseVaultFromTitle, labelOf } from './cua-obsidian.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, 'cua-obsidian.mjs');
const FAKE = join(here, 'fixtures/fake-cua-driver.mjs');
chmodSync(FAKE, 0o755);
const realWindows = JSON.parse(readFileSync(join(here, 'fixtures/list-windows.real.json'), 'utf8')).windows;
const dialog = JSON.parse(readFileSync(join(here, 'fixtures/dialog.elements.json'), 'utf8')).elements;

const win = (title, window_id = 79822, pid = 68877) => ({ ...realWindows[0], title, window_id, pid });
const OTHER = win('日记 - Obsidian_2026 - Obsidian 1.15.1', 5555, 68877);

function run(argv, scenarioOver = {}, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cua-obsidian-test-'));
  const scenario = { windowLists: [realWindows], elements: structuredClone(dialog), setValue: 'error-applied', ...scenarioOver };
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify(scenario));
  const r = spawnSync(process.execPath, [SCRIPT, ...argv], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH, CUA_DRIVER_BIN: FAKE, CUA_OBSIDIAN_READBACK_MS: '0',
      FAKE_CUA_SCENARIO: join(dir, 'scenario.json'), FAKE_CUA_STATE: join(dir, 'state.json'), ...env,
    },
  });
  const lines = r.stdout.trim().split('\n').filter(Boolean);
  const state = existsSync(join(dir, 'state.json')) ? JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) : { calls: [], elements: scenario.elements };
  let json = null;
  try { json = JSON.parse(lines.at(-1) ?? 'null'); } catch { /* 留给断言 */ }
  return { code: r.status, json, lines, stderr: r.stderr, calls: state.calls, elements: state.elements };
}
const tools = (calls) => calls.map((c) => c.tool);
const UI_TOOLS = ['set_value', 'click', 'press_key'];
const valueOf = (elements, idx) => elements.find((e) => e.element_index === idx)?.value;

// 每个测试结束都核对:假驱动只收到过白名单里的工具与参数(约束 3)
function assertOnlyWhitelisted(calls) {
  for (const c of calls) assert.equal(checkDriverCall(c.tool, c.args), null, `driver got non-whitelisted call ${JSON.stringify(c)}`);
}

describe('输出形态', () => {
  test('每条命令只输出一行 JSON', () => {
    const r = run(['windows']);
    assert.equal(r.lines.length, 1);
    assert.equal(r.code, 0);
  });
  test('用法错误:退出码 2,一行 JSON,不调驱动', () => {
    const r = run(['select', '--vault', 'vault', '--label', '类型']);
    assert.equal(r.code, 2);
    assert.equal(r.json.ok, false);
    assert.deepEqual(r.calls, []);
  });
});

describe('windows(只读)', () => {
  test('列出窗口与解析出的 vault 名,只调用 list_windows', () => {
    const r = run(['windows'], { windowLists: [[...realWindows, OTHER]] });
    assert.equal(r.code, 0);
    assert.deepEqual(r.json.windows.map((w) => w.vault), ['vault', 'Obsidian_2026']);
    assert.deepEqual(tools(r.calls), ['list_windows']);
    assert.deepEqual(r.calls[0].args.app, 'Obsidian');
  });
  test('标题解析:从右切 " - ",最后一段须是 Obsidian <版本>', () => {
    assert.equal(parseVaultFromTitle('2026-W49-测试员未 - vault - Obsidian 1.15.1'), 'vault');
    assert.equal(parseVaultFromTitle('a - b - c - vault - Obsidian 1.15.1'), 'vault');
    assert.equal(parseVaultFromTitle('vault - Obsidian 1.15.1'), 'vault');
    assert.equal(parseVaultFromTitle('Obsidian'), null);
    assert.equal(parseVaultFromTitle('note - vault - Chrome'), null);
  });
});

describe('约束 1:只操作允许的 vault', () => {
  test('默认只允许 vault;黑名单永远拒绝,环境变量也绕不过(不分大小写)', () => {
    assert.equal(isVaultAllowed('vault', {}), true);
    assert.equal(isVaultAllowed('demo', {}), false);
    assert.equal(isVaultAllowed('demo', { CUA_OBSIDIAN_ALLOW: 'demo, other' }), true);
    for (const bad of ['Obsidian_2026', 'obsidian-vault', 'OBSIDIAN_2026', ' obsidian-vault ']) {
      assert.equal(isVaultAllowed(bad, { CUA_OBSIDIAN_ALLOW: `${bad},Obsidian_2026,obsidian-vault` }), false, bad);
    }
  });
  for (const argv of [
    ['select', '--vault', 'Obsidian_2026', '--label', '类型', '--value', '决策'],
    ['press', '--vault', 'obsidian-vault', '--label', '预览'],
    ['key', '--vault', 'Obsidian_2026', '--key', 'escape'],
    ['get', '--vault', 'obsidian-vault', '--label', '类型'],
    ['snapshot', '--vault', 'Obsidian_2026'],
  ]) {
    test(`黑名单 vault 即使在 CUA_OBSIDIAN_ALLOW 里也拒绝,且一次驱动调用都不发:${argv.join(' ')}`, () => {
      const r = run(argv, { windowLists: [[OTHER, win('x - obsidian-vault - Obsidian 1.15.1', 6666)]] }, { CUA_OBSIDIAN_ALLOW: 'Obsidian_2026,obsidian-vault' });
      assert.equal(r.code, 1);
      assert.equal(r.json.error.code, 'vault_not_allowed');
      assert.deepEqual(r.calls, []);
    });
  }
  test('不在允许名单的 vault 拒绝,不调驱动', () => {
    const r = run(['select', '--vault', 'demo', '--label', '类型', '--value', '决策']);
    assert.equal(r.json.error.code, 'vault_not_allowed');
    assert.deepEqual(r.calls, []);
  });
  test('CUA_OBSIDIAN_ALLOW 扩展后可以操作', () => {
    const r = run(['get', '--vault', 'demo', '--label', '类型'], { windowLists: [[win('n - demo - Obsidian 1.15.1')]] }, { CUA_OBSIDIAN_ALLOW: 'demo' });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(r.json.value, '进展');
  });
});

describe('约束 2:窗口唯一且匹配,动作前后都重新校验', () => {
  test('没有匹配窗口:拒绝并列出现有窗口(vault 与标题),不动界面', () => {
    const r = run(['select', '--vault', 'vault', '--label', '类型', '--value', '决策'], { windowLists: [[OTHER]] });
    assert.equal(r.json.error.code, 'window_not_found');
    assert.deepEqual(r.json.error.windows, [{ vault: 'Obsidian_2026', title: OTHER.title }]);
    assert.ok(!tools(r.calls).some((t) => UI_TOOLS.includes(t)));
  });
  test('两个同 vault 窗口:拒绝,不动界面', () => {
    const r = run(['press', '--vault', 'vault', '--label', '预览'], { windowLists: [[realWindows[0], win('另一篇 - vault - Obsidian 1.15.1', 79823)]] });
    assert.equal(r.json.error.code, 'window_ambiguous');
    assert.equal(r.json.error.windows.length, 2);
    assert.ok(!tools(r.calls).some((t) => UI_TOOLS.includes(t)));
  });
  test('非 Obsidian 应用与共享指示窗口不算', () => {
    const r = run(['get', '--vault', 'vault', '--label', '类型'], {
      windowLists: [[realWindows[0], { ...realWindows[0], app_name: 'Obsidian Helper', window_id: 1 }, { ...realWindows[0], kind: 'window_sharing_indicator', window_id: 2 }]],
    });
    assert.equal(r.code, 0);
  });
  test('读树回包的窗口标题不是该 vault:拒绝', () => {
    const r = run(['select', '--vault', 'vault', '--label', '类型', '--value', '决策'], { stateTitle: '日记 - Obsidian_2026 - Obsidian 1.15.1' });
    assert.equal(r.json.error.code, 'window_mismatch');
    assert.ok(!tools(r.calls).some((t) => UI_TOOLS.includes(t)));
  });
  for (const [cmd, argv] of [
    ['select', ['select', '--vault', 'vault', '--label', '类型', '--value', '决策']],
    ['press', ['press', '--vault', 'vault', '--label', '预览']],
    ['key', ['key', '--vault', 'vault', '--key', 'escape']],
  ]) {
    test(`${cmd}:动作前窗口被切换(读树之后)→ 拒绝,不动界面`, () => {
      const r = run(argv, { windowLists: [realWindows, [OTHER]] });
      assert.equal(r.code, 1);
      assert.equal(r.json.error.code, 'window_not_found');
      assert.ok(!tools(r.calls).some((t) => UI_TOOLS.includes(t)), JSON.stringify(tools(r.calls)));
    });
    test(`${cmd}:动作后窗口标题变成别的 vault → 报失败`, () => {
      const r = run(argv, { windowLists: [realWindows, realWindows, [OTHER]], pressChangesTree: true });
      assert.equal(r.code, 1);
      assert.equal(tools(r.calls).filter((t) => UI_TOOLS.includes(t)).length, 1);
      assert.equal(r.json.error.code, 'window_changed_after_action');
      assert.deepEqual(tools(r.calls).slice(-1), ['list_windows']); // 发现变了就停,不再读回、不补救
    });
  }
  test('select 的调用顺序:读窗口 → 读树 → 再读窗口 → set_value → 再读窗口 → 读回', () => {
    const r = run(['select', '--vault', 'vault', '--label', '类型', '--value', '决策']);
    assert.deepEqual(tools(r.calls), ['list_windows', 'get_window_state', 'list_windows', 'set_value', 'list_windows', 'get_window_state']);
  });
  test('key 的调用顺序:读窗口 → 再读窗口 → press_key → 再读窗口', () => {
    const r = run(['key', '--vault', 'vault', '--key', 'escape']);
    assert.equal(r.code, 0);
    assert.deepEqual(tools(r.calls), ['list_windows', 'list_windows', 'press_key', 'list_windows']);
    assert.deepEqual(r.calls[2].args, { pid: 68877, window_id: 79822, key: 'escape', session: r.calls[0].args.session });
  });
});

describe('约束 3:只调用白名单里的 Cua 工具', () => {
  test('白名单正好是这五个工具', () => {
    assert.deepEqual(Object.keys(TOOL_POLICY).sort(), ['click', 'get_window_state', 'list_windows', 'press_key', 'set_value']);
  });
  test('白名单外的工具一律拒绝', () => {
    for (const t of ['kill_app', 'launch_app', 'clipboard_read', 'clipboard_write', 'type_text', 'type_text_chars', 'hotkey', 'drag',
      'browser_eval', 'install_extension', 'bring_to_front', 'run_steps', 'scroll', 'invoke_menu', 'set_config', 'zoom']) {
      assert.match(checkDriverCall(t, {}) ?? '', /not whitelisted/, t);
    }
  });
  test('click 只许 press;press_key 只许 escape/return/tab;前台模式、修饰键、像素坐标一律拒绝', () => {
    assert.equal(checkDriverCall('click', { element_token: 's00000001:1', action: 'press' }), null);
    assert.ok(checkDriverCall('click', { element_token: 's00000001:1', action: 'cancel' }));
    assert.ok(checkDriverCall('click', { element_token: 's00000001:1', action: 'pick' }));
    assert.ok(checkDriverCall('click', { element_token: 's00000001:1' }));
    assert.ok(checkDriverCall('click', { x: 10, y: 10, action: 'press' }));
    for (const k of ['escape', 'return', 'tab']) assert.equal(checkDriverCall('press_key', { key: k }), null);
    for (const k of ['down', 'space', 'q', 'f1', 'delete']) assert.ok(checkDriverCall('press_key', { key: k }), k);
    assert.ok(checkDriverCall('press_key', { key: 'return', modifiers: ['cmd'] }));
    assert.ok(checkDriverCall('click', { element_token: 's00000001:1', action: 'press', modifier: ['cmd'] }));
    for (const t of ['click', 'press_key', 'set_value']) {
      assert.ok(checkDriverCall(t, { action: 'press', key: 'escape', delivery_mode: 'foreground' }), t);
      assert.ok(checkDriverCall(t, { action: 'press', key: 'escape', delivery_mode: 'background' }), t);
    }
  });
  test('key 子命令只接受 escape/return/tab,其它键不调驱动', () => {
    for (const k of ['down', 'cmd+q', 'space']) {
      const r = run(['key', '--vault', 'vault', '--key', k]);
      assert.equal(r.code, 2, k);
      assert.deepEqual(r.calls, []);
    }
  });
  test('一整轮各子命令下来,假驱动只收到白名单内的调用', () => {
    for (const argv of [
      ['windows'], ['snapshot', '--vault', 'vault'], ['get', '--vault', 'vault', '--label', '类型'],
      ['select', '--vault', 'vault', '--label', '类型', '--value', '决策'], ['press', '--vault', 'vault', '--label', '预览'],
      ['key', '--vault', 'vault', '--key', 'tab'],
    ]) assertOnlyWhitelisted(run(argv, { pressChangesTree: true }).calls);
  });
});

describe('约束 4:只按「角色 + 标签(+ --nth)」定位,不按序号', () => {
  test('标签 = description,没有则 title;无标签控件(只有值)不算有标签', () => {
    assert.equal(labelOf({ description: '类型', value: '进展', label: '类型' }), '类型');
    assert.equal(labelOf({ title: '预览', label: '预览' }), '预览');
    assert.equal(labelOf({ value: '主基金', label: '主基金' }), null);
  });
  test('select 只用于 AXPopUpButton:对按钮/文本框拒绝,不动界面', () => {
    for (const label of ['预览', '内容']) {
      const r = run(['select', '--vault', 'vault', '--label', label, '--value', 'x']);
      assert.equal(r.json.error.code, 'forbidden_target', label);
      assert.ok(!tools(r.calls).some((t) => UI_TOOLS.includes(t)));
    }
  });
  test('press 只用于 AXButton:菜单栏项、菜单里的按钮、三色按钮、禁用按钮、下拉框都拒绝', () => {
    for (const label of ['Obsidian', 'Apple', '菜单里的按钮', '关闭', '类型', '已禁用']) {
      const r = run(['press', '--vault', 'vault', '--label', label]);
      assert.equal(r.code, 1, label);
      assert.equal(r.json.error.code, 'forbidden_target', label);
      assert.ok(!tools(r.calls).some((t) => UI_TOOLS.includes(t)), label);
    }
  });
  test('菜单栏下同名按钮被排除:press 保存周报 只命中对话框里那个', () => {
    const r = run(['press', '--vault', 'vault', '--label', '保存周报'], { pressChangesTree: true });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    const click = r.calls.find((c) => c.tool === 'click');
    assert.match(click.args.element_token, /:299$/);
  });
  test('无标签的下拉框按它的值找不到(不会把值当标签)', () => {
    const r = run(['select', '--vault', 'vault', '--label', '主基金', '--value', '其他']);
    assert.equal(r.json.error.code, 'not_found');
    assert.ok(!tools(r.calls).includes('set_value'));
  });
  test('同标签多个且没给 --nth:拒绝并列出候选,不猜', () => {
    const r = run(['select', '--vault', 'vault', '--label', '公司', '--value', '样例生物']);
    assert.equal(r.json.error.code, 'ambiguous');
    assert.deepEqual(r.json.error.candidates.map((c) => c.value), ['示例科技', '样例生物']);
    assert.ok(!tools(r.calls).includes('set_value'));
  });
  test('--nth 选第 N 个(从 1 开始),写到磁盘状态里的是那一个', () => {
    const r = run(['select', '--vault', 'vault', '--label', '公司', '--nth', '2', '--value', '另一家'], { setValue: 'ok-applied' });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(valueOf(r.elements, 266), '另一家');
    assert.equal(valueOf(r.elements, 261), '示例科技');
  });
  test('--nth 超出范围:拒绝', () => {
    const r = run(['get', '--vault', 'vault', '--label', '公司', '--nth', '3']);
    assert.equal(r.json.error.code, 'not_found');
  });
  test('命令行不接受行号/令牌', () => {
    for (const argv of [['press', '--vault', 'vault', '--index', '252'], ['press', '--vault', 'vault', '--token', 's0000000a:252'], ['press', '--vault', 'vault', '--label', '预览', '--row', '252']]) {
      const r = run(argv);
      assert.equal(r.code, 2, argv.join(' '));
      assert.deepEqual(r.calls, []);
    }
  });
});

describe('约束 5:不信 set_value 的返回值,读回为准', () => {
  test('真机行为:set_value 报错但实际已改 → 成功(读回为准)', () => {
    const r = run(['select', '--vault', 'vault', '--label', '类型', '--value', '决策'], { setValue: 'error-applied' });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(r.json.ok, true);
    assert.equal(r.json.value, '决策');
    assert.equal(valueOf(r.elements, 262), '决策');
  });
  test('set_value 报成功但值没变 → 失败,带读回值与原始返回', () => {
    const r = run(['select', '--vault', 'vault', '--label', '类型', '--value', '决策'], { setValue: 'ok-unchanged' });
    assert.equal(r.code, 1);
    assert.equal(r.json.error.code, 'readback_mismatch');
    assert.equal(r.json.error.readback, '进展');
    assert.equal(r.json.error.expected, '决策');
    assert.match(r.json.error.set_value_raw.stdout, /"status": "ok"/);
    assert.equal(valueOf(r.elements, 262), '进展');
  });
  test('set_value 报错且值没变 → 失败,带原始报错文本', () => {
    const r = run(['select', '--vault', 'vault', '--label', '类型', '--value', '决策'], { setValue: 'error-unchanged' });
    assert.equal(r.code, 1);
    assert.equal(r.json.error.code, 'readback_mismatch');
    assert.match(r.json.error.set_value_raw.stderr, /exposed no options/);
    assert.notEqual(r.json.error.set_value_raw.exit, 0);
  });
  test('不存在的选项:值没变 → 失败', () => {
    const r = run(['select', '--vault', 'vault', '--label', '类型', '--value', '不存在'], { setValue: 'ok-applied' });
    assert.equal(r.json.error.code, 'readback_mismatch');
    assert.equal(valueOf(r.elements, 262), '进展');
  });
  test('读回的树截断:加大 max_elements 重读', () => {
    const r = run(['get', '--vault', 'vault', '--label', '类型'], { elementsNeeded: 1000 });
    assert.equal(r.code, 0, JSON.stringify(r.json));
    const reads = r.calls.filter((c) => c.tool === 'get_window_state').map((c) => c.args.max_elements);
    assert.deepEqual(reads, [700, 2000]);
  });
  test('一直截断:失败,不猜,不动界面', () => {
    const r = run(['select', '--vault', 'vault', '--label', '类型', '--value', '决策'], { alwaysTruncated: true });
    assert.equal(r.json.error.code, 'tree_truncated');
    assert.ok(!tools(r.calls).some((t) => UI_TOOLS.includes(t)));
  });
  test('读树用结构化 elements,不靠 Markdown', () => {
    const r = run(['get', '--vault', 'vault', '--label', '类型']);
    assert.equal(r.calls.find((c) => c.tool === 'get_window_state').args.tree_format, 'elements');
  });
});

describe('约束 6:同一个 session 标签,动作用最新读取的令牌', () => {
  test('所有调用带同一个 cua-obsidian-<随机> 标签;令牌来自紧邻的读取,并带上它的 ui_tree_revision', () => {
    const r = run(['select', '--vault', 'vault', '--label', '类型', '--value', '决策']);
    const sessions = new Set(r.calls.map((c) => c.args.session));
    assert.equal(sessions.size, 1);
    assert.match([...sessions][0], /^cua-obsidian-[0-9a-f]{8,}$/);
    const set = r.calls.find((c) => c.tool === 'set_value');
    assert.equal(set.args.element_token, 's00000001:262');
    assert.equal(set.args.ui_tree_revision, 1001);
    assert.equal(r.code, 0);
  });
  test('两次运行用不同的标签', () => {
    const a = run(['windows']).calls[0].args.session;
    const b = run(['windows']).calls[0].args.session;
    assert.notEqual(a, b);
  });
});

describe('press:报告界面有没有变化,只报告不判定', () => {
  test('树变了 → changed:true', () => {
    const r = run(['press', '--vault', 'vault', '--label', '预览'], { pressChangesTree: true });
    assert.equal(r.code, 0);
    assert.equal(r.json.changed, true);
    assert.equal(r.json.click.effect, 'unverifiable');
  });
  test('树没变 → changed:false,仍退出 0', () => {
    const r = run(['press', '--vault', 'vault', '--label', '预览']);
    assert.equal(r.code, 0);
    assert.equal(r.json.changed, false);
    assert.equal(r.json.click.effect, 'suspected_noop');
  });
});

describe('get / snapshot(只读)', () => {
  test('get 读当前值,不调任何动界面的工具', () => {
    const r = run(['get', '--vault', 'vault', '--label', '跟进']);
    assert.equal(r.json.value, '自动归到:主基金 · 初聊');
    assert.equal(r.json.role, 'AXPopUpButton');
    assert.deepEqual(tools(r.calls), ['list_windows', 'get_window_state']);
  });
  test('snapshot 输出控件摘要;--query 透传', () => {
    const r = run(['snapshot', '--vault', 'vault', '--query', '类型']);
    assert.equal(r.code, 0);
    assert.equal(r.calls[1].args.query, '类型');
    assert.ok(r.json.controls.some((c) => c.role === 'AXPopUpButton' && c.label === '类型' && c.value === '进展' && c.row === 262));
    assert.deepEqual(tools(r.calls), ['list_windows', 'get_window_state']);
  });
});

describe('约束 7 / 8:不联网、不写文件、失败不补救', () => {
  const src = readFileSync(SCRIPT, 'utf8');
  test('源码里没有网络 API、没有写文件、没有改配置', () => {
    for (const re of [/\bfetch\s*\(/, /node:(http|https|net|dgram|tls|dns)/, /WebSocket/, /writeFile|appendFile|createWriteStream|mkdirSync|rmSync|unlink/, /set_config|telemetry/]) {
      assert.doesNotMatch(src, re);
    }
  });
  test('读回不一致时不再发任何动界面的调用(不自动按 Escape)', () => {
    const r = run(['select', '--vault', 'vault', '--label', '类型', '--value', '决策'], { setValue: 'error-unchanged' });
    assert.equal(tools(r.calls).filter((t) => UI_TOOLS.includes(t)).length, 1);
    assert.deepEqual(tools(r.calls).slice(-1), ['get_window_state']);
  });
});
