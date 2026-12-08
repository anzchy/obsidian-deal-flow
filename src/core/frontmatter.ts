// 扁平 frontmatter 的解析与序列化(只覆盖本插件用到的 YAML 子集:标量、空值、列表)。
// 核心不依赖 Obsidian,所以不用它的 YAML 解析器。

export type Scalar = string | boolean | null;
export type Value = Scalar | Scalar[];
export type Frontmatter = Record<string, Value>;

const RESERVED = new Set(['true', 'false', 'null', '~', '']);

function parseScalar(raw: string): Scalar {
  const t = raw.trim();
  if (t === '' || t === 'null' || t === '~') return null;
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
    try { return JSON.parse(t) as string; } catch { return t.slice(1, -1); }
  }
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) return t.slice(1, -1).replace(/''/g, "'");
  return t;
}

function splitInline(inner: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (quote) {
      cur += ch;
      if (quote === '"' && ch === '\\') { cur += inner[i + 1] ?? ''; i++; }
      else if (ch === quote) {
        if (quote === "'" && inner[i + 1] === "'") { cur += "'"; i++; } else quote = null;
      }
    } else if ((ch === '"' || ch === "'") && cur.trim() === '') { quote = ch; cur += ch; } // 引号只在 token 开头才算(O'Reilly 里的 ' 不是)
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  if (cur.trim() !== '') out.push(cur); // 只丢掉末尾逗号后面的空项;显式的 null、"" 原样保留(单行与多行一致,审计 r2 H2)
  return out;
}

const BOM = '\uFEFF';

interface Fences { bom: string; openLine: string; block: string; closeLine: string; rest: string }

/**
 * 严格地定位 frontmatter:开头必须是 `---`(允许 BOM 和尾随空白),结尾必须是单独一行的 `---`
 * (不会把 `----` 当成结束符)。找不到完整的一对时返回 null,调用方不得把正文当成 frontmatter。
 */
function locate(text: string): Fences | null {
  const bom = text.startsWith(BOM) ? BOM : '';
  const body = text.slice(bom.length);
  const open = /^---[ \t]*\n/.exec(body);
  if (!open) return null;
  const after = body.slice(open[0].length);
  const m = /(^|\n)(---[ \t]*)(?=\n|$)/.exec(after);
  if (!m) return null;
  const start = m.index + m[1]!.length;
  const block = after.slice(0, m.index);
  return { bom, openLine: open[0], block, closeLine: m[2]!, rest: after.slice(start + m[2]!.length) };
}

// ───── 词法:引号、注释、流式括号(解析、写入、检查共用一份,审计 r2 总原则) ─────

/** 扫描状态:还差几个流式闭合符、是否在引号里。 */
interface ScanState { depth: number; quote: string | null }

/**
 * 扫描一行的值部分(可接着上一行的状态,用于多行流式写法):
 * - 引号只在**词元起点**才算开始(行首、空白或 `[ { , :` 之后;`O'Reilly` 里的 `'` 不是,审计 r2 M1);
 * - 双引号里的 `\` 转义、单引号里的 `''` 转义;
 * - 引号之外、空白之后的 `#` 开始注释,本行到此为止。
 * 返回去掉注释后的文字与扫描后的状态。
 */
function scanLine(s: string, st: ScanState = { depth: 0, quote: null }): { text: string; state: ScanState } {
  let { depth, quote } = st;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === "'" && quote === "'" && s[i + 1] === "'") i++;
      else if (c === quote) quote = null;
      continue;
    }
    const atStart = i === 0 || /[\s[{,:]/.test(s[i - 1]!);
    if ((c === '"' || c === "'") && atStart) quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]!))) return { text: s.slice(0, i).trimEnd(), state: { depth, quote } };
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
  }
  return { text: s, state: { depth, quote } };
}

/** 去掉不在引号里的行尾 # 注释。 */
function stripComment(s: string): string { return scanLine(s).text; }

