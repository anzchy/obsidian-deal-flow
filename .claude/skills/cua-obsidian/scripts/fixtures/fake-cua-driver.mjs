#!/usr/bin/env node
// 假的 cua-driver,只用于 cua-obsidian.test.mjs。不碰真实应用。
// 用法同真机:fake-cua-driver.mjs call <tool> '<json>'
// 环境变量:
//   FAKE_CUA_SCENARIO  场景 JSON 路径(见 cua-obsidian.test.mjs 的 run())
//   FAKE_CUA_STATE     状态文件路径(调用日志、snapshot 计数、当前元素);不存在时按场景初始化
// 模拟的真机行为(2026-12-06 spike 与只读采样):
//   - 每次 get_window_state 产生新的 snapshot_id,同一 session 之前的令牌过期(stale_element_token)
//   - 元素带 element_token `<snapshot_id>:<element_index>`;没有 label 的元素按真机退回到 description/title/value
//   - max_elements 不够时 truncated:true
//   - set_value 四种行为:error-applied(真机:报错但已改)/ ok-unchanged / error-unchanged / ok-applied
//   - list_windows 按调用次序返回场景里的第 n 个窗口列表(模拟窗口被切换)
// 收到任何调用都先记进日志,再决定怎么回——测试据此检查脚本发出过什么。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const [, , sub, tool, rawArgs] = process.argv;
const scenario = JSON.parse(readFileSync(process.env.FAKE_CUA_SCENARIO, 'utf8'));
const statePath = process.env.FAKE_CUA_STATE;
const state = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, 'utf8'))
  : { calls: [], snapshotCounter: 0, sessions: {}, listCount: 0, elements: scenario.elements ?? [] };

const save = () => writeFileSync(statePath, JSON.stringify(state));
const out = (obj, code = 0) => { save(); process.stdout.write(JSON.stringify(obj, null, 2) + '\n'); process.exit(code); };
const fail = (text, code = 1) => { save(); process.stderr.write(text + '\n'); process.exit(code); };

let args = {};
try { args = rawArgs ? JSON.parse(rawArgs) : {}; } catch { args = { _unparsed: rawArgs }; }
state.calls.push({ sub, tool, args });
if (sub !== 'call') fail(`fake: unsupported subcommand ${sub}`, 2);

const tokenOk = (token, session) => {
  const sid = String(token ?? '').split(':')[0];
  return Boolean(session) && state.sessions[session] === sid;
};
const findByToken = (token) => {
  const row = Number(String(token).split(':')[1]);
  return state.elements.find((e) => e.element_index === row);
};
const stale = () => out({ refusal: { code: 'stale_element_token', message: 'snapshot is no longer current for this session' } }, 1);
const allWindows = () => scenario.windowLists.flat();

switch (tool) {
  case 'list_windows': {
    const lists = scenario.windowLists;
    const list = lists[Math.min(state.listCount, lists.length - 1)];
    state.listCount += 1;
    out({ current_space_id: 1, windows: list });
    break;
  }
  case 'get_window_state': {
    const win = allWindows().find((w) => w.window_id === args.window_id && w.pid === args.pid);
    if (!win) out({ refusal: { code: 'window_id_not_found' } }, 1);
    state.snapshotCounter += 1;
    const sid = 's' + state.snapshotCounter.toString(16).padStart(8, '0');
    if (args.session) state.sessions[args.session] = sid;
    const max = args.max_elements ?? 250;
    const truncated = scenario.alwaysTruncated === true || max < (scenario.elementsNeeded ?? 0);
    let els = state.elements.map((e) => {
      const { options, ...rest } = e;
      const label = e.label ?? e.description ?? e.title ?? e.value;
      return { ...rest, ...(label !== undefined ? { label } : {}), element_token: `${sid}:${e.element_index}` };
    });
    if (scenario.omitTokens) els = els.map(({ element_token, ...r }) => r);
    if (args.query) {
      const qs = String(args.query).toLowerCase().split('|');
      els = els.filter((e) => qs.some((q) => JSON.stringify([e.role, e.label, e.value]).toLowerCase().includes(q)));
    }
    if (truncated) els = els.slice(0, Math.max(1, Math.floor(els.length / 2)));
    const reply = {
      app_name: 'Obsidian', pid: win.pid, window_id: win.window_id, window_title: scenario.stateTitle ?? win.title,
      snapshot_id: sid, ui_tree_revision: 1000 + state.snapshotCounter, truncated,
      returned_element_count: els.length, total_element_count: state.elements.length,
      tree_format: args.tree_format ?? 'markdown',
      ...(args.tree_format === 'elements' || args.tree_format === 'both'
        ? { elements: els }
        : { tree_markdown: els.map((e) => `- [${e.element_index}] ${e.role}`).join('\n') }),
      ...(scenario.stateOverrides ?? {}),
    };
    for (const k of scenario.stateOmit ?? []) delete reply[k];
    out(reply);
    break;
  }
  case 'set_value': {
    const mode = scenario.setValue ?? 'error-applied';
    const fresh = tokenOk(args.element_token, args.session);
    const el = fresh ? findByToken(args.element_token) : null;
    const applies = mode === 'error-applied' || mode === 'ok-applied';
    if (el && applies && (!el.options || el.options.includes(args.value))) el.value = args.value;
    if (scenario.swapAfterSet) {
      // 模拟应用把两个同名控件换了位置(数组顺序与 element_index 都换)
      const [a, b] = scenario.swapAfterSet;
      const ia = state.elements.findIndex((e) => e.element_index === a);
      const ib = state.elements.findIndex((e) => e.element_index === b);
      const ea = state.elements[ia]; const eb = state.elements[ib];
      state.elements[ia] = { ...eb, element_index: a };
      state.elements[ib] = { ...ea, element_index: b };
    }
    if (scenario.mutateAfterSet) {
      // 模拟应用重绘:删掉一些控件、加上新的
      const { remove = [], add = [] } = scenario.mutateAfterSet;
      state.elements = [...state.elements.filter((e) => !remove.includes(e.element_index)), ...add];
    }
    if (!fresh) stale();
    if (mode.startsWith('error')) fail(readFileSync(new URL('./set-value-error.real.txt', import.meta.url), 'utf8').trim());
    out({ status: 'ok', committed: 'unproven', summary: `set ${args.value}` });
    break;
  }
  case 'click': {
    if (scenario.clickResult) out(scenario.clickResult.json, scenario.clickResult.exit ?? 0);
    if (!tokenOk(args.element_token, args.session)) stale();
    if (scenario.pressChangesTree) {
      state.elements.push({ element_index: 900 + state.calls.length, role: 'AXStaticText', value: '已保存', parent_index: 1, depth: 3, enabled: true });
    }
    if (scenario.pressRenumbers) {
      // 树内容不变,只是序号整体偏移(真机上序号随每次读取漂移)
      const shift = (i) => (i === 0 ? 0 : i + 1000); // 根窗口始终是 0
      state.elements = state.elements.map((e) => ({ ...e, element_index: shift(e.element_index), ...(e.parent_index !== undefined ? { parent_index: shift(e.parent_index) } : {}) }));
    }
    out({ status: 'ok', effect: scenario.pressChangesTree ? 'unverifiable' : 'suspected_noop', route: 'ax_action', summary: 'AXPress' });
    break;
  }
  case 'press_key': {
    if (scenario.keyResult) out(scenario.keyResult.json, scenario.keyResult.exit ?? 0);
    out({ status: 'ok', effect: 'unverifiable', summary: `key ${args.key}` });
    break;
  }
  default:
    fail(`fake: tool ${tool} is not simulated`, 3);
}
