#!/usr/bin/env node
// 带保护的 Obsidian 控件驱动(基于 Cua Driver CLI)。设计见 docs/design/cua-obsidian.md,用法见 ../SKILL.md。
// 用法:
//   node cua-obsidian.mjs windows
//   node cua-obsidian.mjs snapshot --vault <名> [--query <文字>]
//   node cua-obsidian.mjs get      --vault <名> --label <标签> [--nth N]
//   node cua-obsidian.mjs select   --vault <名> --label <标签> [--nth N] --value <选项>
//   node cua-obsidian.mjs press    --vault <名> --label <标签> [--nth N]
//   node cua-obsidian.mjs key      --vault <名> --key escape|return|tab
// 每条命令往 stdout 写一行 JSON;退出码 0 成功 / 1 失败或被拒 / 2 用法错误 / 3 select 的目标原值已等于期望值(没有动作)。
// 不联网、不写文件、不改任何配置;失败时只报告,不做补救动作。
// 只读 Obsidian 的库注册表(obsidian.json)用于认库;它的内容(路径、id、其它库名)只在内存里比对,绝不输出。
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, statSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename, isAbsolute, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------- 常量
export const DEFAULT_ALLOWED_VAULTS = Object.freeze(['vault']);
/** 拒绝名单:比较时去空白、不分大小写;环境变量无法绕过。 */
export const DENIED_VAULTS = Object.freeze(['obsidian_2026', 'obsidian-vault']);
/** 默认允许的库路径,相对用户主目录(本项目约定:spike 仓库旁的临时验收库);CUA_OBSIDIAN_ALLOW_PATH 可覆盖。 */
export const DEFAULT_ALLOWED_PATH_IN_HOME = 'Documents/01_Coding/obsidian-deal-flow-spike/vault';
const DRIVER_IN_HOME = '.local/bin/cua-driver';
const REGISTRY_IN_HOME = 'Library/Application Support/obsidian/obsidian.json';
const REGISTRY_MAX_BYTES = 1024 * 1024;

export const KEYS = Object.freeze(['escape', 'return', 'tab']);
const MUTATING = Object.freeze(['select', 'press', 'key']);
const READ_SIZES = Object.freeze([700, 2000]);   // 截断就加大重读一次,仍截断则失败
const READBACK_ATTEMPTS = 3;
const READBACK_DEFAULT_MS = 300;
const READBACK_MAX_MS = 10_000;
const DRIVER_TIMEOUT_MS = 30_000;
const RAW_CLIP = 1000;
const SESSION_PREFIX = 'cua-obsidian-';
const SHARING_INDICATOR = 'window_sharing_indicator';
const VERSION_SEGMENT = /^Obsidian \d+(?:\.\d+)*$/;
const TOKEN_RE = /^s[0-9a-f]{8}:\d+$/;
const MENU_ROLES = Object.freeze(['AXMenuBar', 'AXMenuBarItem', 'AXMenu', 'AXMenuItem']);
const WINDOW_BUTTON_SUBROLES = Object.freeze(['AXCloseButton', 'AXMinimizeButton', 'AXFullScreenButton', 'AXZoomButton']);

class Refusal extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; this.extra = extra; }
}
class Usage extends Error {}

const home = (env) => env.HOME || homedir();

// ---------------------------------------------------------------- 覆盖项(约束:覆盖了认库依据就只能配假驱动)
/** 四个元信息字段;任何一个是 custom 都说明这次运行不是真机证据。 */
export function overridesOf(env) {
  const set = (k) => env[k] !== undefined;
  return {
    driver: set('CUA_DRIVER_BIN') ? 'custom' : 'default',
    registry: set('CUA_OBSIDIAN_REGISTRY') ? 'custom' : 'default',
    allow: set('CUA_OBSIDIAN_ALLOW') ? 'custom' : 'default',
    allow_path: set('CUA_OBSIDIAN_ALLOW_PATH') ? 'custom' : 'default',
  };
}

// ---------------------------------------------------------------- 约束 1:库名单与路径绑定
const norm = (s) => String(s ?? '').trim().toLowerCase();
const splitList = (s) => String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean);

export const isDeniedVault = (name) => DENIED_VAULTS.includes(norm(name));
const allowedNames = (env) => [...DEFAULT_ALLOWED_VAULTS, ...splitList(env.CUA_OBSIDIAN_ALLOW)];