/**
 * 一行顶层属性的键与值(审计 r2 H3):键与值之间真正的分隔冒号是「冒号后接空白或行尾」的第一个冒号,引号里的不算;
 * 所以 `week notes:v2: 示例` 的键是 `week notes:v2`,`url:abc` 不是一行属性。
 * 缩进行、注释、列表项、流式开头的行返回 null。rawKey 是冒号前的原文(用来发现 `key : 值` 这种冒号前有空格的写法)。
 */
function splitKey(line: string): { key: string; rawKey: string; rest: string } | null {
  if (line === '' || /^[\s#]/.test(line) || /^-(\s|$)/.test(line) || /^[[{?&*!|>%@`]/.test(line)) return null;
  if (line[0] === '"' || line[0] === "'") {
    const q = line[0];
    const m = (q === '"' ? /^"((?:[^"\\]|\\.)*)"/ : /^'((?:[^']|'')*)'/).exec(line);
    if (!m) return null;
    const after = line.slice(m[0].length);
    const sep = /^[ \t]*:(?=\s|$)/.exec(after);
    if (!sep) return null;
    return { key: q === "'" ? m[1]!.replace(/''/g, "'") : m[1]!, rawKey: m[0] + after.slice(0, sep[0].length - 1), rest: after.slice(sep[0].length) };
  }
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '#' && i > 0 && /\s/.test(line[i - 1]!)) return null; // 分隔冒号之前就开始了注释
    if (line[i] === ':' && (i + 1 === line.length || /\s/.test(line[i + 1]!))) {
      const rawKey = line.slice(0, i);
      return { key: rawKey.trim(), rawKey, rest: line.slice(i + 1) };
    }
  }
  return null;
}

/** 值的样子 */
type SpanKind = 'block' | 'flow' | 'empty' | 'quoted' | 'scalar';
/**
 * 一个顶层属性的值占哪几行,以及替换器能不能安全地整体替换它(审计 r2 H1:解析、写入、检查共用这一份判断)。
 * end:值的最后一行(含);safe=false 时 why 说明原因,写入方必须在写之前拒绝、笔记不动。
 * 拿不准的写法一律算不安全:多行的 [ … ]、多行的引号文字、空值底下有嵌套映射、标量下面跟着缩进续行或列表项、冒号前有空格。
 */
