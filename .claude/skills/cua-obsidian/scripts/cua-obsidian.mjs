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
// 只读 Obsidian 的库注册表(obsidian.json)用于认库;它的内容(路径、id、其它库名)只在内存里比对,绝不输出。
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------- 常量
export const DEFAULT_ALLOWED_VAULTS = Object.freeze(['vault']);
/** 拒绝名单:比较时去空白、不分大小写;环境变量无法绕过。 */
export const DENIED_VAULTS = Object.freeze(['obsidian_2026', 'obsidian-vault']);
/** 允许的库路径(按路径绑定:注册表里匹配到的库,路径必须在这里);CUA_OBSIDIAN_ALLOW_PATH 可覆盖(逗号分隔)。 */
export const DEFAULT_ALLOWED_PATHS = Object.freeze(['/Users/jackcheng/Documents/01_Coding/obsidian-deal-flow-spike/vault']);
const DEFAULT_DRIVER = join(homedir(), '.local/bin/cua-driver');
const DEFAULT_REGISTRY = join(homedir(), 'Library/Application Support/obsidian/obsidian.json');

export const KEYS = Object.freeze(['escape', 'return', 'tab']);
const READ_SIZES = Object.freeze([700, 2000]);   // 截断就加大重读一次,仍截断则失败
const READBACK_ATTEMPTS = 3;
const READBACK_DEFAULT_MS = 300;
const READBACK_MAX_MS = 10_000;
const DRIVER_TIMEOUT_MS = 30_000;
const RAW_CLIP = 2000;
const SESSION_PREFIX = 'cua-obsidian-';
const VERSION_SEGMENT = /^Obsidian \d+(?:\.\d+)*$/;
const TOKEN_RE = /^s[0-9a-f]{8}:\d+$/;
const MENU_ROLES = Object.freeze(['AXMenuBar', 'AXMenuBarItem', 'AXMenu', 'AXMenuItem']);
const WINDOW_BUTTON_SUBROLES = Object.freeze(['AXCloseButton', 'AXMinimizeButton', 'AXFullScreenButton', 'AXZoomButton']);

class Refusal extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; this.extra = extra; }
}
class Usage extends Error {}

// ---------------------------------------------------------------- 约束 1:库名单与路径绑定
const norm = (s) => String(s ?? '').trim().toLowerCase();
const stripSlash = (p) => String(p ?? '').trim().replace(/\/+$/, '');
const splitList = (s) => String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean);

export const isDeniedVault = (name) => DENIED_VAULTS.includes(norm(name));
const allowedNames = (env) => [...DEFAULT_ALLOWED_VAULTS, ...splitList(env.CUA_OBSIDIAN_ALLOW)];

/** 允许名单精确匹配(不去空白、分大小写);拒绝名单宽松匹配且优先。 */
export function isVaultAllowed(name, env = process.env) {
  if (typeof name !== 'string' || !name || isDeniedVault(name)) return false;
  return allowedNames(env).includes(name);
}

export function isPathAllowed(path, env = process.env) {
  const allowed = env.CUA_OBSIDIAN_ALLOW_PATH !== undefined
    ? splitList(env.CUA_OBSIDIAN_ALLOW_PATH).map(stripSlash)
    : DEFAULT_ALLOWED_PATHS.map(stripSlash);
  return typeof path === 'string' && path !== '' && allowed.includes(stripSlash(path));
}

/** 读注册表,只留 { name, path } 在内存里;任何问题都 fail-closed,错误信息里不带路径。 */
export function loadRegistry(env = process.env) {
  const file = env.CUA_OBSIDIAN_REGISTRY || DEFAULT_REGISTRY;
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch {
    throw new Refusal('registry_unreadable', 'cannot read the Obsidian vault registry');
  }
  const vaults = data?.vaults;
  if (!vaults || typeof vaults !== 'object' || Array.isArray(vaults)) {
    throw new Refusal('registry_unreadable', 'the Obsidian vault registry has no vaults object');
  }
  return Object.values(vaults).map((v) => {
    if (typeof v?.path !== 'string' || !stripSlash(v.path)) throw new Refusal('registry_unreadable', 'a registry entry has no path');
    const path = stripSlash(v.path);
    return Object.freeze({ name: basename(path), path });
  });
}

