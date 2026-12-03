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
  for (const ch of inner) {
    if (quote) {
      cur += ch;
      if (ch === quote && !cur.endsWith('\\' + quote)) quote = null;
    } else if (ch === '"' || ch === "'") { quote = ch; cur += ch; }
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  if (cur.trim() !== '' || out.length > 0) out.push(cur);
  return out;
}

export function parseFrontmatter(text: string): { data: Frontmatter; body: string } {
  const norm = text.replace(/\r\n/g, '\n');
  if (!norm.startsWith('---\n')) return { data: {}, body: norm };
  const end = norm.indexOf('\n---', 3);
  if (end === -1) return { data: {}, body: norm };
  const block = norm.slice(4, end);
  const after = norm.slice(end + 4);
  const body = after.startsWith('\n') ? after.slice(1) : after;
  const data: Frontmatter = {};
  const lines = block.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const m = /^([^\s:#][^:]*):(?:\s+(.*)|\s*)$/.exec(line);
    if (!m) continue;
    const key = (m[1] ?? '').trim();
    const rest = (m[2] ?? '').trim();
    if (rest.startsWith('[') && rest.endsWith(']')) {
      data[key] = splitInline(rest.slice(1, -1)).map(parseScalar);
    } else if (rest === '') {
      const items: Scalar[] = [];
      let j = i + 1;
      while (j < lines.length && /^\s+-\s*/.test(lines[j] ?? '')) {
        items.push(parseScalar((lines[j] ?? '').replace(/^\s+-\s*/, '')));
        j++;
      }
      if (items.length > 0) { data[key] = items; i = j - 1; } else data[key] = null;
    } else {
      data[key] = parseScalar(rest);
    }
  }
  return { data, body };
}

function needsQuote(s: string): boolean {
  if (RESERVED.has(s.toLowerCase())) return true;
  if (s !== s.trim()) return true;
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(s)) return true;
  if (/: |:$| #|[\n\r\t]/.test(s)) return true;
  if (s.includes(',') || s.includes('[') || s.includes(']')) return true;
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
 * 只替换(或追加)一个属性,frontmatter 里其余的字节原样保留(含注释、嵌套结构)。
 * 用于修改用户可能手改过的笔记:绝不重新序列化整块 frontmatter。
 */
export function setFrontmatterKey(content: string, key: string, value: Value): string {
  const crlf = content.includes('\r\n');
  const text = crlf ? content.replace(/\r\n/g, '\n') : content;
  const line = fmtLine(key, value);
  const end = text.startsWith('---\n') ? text.indexOf('\n---', 3) : -1;
  let out: string;
  if (end === -1) {
    out = `---\n${line}\n---\n${text}`;
  } else {
    const block = text.slice(4, end);
    const rest = text.slice(end);
    const lines = block === '' ? [] : block.split('\n');
    const re = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:(\\s|$)`);
    const idx = lines.findIndex(l => re.test(l));
    if (idx === -1) lines.push(line);
    else {
      let j = idx + 1;
      while (j < lines.length && /^(\s+\S|-\s)/.test(lines[j] ?? '')) j++;
      lines.splice(idx, j - idx, line);
    }
    out = `---\n${lines.join('\n')}${rest}`;
  }
  return crlf ? out.replace(/\n/g, '\r\n') : out;
}