interface Span { kind: SpanKind; end: number; safe: boolean; why?: string; /** 值部分去掉注释后的文字(首行) */ value: string; /** 流式写法没闭合:缺 ]、缺 }、双引号或单引号没配对 */ open?: 'bracket' | 'brace' | 'dq' | 'sq' }
function valueSpan(lines: readonly string[], idx: number): Span {
  const sk = splitKey(lines[idx] ?? '')!;
  const first = scanLine(sk.rest.trim());
  const value = first.text.trim();
  const spaceBeforeColon = sk.rawKey !== sk.rawKey.trimEnd();
  const unsafe = (s: Span, why: string): Span => ({ ...s, safe: false, why: s.why ?? why });
  const tail = (s: Span): Span => (spaceBeforeColon ? unsafe(s, '冒号前有空格') : s);
  // 块文字(| 或 >):缩进行与空行都属于它,到下一个顶格的非空行为止;末尾的空行不算
  if (/^[|>][-+0-9]*$/.test(value)) {
    let end = idx;
    for (let j = idx + 1; j < lines.length; j++) { const l = lines[j]!; if (l.trim() === '') continue; if (!/^\s/.test(l)) break; end = j; }
    return tail({ kind: 'block', end, safe: true, value });
  }
  // 流式写法:按词元扫描到闭合为止(可跨行,中间可以有空行与注释,闭合符可以顶格)。
  // 拿不准就当没闭合(审计 r2 总原则):行尾还在引号里、或还没闭合就遇到下一个顶格的属性。
  if (value.startsWith('[') || value.startsWith('{')) {
    const closer = value.startsWith('[') ? 'bracket' : 'brace';
    const openAs = (st: ScanState): Span => {
      const open = st.quote === '"' ? 'dq' : st.quote === "'" ? 'sq' : closer;
      return unsafe({ kind: 'flow', end: idx, safe: true, value, open }, open === closer ? (closer === 'bracket' ? '列表没有闭合' : '没有闭合') : '引号没有配对');
    };
    let st = first.state;
    if (st.quote !== null) return openAs(st);
    if (st.depth <= 0) {
      const next = lines.slice(idx + 1).findIndex(l => l.trim() !== '');
      if (next !== -1 && /^\s+\S/.test(lines[idx + 1 + next]!)) return unsafe({ kind: 'flow', end: idx, safe: true, value }, '下面跟着缩进的续行');
      return tail({ kind: 'flow', end: idx, safe: true, value });
    }
    for (let j = idx + 1; j < lines.length; j++) {
      const l = lines[j]!;
      if (/^\S/.test(l) && splitKey(l) !== null) break;
      st = scanLine(l, st).state;
      if (st.quote !== null) return openAs(st);
      if (st.depth <= 0) return unsafe({ kind: 'flow', end: j, safe: true, value }, '写成了多行的 [ … ]');
    }
    return openAs(st);
  }
  // 空值(含键后注释,如 `aliases: # 旧称`):底下的块列表、空行、注释;有嵌套映射或其他缩进内容就不安全
  if (value === '') {
    let end = idx;
    let nested = false;
    for (let j = idx + 1; j < lines.length; j++) {
      const l = lines[j]!;
      if (l.trim() === '' || /^\s*#/.test(l)) continue;
      if (/^\s*-(\s|$)/.test(l)) { end = j; continue; }
      if (/^\s/.test(l)) { nested = true; end = j; continue; }
      break;
    }
    const s: Span = { kind: 'empty', end, safe: true, value };
    return nested ? unsafe(s, '底下有嵌套的内容') : tail(s);
  }
  // 标量:后面跟着缩进续行(多行文字)或顶格列表项,都算这个值的一部分,但不安全
  let end = idx;
  for (let j = idx + 1; j < lines.length; j++) {
    const l = lines[j]!;
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    if (/^\s/.test(l) || /^-(\s|$)/.test(l)) { end = j; continue; }
    break;
  }
  const quotedOpen = (value.startsWith('"') || value.startsWith("'")) && first.state.quote !== null;
  const s: Span = { kind: quotedOpen ? 'quoted' : 'scalar', end, safe: true, value };
  if (end > idx) return unsafe(s, quotedOpen ? '写成了多行的引号文字' : '下面跟着续行或列表项');
  return tail(s);
}

/** 多行流式写法拼成一行(每行去掉注释,用空格连接),与单行写法走同一条解析路径(审计 r2 H2)。 */
function joinFlow(lines: readonly string[], idx: number, end: number, value: string): string {
  let st = scanLine(value).state;
  const parts = [value];
  for (let j = idx + 1; j <= end; j++) { const r = scanLine(lines[j]!, st); st = r.state; parts.push(r.text.trim()); }
  return parts.filter(p => p !== '').join(' ');
}

export function parseFrontmatter(text: string): { data: Frontmatter; body: string } {
  const norm = text.replace(/\r\n/g, '\n');
  const f = locate(norm);
  if (!f) return { data: {}, body: norm };
  const body = f.rest.startsWith('\n') ? f.rest.slice(1) : f.rest;
  const data: Frontmatter = {};
  const lines = f.block.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const sk = splitKey(lines[i] ?? '');
    if (!sk) continue;
    const span = valueSpan(lines, i);
    const v = span.value;
    if (span.kind === 'flow' && v.startsWith('[') && !span.open) {
      const joined = span.end > i ? joinFlow(lines, i, span.end, v) : v;
      data[sk.key] = joined.endsWith(']') ? splitInline(joined.slice(1, -1)).map(parseScalar) : parseScalar(joined);
    } else if (span.kind === 'empty') {
      const items = lines.slice(i + 1, span.end + 1).filter(l => /^\s*-(\s|$)/.test(l)).map(l => parseScalar(stripComment(l.replace(/^\s*-\s*/, ''))));
      data[sk.key] = items.length > 0 ? items : null;
    } else {
      data[sk.key] = parseScalar(v);
    }
    i = span.end;
  }
  return { data, body };
}