// ---------------------------------------------------------------- 约束 2:窗口
/**
 * 标题形如 `<笔记> - <库> - Obsidian <版本>` 或 `<库> - Obsidian <版本>`。笔记名与库名都可能含 ` - `,所以把
 * 「Obsidian <版本>」之前所有从右拼起的后缀都当候选,与注册表里的库目录名比对:恰好一个命中才算认出。
 * 任何一段命中拒绝名单都算拒绝。返回的 entry 只在内存里用,不得输出。
 */
export function resolveTitle(title, registry) {
  const segs = String(title ?? '').split(' - ');
  const head = segs.slice(0, -1);
  const candidates = head.map((_, i) => head.slice(i).join(' - '));
  if (head.some(isDeniedVault) || candidates.some(isDeniedVault)) return { vault: null, denied: true, reason: 'denied_vault_in_title' };
  if (head.length === 0 || !VERSION_SEGMENT.test(segs.at(-1))) return { vault: null, denied: false, reason: 'unrecognised_title' };
  const matches = registry.filter((r) => candidates.includes(r.name));
  if (matches.length === 0) return { vault: null, denied: false, reason: 'not_a_registered_vault' };
  if (matches.length > 1) return { vault: null, denied: false, reason: 'ambiguous_title' };
  return { vault: matches[0].name, denied: false, entry: matches[0] };
}

const isPosInt = (v) => Number.isSafeInteger(v) && v > 0;
const shownWindow = (w) => ({
  vault: w.vault,
  title: w.denied ? '(denied vault; title hidden)' : w.title,
  ...(w.reason ? { reason: w.reason } : {}),
});

function listObsidianWindows(ctx) {
  const r = ctx.callDriver('list_windows', { app: 'Obsidian' });
  if (r.exit !== 0 || !Array.isArray(r.json?.windows)) throw new Refusal('driver_error', 'list_windows failed', { raw: clip(r) });
  return r.json.windows
    .filter((w) => w?.app_name === 'Obsidian' && !w.kind)
    .map((w) => {
      if (!isPosInt(w.pid) || !isPosInt(w.window_id)) throw new Refusal('driver_error', 'list_windows returned a window without a valid pid/window_id');
      return { pid: w.pid, window_id: w.window_id, title: w.title, ...resolveTitle(w.title, ctx.registry) };
    });
}

/**
 * 找到 --vault 唯一的窗口,并核对名单、路径与旁边开着的窗口。
 * policy:'none'(只读)/'no_unsafe_neighbour'(select、press:不得有拒绝名单库或认不出的窗口)/'alone'(key:不得有任何其它 Obsidian 窗口)。
 */
function resolveWindow(ctx, { expected, policy = 'none' } = {}) {
  const all = listObsidianWindows(ctx);
  const shown = all.map(shownWindow);
  const hits = all.filter((w) => w.vault === ctx.vault);
  if (hits.length === 0) throw new Refusal('window_not_found', `no Obsidian window for vault "${ctx.vault}"`, { windows: shown });
  if (hits.length > 1) throw new Refusal('window_ambiguous', `${hits.length} Obsidian windows for vault "${ctx.vault}"`, { windows: shown });
  const w = hits[0];
  if (!isVaultAllowed(w.vault, ctx.env)) throw new Refusal('vault_not_allowed', `vault "${w.vault}" is not allowed`);
  if (!isPathAllowed(w.entry.path, ctx.env)) {
    throw new Refusal('vault_path_not_allowed', `the registered folder of vault "${w.vault}" is not the allowed acceptance vault`);
  }
  if (expected && (w.window_id !== expected.window_id || w.pid !== expected.pid)) {
    throw new Refusal('window_mismatch', 'the vault window changed since it was read', { windows: shown });
  }
  const others = all.filter((x) => x !== w);
  if (policy === 'alone' && others.length > 0) {
    throw new Refusal('other_windows_open', 'key is refused while any other Obsidian window is open (key routing between windows of one process is unverified)', { windows: shown });
  }
  if (policy === 'no_unsafe_neighbour') {
    const unsafe = others.filter((x) => x.denied || x.vault === null);
    if (unsafe.length > 0) throw new Refusal('unsafe_window_open', 'a denied or unrecognised Obsidian window is open', { windows: shown });
  }
  return w;
}

