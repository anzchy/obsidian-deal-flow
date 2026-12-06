#!/usr/bin/env node
// 带保护的 Obsidian 控件驱动(基于 Cua Driver CLI)。设计见 docs/design/cua-obsidian.md,用法见 ../SKILL.md。
// 用法:
//   node cua-obsidian.mjs windows
//   node cua-obsidian.mjs snapshot --vault <名> [--query <文字>]
//   node cua-obsidian.mjs get      --vault <名> --label <标签> [--nth N]
//   node cua-obsidian.mjs select   --vault <名> --label <标签> [--nth N] --value <选项>
//   node cua-obsidian.mjs press    --vault <名> --label <标签> [--nth N]
//   node cua-obsidian.mjs key      --vault <名> --key escape|return|tab
// 每条命令往 stdout 写一行 JSON;退出码 0 成功 / 1 失败或被拒 / 2 用法错误。
// 不联网、不写文件、不改任何配置;失败时只报告,不做补救动作。
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---- 约束 1:vault 名单 ----
export const DEFAULT_ALLOWED_VAULTS = ['vault'];
export const DENIED_VAULTS = ['obsidian_2026', 'obsidian-vault']; // 硬编码,环境变量无法绕过(比较时不分大小写)
const norm = (s) => String(s ?? '').trim().toLowerCase();

export function isVaultAllowed(name, env = process.env) {
  const n = norm(name);
  if (!n || DENIED_VAULTS.includes(n)) return false;
  const extra = String(env.CUA_OBSIDIAN_ALLOW ?? '').split(',').map(norm).filter(Boolean);
  return [...DEFAULT_ALLOWED_VAULTS.map(norm), ...extra].includes(n);
}

// ---- 约束 3:工具白名单(唯一出口 callDriver 先过这里)----
const FORBIDDEN_ARG_KEYS = ['delivery_mode', 'modifier', 'modifiers', 'x', 'y', 'scope', 'locked_input', 'from_zoom', 'count', 'button'];
export const TOOL_POLICY = Object.freeze({
  list_windows: () => null,
  get_window_state: () => null,
  set_value: (a) => (a.element_token ? null : 'set_value needs an element_token'),
  click: (a) => (a.action === 'press' && a.element_token ? null : 'click only allows action "press" on an element_token'),
  press_key: (a) => (['escape', 'return', 'tab'].includes(a.key) ? null : 'press_key only allows escape, return, tab'),
});

/** 返回 null 表示允许;否则返回拒绝原因。 */
export function checkDriverCall(tool, args = {}) {
  if (!Object.hasOwn(TOOL_POLICY, tool)) return `tool ${tool} is not whitelisted`;
  for (const k of FORBIDDEN_ARG_KEYS) if (Object.hasOwn(args, k)) return `argument ${k} is not allowed`;
  return TOOL_POLICY[tool](args);
}

class Refusal extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; this.extra = extra; }
}