function unquoteKey(k: string): string {
  if (k.length >= 2 && ((k.startsWith('"') && k.endsWith('"')) || (k.startsWith("'") && k.endsWith("'")))) return k.slice(1, -1);
  return k;
}

function needsQuote(s: string): boolean {
  if (RESERVED.has(s.toLowerCase())) return true;
  if (s !== s.trim()) return true;
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(s)) return true;
  if (/: |:$|\s#|[\n\r\t]/.test(s)) return true; // `\s#` 含不换行空格等所有空白后跟 #
  if (s.includes(',') || s.includes('[') || s.includes(']') || s.includes('{') || s.includes('}')) return true;
  return false;
}

function fmtScalar(v: Scalar): string {
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return needsQuote(v) ? JSON.stringify(v) : v;
}

function fmtLine(k: string, v: Value): string {
  if (Array.isArray(v)) return `${k}: [${v.map(fmtScalar).join(', ')}]`;
  return v === null ? `${k}:` : `${k}: ${fmtScalar(v)}`;
}

export function serializeFrontmatter(data: Frontmatter): string {
  return ['---', ...Object.entries(data).map(([k, v]) => fmtLine(k, v)), '---', ''].join('\n');
}

/** 一个属性不能被安全改写:写入方在写之前抛出它,笔记不动(审计 r2 H1)。line 是整篇笔记里的行号。 */
export class UnsafePropertyError extends Error {
  constructor(readonly key: string, readonly line: number, readonly why: string) {
    super(`第 ${line} 行的属性 ${key} ${why},插件没法安全地改写它;为避免改坏笔记,这次没有写入。请先把它改成一行的写法(如「${key}: [甲, 乙]」或块列表)再试。`);
    this.name = 'UnsafePropertyError';
  }
}

/** 顶层属性 key 出现在属性区的哪几行(块内下标,按真正的分隔冒号切出完整键名后精确比较)。 */
function keyHits(lines: readonly string[], key: string): number[] {
  const hits: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const sk = splitKey(lines[i]!);
    if (sk === null) continue;
    if (sk.key === key) hits.push(i);
    i = valueSpan(lines, i).end; // 值的续行(多行列表、块文字)里的「键: 值」不算
  }
  return hits;
}

/** 安全检查与写入共用的判断:没有这个键、能安全替换哪几行、或为什么不能写。 */
type KeyCheck = { state: 'absent' } | { state: 'ok'; idx: number; end: number } | { state: 'unsafe'; line: number; why: string };
function checkKey(lines: readonly string[], key: string): KeyCheck {
  const hits = keyHits(lines, key);
  if (hits.length === 0) return { state: 'absent' };
  if (hits.length > 1) return { state: 'unsafe', line: hits[1]! + 2, why: `重复了(第 ${hits.map(h => h + 2).join('、')} 行都有)` };
  const span = valueSpan(lines, hits[0]!);
  if (!span.safe) return { state: 'unsafe', line: hits[0]! + 2, why: span.why ?? '写法插件读不准' };
  return { state: 'ok', idx: hits[0]!, end: span.end };
}

