/**
 * `.base` 文件的语义比较(真机验收 r3):Obsidian 的 Bases 在用户打开、使用视图后会重新序列化文件——
 * 丢掉注释(包括首行的版本标记)、改变引号风格(`'…'` → `"…"` 或不加引号)、把列与排序里的 `note.xxx` 写成 `xxx`。
 * 这些都不改变视图的含义,所以「是不是插件的某一版模板」要按结构与值比较,而不是逐字比较。
 *
 * 只解析 `.base` 用到的 YAML 子集:块映射、块列表(元素可以是标量或映射)、单引号/双引号/普通标量、注释。
 * 遇到不认识的写法(流式 `[…]`/`{…}`、块标量 `|`/`>`、锚点、缩进里的制表符等)、超出上限的输入、或任何异常,都返回 null,
 * 调用方退回逐字比较——宁可多提示一次,也不把不同的文件认成相同,也不让打开命令或启动时的版本扫描崩溃(审计 r4 G3)。
 */

export type BaseYaml = string | BaseYaml[] | { [key: string]: BaseYaml };

/** 输入上限(审计 r4 G3):`.base` 通常只有几十行;超出就不解析。 */
export const BASE_YAML_LIMITS = { totalChars: 256 * 1024, lineChars: 4 * 1024, depth: 32 } as const;

class Unsupported extends Error {}

interface Line { indent: number; text: string }

// YAML 里的空白只有空格和制表符(审计 r4 G2):不换行空格(U+00A0)等是内容,不能当成分隔或注释的起点
// 用循环而不是 /[ \t]+$/:后者在「长空格段 + 非空白」上是二次增长(审计 r4 G3)
const isBlank = (ch: string | undefined): boolean => ch === ' ' || ch === '\t';
function trimYaml(s: string): string {
  let a = 0, b = s.length;
  while (a < b && isBlank(s[a])) a++;
  while (b > a && isBlank(s[b - 1])) b--;
  return s.slice(a, b);
}