function makeDriver(env, session) {
  const bin = env.CUA_DRIVER_BIN || join(homedir(), '.local/bin/cua-driver');
  return function callDriver(tool, args = {}) {
    const full = { ...args, session };
    const why = checkDriverCall(tool, full);
    if (why) throw new Refusal('tool_not_allowed', why, { tool });
    const r = spawnSync(bin, ['call', tool, JSON.stringify(full)], { encoding: 'utf8', timeout: 30_000 });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { /* 文本输出或报错 */ }
    return { exit: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', json, error: r.error?.message };
  };
}

// ---- 约束 2:窗口 ----
/** 标题形如 `<笔记> - <vault> - Obsidian <版本>` 或 `<vault> - Obsidian <版本>`;从右边切。 */
export function parseVaultFromTitle(title) {
  const parts = String(title ?? '').split(' - ');
  if (parts.length < 2) return null;
  if (!/^Obsidian \S+$/.test(parts.at(-1))) return null;
  return parts.at(-2) || null;
}

function listObsidianWindows(callDriver) {
  const r = callDriver('list_windows', { app: 'Obsidian' });
  if (r.exit !== 0 || !Array.isArray(r.json?.windows)) {
    throw new Refusal('driver_error', 'list_windows failed', { raw: clip(r) });
  }
  return r.json.windows
    .filter((w) => w.app_name === 'Obsidian' && !w.kind)
    .map((w) => ({ vault: parseVaultFromTitle(w.title), title: w.title, pid: w.pid, window_id: w.window_id }));
}

function resolveWindow(callDriver, vault, expected) {
  const all = listObsidianWindows(callDriver);
  const shown = all.map(({ vault: v, title }) => ({ vault: v, title }));
  const hits = all.filter((w) => w.vault === vault);
  if (hits.length === 0) throw new Refusal('window_not_found', `no Obsidian window for vault "${vault}"`, { windows: shown });
  if (hits.length > 1) throw new Refusal('window_ambiguous', `${hits.length} Obsidian windows for vault "${vault}"`, { windows: shown });
  const w = hits[0];
  if (!isVaultAllowed(w.vault)) throw new Refusal('vault_not_allowed', `vault "${w.vault}" is not allowed`);
  if (expected && (w.window_id !== expected.window_id || w.pid !== expected.pid)) {
    throw new Refusal('window_mismatch', 'the vault window changed since it was read', { windows: shown });
  }
  return w;
}

// ---- 读树(约束 5:截断就加大重读,仍截断则失败)----
const READ_SIZES = [700, 2000];

function readTree(callDriver, win, vault, { query } = {}) {
  for (const max of READ_SIZES) {
    const args = { pid: win.pid, window_id: win.window_id, include_screenshot: false, tree_format: 'elements', max_elements: max };
    if (query) args.query = query;
    const r = callDriver('get_window_state', args);
    const s = r.json;
    if (r.exit !== 0 || !s || s.refusal || !Array.isArray(s.elements)) {
      throw new Refusal('driver_error', 'get_window_state failed', { raw: clip(r) });
    }
    if (s.window_id !== win.window_id || parseVaultFromTitle(s.window_title) !== vault) {
      throw new Refusal('window_mismatch', 'the tree that was read is not from the vault window', { window_title: s.window_title });
    }
    if (s.truncated === true) continue;
    return { snapshotId: s.snapshot_id, revision: s.ui_tree_revision, elements: s.elements };
  }
  throw new Refusal('tree_truncated', `the tree is still truncated at max_elements=${READ_SIZES.at(-1)}`);
}

// ---- 约束 4:按「角色 + 标签(+ nth)」定位 ----
/** 标签只取 description,其次 title;两者都没有就是无标签(结构化里的 label 字段会退回到值,不用它)。 */
export function labelOf(e) {
  const v = e.description || e.title;
  return v ? String(v) : null;
}
const MENU_ROLES = ['AXMenuBar', 'AXMenuBarItem', 'AXMenu', 'AXMenuItem'];
const WINDOW_BUTTON_SUBROLES = ['AXCloseButton', 'AXMinimizeButton', 'AXFullScreenButton', 'AXZoomButton'];

function forbiddenReason(e, wantRole, byIndex) {
  if (MENU_ROLES.includes(e.role)) return `role ${e.role} is never targeted`;
  if (WINDOW_BUTTON_SUBROLES.includes(e.subrole)) return `window button ${e.subrole} is never targeted`;
  for (let p = e.parent_index, guard = 0; p !== undefined && p !== null && guard < 200; guard++) {
    const parent = byIndex.get(p);
    if (!parent) break;
    if (MENU_ROLES.includes(parent.role)) return `inside ${parent.role}`;
    p = parent.parent_index;
  }
  if (wantRole && e.role !== wantRole) return `role ${e.role} is not ${wantRole}`;
  if (e.enabled === false) return 'disabled';
  return null;
}

const summary = (e) => ({ row: e.element_index, role: e.role, ...(e.subrole ? { subrole: e.subrole } : {}), label: labelOf(e), value: e.value ?? null });

function findControl(tree, label, nth, wantRole) {
  const byIndex = new Map(tree.elements.map((e) => [e.element_index, e]));
  const named = tree.elements.filter((e) => labelOf(e) === label);
  const ok = named.filter((e) => !forbiddenReason(e, wantRole, byIndex));
  if (named.length === 0) throw new Refusal('not_found', `no control labelled "${label}"`);
  if (ok.length === 0) {
    throw new Refusal('forbidden_target', `no allowed ${wantRole ?? 'control'} labelled "${label}"`, {
      candidates: named.map((e) => ({ ...summary(e), reason: forbiddenReason(e, wantRole, byIndex) })),
    });
  }
  if (nth === undefined) {
    if (ok.length > 1) throw new Refusal('ambiguous', `${ok.length} controls labelled "${label}"; pass --nth`, { candidates: ok.map(summary) });
    return ok[0];
  }
  if (nth > ok.length) throw new Refusal('not_found', `--nth ${nth} but only ${ok.length} controls labelled "${label}"`, { candidates: ok.map(summary) });
  return ok[nth - 1];
}

// ---- 参数 ----
const SPEC = {
  windows: { req: [], opt: [] },
  snapshot: { req: ['vault'], opt: ['query'] },
  get: { req: ['vault', 'label'], opt: ['nth'] },
  select: { req: ['vault', 'label', 'value'], opt: ['nth'] },
  press: { req: ['vault', 'label'], opt: ['nth'] },
  key: { req: ['vault', 'key'], opt: [] },
};
const KEYS = ['escape', 'return', 'tab'];

class Usage extends Error {}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const spec = SPEC[cmd];
  if (!spec) throw new Usage(`unknown command "${cmd ?? ''}"; use one of ${Object.keys(SPEC).join(', ')}`);
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) {
    const m = /^--([a-z]+)$/.exec(rest[i] ?? '');
    if (!m || ![...spec.req, ...spec.opt].includes(m[1])) throw new Usage(`unexpected argument "${rest[i]}" for ${cmd}`);
    if (rest[i + 1] === undefined) throw new Usage(`--${m[1]} needs a value`);
    opts[m[1]] = rest[i + 1];
  }
  for (const k of spec.req) if (opts[k] === undefined || opts[k] === '') throw new Usage(`${cmd} needs --${k}`);
  if (opts.nth !== undefined) {
    if (!/^[1-9]\d*$/.test(opts.nth)) throw new Usage('--nth must be a positive integer');
    opts.nth = Number(opts.nth);
  }
  if (cmd === 'key' && !KEYS.includes(opts.key)) throw new Usage(`--key must be one of ${KEYS.join(', ')}`);
  return { cmd, opts };
}