/**
 * 只替换(或追加)一个属性,frontmatter 里其余的字节原样保留(含注释、嵌套结构、BOM、围栏的写法)。
 * 用于修改用户可能手改过的笔记:绝不重新序列化整块 frontmatter。
 * 开头是 `---` 但没有闭合时抛错而不是改动正文;完全没有 frontmatter 时才新建一块。
 * 这个键重复、或它的值占几行拿不准(多行的 [ … ]、没闭合、底下有嵌套…)时抛 UnsafePropertyError,不猜(审计 r2 H1)。
 */
export function setFrontmatterKey(content: string, key: string, value: Value): string {
  const crlf = content.includes('\r\n');
  // 同一篇笔记里既有 CRLF 又有单独的 LF:统一换行再还原会把正文里原来的换行整篇改掉。宁可停下,也不改动正文。
  if (crlf && /(^|[^\r])\n/.test(content)) throw new Error('这篇笔记里混用了两种换行符(Windows 与 Unix),为避免改动正文,已停止。请先统一换行再试。');
  const text = crlf ? content.replace(/\r\n/g, '\n') : content;
  const line = fmtLine(key, value);
  const f = locate(text);
  let out: string;
  if (!f) {
    const body = text.startsWith(BOM) ? text.slice(BOM.length) : text;
    if (/^---[ \t]*(\n|$)/.test(body)) throw new Error('这篇笔记开头有 frontmatter 标记但没有闭合(缺少单独一行的 ---),为避免改动正文,已停止。请先修好它。');
    out = `${text.startsWith(BOM) ? BOM : ''}---\n${line}\n---\n${body}`;
  } else {
    const lines = f.block === '' ? [] : f.block.split('\n');
    const c = checkKey(lines, key);
    if (c.state === 'unsafe') throw new UnsafePropertyError(key, c.line, c.why);
    if (c.state === 'absent') lines.push(line);
    else lines.splice(c.idx, c.end - c.idx + 1, line);
    out = `${f.bom}${f.openLine}${lines.length ? lines.join('\n') + '\n' : ''}${f.closeLine}${f.rest}`;
  }
  return crlf ? out.replace(/\n/g, '\r\n') : out;
}

/**
 * 只替换正文:frontmatter(含 BOM、围栏、注释、用户加的属性)逐字节保留。原文用 CRLF 时新正文也写成 CRLF;混用两种换行时停下。
 * 没有 frontmatter 时整篇换成新正文(保留 BOM)。
 */
export function setNoteBody(content: string, rawBody: string): string {
  const body = rawBody.replace(/\r\n/g, '\n'); // 先统一成 LF,下面按原文的风格再转一次,不会出现 \r\r\n
  const crlf = content.includes('\r\n');
  if (crlf && /(^|[^\r])\n/.test(content)) throw new Error('这篇笔记里混用了两种换行符(Windows 与 Unix),为避免改动正文,已停止。请先统一换行再试。');
  const text = crlf ? content.replace(/\r\n/g, '\n') : content;
  const f = locate(text);
  let out: string;
  if (!f) {
    const rest = text.startsWith(BOM) ? text.slice(BOM.length) : text;
    if (/^---[ \t]*(\n|$)/.test(rest)) throw new Error('这篇笔记开头有 frontmatter 标记但没有闭合(缺少单独一行的 ---),为避免改动正文,已停止。请先修好它。');
    out = `${text.startsWith(BOM) ? BOM : ''}${body}`;
  } else {
    out = `${text.slice(0, text.length - f.rest.length)}\n${body}`;
  }
  return crlf ? out.replace(/\n/g, '\r\n') : out;
}

/**
 * 一个顶层属性在笔记里能不能被 setFrontmatterKey 安全地替换(与写入共用同一份判断,审计 r2 H1):
 * - 'absent':没有这个键(会追加在 frontmatter 末尾;没有 frontmatter 时新建一块);
 * - 'ok':恰有一处是这个键,且它的值占哪几行是确定的;
 * - 'unsafe':重复键、冒号前有空格、值写成多行的 [ … ] 或没闭合、底下有嵌套或续行、frontmatter 没闭合、混用两种换行——
 *   调用方必须拒绝写入并报告。
 */
