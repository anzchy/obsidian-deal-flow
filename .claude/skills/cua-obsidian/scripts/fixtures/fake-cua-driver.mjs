#!/usr/bin/env node
// 假的 cua-driver,只用于 cua-obsidian.test.mjs。不碰真实应用。
// 用法同真机:fake-cua-driver.mjs call <tool> '<json>'
// 环境变量:
//   FAKE_CUA_SCENARIO  场景 JSON 路径(见 cua-obsidian.test.mjs 的 scenario())
//   FAKE_CUA_STATE     状态文件路径(调用日志、snapshot 计数、当前元素);不存在时按场景初始化
// 模拟的真机行为(2026-12-06 spike):
//   - 每次 get_window_state 产生新的 snapshot_id,并让同一 session 之前的令牌过期(stale_element_token)
//   - max_elements 不够时 truncated:true
//   - set_value 有四种行为:error-applied(真机:报错但已改)/ ok-unchanged / error-unchanged / ok-applied
//   - list_windows 按调用次序返回场景里的第 n 个窗口列表(模拟窗口被切换)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const [, , sub, tool, rawArgs] = process.argv;
const scenario = JSON.parse(readFileSync(process.env.FAKE_CUA_SCENARIO, 'utf8'));
const statePath = process.env.FAKE_CUA_STATE;
const state = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, 'utf8'))
  : { calls: [], snapshotCounter: 0, sessions: {}, listCount: 0, elements: scenario.elements };

const out = (obj, code = 0) => {
  writeFileSync(statePath, JSON.stringify(state));
  process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
  process.exit(code);
};
const fail = (text, code = 1) => {
  writeFileSync(statePath, JSON.stringify(state));
  process.stderr.write(text + '\n');
  process.exit(code);
};

if (sub !== 'call') fail(`fake: unsupported subcommand ${sub}`, 2);
let args;
try { args = rawArgs ? JSON.parse(rawArgs) : {}; } catch { fail('fake: bad json', 2); }
state.calls.push({ tool, args });

const labelOf = (e) => e.description ?? e.title ?? e.value; // 真机的 label 字段会退回到值
const tokenOk = (token, session) => {
  const sid = String(token ?? '').split(':')[0];
  return session && state.sessions[session] === sid;
};
const findByToken = (token) => {
  const row = Number(String(token).split(':')[1]);
  return state.elements.find((e) => e.element_index === row);
};
const stale = () => out({ refusal: { code: 'stale_element_token', message: 'snapshot is no longer current for this session' } }, 1);

switch (tool) {
  case 'list_windows': {
    const lists = scenario.windowLists;
    const list = lists[Math.min(state.listCount, lists.length - 1)];
    state.listCount += 1;
    out({ current_space_id: 1, windows: list });
    break;
  }
  case 'get_window_state': {
    const win = (scenario.windowLists[0] ?? []).find((w) => w.window_id === args.window_id && w.pid === args.pid);
    if (!win) out({ refusal: { code: 'window_id_not_found' } }, 1);
    state.snapshotCounter += 1;
    const sid = 's' + state.snapshotCounter.toString(16).padStart(8, '0');
    if (args.session) state.sessions[args.session] = sid;
    const max = args.max_elements ?? 250;
    const need = scenario.elementsNeeded ?? 0;
    const truncated = scenario.alwaysTruncated === true || max < need;
    let els = state.elements.map((e) => {
      const { options, ...rest } = e;
      return { ...rest, label: labelOf(e), element_token: `${sid}:${e.element_index}`, depth: 1 };
    });
    if (args.query) {
      const qs = String(args.query).toLowerCase().split('|');
      els = els.filter((e) => qs.some((q) => JSON.stringify([e.role, e.label, e.value]).toLowerCase().includes(q)));
    }
    if (truncated) els = els.slice(0, Math.max(1, Math.floor(els.length / 2)));
    const title = scenario.stateTitle ?? win.title;
    out({
      app_name: 'Obsidian', pid: win.pid, window_id: win.window_id, window_title: title,
      snapshot_id: sid, ui_tree_revision: 1000 + state.snapshotCounter, truncated,
      returned_element_count: els.length, total_element_count: state.elements.length,
      tree_format: args.tree_format ?? 'markdown',
      ...(args.tree_format === 'elements' || args.tree_format === 'both'
        ? { elements: els }
        : { tree_markdown: els.map((e) => `- [${e.element_index}] ${e.role}`).join('\n') }),
    });
    break;
  }
  case 'set_value': {
    const mode = scenario.setValue ?? 'error-applied';
    const fresh = tokenOk(args.element_token, args.session);
    const el = fresh ? findByToken(args.element_token) : null;
    const applies = mode === 'error-applied' || mode === 'ok-applied';
    if (el && applies && (!el.options || el.options.includes(args.value))) el.value = args.value;
    if (!fresh) stale();
    if (mode.startsWith('error')) fail(readFileSync(new URL('./set-value-error.real.txt', import.meta.url), 'utf8').trim());
    out({ status: 'ok', committed: 'unproven', summary: `set ${args.value}` });
    break;
  }
  case 'click': {
    if (!tokenOk(args.element_token, args.session)) stale();
    if (scenario.pressChangesTree) {
      state.elements.push({ element_index: 900 + state.calls.length, role: 'AXStaticText', value: '已保存', parent_index: 1, enabled: true });
    }
    out({ status: 'ok', effect: scenario.pressChangesTree ? 'unverifiable' : 'suspected_noop', route: 'ax_action', summary: 'AXPress' });
    break;
  }
  case 'press_key': {
    out({ status: 'ok', effect: 'unverifiable', summary: `key ${args.key}` });
    break;
  }
  default:
    fail(`fake: tool ${tool} is not simulated`, 3);
}
