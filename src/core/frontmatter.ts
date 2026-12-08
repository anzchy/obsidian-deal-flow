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

/** 流式写法([…]、{…})在引号之外还差几个闭合符;负数表示闭合符多了。 */
function flowDepth(s: string): number {
  let d = 0;
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) {
      if (c === '\\' && q === '"') i++;
      else if (c === "'" && q === "'" && s[i + 1] === "'") i++;
      else if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === '[' || c === '{') d++;
    else if (c === ']' || c === '}') d--;
  }
  return d;
}

/**
 * 从第 i 行起的多行流式写法(如 `tags: [` 换行 `  deal` 换行 `]`)到哪一行闭合:返回闭合所在行;到属性区末尾都没闭合返回 -1。
 * 中间可以有空行,闭合符可以顶格独占一行(YAML 允许,审计 r1 G3)。
 */
function flowEnd(lines: readonly string[], i: number, first: string): number {
  let d = flowDepth(first);
  for (let j = i + 1; j < lines.length; j++) {
    d += flowDepth(stripComment(lines[j] ?? ''));
    if (d <= 0) return j;
  }
  return -1;
}

/** 去掉不在引号里的行尾 # 注释。 */
function stripComment(s: string): string {
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) {
      if (c === '\\' && q === '"') i++;
      else if (c === "'" && q === "'" && s[i + 1] === "'") i++; // 单引号里的 '' 是转义,不是结束(审计 r1 G3)
      else if (c === q) q = null;
    }
    else if ((c === '"' || c === "'") && (i === 0 || /[\s\[{,:]/.test(s[i - 1]!))) q = c; // 行内映射 {"a #b": 1} 里的引号也算(G3)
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
    } else if (rest.startsWith('[') && flowDepth(rest) > 0 && flowEnd(lines, i, rest) !== -1) {
      // 多行的流式列表:拼成一行再解析(审计 r1 G3)
      const end = flowEnd(lines, i, rest);
      const joined = [rest, ...lines.slice(i + 1, end + 1).map(l => stripComment(l.trim()))].join(' ').trim();
      data[key] = joined.endsWith(']') ? splitInline(joined.slice(1, -1)).map(parseScalar).filter(x => x !== null) : parseScalar(joined);
      i = end;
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

// ───── 属性区写坏时的定位(DATA-04) ─────

/** 属性区里的一处格式问题:line 是整篇笔记里的行号(从 1 起,与编辑器里看到的一致)。 */
export interface FormatProblem { line: number; message: string }

const KEY_LINE = /^("[^"]*"|'[^']*'|[^\s:#-][^:]*):(?:\s+(.*)|\s*)$/;
const escRe = (k: string): string => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 一个值的引号与括号是否配对(只看单行写法;多行的流式写法由调用方跳过)。不配对返回说明,配对返回 null。 */
function unclosed(v: string): string | null {
  if (v.startsWith('[') && !v.endsWith(']')) return '列表少了结尾的 ](应写成 [甲, 乙])';
  if (v.startsWith('{') && !v.endsWith('}')) return '少了结尾的 }';
  if (v.startsWith('"') && !/^"(?:[^"\\]|\\.)*"$/.test(v)) return '引号没有配对(双引号要成对出现)';
  if (v.startsWith("'") && !/^'(?:[^']|'')*'$/.test(v)) return '引号没有配对(单引号要成对出现)';
  return null;
}

/** 这几行里是否有某个 keys 的属性行(顶格或缩进,冒号后有没有空格都算)——用来判断一块写坏的属性区是不是插件要读的。 */
function mentionsKey(lines: readonly string[], keys: readonly string[]): boolean {
  return lines.some(l => keys.some(k => new RegExp(`^\\s*["']?${escRe(k)}["']?\\s*:`).test(l)));
}