export function frontmatterKeyState(content: string, key: string): 'absent' | 'ok' | 'unsafe' {
  if (content.includes('\r\n') && /(^|[^\r])\n/.test(content)) return 'unsafe';
  const text = content.replace(/\r\n/g, '\n');
  const f = locate(text);
  if (!f) {
    const body = text.startsWith(BOM) ? text.slice(BOM.length) : text;
    return /^---[ \t]*(\n|$)/.test(body) ? 'unsafe' : 'absent';
  }
  return checkKey(f.block === '' ? [] : f.block.split('\n'), key).state;
}

// ───── 属性区写坏时的定位(DATA-04) ─────

/** 属性区里的一处格式问题:line 是整篇笔记里的行号(从 1 起,与编辑器里看到的一致)。 */
export interface FormatProblem { line: number; message: string }

/** 这几行里是否有某个 keys 的顶层属性行(冒号后有没有空格都算;键名精确比较)——用来判断一块写坏的属性区是不是插件要读的。 */
function mentionsKey(lines: readonly string[], keys: readonly string[]): boolean {
  return lines.some(l => { const k = looseKey(l.trimStart()); return k !== null && keys.includes(k); });
}

/** 一行「像属性」的键名:真正的分隔冒号切出的键;没有的话取第一个冒号前的部分(用于发现冒号后缺空格)。 */
function looseKey(l: string): string | null {
  const sk = splitKey(l);
  if (sk) return sk.key;
  const m = /^("[^"]*"|'[^']*'|[^\s:#"'-][^:]*):\S/.exec(l);
  return m ? unquoteKey(m[1]!.trim()) : null;
}

/**
 * 开头的 --- 被删掉时,笔记开头那一块「像属性区」的行(审计 r2 M2):从第一行到第一处单独一行的 ---(或 ----)为止,
 * 其中每个非空行都得像 YAML(属性、缩进行、列表项、注释),且第一行就是一个属性(可以是用户自己的属性)。
 * 返回这一块的行(不含结尾的分隔线)与它在全文里的起始下标;不像就返回 null。
 */
export function unfencedBlock(text: string): { lines: string[]; start: number } | null {
  const norm = text.replace(/\r\n/g, '\n');
  const all = (norm.startsWith(BOM) ? norm.slice(BOM.length) : norm).split('\n');
  const first = all.findIndex(l => l.trim() !== '');
  if (first === -1 || /^\s*-{2,}\s*$/.test(all[first]!) || splitKey(all[first]!) === null) return null;
  const close = all.findIndex((l, i) => i > first && /^\s*-{2,}\s*$/.test(l));
  if (close === -1) return null;
  const block = all.slice(first, close);
  const yamlish = (l: string): boolean => l.trim() === '' || /^\s/.test(l) || /^-(\s|$)/.test(l) || l.startsWith('#') || splitKey(l) !== null;
  return block.every(yamlish) ? { lines: block, start: first } : null;
}

/**
 * 属性区读不出来时(开头的 --- 写坏、上面多了空行、缺了开头的 ---、没有闭合),那一块「本来是属性区」的行按属性读出来的样子;
 * 属性区正常或根本没有这样一块时返回 null。只用来判断一篇写坏的笔记**是不是**某类笔记(如项目笔记),不当作真正的属性值使用(审计 r2 M2)。
 */
export function brokenBlockData(text: string): Frontmatter | null {
  const norm = text.replace(/\r\n/g, '\n');
  if (locate(norm)) return null;
  const all = (norm.startsWith(BOM) ? norm.slice(BOM.length) : norm).split('\n');
  const fenceLike = /^\s*-{2,}\s*$/;
  const first = all.findIndex(l => l.trim() !== '');
  let block: string[] | null = null;
  if (first !== -1 && fenceLike.test(all[first]!)) {
    const close = all.findIndex((l, i) => i > first && fenceLike.test(l));
    block = all.slice(first + 1, close === -1 ? undefined : close);
  } else block = unfencedBlock(norm)?.lines ?? null;
  return block === null ? null : parseFrontmatter(`---\n${block.join('\n')}\n---\n`).data;
}