function checkAfterAction(ctx, win, policy) {
  try { resolveWindow(ctx, { expected: win, policy }); } catch (e) {
    if (e instanceof Refusal) throw new Refusal('window_changed_after_action', `after the action the vault window no longer checks out: ${e.message}`, e.extra);
    throw e;
  }
}

// ---------------------------------------------------------------- 读树(约束 5)
function readTree(ctx, win, { query } = {}) {
  for (const max of READ_SIZES) {
    const args = { pid: win.pid, window_id: win.window_id, include_screenshot: false, tree_format: 'elements', max_elements: max };
    if (query) args.query = query;
    const r = ctx.callDriver('get_window_state', args);
    const s = r.json;
    if (r.exit !== 0 || !s || s.refusal || !Array.isArray(s.elements) || typeof s.truncated !== 'boolean') {
      throw new Refusal('driver_error', 'get_window_state failed', { raw: clip(r) });
    }
    if (s.app_name !== 'Obsidian' || s.pid !== win.pid || s.window_id !== win.window_id) {
      throw new Refusal('window_mismatch', 'the tree that was read is not from the vault window');
    }
    if (resolveTitle(s.window_title, ctx.registry).vault !== ctx.vault) {
      throw new Refusal('window_mismatch', 'the title of the tree that was read is not the vault window');
    }
    if (s.truncated) continue;
    const byIndex = new Map(s.elements.map((e) => [e.element_index, e]));
    if (byIndex.size !== s.elements.length || s.elements.some((e) => !Number.isSafeInteger(e.element_index) || e.element_index < 0)) {
      throw new Refusal('driver_error', 'the tree has missing or duplicate element indices');
    }
    return { snapshotId: s.snapshot_id, revision: s.ui_tree_revision, elements: s.elements, byIndex };
  }
  throw new Refusal('tree_truncated', `the tree is still truncated at max_elements=${READ_SIZES.at(-1)}`);
}

// ---------------------------------------------------------------- 约束 4:按「角色 + 标签(+ nth)」定位
const nonBlank = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** 标签:description,其次 title,其次 label——但 label 只是值的回显时不算(无标签控件)。都去空白,空白不算。 */
export function labelOf(e) {
  const own = nonBlank(e.description) ?? nonBlank(e.title);
  if (own) return own;
  const l = nonBlank(e.label);
  return l && l !== nonBlank(e.value) ? l : null;
}

/** 祖先链必须一路解析到 element_index 0 的 AXWindow,途中不得经过菜单;缺节点、成环、超限、根不对都拒绝。 */
export function ancestryProblem(e, byIndex) {
  const seen = new Set();
  let cur = e;
  for (let steps = 0; steps <= byIndex.size; steps++) {
    if (MENU_ROLES.includes(cur.role)) return cur === e ? `role ${cur.role} is never targeted` : `inside ${cur.role}`;
    if (seen.has(cur.element_index)) return 'ancestor chain has a cycle';
    seen.add(cur.element_index);
    if (cur.parent_index === undefined || cur.parent_index === null) {
      return cur.element_index === 0 && cur.role === 'AXWindow' ? null : `root is ${cur.role} #${cur.element_index}, not the window`;
    }
    const parent = byIndex.get(cur.parent_index);
    if (!parent) return 'an ancestor is missing from the tree';
    cur = parent;
  }
  return 'ancestor chain is too deep';
}