/** 允许名单精确匹配(不去空白、分大小写);拒绝名单宽松匹配且优先。 */
export function isVaultAllowed(name, env = process.env) {
  if (typeof name !== 'string' || !name || isDeniedVault(name)) return false;
  return allowedNames(env).includes(name);
}

/**
 * 规范化(去首尾空白、尾斜杠)后的绝对路径,且它必须真实存在、路径上**没有任何符号链接**(realpath 等于它自己);否则 null。
 * 这样「允许路径本身是指向别处的链接」或「注册的路径是链接」都过不了。
 */
function canonicalPath(p) {
  const s = String(p ?? '').trim();
  if (!s || !isAbsolute(s)) return null;
  const n = normalize(s).replace(/(.)\/+$/, '$1');
  try { return realpathSync(n) === n ? n : null; } catch { return null; }
}

/** 库在注册表里的路径须等于某个允许路径(两边都规范化、都不得含符号链接)。 */
export function isPathAllowed(path, env = process.env) {
  const allowed = (env.CUA_OBSIDIAN_ALLOW_PATH !== undefined
    ? splitList(env.CUA_OBSIDIAN_ALLOW_PATH)
    : [join(home(env), DEFAULT_ALLOWED_PATH_IN_HOME)]).map(canonicalPath).filter(Boolean);
  const reg = canonicalPath(path);
  return reg !== null && allowed.includes(reg);
}

/** JSON 里同一个对象出现重复键(JSON.parse 会静默覆盖)。 */
export function hasDuplicateKeys(text) {
  const stack = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{') stack.push(new Set());
    else if (c === '[') stack.push(null);
    else if (c === '}' || c === ']') stack.pop();
    else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      const raw = text.slice(i, j + 1);
      let k = j + 1;
      while (/\s/.test(text[k] ?? '')) k++;
      const top = stack.at(-1);
      if (text[k] === ':' && top instanceof Set) {
        let key; try { key = JSON.parse(raw); } catch { return true; }
        if (top.has(key)) return true;
        top.add(key);
      }
      i = j;
    }
  }
  return false;
}