/** 单行值的引号是否配对(按词元扫描);不配对返回说明。 */
function quoteProblem(state: ScanState): string | null {
  if (state.quote === null) return null;
  return state.quote === '"' ? '引号没有配对(双引号要成对出现)' : '引号没有配对(单引号要成对出现)';
}

/**
 * 找出属性区(开头两行 --- 之间)里会让插件读错**它依赖的属性**的写法,逐行给出位置与说明;没有问题返回空数组。
 * keys:插件要从这篇笔记读的属性(周报的 week/author/type,事件的 event_id/day…)。
 *
 * 只报两类(审计 r1 H1):
 * - 属性区整块读不出来,且里面有 keys 里的属性:开头 --- 没有闭合;开头 --- 上面多了空行;缺了开头的 ---;
 * - keys 里的属性本身写坏了:冒号后缺空格、缺冒号、重复、顶格前多了缩进或用 Tab 缩进、列表/花括号/引号没闭合、底下跟着没有属性名的列表项。
 * 键名一律先按真正的分隔冒号切出完整的名字再精确比较(审计 r2 H3:`week notes:v2` 不是 week)。
 * 每个值占几行与解析、写入共用 valueSpan(审计 r2 总原则)。用户自己加的属性一律不管。没有属性区的笔记不算问题。
 */