function forbiddenReason(e, wantRole, tree) {
  const anc = ancestryProblem(e, tree.byIndex);
  if (anc) return anc;
  if (WINDOW_BUTTON_SUBROLES.includes(e.subrole)) return `window button ${e.subrole} is never targeted`;
  if (wantRole && e.role !== wantRole) return `role ${e.role} is not ${wantRole}`;
  if (e.enabled === false) return 'disabled';
  return null;
}

/** 祖先的「角色:标签」链,不含序号——序号每次读取都会漂移。 */
function chainSig(e, byIndex) {
  const parts = [];
  const seen = new Set();
  for (let p = byIndex.get(e.parent_index); p && !seen.has(p.element_index); p = byIndex.get(p.parent_index)) {
    seen.add(p.element_index);
    parts.push(`${p.role}:${labelOf(p) ?? ''}`);
  }
  return parts.join('<');
}

const summary = (e) => ({ row: e.element_index, role: e.role, ...(e.subrole ? { subrole: e.subrole } : {}), label: labelOf(e), value: e.value ?? null });

/** 同标签、允许的控件,按树顺序;nth 只在这些里数(被禁止的同名控件不占位)。 */
function controlGroup(tree, label, wantRole) {
  const named = tree.elements.filter((e) => labelOf(e) === label);
  const allowed = named.filter((e) => !forbiddenReason(e, wantRole, tree));
  return { named, allowed };
}

function pickControl(tree, label, nth, wantRole) {
  const { named, allowed } = controlGroup(tree, label, wantRole);
  if (named.length === 0) throw new Refusal('not_found', `no control labelled "${label}"`);
  if (allowed.length === 0) {
    throw new Refusal('forbidden_target', `no allowed ${wantRole ?? 'control'} labelled "${label}"`, {
      candidates: named.map((e) => ({ ...summary(e), reason: forbiddenReason(e, wantRole, tree) })),
    });
  }
  if (nth === undefined && allowed.length > 1) {
    throw new Refusal('ambiguous', `${allowed.length} controls labelled "${label}"; pass --nth`, { candidates: allowed.map(summary) });
  }
  const k = (nth ?? 1) - 1;
  if (k >= allowed.length) throw new Refusal('not_found', `--nth ${nth} but only ${allowed.length} controls labelled "${label}"`, { candidates: allowed.map(summary) });
  return { el: allowed[k], k, group: allowed };
}

function actionToken(tree, el) {
  const t = el.element_token;
  if (typeof t !== 'string' || !TOKEN_RE.test(t) || t !== `${tree.snapshotId}:${el.element_index}`) {
    throw new Refusal('driver_error', 'the target has no usable element_token from this snapshot');
  }
  return t;
}

// ---------------------------------------------------------------- 约束 3:工具白名单(唯一出口 callDriver 先过这里)
const KEYS_OF = (...k) => Object.freeze(['session', ...k]);
export const TOOL_POLICY = Object.freeze({
  list_windows: { keys: KEYS_OF('app'), check: (a) => (a.app === 'Obsidian' ? null : 'list_windows must filter app "Obsidian"') },
  get_window_state: {
    keys: KEYS_OF('pid', 'window_id', 'include_screenshot', 'tree_format', 'max_elements', 'query'),
    check: (a) => (isPosInt(a.pid) && isPosInt(a.window_id) && a.tree_format === 'elements' && a.include_screenshot === false ? null : 'get_window_state needs pid, window_id, tree_format "elements", no screenshot'),
  },
  set_value: {
    keys: KEYS_OF('pid', 'window_id', 'element_token', 'value', 'ui_tree_revision'),
    check: (a) => (isPosInt(a.pid) && isPosInt(a.window_id) && TOKEN_RE.test(a.element_token ?? '') && typeof a.value === 'string' ? null : 'set_value needs pid, window_id, an element_token and a string value'),
  },
  click: {
    keys: KEYS_OF('pid', 'window_id', 'element_token', 'action', 'ui_tree_revision'),
    check: (a) => (a.action === 'press' && isPosInt(a.pid) && isPosInt(a.window_id) && TOKEN_RE.test(a.element_token ?? '') ? null : 'click only allows action "press" on an element_token'),
  },
  press_key: {
    keys: KEYS_OF('pid', 'window_id', 'key'),
    check: (a) => (KEYS.includes(a.key) && isPosInt(a.pid) && isPosInt(a.window_id) ? null : `press_key only allows ${KEYS.join(', ')} on one window`),
  },
});