/** 读注册表,只留 { name, path } 在内存里;任何问题都 fail-closed,错误信息里不带路径。 */
export function loadRegistry(env = process.env) {
  const file = env.CUA_OBSIDIAN_REGISTRY ?? join(home(env), REGISTRY_IN_HOME);
  const bad = (why) => new Refusal('registry_unreadable', `the Obsidian vault registry ${why}`);
  let text;
  try {
    const st = statSync(file);
    if (!st.isFile()) throw bad('is not a regular file');
    if (st.size > REGISTRY_MAX_BYTES) throw bad('is too large');
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if (e instanceof Refusal) throw e;
    throw bad('cannot be read');
  }
  let data;
  try { data = JSON.parse(text); } catch { throw bad('is not valid JSON'); }
  if (hasDuplicateKeys(text)) throw bad('has duplicate keys');
  const vaults = data?.vaults;
  if (!vaults || typeof vaults !== 'object' || Array.isArray(vaults)) throw bad('has no vaults object');
  return Object.values(vaults).map((v) => {
    const p = typeof v?.path === 'string' ? v.path.trim().replace(/\/+$/, '') : '';
    if (!p || !isAbsolute(p)) throw bad('has an entry without an absolute path');
    return Object.freeze({ name: basename(p), path: p });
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
  if (segs.some(isDeniedVault) || candidates.some(isDeniedVault)) return { vault: null, denied: true, reason: 'denied' };
  if (head.length === 0 || !VERSION_SEGMENT.test(segs.at(-1))) return { vault: null, denied: false, reason: 'unrecognised' };
  const matches = registry.filter((r) => candidates.includes(r.name));
  if (matches.length !== 1) return { vault: null, denied: false, reason: 'unrecognised' };
  return { vault: matches[0].name, denied: false, entry: matches[0] };
}

const isPosInt = (v) => Number.isSafeInteger(v) && v > 0;

/** list_windows 的全部窗口(屏幕共享指示器除外;其它任何 kind、任何 app_name 都算)。 */
function listWindows(ctx) {
  const r = ctx.callDriver('list_windows', { app: 'Obsidian' });
  if (r.exit !== 0 || !Array.isArray(r.json?.windows) || r.json.refusal || r.json.error) throw new Refusal('driver_error', 'list_windows failed', { raw: clip(r, ctx) });
  const all = r.json.windows.filter((w) => w?.kind !== SHARING_INDICATOR).map((w) => {
    if (!isPosInt(w?.pid) || !isPosInt(w?.window_id)) throw new Refusal('driver_error', 'list_windows returned a window without a valid pid/window_id');
    ctx.seenTitles.add(String(w.title ?? ''));
    const plain = w.app_name === 'Obsidian' && w.kind === undefined;
    return { pid: w.pid, window_id: w.window_id, title: w.title, plain, ...(plain ? resolveTitle(w.title, ctx.registry) : { vault: null, denied: false, reason: 'unrecognised' }) };
  });
  return all;
}

/** 只输出允许名单里的库的标题;其它窗口只给类别,不给标题与库名。 */
function shownWindow(w, env) {
  if (w.vault !== null && isVaultAllowed(w.vault, env)) return { vault: w.vault, title: w.title };
  return { status: w.denied ? 'denied' : w.vault === null ? 'unrecognised' : 'other_vault' };
}
function othersSummary(others) {
  return {
    other_windows: others.length,
    denied: others.filter((x) => x.denied).length,
    unrecognised: others.filter((x) => !x.denied && x.vault === null).length,
  };
}

/** 找到 --vault 唯一的窗口,核对名单与路径;alone:除它之外不得有任何窗口(动界面的子命令)。 */
function resolveWindow(ctx, { expected, alone = false } = {}) {
  const all = listWindows(ctx);
  const hits = all.filter((w) => w.plain && w.vault === ctx.vault);
  if (hits.length === 0) throw new Refusal('window_not_found', `no Obsidian window for vault "${ctx.vault}"`, othersSummary(all));
  if (hits.length > 1) throw new Refusal('window_ambiguous', `${hits.length} Obsidian windows for vault "${ctx.vault}"`);
  const w = hits[0];
  if (!isVaultAllowed(w.vault, ctx.env)) throw new Refusal('vault_not_allowed', `vault "${w.vault}" is not allowed`);
  if (!isPathAllowed(w.entry.path, ctx.env)) {
    throw new Refusal('vault_path_not_allowed', `the registered folder of vault "${w.vault}" is not the allowed acceptance vault`);
  }
  if (expected && (w.window_id !== expected.window_id || w.pid !== expected.pid)) throw new Refusal('window_mismatch', 'the vault window changed since it was read');
  const others = all.filter((x) => x !== w);
  if (alone && others.length > 0) {
    throw new Refusal('other_windows_open', `${others.length} other Obsidian window(s) are open; close them first (only the vault window may be open while acting)`, othersSummary(others));
  }
  return w;
}

function checkAfterAction(ctx, win) {
  try { resolveWindow(ctx, { expected: win, alone: true }); } catch (e) {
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
    if (r.exit !== 0 || !s || s.refusal || s.error || s.status === 'refused' || !Array.isArray(s.elements) || typeof s.truncated !== 'boolean') {
      throw new Refusal('driver_error', 'get_window_state failed', { raw: clip(r, ctx) });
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
    return { snapshotId: s.snapshot_id, revision: s.ui_tree_revision, elements: s.elements, byIndex, sigs: new Map() };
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

/** 祖先链必须一路解析到 element_index 0 的 AXWindow,途中不得经过菜单;缺节点、成环、根不对都拒绝。 */
export function ancestryProblem(e, byIndex) {
  const seen = new Set();
  let cur = e;
  for (;;) { // 每一步都加入 seen,成环即返回,所以必然在元素数以内结束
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
}

function forbiddenReason(e, wantRole, tree) {
  const anc = ancestryProblem(e, tree.byIndex);
  if (anc) return anc;
  if (WINDOW_BUTTON_SUBROLES.includes(e.subrole)) return `window button ${e.subrole} is never targeted`;
  if (wantRole && e.role !== wantRole) return `role ${e.role} is not ${wantRole}`;
  if (e.enabled === false) return 'disabled';
  return null;
}

/** 祖先的「角色:标签」链,不含序号(序号每次读取都会漂移);按树缓存。 */
function chainSig(e, tree) {
  if (tree.sigs.has(e.element_index)) return tree.sigs.get(e.element_index);
  const parent = tree.byIndex.get(e.parent_index);
  tree.sigs.set(e.element_index, ''); // 防环
  const sig = parent ? `${parent.role}:${labelOf(parent) ?? ''}<${chainSig(parent, tree)}` : '';
  tree.sigs.set(e.element_index, sig);
  return sig;
}
/** 稳定身份:祖先链 + 角色 + 标签。 */
const identity = (e, tree) => `${chainSig(e, tree)}|${e.role}|${labelOf(e) ?? ''}`;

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
  const el = allowed[k];
  const id = identity(el, tree);
  const twins = allowed.filter((e) => identity(e, tree) === id);
  return { el, id, ordinal: twins.indexOf(el), twins };
}

function actionToken(tree, el) {
  const t = el.element_token;
  if (typeof t !== 'string' || !TOKEN_RE.test(t) || t !== `${tree.snapshotId}:${el.element_index}`) {
    throw new Refusal('driver_error', 'the target has no usable element_token from this snapshot');
  }
  return t;
}
function actionRevision(tree) {
  if (!Number.isSafeInteger(tree.revision) || tree.revision < 0) throw new Refusal('driver_error', 'the tree has no usable ui_tree_revision; refusing to act without it');
  return tree.revision;
}

// ---------------------------------------------------------------- 约束 3:工具白名单(唯一出口 callDriver 先过这里)
const KEYS_OF = (...k) => Object.freeze(['session', ...k]);
const background = (a) => a.delivery_mode === 'background';
export const TOOL_POLICY = Object.freeze({
  list_windows: { keys: KEYS_OF('app'), check: (a) => (a.app === 'Obsidian' ? null : 'list_windows must filter app "Obsidian"') },
  get_window_state: {
    keys: KEYS_OF('pid', 'window_id', 'include_screenshot', 'tree_format', 'max_elements', 'query'),
    check: (a) => (isPosInt(a.pid) && isPosInt(a.window_id) && a.tree_format === 'elements' && a.include_screenshot === false ? null : 'get_window_state needs pid, window_id, tree_format "elements", no screenshot'),
  },
  set_value: {
    keys: KEYS_OF('pid', 'window_id', 'element_token', 'value', 'ui_tree_revision'),
    check: (a) => (isPosInt(a.pid) && isPosInt(a.window_id) && TOKEN_RE.test(a.element_token ?? '') && typeof a.value === 'string' && Number.isSafeInteger(a.ui_tree_revision) ? null : 'set_value needs pid, window_id, an element_token, a string value and ui_tree_revision'),
  },
  click: {
    keys: KEYS_OF('pid', 'window_id', 'element_token', 'action', 'ui_tree_revision', 'delivery_mode'),
    check: (a) => (a.action === 'press' && background(a) && isPosInt(a.pid) && isPosInt(a.window_id) && TOKEN_RE.test(a.element_token ?? '') && Number.isSafeInteger(a.ui_tree_revision) ? null : 'click only allows action "press", background delivery, on an element_token with ui_tree_revision'),
  },
  press_key: {
    keys: KEYS_OF('pid', 'window_id', 'key', 'delivery_mode'),
    check: (a) => (KEYS.includes(a.key) && background(a) && isPosInt(a.pid) && isPosInt(a.window_id) ? null : `press_key only allows ${KEYS.join(', ')}, background delivery, on one window`),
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
  const bin = env.CUA_DRIVER_BIN ?? join(home(env), DRIVER_IN_HOME);
  return function callDriver(tool, args = {}) {
    const full = { ...args, session };
    const why = checkDriverCall(tool, full);
    if (why) throw new Refusal('tool_not_allowed', why, { tool });
    const r = spawnSync(bin, ['call', tool, JSON.stringify(full)], { encoding: 'utf8', timeout: DRIVER_TIMEOUT_MS });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { /* 文本输出或报错 */ }
    return { exit: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', json, error: r.error ? 'spawn failed' : undefined };
  };
}

// ---------------------------------------------------------------- 驱动回包:脱敏与正向校验
const PATH_RE = /(?:~|\/(?:Users|Volumes|private|home|var|tmp|opt|Library))(?:\/[^\s"'\\,;:)\]}]*)+/g;
const TITLE_FIELD_RE = /("(?:window_)?title"\s*:\s*)"(?:[^"\\]|\\.)*"/g;
/** 去掉看到过的窗口标题、标题字段与绝对路径,再截断。 */
export function sanitize(text, seenTitles = new Set()) {
  let s = String(text ?? '');
  for (const t of [...seenTitles].filter((x) => x.length >= 3).sort((a, b) => b.length - a.length)) s = s.split(t).join('<window title>');
  return s.replace(TITLE_FIELD_RE, '$1"<redacted>"').replace(PATH_RE, '<path>').slice(0, RAW_CLIP);
}
const clip = (r, ctx) => ({
  exit: r.exit, stdout: sanitize(r.stdout, ctx.seenTitles), stderr: sanitize(r.stderr, ctx.seenTitles), ...(r.error ? { error: r.error } : {}),
});
/** 动作结果只有明确成功(退出码 0、status ok、无 error/refusal、effect 不是 refused)才算;其它一律当「不知道」。 */
export const actionConfirmedByDriver = (r) => r.exit === 0 && r.json !== null && typeof r.json === 'object'
  && r.json.status === 'ok' && !r.json.error && !r.json.refusal && r.json.effect !== 'refused';
/** 驱动结果里只转述这几个字段。 */
const reported = (j) => ({ status: j.status, effect: j.effect ?? null, route: typeof j.route === 'string' ? j.route : null });

const sleep = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
/** 树的稳定指纹:不含 element_index(会漂移)。 */
const signature = (tree) => JSON.stringify(tree.elements.map((e) => [e.role, e.subrole ?? null, labelOf(e), e.value ?? null, e.depth ?? null, chainSig(e, tree)]));

// ---------------------------------------------------------------- 子命令
function cmdWindows(ctx) {
  return { windows: listWindows(ctx).map((w) => shownWindow(w, ctx.env)) };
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
  const win = resolveWindow(ctx, { alone: true }); // 紧挨着动作的那次校验
  const r = ctx.callDriver('press_key', { pid: win.pid, window_id: win.window_id, key: o.key, delivery_mode: 'background' });
  if (!actionConfirmedByDriver(r)) throw new Refusal('action_refused', 'the driver did not confirm the key press', { raw: clip(r, ctx) });
  checkAfterAction(ctx, win);
  return { vault: ctx.vault, key: o.key, driver_result: reported(r.json) };
}

/** 先校验窗口、读树、定位;返回动作所需的一切。之后紧挨动作再校验一次窗口(读树与动作之间窗口可能被切换)。 */
function prepareAction(ctx, o, wantRole) {
  const win = resolveWindow(ctx, { alone: true });
  const before = readTree(ctx, win);
  const target = pickControl(before, o.label, o.nth, wantRole);
  return { win, before, target, token: actionToken(before, target.el), revision: actionRevision(before) };
}

function cmdPress(ctx, o) {
  const { win, before, target, token, revision } = prepareAction(ctx, o, 'AXButton');
  resolveWindow(ctx, { expected: win, alone: true }); // 动作前再校验一次
  const r = ctx.callDriver('click', { pid: win.pid, window_id: win.window_id, element_token: token, action: 'press', ui_tree_revision: revision, delivery_mode: 'background' });
  if (!actionConfirmedByDriver(r)) throw new Refusal('action_refused', 'the driver did not confirm the press', { target: summary(target.el), raw: clip(r, ctx) });
  checkAfterAction(ctx, win);
  const after = readTree(ctx, win);
  return { vault: ctx.vault, target: summary(target.el), driver_result: reported(r.json), changed: signature(before) !== signature(after) };
}

/** 读回:按稳定身份(祖先链 + 角色 + 标签 + 同身份序号)找回目标;同身份的组成员数不变、其它成员值不变、目标值等于期望。 */
function readbackCheck(target, now, wantRole, expected) {
  const { allowed } = controlGroup(now, labelOf(target.el), wantRole);
  const twins = allowed.filter((e) => identity(e, now) === target.id);
  if (twins.length !== target.twins.length) return { ok: false, reason: 'the controls with this identity appeared or disappeared' };
  for (let i = 0; i < twins.length; i++) {
    if (i !== target.ordinal && (twins[i].value ?? null) !== (target.twins[i].value ?? null)) {
      return { ok: false, reason: 'another control with the same identity changed value (controls may have been reordered)' };
    }
  }
  const got = twins[target.ordinal].value ?? null;
  return got === expected ? { ok: true, value: got, el: twins[target.ordinal] } : { ok: false, reason: 'value differs', value: got };
}

function cmdSelect(ctx, o) {
  const wantRole = 'AXPopUpButton';
  const { win, target, token, revision } = prepareAction(ctx, o, wantRole);
  if ((target.el.value ?? null) === o.value) {
    return { unchanged: true, vault: ctx.vault, label: o.label, value: o.value, target: summary(target.el), message: 'the control already shows this value; nothing was done, so nothing was confirmed' };
  }
  resolveWindow(ctx, { expected: win, alone: true }); // 动作前再校验一次
  // 不信 set_value 的返回值与报错(真机上它报错但值已改);只看读回
  const raw = ctx.callDriver('set_value', { pid: win.pid, window_id: win.window_id, element_token: token, value: o.value, ui_tree_revision: revision });
  checkAfterAction(ctx, win);
  let last;
  for (let attempt = 0; attempt < READBACK_ATTEMPTS; attempt++) {
    if (attempt > 0) sleep(ctx.readbackMs);
    last = readbackCheck(target, readTree(ctx, win), wantRole, o.value);
    if (last.ok) return { result: 'confirmed', vault: ctx.vault, label: o.label, value: last.value, target: summary(last.el), set_value_raw: clip(raw, ctx) };
  }
  throw new Refusal('readback_mismatch', `read back does not confirm "${o.value}": ${last.reason}`, {
    expected: o.value, readback: last.value ?? null, set_value_raw: clip(raw, ctx),
  });
}

const COMMANDS = Object.freeze({
  windows: { req: [], opt: [], run: cmdWindows },
  snapshot: { req: ['vault'], opt: ['query'], run: cmdSnapshot },
  get: { req: ['vault', 'label'], opt: ['nth'], run: cmdGet },
  select: { req: ['vault', 'label', 'value'], opt: ['nth'], run: cmdSelect },
  press: { req: ['vault', 'label'], opt: ['nth'], run: cmdPress },
  key: { req: ['vault', 'key'], opt: [], run: cmdKey },
});

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  if (typeof cmd !== 'string' || !Object.hasOwn(COMMANDS, cmd)) throw new Usage(`unknown command; use one of ${Object.keys(COMMANDS).join(', ')}`);
  const spec = COMMANDS[cmd];
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) {
    const m = /^--([a-z]+)$/.exec(rest[i] ?? '');
    if (!m || ![...spec.req, ...spec.opt].includes(m[1])) throw new Usage(`unexpected argument for ${cmd}`);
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
  const meta = overridesOf(env);
  for (const [k, v] of Object.entries(meta)) if (v === 'custom') warn(`!! cua-obsidian: ${k} is overridden by an environment variable — results are NOT real-device evidence.`);
  let parsed; let ms;
  try { parsed = parseArgs(argv); ms = readbackMs(env); } catch (e) {
    if (e instanceof Usage) return { code: 2, output: { ok: false, ...meta, error: { code: 'usage', message: e.message } } };
    throw e;
  }
  const { cmd, spec, opts } = parsed;
  const ctx = { env, vault: opts.vault, readbackMs: ms, seenTitles: new Set(), registry: [], callDriver: null };
  try {
    // 覆盖了认库依据(注册表、允许名单、允许路径)却用真实驱动:不许动界面
    if (MUTATING.includes(cmd) && meta.driver === 'default' && (meta.registry === 'custom' || meta.allow === 'custom' || meta.allow_path === 'custom')) {
      throw new Refusal('overrides_need_fake_driver', 'registry / allow / allow_path are overridden; with the real driver only read-only commands are allowed');
    }
    // 约束 1:在任何驱动调用之前
    if (cmd !== 'windows' && !isVaultAllowed(opts.vault, env)) {
      throw new Refusal('vault_not_allowed', `vault "${opts.vault}" is not allowed (exact names: ${allowedNames(env).join(', ')}; never: Obsidian_2026, obsidian-vault)`);
    }
    ctx.registry = loadRegistry(env);
    ctx.callDriver = makeDriver(env, `${SESSION_PREFIX}${randomBytes(6).toString('hex')}`);
    const result = spec.run(ctx, opts);
    if (result.unchanged) return { code: 3, output: { ok: false, command: cmd, ...meta, result: 'unchanged', ...result } };
    return { code: 0, output: { ok: true, command: cmd, ...meta, ...result } };
  } catch (e) {
    if (e instanceof Refusal) return { code: 1, output: { ok: false, command: cmd, ...meta, error: { code: e.code, message: e.message, ...e.extra } } };
    return { code: 1, output: { ok: false, command: cmd, ...meta, error: { code: 'internal', message: sanitize(String(e?.message ?? e), ctx.seenTitles) } } };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, output } = main(process.argv.slice(2));
  process.stdout.write(JSON.stringify(output) + '\n');
  process.exitCode = code;
}
