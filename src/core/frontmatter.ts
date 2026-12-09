// 扁平 frontmatter 的解析与序列化(只覆盖本插件用到的 YAML 子集:标量、空值、列表)。
// 核心不依赖 Obsidian,所以不用它的 YAML 解析器。

export type Scalar = string | boolean | null;
export type Value = Scalar | Scalar[];
export type Frontmatter = Record<string, Value>;

const RESERVED = new Set(['true', 'false', 'null', '~', '']);
const YAML_NUMBER = /^[+-]?(?:0b[01_]+|0x[0-9a-f_]+|0o[0-7_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:e[+-]?\d[\d_]*)?|\.inf|\.nan)$/i;
const YAML_DATE = /^(?:\d{4}-\d{2}-\d{2}|\d{4}-\d{1,2}-\d{1,2}(?:[Tt]| +)\d{1,2}:\d{2}:\d{2}(?:\.\d*)?(?: *(?:Z|[+-]\d{1,2}(?::\d{2})?))?)$/;
const resolvesAsNonText = (s: string): boolean => RESERVED.has(s.toLowerCase()) || YAML_NUMBER.test(s) || YAML_DATE.test(s);

function decodeQuotedText(t: string): string | undefined {
  if (/^"(?:[^"\\]|\\.)*"$/.test(t)) {
    try { return JSON.parse(t) as string; } catch { return undefined; }
  }
  if (/^'(?:[^']|'')*'$/.test(t)) return t.slice(1, -1).replace(/''/g, "'");
  return undefined;
}

function parseScalar(raw: string): Scalar {
  const t = raw.trim();
  if (t === '' || t === 'null' || t === '~') return null;
  if (t === 'true') return true;
  if (t === 'false') return false;
  const quoted = decodeQuotedText(t);
  if (quoted !== undefined) return quoted;
  // 旧笔记仍尽力显示；写入前会拒绝无法无损解码的别名。
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) return t.slice(1, -1);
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
  if (/[^ \t]/.test(cur)) out.push(cur); // 只丢掉末尾逗号后面的空项;显式的 null、"" 原样保留(单行与多行一致,审计 r2 H2)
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
interface ScanState { depth: number; quote: string | null; /** 正处在一个标量的起点(值的开头,或流式里 `[ { ,` 与 `: ` 之后,中间只隔空白) */ start?: boolean }

/**
 * 扫描一行的值部分(可接着上一行的状态,用于多行流式写法):
 * - 引号只在 **YAML 标量的起点**才算开始(值的开头,或流式里 `[`、`{`、`,`、`: ` 之后,中间只隔空白);
 *   普通标量中间的 `'` 不是引号(`示例 '甲`、`[曾用 '甲]`、`O'Reilly`,审计 r2 M1、r3 M1);
 * - 双引号里的 `\` 转义、单引号里的 `''` 转义;
 * - 引号之外、空白之后的 `#` 开始注释,本行到此为止。
 * 返回去掉注释后的文字与扫描后的状态。
 */
function scanLine(s: string, st: ScanState = { depth: 0, quote: null }): { text: string; state: ScanState } {
  let { depth, quote } = st;
  let start = st.start ?? true;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === "'" && quote === "'" && s[i + 1] === "'") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (/\s/.test(c)) continue; // 空白不改变「是否在起点」
    if (c === '#' && (i === 0 || /\s/.test(s[i - 1]!))) return { text: s.slice(0, i).trimEnd(), state: { depth, quote, start } };
    if ((c === '"' || c === "'") && start) { quote = c; start = false; }
    else if (c === '[' || c === '{') { depth++; start = true; }
    else if (c === ']' || c === '}') { depth--; start = false; }
    else if (c === ',' && depth > 0) start = true;
    else if (c === ':' && depth > 0 && (i + 1 === s.length || /\s/.test(s[i + 1]!))) start = true;
    else start = false;
  }
  return { text: s, state: { depth, quote, start } };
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
 * 读取用:一个顶层属性的值占哪几行(解析、格式检查、行号查找共用)。能不能写由 isSimplePropertyArea 决定,这里不判断(审计 r3)。
 * end:值的最后一行(含);open:流式写法没闭合(缺 ]、缺 }、双引号或单引号没配对)。
 */