/** 返回 null 表示允许;否则返回拒绝原因。 */
export function checkDriverCall(tool, args = {}) {
  if (!Object.hasOwn(TOOL_POLICY, tool)) return `tool ${tool} is not whitelisted`;
  const { keys, check } = TOOL_POLICY[tool];
  for (const k of Object.keys(args)) if (!keys.includes(k)) return `argument ${k} is not allowed for ${tool}`;
  if (typeof args.session !== 'string' || !args.session.startsWith(SESSION_PREFIX)) return 'every call needs this run\'s session label';
  return check(args);
}

export function makeDriver(env, session) {
  const bin = env.CUA_DRIVER_BIN || DEFAULT_DRIVER;
  return function callDriver(tool, args = {}) {
    const full = { ...args, session };
    const why = checkDriverCall(tool, full);
    if (why) throw new Refusal('tool_not_allowed', why, { tool });
    const r = spawnSync(bin, ['call', tool, JSON.stringify(full)], { encoding: 'utf8', timeout: DRIVER_TIMEOUT_MS });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { /* 文本输出或报错 */ }
    return { exit: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', json, error: r.error?.message };
  };
}

const clip = (r) => ({
  exit: r.exit, stdout: String(r.stdout ?? '').slice(0, RAW_CLIP), stderr: String(r.stderr ?? '').slice(0, RAW_CLIP),
  ...(r.error ? { error: r.error } : {}),
});
/** 驱动的动作结果:退出码非 0、有 refusal、status/effect 为 refused,都算被拒。 */
const actionRefused = (r) => r.exit !== 0 || !r.json || Boolean(r.json.refusal) || r.json.status === 'refused' || r.json.effect === 'refused';
const sleep = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
/** 树的稳定指纹:不含 element_index(会漂移)。 */
const signature = (tree) => JSON.stringify(tree.elements.map((e) => [e.role, e.subrole ?? null, labelOf(e), e.value ?? null, e.depth ?? null, chainSig(e, tree.byIndex)]));

// ---------------------------------------------------------------- 子命令
function cmdWindows(ctx) {
  return { windows: listObsidianWindows(ctx).map(shownWindow) };
}

function cmdSnapshot(ctx, o) {
  const win = resolveWindow(ctx);
  const t = readTree(ctx, win, { query: o.query });
  return { vault: ctx.vault, title: win.title, controls: t.elements.map(summary) };
}

function cmdGet(ctx, o) {
  const win = resolveWindow(ctx);
  const { el } = pickControl(readTree(ctx, win), o.label, o.nth);
  return { vault: ctx.vault, ...summary(el) };
}

function cmdKey(ctx, o) {
  const win = resolveWindow(ctx, { policy: 'alone' }); // 紧挨着动作的那次校验
  const r = ctx.callDriver('press_key', { pid: win.pid, window_id: win.window_id, key: o.key });
  if (actionRefused(r)) throw new Refusal('action_refused', 'the driver refused or failed the key press', { raw: clip(r) });
  checkAfterAction(ctx, win, 'alone');
  return { vault: ctx.vault, key: o.key, effect: r.json.effect ?? null, press_key: r.json };
}

function cmdPress(ctx, o) {
  const win = resolveWindow(ctx, { policy: 'no_unsafe_neighbour' });
  const before = readTree(ctx, win);
  const { el } = pickControl(before, o.label, o.nth, 'AXButton');
  const token = actionToken(before, el);
  resolveWindow(ctx, { expected: win, policy: 'no_unsafe_neighbour' }); // 动作前再校验一次
  const r = ctx.callDriver('click', { pid: win.pid, window_id: win.window_id, element_token: token, action: 'press', ui_tree_revision: before.revision });
  if (actionRefused(r)) throw new Refusal('action_refused', 'the driver refused or failed the press', { target: summary(el), raw: clip(r) });
  checkAfterAction(ctx, win, 'no_unsafe_neighbour');
  const after = readTree(ctx, win);
  return { vault: ctx.vault, target: summary(el), effect: r.json.effect ?? null, click: r.json, changed: signature(before) !== signature(after) };
}

/** 读回:同一组同名控件的结构(祖先链)不变、其它成员的值不变、目标的值等于期望,才算成功。 */
function compareReadback(beforeGroup, afterGroup, k, expected, byIndexBefore, byIndexAfter) {
  if (afterGroup.length !== beforeGroup.length) return { ok: false, reason: 'the set of same-label controls changed' };
  for (let i = 0; i < afterGroup.length; i++) {
    if (chainSig(afterGroup[i], byIndexAfter) !== chainSig(beforeGroup[i], byIndexBefore)) return { ok: false, reason: 'the same-label controls moved' };
    if (i !== k && (afterGroup[i].value ?? null) !== (beforeGroup[i].value ?? null)) {
      return { ok: false, reason: 'another control with the same label changed value (controls may have been reordered)' };
    }
  }
  const got = afterGroup[k].value ?? null;
  return got === expected ? { ok: true, value: got } : { ok: false, reason: 'value differs', value: got };
}

function cmdSelect(ctx, o) {
  const wantRole = 'AXPopUpButton';
  const win = resolveWindow(ctx, { policy: 'no_unsafe_neighbour' });
  const before = readTree(ctx, win);
  const { el, k, group } = pickControl(before, o.label, o.nth, wantRole);
  const token = actionToken(before, el);
  resolveWindow(ctx, { expected: win, policy: 'no_unsafe_neighbour' }); // 动作前再校验一次
  // 不信 set_value 的返回值与报错(真机上它报错但值已改);只看读回
  const raw = ctx.callDriver('set_value', { pid: win.pid, window_id: win.window_id, element_token: token, value: o.value, ui_tree_revision: before.revision });
  checkAfterAction(ctx, win, 'no_unsafe_neighbour');
  let last;
  for (let attempt = 0; attempt < READBACK_ATTEMPTS; attempt++) {
    if (attempt > 0) sleep(ctx.readbackMs);
    const now = readTree(ctx, win);
    const { allowed } = controlGroup(now, o.label, wantRole);
    last = compareReadback(group, allowed, k, o.value, before.byIndex, now.byIndex);
    if (last.ok) return { vault: ctx.vault, label: o.label, value: last.value, target: summary(allowed[k]), set_value_raw: clip(raw) };
  }
  throw new Refusal('readback_mismatch', `read back does not confirm "${o.value}": ${last.reason}`, {
    expected: o.value, readback: last.value ?? null, set_value_raw: clip(raw),
  });
}

const COMMANDS = {
  windows: { req: [], opt: [], run: cmdWindows },
  snapshot: { req: ['vault'], opt: ['query'], run: cmdSnapshot },
  get: { req: ['vault', 'label'], opt: ['nth'], run: cmdGet },
  select: { req: ['vault', 'label', 'value'], opt: ['nth'], run: cmdSelect },
  press: { req: ['vault', 'label'], opt: ['nth'], run: cmdPress },
  key: { req: ['vault', 'key'], opt: [], run: cmdKey },
};

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const spec = COMMANDS[cmd];
  if (!spec) throw new Usage(`unknown command "${cmd ?? ''}"; use one of ${Object.keys(COMMANDS).join(', ')}`);
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) {
    const m = /^--([a-z]+)$/.exec(rest[i] ?? '');
    if (!m || ![...spec.req, ...spec.opt].includes(m[1])) throw new Usage(`unexpected argument "${rest[i]}" for ${cmd}`);
    if (rest[i + 1] === undefined) throw new Usage(`--${m[1]} needs a value`);
    opts[m[1]] = rest[i + 1];
  }
  for (const k of spec.req) if (opts[k] === undefined || opts[k] === '') throw new Usage(`${cmd} needs --${k}`);
  if (opts.label !== undefined && !nonBlank(opts.label)) throw new Usage('--label must not be blank');
  if (opts.nth !== undefined) {
    if (!/^[1-9]\d*$/.test(opts.nth)) throw new Usage('--nth must be a positive integer');
    opts.nth = Number(opts.nth);
  }
  if (cmd === 'key' && !KEYS.includes(opts.key)) throw new Usage(`--key must be one of ${KEYS.join(', ')}`);
  return { cmd, spec, opts };
}

