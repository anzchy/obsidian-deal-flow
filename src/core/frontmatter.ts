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
  if (cur.trim() !== '' || out.length > 0) out.push(cur);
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

/** 去掉不在引号里的行尾 # 注释。 */
function stripComment(s: string): string {
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) { if (c === '\\' && q === '"') i++; else if (c === q) q = null; }
    else if ((c === '"' || c === "'") && (i === 0 || /[\s\[,:]/.test(s[i - 1]!))) q = c;
    else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]!))) return s.slice(0, i).trimEnd();
  }
  return s;
}

export function parseFrontmatter(text: string): { data: Frontmatter; body: string } {
  const norm = text.replace(/\r\n/g, '\n');
  const f = locate(norm);
  if (!f) return { data: {}, body: norm };
  const body = f.rest.startsWith('\n') ? f.rest.slice(1) : f.rest;
  const data: Frontmatter = {};
  const lines = f.block.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const m = /^("[^"]*"|'[^']*'|[^\s:#-][^:]*):(?:\s+(.*)|\s*)$/.exec(line);
    if (!m) continue;
    const key = unquoteKey((m[1] ?? '').trim());
    const rest = stripComment((m[2] ?? '').trim());
    if (rest.startsWith('[') && rest.endsWith(']')) {
      data[key] = splitInline(rest.slice(1, -1)).map(parseScalar);
    } else if (rest === '') {
      const items: Scalar[] = [];
      let j = i + 1;
      let last = i;
      while (j < lines.length) {
        const l = lines[j] ?? '';
        if (/^\s*-(\s|$)/.test(l)) { items.push(parseScalar(stripComment(l.replace(/^\s*-\s*/, '')))); last = j; j++; }
        else if (l.trim() === '' || /^\s*#/.test(l)) j++; // 块列表里允许空行和注释行
        else break;
      }
      if (items.length > 0) { data[key] = items; i = last; } else data[key] = null;
    } else {
      data[key] = parseScalar(rest);
    }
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

/**
 * 只替换(或追加)一个属性,frontmatter 里其余的字节原样保留(含注释、嵌套结构、BOM、围栏的写法)。
 * 用于修改用户可能手改过的笔记:绝不重新序列化整块 frontmatter。
 * 开头是 `---` 但没有闭合时抛错而不是改动正文;完全没有 frontmatter 时才新建一块。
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
    const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^(?:${esc}|"${esc}"|'${esc}'):(\\s|$)`);
    const idx = lines.findIndex(l => re.test(l));
    if (idx === -1) lines.push(line);
    else {
      // 续行:缩进行、列表项,以及夹在它们之间的空行(块列表/块标量里允许空行)。
      // 块列表里的注释行(`# …`,顶格或缩进)不算值:夹在列表项之间时跟着被替换,但**列表末尾之后**的注释要留下,
      // 且绝不能因为遇到顶格注释就停下(那会把后面的列表项残留成非法 YAML)。块标量(`|`、`>`)里的 `#` 是正文,不当注释。
      const afterKey = (lines[idx] ?? '').replace(re, '').trim(); // 只看 key 冒号之后的部分,行尾注释里的 `: |` 不算
      const blockScalar = /^[|>][-+0-9]*(?:\s+#.*)?$/.test(afterKey);
      let j = idx + 1;
      let last = idx;
      while (j < lines.length) {
        const l = lines[j] ?? '';
        if (!blockScalar && /^\s*#/.test(l)) j++;
        else if (/^(\s+\S|-(\s|$))/.test(l)) { last = j; j++; }
        else if (l.trim() === '') j++;
        else break;
      }
      lines.splice(idx, last - idx + 1, line);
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
 * 一个顶层属性在笔记里能不能被 setFrontmatterKey 安全地替换:
 * - 'absent':没有这个键(会追加在 frontmatter 末尾;没有 frontmatter 时新建一块);
 * - 'ok':恰有一行是这个键,且替换器能定位到它;
 * - 'unsafe':出现多次(重复键)、写法替换器定位不到(如 `key : 值`,冒号前有空格)、frontmatter 没闭合、混用两种换行——
 *   这时替换会追加出重复键或改坏正文,调用方必须拒绝写入并报告。
 */
export function frontmatterKeyState(content: string, key: string): 'absent' | 'ok' | 'unsafe' {
  if (content.includes('\r\n') && /(^|[^\r])\n/.test(content)) return 'unsafe';
  const text = content.replace(/\r\n/g, '\n');
  const f = locate(text);
  if (!f) {
    const body = text.startsWith(BOM) ? text.slice(BOM.length) : text;
    return /^---[ \t]*(\n|$)/.test(body) ? 'unsafe' : 'absent';
  }
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const setterRe = new RegExp(`^(?:${esc}|"${esc}"|'${esc}'):(\\s|$)`);
  const lines = f.block === '' ? [] : f.block.split('\n');
  const hits: number[] = [];
  lines.forEach((line, i) => {
    const m = /^("[^"]*"|'[^']*'|[^\s:#-][^:]*):(?:\s+(.*)|\s*)$/.exec(line);
    if (m !== null && unquoteKey((m[1] ?? '').trim()) === key) hits.push(i);
  });
  if (hits.length === 0) return 'absent';
  if (hits.length > 1) return 'unsafe';
  const at = hits[0]!;
  if (!setterRe.test(lines[at]!)) return 'unsafe';
  // 往后看到下一个顶格的键为止(审计 r2 H2):值底下有缩进的子行(嵌套映射)、缩进的续行(多行标量)——
  // 只要不是块列表项、空行或注释,就说明这个键的值不止这一行,替换会把这些子行吞掉,不安全。
  const value = lines[at]!.replace(setterRe, '').trim();
  for (let j = at + 1; j < lines.length; j++) {
    const l = lines[j]!;
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    if (/^-(\s|$)/.test(l)) { if (value === '') continue; return 'unsafe'; } // 顶格的块列表项只能接在空值后面
    if (!/^\s/.test(l)) break; // 下一个顶格的键
    if (value === '' && /^\s+-(\s|$)/.test(l)) continue; // 缩进的块列表项
    return 'unsafe';
  }
  return 'ok';
}

/** 顶层键 `key` 出现在笔记的哪几行(从 1 起算的文件行号,含 `key : 值` 这种冒号前带空格的写法);没有闭合的 frontmatter 时为空。 */
export function frontmatterKeyLines(content: string, key: string): number[] {
  const f = locate(content.replace(/\r\n/g, '\n'));
  if (!f) return [];
  const out: number[] = [];
  (f.block === '' ? [] : f.block.split('\n')).forEach((line, i) => {
    const m = /^("[^"]*"|'[^']*'|[^\s:#-][^:]*):(?:\s+(.*)|\s*)$/.exec(line);
    if (m !== null && unquoteKey((m[1] ?? '').trim()) === key) out.push(i + 2); // 第 1 行是开头的 ---
  });
  return out;
}

/**
 * 只换掉 `key : 值`(冒号前带空格,合法 YAML)这一行。frontmatterKeyState 对这种写法判 'unsafe'(setFrontmatterKey 定位不到它),
 * 这里在**恰有一行**、值不为空且只占这一行(其后到下一个顶格键之间只有空行或注释)时安全替换;其余情况返回 null,由调用方拒绝。
 */
export function replaceSpacedKeyLine(content: string, key: string, value: Value): string | null {
  const crlf = content.includes('\r\n');
  if (crlf && /(^|[^\r])\n/.test(content)) return null;
  const text = crlf ? content.replace(/\r\n/g, '\n') : content;
  const f = locate(text);
  if (!f) return null;
  const hits = frontmatterKeyLines(text, key);
  if (hits.length !== 1) return null;
  const lines = f.block.split('\n');
  const at = hits[0]! - 2;
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`^(?:${esc}|"${esc}"|'${esc}')[ \\t]+:(?:\\s+(.*)|\\s*)$`).exec(lines[at]!);
  if (!m) return null;
  const val = stripComment((m[1] ?? '').trim());
  if (val === '' || /^[|>]/.test(val)) return null;
  for (let j = at + 1; j < lines.length; j++) {
    const l = lines[j]!;
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    if (/^\s/.test(l) || /^-(\s|$)/.test(l)) return null;
    break;
  }
  lines[at] = fmtLine(key, value);
  const out = `${f.bom}${f.openLine}${lines.join('\n')}\n${f.closeLine}${f.rest}`;
  return crlf ? out.replace(/\n/g, '\r\n') : out;
}
