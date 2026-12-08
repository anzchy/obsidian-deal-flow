/**
 * `.base` 文件的语义比较(真机验收 r3):Obsidian 的 Bases 在用户打开、使用视图后会重新序列化文件——
 * 丢掉注释(包括首行的版本标记)、改变引号风格(`'…'` → `"…"` 或不加引号)、把 `order` 里的 `note.xxx` 写成 `xxx`。
 * 这些都不改变视图的含义,所以「是不是插件的某一版模板」要按结构与值比较,而不是逐字比较。
 *
 * 只解析 `.base` 用到的 YAML 子集:块映射、块列表(元素可以是标量或映射)、单引号/双引号/普通标量、整行注释。
 * 遇到不认识的写法(流式 `[…]`/`{…}`、块标量 `|`/`>`、锚点等)返回 null,调用方退回逐字比较——宁可多提示一次,也不把不同的文件认成相同。
 */

export type BaseYaml = string | BaseYaml[] | { [key: string]: BaseYaml };

class Unsupported extends Error {}

interface Line { indent: number; text: string }

function unquote(raw: string): string {
  const s = raw.trim();
  if (s.startsWith("'")) {
    if (s.length < 2 || !s.endsWith("'")) throw new Unsupported();
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith('"')) {
    if (s.length < 2 || !s.endsWith('"')) throw new Unsupported();
    try { return JSON.parse(s) as string; } catch { throw new Unsupported(); }
  }
  if (/^[[{|>&*!%@`]/.test(s)) throw new Unsupported();
  // 普通标量里的「 #」起注释
  const hash = s.search(/\s#/);
  return (hash === -1 ? s : s.slice(0, hash)).trim();
}

/** `key: value` 或 `key:`;键可带引号。不是映射项返回 null。 */
function splitKey(text: string): [string, string] | null {
  const m = /^('(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^'"\s][^:]*?)\s*:(?:\s+(.*))?$/.exec(text);
  if (!m) return null;
  return [unquote(m[1]!), m[2] ?? ''];
}

function parseBlock(lines: Line[], start: number, indent: number): [BaseYaml, number] {
  const first = lines[start]!;
  if (first.text === '-' || first.text.startsWith('- ')) return parseSeq(lines, start, indent);
  return parseMap(lines, start, indent);
}

/** 一个键的值:同一行有值就是标量;否则是下一行开始的嵌套块(更深的缩进,或同一缩进的块列表)。 */
function parseValue(lines: Line[], next: number, indent: number, inline: string): [BaseYaml, number] {
  if (inline.trim() !== '') return [unquote(inline), next];
  const l = lines[next];
  if (l && (l.indent > indent || (l.indent === indent && (l.text === '-' || l.text.startsWith('- '))))) return parseBlock(lines, next, l.indent);
  return ['', next];
}

function parseMap(lines: Line[], start: number, indent: number): [BaseYaml, number] {
  const out: Record<string, BaseYaml> = {};
  let i = start;
  while (i < lines.length && lines[i]!.indent === indent) {
    const l = lines[i]!;
    if (l.text === '-' || l.text.startsWith('- ')) break;
    const kv = splitKey(l.text);
    if (!kv || kv[0] in out) throw new Unsupported();
    const [v, next] = parseValue(lines, i + 1, indent, kv[1]);
    out[kv[0]] = v;
    i = next;
  }
  if (i < lines.length && lines[i]!.indent > indent) throw new Unsupported();
  return [out, i];
}

function parseSeq(lines: Line[], start: number, indent: number): [BaseYaml, number] {
  const out: BaseYaml[] = [];
  let i = start;
  while (i < lines.length && lines[i]!.indent === indent && (lines[i]!.text === '-' || lines[i]!.text.startsWith('- '))) {
    const rest = lines[i]!.text.slice(1).replace(/^ +/, '');
    const itemIndent = indent + (lines[i]!.text.length - rest.length);
    const kv = rest === '' ? null : splitKey(rest);
    if (rest === '') {
      const [v, next] = parseValue(lines, i + 1, indent, '');
      out.push(v); i = next;
    } else if (kv) {
      // `- key: value` 后面同一列的键属于同一个映射元素
      const sub: Line[] = [{ indent: itemIndent, text: rest }];
      let j = i + 1;
      while (j < lines.length && lines[j]!.indent >= itemIndent) sub.push(lines[j++]!);
      const [v, used] = parseMap(sub, 0, itemIndent);
      if (used !== sub.length) throw new Unsupported();
      out.push(v); i = j;
    } else {
      out.push(unquote(rest)); i++;
    }
  }
  if (i < lines.length && lines[i]!.indent > indent) throw new Unsupported();
  return [out, i];
}

/** 解析 `.base` 文本;不认识的写法返回 null。 */
export function parseBaseYaml(content: string): BaseYaml | null {
  const lines: Line[] = [];
  for (const raw of content.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (raw.includes('\t')) return null;
    const text = raw.trim();
    if (text === '' || text.startsWith('#')) continue;
    if (text === '---' || text === '...') return null;
    lines.push({ indent: raw.length - raw.trimStart().length, text });
  }
  if (lines.length === 0) return {};
  try {
    const [v, used] = parseBlock(lines, 0, lines[0]!.indent);
    return used === lines.length ? v : null;
  } catch (e) {
    if (e instanceof Unsupported) return null;
    throw e;
  }
}

// Bases 里 `note.xxx` 与 `xxx` 指同一个笔记属性;Obsidian 重写时会把列、排序、分组里的写法改成短的
const shortProp = (s: string): string => s.replace(/^note\./, '');
const PROPERTY_LISTS = new Set(['order']);
const PROPERTY_VALUES = new Set(['property']);

function canonical(v: BaseYaml, key: string | null): unknown {
  if (typeof v === 'string') return PROPERTY_VALUES.has(key ?? '') ? shortProp(v) : v;
  if (Array.isArray(v)) return v.map(x => (typeof x === 'string' && PROPERTY_LISTS.has(key ?? '') ? shortProp(x) : canonical(x, null)));
  const entries = Object.entries(v).map(([k, x]) => [key === 'properties' ? shortProp(k) : k, canonical(x, k)] as const);
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries);
}

/** 两份 `.base` 是否表示同一个视图:忽略注释、引号风格、键顺序、空白,以及 `note.` 前缀的长短写法。任何一方解析不了就算不同。 */
export function sameBaseMeaning(a: string, b: string): boolean {
  const pa = parseBaseYaml(a), pb = parseBaseYaml(b);
  if (pa === null || pb === null) return false;
  return JSON.stringify(canonical(pa, null)) === JSON.stringify(canonical(pb, null));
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