function readbackMs(env) {
  if (env.CUA_OBSIDIAN_READBACK_MS === undefined) return READBACK_DEFAULT_MS;
  const n = Number(env.CUA_OBSIDIAN_READBACK_MS);
  if (env.CUA_OBSIDIAN_READBACK_MS.trim() === '' || !Number.isFinite(n) || n < 0 || n > READBACK_MAX_MS) {
    throw new Usage(`CUA_OBSIDIAN_READBACK_MS must be a number from 0 to ${READBACK_MAX_MS}`);
  }
  return n;
}

export function main(argv, env = process.env, warn = (s) => process.stderr.write(s + '\n')) {
  const driver = env.CUA_DRIVER_BIN ? 'custom' : 'default';
  const registrySource = env.CUA_OBSIDIAN_REGISTRY ? 'custom' : 'default';
  if (driver === 'custom') warn('!! cua-obsidian: CUA_DRIVER_BIN is set — a custom driver is in use; results are NOT real-device evidence.');
  if (registrySource === 'custom') warn('!! cua-obsidian: CUA_OBSIDIAN_REGISTRY is set — a custom vault registry is in use; results are NOT real-device evidence.');
  const meta = { driver, registry: registrySource };
  let parsed; let ms;
  try { parsed = parseArgs(argv); ms = readbackMs(env); } catch (e) {
    if (e instanceof Usage) return { code: 2, output: { ok: false, ...meta, error: { code: 'usage', message: e.message } } };
    throw e;
  }
  const { cmd, spec, opts } = parsed;
  try {
    // 约束 1:在任何驱动调用之前
    if (cmd !== 'windows' && !isVaultAllowed(opts.vault, env)) {
      throw new Refusal('vault_not_allowed', `vault "${opts.vault}" is not allowed (exact names: ${allowedNames(env).join(', ')}; never: Obsidian_2026, obsidian-vault)`);
    }
    const registry = loadRegistry(env);
    const session = `${SESSION_PREFIX}${randomBytes(6).toString('hex')}`;
    const ctx = { env, registry, vault: opts.vault, readbackMs: ms, callDriver: makeDriver(env, session) };
    return { code: 0, output: { ok: true, command: cmd, ...meta, ...spec.run(ctx, opts) } };
  } catch (e) {
    if (e instanceof Refusal) return { code: 1, output: { ok: false, command: cmd, ...meta, error: { code: e.code, message: e.message, ...e.extra } } };
    return { code: 1, output: { ok: false, command: cmd, ...meta, error: { code: 'internal', message: String(e?.message ?? e) } } };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, output } = main(process.argv.slice(2));
  process.stdout.write(JSON.stringify(output) + '\n');
  process.exitCode = code;
}