function unquote(raw: string): string {
  const s = trimYaml(raw);
  if (s.startsWith("'")) {
    if (s.length < 2 || !s.endsWith("'")) throw new Unsupported();
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith('"')) {
    if (s.length < 2 || !s.endsWith('"')) throw new Unsupported();
    try { return JSON.parse(s) as string; } catch { throw new Unsupported(); }
  }
  if (/^[[{|>&*!%@`]/.test(s)) throw new Unsupported();
  // 普通标量里只有「空格或制表符 + #」才起注释
  const hash = s.search(/[ \t]#/);
  return trimYaml(hash === -1 ? s : s.slice(0, hash));
}

/** 从 i 开始跳过空格与制表符。 */
const skipBlank = (t: string, i: number): number => { while (i < t.length && (t[i] === ' ' || t[i] === '\t')) i++; return i; };

/**
 * `key: value` 或 `key:`;键可带引号。不是映射项返回 null。单次扫描(审计 r4 G3:原来的正则对长空格段有二次增长)。
 * 冒号后面必须是行尾、空格或制表符。
 */
function splitKey(text: string): [string, string] | null {
  let i: number;
  let key: string;
  if (text.startsWith("'")) {
    i = 1;
    for (;;) {
      if (i >= text.length) return null;
      if (text[i] === "'") { if (text[i + 1] === "'") { i += 2; continue; } break; }
      i++;
    }
    key = text.slice(1, i).replace(/''/g, "'");
    i = skipBlank(text, i + 1);
  } else if (text.startsWith('"')) {
    i = 1;
    while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    if (i >= text.length) return null;
    try { key = JSON.parse(text.slice(0, i + 1)) as string; } catch { return null; }
    i = skipBlank(text, i + 1);
  } else {
    if (text === '' || text[0] === ' ' || text[0] === '\t') return null;
    i = text.indexOf(':');
    if (i === -1) return null;
    key = trimYaml(text.slice(0, i));
  }
  if (text[i] !== ':') return null;
  const after = text[i + 1];
  if (after !== undefined && after !== ' ' && after !== '\t') return null;
  return [key, trimYaml(text.slice(i + 1))];
}

const isDash = (l: Line): boolean => l.text === '-' || l.text.startsWith('- ');

/** 解析时的行:序列里 `- key: v` 的第一行按「去掉 `- ` 之后」看待,不复制子列表(审计 r4 G3)。 */
interface Cursor { lines: Line[]; first?: { at: number; line: Line } }
const lineAt = (c: Cursor, i: number): Line | undefined => (c.first && c.first.at === i ? c.first.line : c.lines[i]);

function parseBlock(c: Cursor, start: number, indent: number, depth: number): [BaseYaml, number] {
  if (depth > BASE_YAML_LIMITS.depth) throw new Unsupported();
  return isDash(lineAt(c, start)!) ? parseSeq(c, start, indent, depth) : parseMap(c, start, indent, depth);
}

/** 一个键的值:同一行有值就是标量;否则是下一行开始的嵌套块(更深的缩进,或同一缩进的块列表)。 */
function parseValue(c: Cursor, next: number, indent: number, inline: string, depth: number): [BaseYaml, number] {
  if (inline !== '') return [unquote(inline), next];
  const l = c.lines[next];
  if (l && (l.indent > indent || (l.indent === indent && isDash(l)))) return parseBlock({ lines: c.lines }, next, l.indent, depth + 1);
  return ['', next];
}

function parseMap(c: Cursor, start: number, indent: number, depth: number): [BaseYaml, number] {
  const out: Record<string, BaseYaml> = Object.create(null) as Record<string, BaseYaml>;
  let i = start;
  for (let l = lineAt(c, i); l && l.indent === indent; l = lineAt(c, i)) {
    if (isDash(l)) break;
    const kv = splitKey(l.text);
    if (!kv || Object.prototype.hasOwnProperty.call(out, kv[0])) throw new Unsupported();
    const [v, next] = parseValue(c, i + 1, indent, kv[1], depth);
    out[kv[0]] = v;
    i = next;
  }
  const rest = lineAt(c, i);
  if (rest && rest.indent > indent) throw new Unsupported();
  return [out, i];
}

function parseSeq(c: Cursor, start: number, indent: number, depth: number): [BaseYaml, number] {
  const out: BaseYaml[] = [];
  let i = start;
  for (let l = lineAt(c, i); l && l.indent === indent && isDash(l); l = lineAt(c, i)) {
    const rest = l.text.slice(1).replace(/^ +/, '');
    if (rest === '') {
      const [v, next] = parseValue(c, i + 1, indent, '', depth);
      out.push(v); i = next;
    } else if (splitKey(rest)) {
      // `- key: value` 后面同一列的键属于同一个映射元素:第一行按去掉 `- ` 之后的样子读,其余直接按索引读原数组
      const itemIndent = indent + (l.text.length - rest.length);
      const [v, next] = parseMap({ lines: c.lines, first: { at: i, line: { indent: itemIndent, text: rest } } }, i, itemIndent, depth + 1);
      out.push(v); i = next;
    } else {
      out.push(unquote(rest)); i++;
    }
  }
  const after = lineAt(c, i);
  if (after && after.indent > indent) throw new Unsupported();
  return [out, i];
}

function parseOrThrow(content: string): BaseYaml | null {
  if (content.length > BASE_YAML_LIMITS.totalChars) return null;
  const lines: Line[] = [];
  for (const raw of content.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (raw.length > BASE_YAML_LIMITS.lineChars) return null;
    let indent = 0;
    while (raw[indent] === ' ') indent++;
    let end = raw.length;
    while (end > indent && isBlank(raw[end - 1])) end--;
    const text = raw.slice(indent, end);
    if (text === '' || text.startsWith('#')) continue;
    if (text.startsWith('\t')) return null; // 缩进里有制表符:YAML 不允许
    if (text === '---' || text === '...') return null;
    lines.push({ indent, text });
  }
  if (lines.length === 0) return {};
  try {
    const [v, used] = parseBlock({ lines }, 0, lines[0]!.indent, 0);
    return used === lines.length ? v : null;
  } catch (e) {
    if (e instanceof Unsupported) return null;
    throw e;
  }
}

/** 解析 `.base` 文本;不认识的写法、超出上限或任何异常都返回 null。 */
export function parseBaseYaml(content: string): BaseYaml | null {
  try { return parseOrThrow(content); } catch { return null; }
}

// ───── 归一化(审计 r4 G1):只在结构路径上、只对普通笔记属性,把 `note.xxx` 与 `xxx` 视为同一列 ─────

const NAMESPACES = new Set(['note', 'file', 'formula', 'this']);
/** `note.deal` → `deal`;`note.file.name`、`note.formula.x`、`note.this.x` 这类带命名空间的不缩短。 */
function shortProp(s: string): string {
  if (!s.startsWith('note.')) return s;
  const rest = s.slice(5);
  return NAMESPACES.has(rest.split('.', 1)[0]!) ? s : rest;
}

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 按键排序的深拷贝(键顺序不影响含义)。 */
function sorted(v: BaseYaml): unknown {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(sorted);
  const keys = Object.keys(v).sort();
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const k of keys) out[k] = sorted(v[k]!);
  return out;
}

/**
 * 只归一化这三处:顶层 `properties` 的键、`views[].order` 的每一项、`views[].sort[].property`。
 * 筛选、公式等表达式里的 `note.` 不动。`properties` 的键缩短后重名 → 归一化不可靠,返回 null(不悄悄丢项)。
 */
function canonical(v: BaseYaml): unknown {
  const root = sorted(v);
  if (!isMap(root)) return root;
  if (isMap(root.properties)) {
    const props: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [k, x] of Object.entries(root.properties)) {
      const s = shortProp(k);
      if (Object.prototype.hasOwnProperty.call(props, s)) return null;
      props[s] = x;
    }
    root.properties = sorted(props as BaseYaml);
  }
  if (Array.isArray(root.views)) {
    for (const view of root.views) {
      if (!isMap(view)) continue;
      if (Array.isArray(view.order)) view.order = view.order.map(o => (typeof o === 'string' ? shortProp(o) : o));
      if (Array.isArray(view.sort)) for (const s of view.sort) if (isMap(s) && typeof s.property === 'string') s.property = shortProp(s.property);
    }
  }
  return root;
}

/** 两份 `.base` 是否表示同一个视图:忽略注释、引号风格、键顺序、空白,以及列与排序里普通笔记属性的 `note.` 前缀。任何一方解析或归一化不了就算不同。 */
export function sameBaseMeaning(a: string, b: string): boolean {
  try {
    const pa = parseBaseYaml(a), pb = parseBaseYaml(b);
    if (pa === null || pb === null) return false;
    const ca = canonical(pa), cb = canonical(pb);
    if (ca === null || cb === null) return false;
    return JSON.stringify(ca) === JSON.stringify(cb);
  } catch {
    return false;
  }
}

/** 所有视图里 `groupBy.property` 的值(已去掉引号);解析不了返回 null。 */
export function groupByProperties(content: string): string[] | null {
  const p = parseBaseYaml(content);
  if (p === null) return null;
  if (typeof p !== 'object' || Array.isArray(p)) return [];
  const views = p.views;
  if (!Array.isArray(views)) return [];
  const out: string[] = [];
  for (const v of views) {
    if (typeof v !== 'object' || Array.isArray(v)) continue;
    const g = v.groupBy;
    if (typeof g === 'string' && g !== '') out.push(g);
    else if (g && typeof g === 'object' && !Array.isArray(g) && typeof g.property === 'string') out.push(g.property);
  }
  return out;
}