interface Span { kind: SpanKind; end: number; /** 值部分去掉注释后的文字(首行) */ value: string; open?: 'bracket' | 'brace' | 'dq' | 'sq' }
function valueSpan(lines: readonly string[], idx: number): Span {
  const sk = splitKey(lines[idx] ?? '')!;
  const first = scanLine(sk.rest.trim());
  const value = first.text.trim();
  // 块文字(| 或 >):缩进行与空行都属于它,到下一个顶格的非空行为止;末尾的空行不算
  if (/^[|>][-+0-9]*$/.test(value)) {
    let end = idx;
    for (let j = idx + 1; j < lines.length; j++) { const l = lines[j]!; if (l.trim() === '') continue; if (!/^\s/.test(l)) break; end = j; }
    return { kind: 'block', end, value };
  }
  // 流式写法:按词元扫描到闭合为止(可跨行,中间可以有空行与注释,闭合符可以顶格)。
  // 读不准就当没闭合:行尾还在引号里、或还没闭合就遇到下一个顶格的属性。
  if (value.startsWith('[') || value.startsWith('{')) {
    const closer = value.startsWith('[') ? 'bracket' : 'brace';
    const openAs = (st: ScanState): Span => ({ kind: 'flow', end: idx, value, open: st.quote === '"' ? 'dq' : st.quote === "'" ? 'sq' : closer });
    let st = first.state;
    if (st.quote !== null) return openAs(st);
    if (st.depth <= 0) return { kind: 'flow', end: idx, value };
    for (let j = idx + 1; j < lines.length; j++) {
      const l = lines[j]!;
      if (/^\S/.test(l) && splitKey(l) !== null) break;
      st = scanLine(l, st).state;
      if (st.quote !== null) return openAs(st);
      if (st.depth <= 0) return { kind: 'flow', end: j, value };
    }
    return openAs(st);
  }
  // 空值(含键后注释):底下的块列表、嵌套内容、夹在中间的空行与注释
  if (value === '') {
    let end = idx;
    for (let j = idx + 1; j < lines.length; j++) {
      const l = lines[j]!;
      if (l.trim() === '' || /^\s*#/.test(l)) continue;
      if (/^\s/.test(l) || /^-(\s|$)/.test(l)) { end = j; continue; }
      break;
    }
    return { kind: 'empty', end, value };
  }
  // 标量:后面跟着的缩进续行(多行文字)或顶格列表项都算这个值的一部分
  let end = idx;
  for (let j = idx + 1; j < lines.length; j++) {
    const l = lines[j]!;
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    if (/^\s/.test(l) || /^-(\s|$)/.test(l)) { end = j; continue; }
    break;
  }
  const quotedOpen = (value.startsWith('"') || value.startsWith("'")) && first.state.quote !== null;
  return { kind: quotedOpen ? 'quoted' : 'scalar', end, value };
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
      data[sk.key] = joined.endsWith(']') ? splitInline(joined.slice(1, -1).trimEnd()).map(parseScalar) : parseScalar(joined);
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

function needsQuote(s: string, textProperty: boolean): boolean {
  if (RESERVED.has(s.toLowerCase()) || (textProperty && resolvesAsNonText(s))) return true;
  if (s !== s.trim()) return true;
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(s)) return true;
  if (/: |:$|\s#|[\n\r\t\u0085\u2028\u2029]/.test(s)) return true; // 空白后跟 # 会被当成注释
  if (textProperty && /:\s|[\x00-\x1f\x7f-\x9f\ufffe\uffff]/.test(s)) return true;
  if (s.includes(',') || s.includes('[') || s.includes(']') || s.includes('{') || s.includes('}')) return true;
  return false;
}

function fmtScalar(v: Scalar, key: string): string {
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  // JSON 不转义 U+0085/U+2028/U+2029:手动转成 \uXXXX,插件写出的笔记永远是简单属性区(审计 r3 M1)
  const textProperty = key === 'aliases' || key === 'name';
  if (key !== 'aliases' && !needsQuote(v, textProperty)) return v;
  const escape = textProperty ? /[\x7f-\x9f\u2028\u2029\ufffe\uffff]/g : /[\u0085\u2028\u2029]/g;
  return JSON.stringify(v).replace(escape, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function fmtLine(k: string, v: Value): string {
  if (Array.isArray(v)) return `${k}: [${v.map(item => fmtScalar(item, k)).join(', ')}]`;
  return v === null ? `${k}:` : `${k}: ${fmtScalar(v, k)}`;
}

export function serializeFrontmatter(data: Frontmatter): string {
  return ['---', ...Object.entries(data).map(([k, v]) => fmtLine(k, v)), '---', ''].join('\n');
}

// ───── 简单属性区(白名单,审计 r3):写入与删除保护只认这一种写法,拿不准就失败即安全 ─────

/** 属性区是否「简单」:是,或不是的原因与整篇笔记里的行号(从 1 起)。 */
export type Simplicity = { ok: true } | { ok: false; line: number; why: string };

const lineAt = (text: string, index: number): number => text.slice(0, index).split('\n').length;
/** 值或列表项开头不允许的字符:锚点、别名、标签、块文字、保留字符(审计 r3 H2、H3、H4)。 */
const INDICATOR = /^[&*!|>%@`]/;

/** 单行的值(或块列表项)是不是白名单里的写法;是返回 null,不是返回原因。空串算简单(空值)。 */
function simpleValueProblem(v: string): string | null {
  if (v === '') return null;
  if (v.startsWith('#')) return '属性名(或列表项)后面带了注释';
  if (INDICATOR.test(v)) return '值以锚点、别名、标签或块文字符号(& * ! | > 等)开头';
  if (/^[-?:](\s|$)/.test(v)) return '值以「- 」「? 」「: 」开头';
  if (v.startsWith('"')) return /^"(?:[^"\\]|\\.)*"$/.test(v) ? null : '双引号没有配对,或引号后面还有内容';
  if (v.startsWith("'")) return /^'(?:[^']|'')*'$/.test(v) ? null : '单引号没有配对,或引号后面还有内容';
  if (v.startsWith('[') || v.startsWith('{')) {
    // 单行流式:引号只在标量起点算,括号配对且恰好在行尾闭合;里面没有注释、锚点、别名、标签
    let depth = 0, quote: string | null = null, start = true;
    for (let i = 0; i < v.length; i++) {
      const c = v[i]!;
      if (quote) {
        if (c === '\\' && quote === '"') i++;
        else if (c === "'" && quote === "'" && v[i + 1] === "'") i++;
        else if (c === quote) quote = null;
        continue;
      }
      if (/\s/.test(c)) continue;
      if (c === '#' && /\s/.test(v[i - 1] ?? '')) return '值后面带了注释';
      if (start && INDICATOR.test(c)) return '列表里有锚点、别名或标签';
      if ((c === '"' || c === "'") && start) { quote = c; start = false; }
      else if (c === '[' || c === '{') { depth++; start = true; }
      else if (c === ']' || c === '}') { depth--; start = false; if (depth === 0 && v.slice(i + 1).trim() !== '') return '列表闭合之后还有内容'; if (depth < 0) return '括号不配对'; }
      else if (c === ',') start = true;
      else if (c === ':' && /\s|$/.test(v[i + 1] ?? '')) start = true;
      else start = false;
    }
    if (quote) return '列表里的引号没有配对';
    return depth === 0 ? null : '列表或花括号没有在这一行闭合';
  }
  if (/\s#/.test(v)) return '值后面带了注释';
  if (/:(\s|$)/.test(v)) return '值里有「: 」';
  return null;
}

/**
 * 「简单属性区」判定(审计 r3):所有要写属性、或要依赖解析结果做删除保护的入口都先问它,不各自再实现。
 * 简单 = 整篇没有单独的回车符(CR)、没有混用两种换行、没有 U+0085/U+2028/U+2029,不含 Tab;属性区(两行 --- 之间)每一行只能是:
 *   ① 空行;② 独立的注释行(`#` 开头,可缩进;但不能夹在属性与它的列表项之间或列表项之间);
 *   ③ 顶格的 `键: 值`——键是普通的词(不以 `- ` `?` `:` `,` `[` `]` `{` `}` `#` `&` `*` `!` `|` `>` `%` `@` 反引号开头,不含引号、反斜杠、Tab,不是 `<<`,冒号前没有空格,不重复),
 *      值为空,或单行的普通文字、成对的引号文字、在这一行闭合的 `[…]`/`{…}`;值后面不带注释,不以锚点 `&`、别名 `*`、标签 `!`、块文字 `|`/`>` 开头;
 *   ④ 块列表项 `- 项`(顶格或缩进),只能紧跟在一个空值的 `键:` 或上一个列表项之后,同一列表缩进一致,项的值同 ③。
 * 没有属性区的笔记算简单,除非开头的 --- 写坏了或没有闭合(这时追加一块属性区会和那块写坏的重复)。
 * 不简单时:写入拒绝、笔记逐字节不变;事件按受保护处理、不可删除;读取仍尽力读。
 */
export function isSimplePropertyArea(content: string): Simplicity {
  const bad = (index: number, why: string): Simplicity => ({ ok: false, line: lineAt(content, index), why });
  if (content.includes('\r\n')) { const lf = /(^|[^\r])\n/.exec(content); if (lf) return bad(lf.index + lf[1]!.length, '混用了两种换行符(Windows 与 Unix)'); }
  // 单独的回车符与特殊换行字符只看属性区(含两行 ---);定位不到属性区时(如整篇只用 CR)看整篇
  const located = locate(content.replace(/\r\n/g, '\n'));
  const headLen = located ? content.length - located.rest.replace(/\n/g, content.includes('\r\n') ? '\r\n' : '\n').length : content.length;
  const head = content.slice(0, headLen);
  const cr = /\r(?!\n)/.exec(head);
  if (cr) return bad(cr.index, '有单独的回车符(CR)换行');
  const odd = /[\u0085\u2028\u2029]/.exec(head);
  if (odd) return bad(odd.index, '有特殊的换行字符(U+0085、U+2028 或 U+2029)');
  const text = content.replace(/\r\n/g, '\n');
  const f = locate(text);
  if (!f) {
    const body = text.startsWith(BOM) ? text.slice(BOM.length) : text;
    if (/^---[ \t]*(\n|$)/.test(body)) return { ok: false, line: 1, why: '属性区以 --- 开头但没有闭合' };
    if (brokenBlockData(text) !== null) return { ok: false, line: body.split('\n').findIndex(l => l.trim() !== '') + 1, why: '开头的属性区写坏了(--- 不在第一行、写法不对或缺少开头的 ---)' };
    return { ok: true };
  }
  const lines = f.block === '' ? [] : f.block.split('\n');
  const seen = new Set<string>();
  let prev: 'none' | 'emptyKey' | 'item' | 'gap' = 'none';
  let gapLine = 0; // 空值的键或列表项之后第一处空行/注释的行号:下面再出现列表项就是「夹着」
  let itemIndent = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const no = i + 2;
    const no_ = (why: string): Simplicity => ({ ok: false, line: no, why });
    if (l.includes('\t')) return no_('有 Tab');
    if (l.trim() === '' || /^ *#/.test(l)) {
      if (prev === 'emptyKey' || prev === 'item') { prev = 'gap'; gapLine = no; }
      continue;
    }
    const item = /^( *)-( +(.*)|)$/.exec(l);
    if (item) {
      // 夹在 `键:` 与列表项之间、或列表项之间的空行与注释:替换列表时会被吞掉,不简单(审计 r3 H4)
      if (prev === 'gap') return { ok: false, line: gapLine, why: '列表项之间(或属性与它的列表项之间)夹着空行或注释' };
      if (prev === 'none') return no_('列表项前面没有属性名');
      if (prev === 'item' && item[1]!.length !== itemIndent) return no_('同一个列表的缩进不一致');
      itemIndent = item[1]!.length;
      const why = simpleValueProblem((item[3] ?? '').trim());
      if (why !== null) return no_(why);
      prev = 'item';
      continue;
    }
    if (/^\s/.test(l)) return no_('有缩进的内容(嵌套的属性或多行文字)');
    const sk = splitKey(l);
    if (sk === null) return no_('这一行读不懂(不是「属性: 值」)');
    const k = sk.rawKey;
    if (k !== k.trim()) return no_('冒号前有空格');
    if (k === '<<') return no_('合并键 <<');
    if (/^[-?:,[\]{}#&*!|>%@`]/.test(k) && !/^-[^\s]/.test(k)) return no_('属性名以特殊符号开头');
    if (/["'\\]/.test(k)) return no_('属性名带引号或反斜杠');
    if (seen.has(sk.key)) return no_(`属性 ${sk.key} 重复了`);
    seen.add(sk.key);
    const v = sk.rest.trim();
    if (sk.rest !== '' && !/^ /.test(sk.rest)) return no_('冒号后面不是空格');
    const why = simpleValueProblem(v);
    if (why !== null) return no_(why);
    prev = v === '' ? 'emptyKey' : 'none';
    itemIndent = -1;
  }
  return { ok: true };
}

/** 一个属性不能被安全改写:写入方在写之前抛出它,笔记不动(审计 r2 H1、r3)。line 是整篇笔记里的行号。 */
export class UnsafePropertyError extends Error {
  constructor(readonly key: string, readonly line: number, readonly why: string) {
    super(`这篇笔记的属性区写法插件不能安全修改(第 ${line} 行:${why}),为避免改坏笔记,这次没有写入。请在 Obsidian 里直接改 ${key}。`);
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

/**
 * 只替换(或追加)一个属性,frontmatter 里其余的字节原样保留(含注释、嵌套结构、BOM、围栏的写法)。
 * 用于修改用户可能手改过的笔记:绝不重新序列化整块 frontmatter。
 * 开头是 `---` 但没有闭合时抛错而不是改动正文;完全没有 frontmatter 时才新建一块。
 * 属性区不是「简单属性区」(isSimplePropertyArea)时抛 UnsafePropertyError,笔记不动,不猜(审计 r3)。
 */
export function setFrontmatterKey(content: string, key: string, value: Value): string {
  const simple = key === 'aliases' ? aliasWriteSafety(content) : isSimplePropertyArea(content);
  if (!simple.ok) throw new UnsafePropertyError(key, simple.line, simple.why);
  const crlf = content.includes('\r\n');
  const text = crlf ? content.replace(/\r\n/g, '\n') : content;
  const line = fmtLine(key, value);
  const f = locate(text);
  let out: string;
  if (!f) {
    const body = text.startsWith(BOM) ? text.slice(BOM.length) : text;
    out = `${text.startsWith(BOM) ? BOM : ''}---\n${line}\n---\n${body}`;
  } else {
    // 简单属性区:键唯一,值只占这一行,空值时再加紧跟着的列表项
    const lines = f.block === '' ? [] : f.block.split('\n');
    const idx = lines.findIndex(l => splitKey(l)?.key === key);
    if (idx === -1) lines.push(line);
    else {
      let end = idx;
      if (splitKey(lines[idx]!)!.rest.trim() === '') while (end + 1 < lines.length && /^ *-( |$)/.test(lines[end + 1]!)) end++;
      lines.splice(idx, end - idx + 1, line);
    }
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
  // 单独的回车符、特殊换行字符:属性区可能定位不到,整篇会被当成正文换掉(审计 r3 H1)
  const lb = isSimplePropertyArea(content);
  if (!lb.ok && /回车符|特殊的换行/.test(lb.why)) throw new Error(`这篇笔记第 ${lb.line} 行${lb.why},为避免改动属性区,已停止。请先在编辑器里统一换行再试。`);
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
 * 一个顶层属性在笔记里能不能被 setFrontmatterKey 安全地替换(只看 isSimplePropertyArea,审计 r3):
 * - 'unsafe':属性区不是简单属性区,任何键都不写,调用方必须拒绝并报告;
 * - 'absent':没有这个键(会追加在 frontmatter 末尾;没有 frontmatter 时新建一块);
 * - 'ok':有这个键(简单属性区里键不会重复)。
 */
export function frontmatterKeyState(content: string, key: string): 'absent' | 'ok' | 'unsafe' {
  const safety = key === 'aliases' ? aliasWriteSafety(content) : isSimplePropertyArea(content);
  if (!safety.ok) return 'unsafe';
  const f = locate(content.replace(/\r\n/g, '\n'));
  if (!f) return 'absent';
  return (f.block === '' ? [] : f.block.split('\n')).some(l => splitKey(l)?.key === key) ? 'ok' : 'absent';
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

/**
 * 顶层属性的值按**词法**看是什么形状(审计 r3 M2):引号里的 `"{原称}"` 是文字,不加引号的 `{old: eng-1}` 是映射。
 * 解析结果里映射会被读成一段文字,所以插件依赖的字段要用它区分「文字」与「映射」。
 */
export function propertyValueKind(text: string, key: string): 'absent' | 'empty' | 'text' | 'list' | 'map' | 'block' {
  const f = locate(text.replace(/\r\n/g, '\n'));
  if (!f) return 'absent';
  const lines = f.block === '' ? [] : f.block.split('\n');
  const hits = keyHits(lines, key);
  if (hits.length === 0) return 'absent';
  const span = valueSpan(lines, hits[0]!);
  if (span.kind === 'block') return 'block';
  if (span.kind === 'flow') return span.value.startsWith('{') ? 'map' : 'list';
  if (span.kind === 'empty') return span.end > hits[0]! && lines.slice(hits[0]! + 1, span.end + 1).some(l => /^\s*-(\s|$)/.test(l)) ? 'list' : span.end > hits[0]! ? 'map' : 'empty';
  return 'text';
}

/** 顶层属性 key 在整篇笔记里的行号(从 1 起);没有属性区或没有这个键返回 null。有重复时取第一处。 */
export function propertyLine(text: string, key: string): number | null {
  const f = locate(text.replace(/\r\n/g, '\n'));
  if (!f) return null;
  const hits = keyHits(f.block === '' ? [] : f.block.split('\n'), key);
  return hits.length === 0 ? null : hits[0]! + 2;
}

/** 已通过简单属性区检查后，只迁移能与读取共用同一词法、无损还原的文字。 */
function textValueProblem(content: string, key: 'name' | 'aliases'): FormatProblem | null {
  const f = locate(content.replace(/\r\n/g, '\n'));
  if (!f) return null;
  const lines = f.block.split('\n');
  const idx = keyHits(lines, key)[0];
  if (idx === undefined) return null;
  const span = valueSpan(lines, idx);
  const problem = (i: number): FormatProblem => ({ line: i + 2, message: key + ' 只能用可无损读取的单行文字或扁平文字列表' });
  const isText = (raw: string, inFlow = false): boolean => {
    const value = raw.replace(/^ *| *$/g, '');
    if (value === '' || value.trim() !== value || /[\x00-\x1f\x7f-\x9f\ufffe\uffff]/.test(value)) return false;
    if (value.startsWith('"') || value.startsWith("'")) return decodeQuotedText(value) !== undefined;
    if (resolvesAsNonText(value) || INDICATOR.test(value) || /^[-?:](\s|$)/.test(value) || /:(\s|$)|(^|\s)#/.test(value)) return false;
    return !inFlow || !/[[\]{}]/.test(value);
  };
  const raw = splitKey(lines[idx]!)!.rest.replace(/^ *| *$/g, '');
  if (span.kind === 'empty' && raw === '') {
    for (let i = idx + 1; i <= span.end; i++) {
      const item = lines[i]!.replace(/^ *- */, '');
      if (!isText(item) || /^[,\[\]{}]/.test(item)) return problem(i);
    }
    return null;
  }
  if (span.kind === 'flow' && raw.startsWith('[') && raw.endsWith(']')) {
    return splitInline(raw.slice(1, -1)).every(item => isText(item, true)) ? null : problem(idx);
  }
  return span.kind === 'scalar' && !/^[,\]}]/.test(raw) && isText(raw) ? null : problem(idx);
}

/** 显示时可以尽力读，修改别名时必须无损读回旧值。 */
export function aliasWriteSafety(content: string, moveName = false): Simplicity {
  const simple = isSimplePropertyArea(content);
  if (!simple.ok) return simple;
  const problem = (moveName ? textValueProblem(content, 'name') : null) ?? textValueProblem(content, 'aliases');
  return problem ? { ok: false, line: problem.line, why: problem.message } : simple;
}