export function frontmatterProblems(text: string, keys: readonly string[]): FormatProblem[] {
  const norm = text.replace(/\r\n/g, '\n');
  const bodyText = norm.startsWith(BOM) ? norm.slice(BOM.length) : norm;
  const all = bodyText.split('\n');
  if (!/^---[ \t]*$/.test(all[0] ?? '')) {
    // 开头写坏了:Obsidian 与插件都不认它是属性区,整块被当成正文(审计 r1 M2、G2)。只在这一块里有插件要读的属性时才报。
    const first = all.findIndex(l => l.trim() !== '');
    if (first === -1) return [];
    const fenceLike = /^\s*-{2,}\s*$/;
    if (fenceLike.test(all[first]!)) {
      const close = all.findIndex((l, i) => i > first && fenceLike.test(l));
      if (!mentionsKey(all.slice(first + 1, close === -1 ? undefined : close), keys)) return [];
      const shown = all[first]!;
      if (first > 0) {
        const also = /^---[ \t]*$/.test(shown) ? '' : `;而且这一行要正好是 ---(现在是「${shown}」)`;
        return [{ line: first + 1, message: `属性区上面多了 ${first} 个空行:开头的 --- 必须是笔记的第一行,否则 Obsidian 和插件都会把整块当成正文${also}` }];
      }
      return [{ line: 1, message: `属性区开头必须是单独一行、顶格的 ---(现在是「${shown}」),否则 Obsidian 和插件都会把整块当成正文` }];
    }
    // 缺了开头的 ---:笔记开头一块像属性区的行(第一行可以是用户自己的属性),里面有插件要读的属性,下面还有一行 ---(审计 r2 M2)
    const u = unfencedBlock(norm);
    if (u !== null && u.lines.some(l => { const sk = splitKey(l); return sk !== null && keys.includes(sk.key); })) {
      return [{ line: u.start + 1, message: '属性区缺少开头的 ---:笔记第一行必须是单独的 ---,否则 Obsidian 和插件都会把整块当成正文' }];
    }
    return [];
  }
  const f = locate(norm);
  if (!f) return mentionsKey(all.slice(1), keys) ? [{ line: 1, message: '属性区以 --- 开头,但后面没有单独一行的 --- 结束(Obsidian 会把整篇当成正文)' }] : [];
  const want = new Set(keys);
  const out: FormatProblem[] = [];
  const lines = f.block === '' ? [] : f.block.split('\n');
  const seen = new Map<string, number>();
  let sawKey = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const line = i + 2;
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    if (/^\s/.test(l)) {
      // 不属于任何属性值的缩进行:只在还没出现过属性时,检查是不是插件的属性多了缩进
      const sk = splitKey(l.trimStart());
      if (!sawKey && sk !== null && want.has(sk.key)) out.push({ line, message: `属性 ${sk.key} 前面多了缩进,属性名要顶格写` });
      continue;
    }
    if (/^-(\s|$)/.test(l)) continue; // 不属于任何属性的列表项(上一行读不懂):不算到别的属性头上
    const sk = splitKey(l);
    if (sk === null) {
      // 读不懂的一行:只在它的完整键名(第一个冒号前,或第一个空白前)恰好是插件的属性时才报
      const noSpace = /^("[^"]*"|'[^']*'|[^\s:#"'][^:]*):\S/.exec(l);
      if (noSpace && want.has(unquoteKey(noSpace[1]!.trim()))) { const k = unquoteKey(noSpace[1]!.trim()); out.push({ line, message: `属性 ${k} 的冒号后面要有一个空格(写成「${k}: 值」)` }); }
      else {
        const word = /^(\S+)\s+\S/.exec(l);
        if (word && !l.includes(':') && want.has(word[1]!)) out.push({ line, message: `属性 ${word[1]} 后面缺少冒号(写成「${word[1]}: 值」)` });
      }
      continue;
    }
    sawKey = true;
    const span = valueSpan(lines, i);
    const key = sk.key;
    if (want.has(key)) {
      // 先登记重复,再跳过续行(审计 r2 M1:多行的值是第二次出现时也要报)
      const prev = seen.get(key);
      if (prev !== undefined) out.push({ line, message: `属性 ${key} 重复了(第 ${prev} 行已经有),请只留一个` });
      else seen.set(key, line);
      const first = scanLine(sk.rest.trim());
      if (span.kind === 'flow' && span.open) {
        const why = { bracket: '列表少了结尾的 ](应写成 [甲, 乙])', brace: '少了结尾的 }', dq: '引号没有配对(双引号要成对出现)', sq: '引号没有配对(单引号要成对出现)' }[span.open];
        out.push({ line, message: `属性 ${key} 的${why}` });
      } else if ((span.kind === 'scalar' || span.kind === 'quoted') && span.end === i) {
        const q = quoteProblem(first.state);
        if (q !== null) out.push({ line, message: `属性 ${key} 的${q}` });
      } else if (span.kind === 'scalar' && span.end > i) {
        const orphan = lines.slice(i + 1, span.end + 1).findIndex(x => /^-(\s|$)/.test(x));
        if (orphan !== -1) out.push({ line: i + 1 + orphan + 2, message: `这个列表项前面缺少属性名:属性 ${key} 已经有值了,列表要写在「属性:」这一行的下面` });
      } else if (span.kind === 'empty') {
        for (let j = i + 1; j <= span.end; j++) if (/^ *\t/.test(lines[j]!)) out.push({ line: j + 2, message: `属性 ${key} 底下用了制表符(Tab)缩进,只能用空格缩进` });
      }
    }
    i = span.end;
  }
  return out;
}

/** 顶层属性 key 在整篇笔记里的行号(从 1 起);没有属性区或没有这个键返回 null。有重复时取第一处。 */
export function propertyLine(text: string, key: string): number | null {
  const f = locate(text.replace(/\r\n/g, '\n'));
  if (!f) return null;
  const hits = keyHits(f.block === '' ? [] : f.block.split('\n'), key);
  return hits.length === 0 ? null : hits[0]! + 2;
}