/**
 * 找出属性区(开头两行 --- 之间)里会让插件读错**它依赖的属性**的写法,逐行给出位置与说明;没有问题返回空数组。
 * keys:插件要从这篇笔记读的属性(周报的 week/author/type,事件的 event_id/day…)。
 *
 * 只报两类(审计 r1 H1):
 * - 属性区整块读不出来,且里面有 keys 里的属性:开头 --- 没有闭合;开头 --- 上面多了空行(Obsidian 与插件都会把整块当成正文);
 * - keys 里的属性本身写坏了:冒号后缺空格、缺冒号、重复、顶格前多了缩进或用 Tab 缩进、列表/花括号/引号没闭合、底下跟着没有属性名的列表项。
 * 用户自己加的属性一律不管——YAML 允许的写法远比这里的规则宽(以 `-` 开头的名字、名字里带冒号、多行文字里的 Tab…),
 * 宁可漏报,也不能让一份好好的笔记载入不了。没有属性区的笔记不算问题。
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
    // 缺了开头的 ---:第一行就是插件要读的属性,下面还有一行 ---
    const keyFirst = keys.some(k => new RegExp(`^["']?${escRe(k)}["']?\\s*:`).test(all[first]!));
    if (keyFirst && all.some((l, i) => i > first && fenceLike.test(l))) {
      return [{ line: first + 1, message: '属性区缺少开头的 ---:笔记第一行必须是单独的 ---,否则 Obsidian 和插件都会把整块当成正文' }];
    }
    return [];
  }
  const f = locate(norm);
  if (!f) return mentionsKey(all.slice(1), keys) ? [{ line: 1, message: '属性区以 --- 开头,但后面没有单独一行的 --- 结束(Obsidian 会把整篇当成正文)' }] : [];
  const want = new Set(keys);
  const out: FormatProblem[] = [];
  const lines = f.block === '' ? [] : f.block.split('\n');
  const seen = new Map<string, number>();
  let owner: { key: string; value: string } | null = null; // 最近的顶格属性:缩进行与列表项属于它
  const ownKey = (l: string): string | null => {
    for (const k of keys) if (new RegExp(`^\\s*["']?${escRe(k)}["']?(\\s*:|\\s+\\S)`).test(l)) return k;
    return null;
  };
  let skipTo = -1; // 多行流式写法的续行(到闭合符为止)属于上一个属性,不逐行检查
  lines.forEach((l, i) => {
    const line = i + 2;
    if (i <= skipTo) return;
    if (l.trim() === '' || /^\s*#/.test(l)) return;
    if (/^\s/.test(l)) {
      const k = ownKey(l);
      if (owner === null && k !== null) { out.push({ line, message: `属性 ${k} 前面多了缩进,属性名要顶格写` }); return; }
      // 块标量(| 或 >)的正文里 Tab 是内容,不是缩进(审计 r1 G3):只在空值(块列表、嵌套)底下才报
      if (/^ *\t/.test(l) && owner !== null && want.has(owner.key) && owner.value === '') out.push({ line, message: `属性 ${owner.key} 底下用了制表符(Tab)缩进,只能用空格缩进` });
      return; // 其余缩进行:列表项、嵌套、多行文字的续行,不管
    }
    if (/^-(\s|$)/.test(l)) {
      if (owner !== null && want.has(owner.key) && owner.value !== '') out.push({ line, message: `这个列表项前面缺少属性名:属性 ${owner.key} 已经有值了,列表要写在「属性:」这一行的下面` });
      return;
    }
    const m = KEY_LINE.exec(l);
    if (!m) {
      const k = ownKey(l);
      if (k !== null) out.push({ line, message: new RegExp(`^["']?${escRe(k)}["']?:\\S`).test(l) ? `属性 ${k} 的冒号后面要有一个空格(写成「${k}: 值」)` : `属性 ${k} 后面缺少冒号(写成「${k}: 值」)` });
      owner = { key: k ?? '', value: '-' }; // 读不懂的一行:它下面的列表项不算到前一个属性头上
      return;
    }
    const key = unquoteKey((m[1] ?? '').trim());
    const value = stripComment((m[2] ?? '').trim());
    owner = { key, value };
    // 多行的流式写法:到闭合符为止都算这个属性的值(中间可以有空行,闭合符可以顶格),不论是不是插件的键
    if (/^[[{]/.test(value) && flowDepth(value) > 0) {
      const end = flowEnd(lines, i, value);
      if (end !== -1) { skipTo = end; return; }
    }
    if (!want.has(key)) return;
    const prev = seen.get(key);
    if (prev !== undefined) out.push({ line, message: `属性 ${key} 重复了(第 ${prev} 行已经有),请只留一个` });
    else seen.set(key, line);
    const bad = unclosed(value);
    const next = lines.slice(i + 1).find(x => x.trim() !== '') ?? '';
    const continued = !/^[[{]/.test(value) && /^\s+\S/.test(next); // 多行的引号文字:下一个非空行是缩进的续行,不当成没闭合
    if (bad !== null && !continued) out.push({ line, message: `属性 ${key} 的${bad}` });
  });
  return out;
}

/** 顶层属性 key 在整篇笔记里的行号(从 1 起);没有属性区或没有这个键返回 null。有重复时取第一处。 */
export function propertyLine(text: string, key: string): number | null {
  const f = locate(text.replace(/\r\n/g, '\n'));
  if (!f) return null;
  const lines = f.block === '' ? [] : f.block.split('\n');
  const i = lines.findIndex(l => { const m = KEY_LINE.exec(l); return m !== null && unquoteKey((m[1] ?? '').trim()) === key; });
  return i === -1 ? null : i + 2;
}