const clip = (r) => ({ exit: r.exit, stdout: String(r.stdout ?? '').slice(0, 2000), stderr: String(r.stderr ?? '').slice(0, 2000), ...(r.error ? { error: r.error } : {}) });
const sleep = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const signature = (els) => JSON.stringify(els.map((e) => [e.element_index, e.role, labelOf(e), e.value ?? null]));

function afterAction(callDriver, vault, win) {
  try { resolveWindow(callDriver, vault, win); } catch (e) {
    if (e instanceof Refusal) throw new Refusal('window_changed_after_action', `after the action the vault window no longer checks out: ${e.message}`, e.extra);
    throw e;
  }
}

// ---- 子命令 ----
function execute(cmd, o, env, callDriver) {
  if (cmd === 'windows') return { windows: listObsidianWindows(callDriver) };

  if (!isVaultAllowed(o.vault, env)) {
    throw new Refusal('vault_not_allowed', `vault "${o.vault}" is not allowed (allowed: ${[...DEFAULT_ALLOWED_VAULTS, ...String(env.CUA_OBSIDIAN_ALLOW ?? '').split(',').filter(Boolean)].join(', ')}; never: Obsidian_2026, obsidian-vault)`);
  }
  const win = resolveWindow(callDriver, o.vault);

  if (cmd === 'snapshot') {
    const t = readTree(callDriver, win, o.vault, { query: o.query });
    return { vault: o.vault, title: win.title, snapshot_id: t.snapshotId, controls: t.elements.map(summary) };
  }
  if (cmd === 'get') {
    const t = readTree(callDriver, win, o.vault);
    return { vault: o.vault, ...summary(findControl(t, o.label, o.nth)) };
  }
  if (cmd === 'key') {
    resolveWindow(callDriver, o.vault, win);
    const r = callDriver('press_key', { pid: win.pid, window_id: win.window_id, key: o.key });
    afterAction(callDriver, o.vault, win);
    return { vault: o.vault, key: o.key, press_key: r.json ?? clip(r) };
  }

  const wantRole = cmd === 'select' ? 'AXPopUpButton' : 'AXButton';
  const before = readTree(callDriver, win, o.vault);
  const el = findControl(before, o.label, o.nth, wantRole);
  const token = `${before.snapshotId}:${el.element_index}`;
  resolveWindow(callDriver, o.vault, win); // 动作前再校验一次

  if (cmd === 'press') {
    const r = callDriver('click', { pid: win.pid, window_id: win.window_id, element_token: token, action: 'press', ui_tree_revision: before.revision });
    afterAction(callDriver, o.vault, win);
    const after = readTree(callDriver, win, o.vault);
    return { vault: o.vault, target: summary(el), click: r.json ?? clip(r), changed: signature(before.elements) !== signature(after.elements) };
  }

  // select:忽略 set_value 的返回值与报错,读回为准
  const raw = callDriver('set_value', { pid: win.pid, window_id: win.window_id, element_token: token, value: o.value, ui_tree_revision: before.revision });
  afterAction(callDriver, o.vault, win);
  const wait = Number(env.CUA_OBSIDIAN_READBACK_MS ?? 300);
  let readback;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) sleep(wait);
    const now = findControl(readTree(callDriver, win, o.vault), o.label, o.nth, wantRole);
    readback = now.value ?? null;
    if (readback === o.value) return { vault: o.vault, label: o.label, value: readback, target: summary(now) };
  }
  throw new Refusal('readback_mismatch', `value read back is "${readback}", expected "${o.value}"`, {
    expected: o.value, readback, set_value_raw: clip(raw),
  });
}

export function main(argv, env = process.env) {
  let parsed;
  try { parsed = parseArgs(argv); } catch (e) {
    if (e instanceof Usage) return { code: 2, output: { ok: false, error: { code: 'usage', message: e.message } } };
    throw e;
  }
  const session = `cua-obsidian-${randomBytes(6).toString('hex')}`;
  const callDriver = makeDriver(env, session);
  try {
    return { code: 0, output: { ok: true, command: parsed.cmd, ...execute(parsed.cmd, parsed.opts, env, callDriver) } };
  } catch (e) {
    if (e instanceof Refusal) return { code: 1, output: { ok: false, command: parsed.cmd, error: { code: e.code, message: e.message, ...e.extra } } };
    return { code: 1, output: { ok: false, command: parsed.cmd, error: { code: 'internal', message: String(e?.message ?? e) } } };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, output } = main(process.argv.slice(2));
  process.stdout.write(JSON.stringify(output) + '\n');
  process.exitCode = code;
}
