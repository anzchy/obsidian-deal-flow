import { frontmatterKeyLines, parseFrontmatter, setFrontmatterKey } from './frontmatter';

export class FolderError extends Error {
  constructor(message: string) { super(message); this.name = 'FolderError'; }
}

export const FOLDER_KEY = 'default_folder';

/**
 * 统一的控制字符与空白判定(Codex r2 low):控制字符是 Unicode 的 Cc 类(含 Tab、换行、NUL、U+007F–U+009F,其中有 U+0085)
 * 加上行分隔符 U+2028、段分隔符 U+2029;空白是 JS 的 `\s`(含 U+00A0、U+2003、U+3000 等)加上 U+0085。
 */
const CONTROL = /[\p{Cc}\u2028\u2029]/u;
const TRAILING_SPACE = /[\s\u0085]$/u;
/** 路径末尾有没有空白(登记弹窗据此请用户确认,展示时据此加标记)。 */
export const hasTrailingSpace = (p: string): boolean => p.trim() !== '' && TRAILING_SPACE.test(p);
/** 给人看的路径:原样(空白由界面用保留空白的样式显示);末尾有空白时在后面加「⎵」标记,让二次确认看得出来(Codex r2 M3)。 */
export const displayPath = (p: string): string => (hasTrailingSpace(p) ? `${p}⎵` : p);

/**
 * 只接受 macOS 的绝对路径(以单个 / 开头),去掉末尾斜杠。**不 trim**:已登记路径里的首尾空白可能是目录名的一部分,
 * trim 掉会打开另一个目录(审计 r1 M1);误粘贴的末尾空白由登记弹窗提示确认。
 * 先在原值上检查控制字符(含 Tab、NUL、换行);拒绝 `~`、相对路径、`//` 开头的网络路径、任何反斜杠、`.`/`..` 段。
 */
export function normalizeFolderPath(input: string): string {
  if (CONTROL.test(input)) throw new FolderError('路径里不能有换行、Tab 或其他控制字符。');
  if (input.trim() === '') throw new FolderError('路径不能为空。');
  if (input.includes('\\')) throw new FolderError('路径里不能有反斜杠(\\):只支持 macOS 的路径,用 / 分隔。');
  if (input.startsWith('//')) throw new FolderError('不支持以 // 开头的网络路径,请使用本机的绝对路径(以单个 / 开头)。');
  if (!input.startsWith('/')) throw new FolderError('请使用绝对路径(以 / 开头),不支持 ~ 或相对路径,路径前面也不能有空格。');
  if (input.split('/').some(seg => seg === '..' || seg === '.')) throw new FolderError('路径里不能含有 . 或 .. 段,请使用完整的绝对路径。');
  const stripped = input.replace(/\/+$/, '');
  return stripped === '' ? '/' : stripped;
}

/**
 * 写 default_folder 之前的**白名单**判断(Codex r2 总原则):YAML 的写法是无穷的,不再往替换器里加规则,
 * 而是只在属性区「一眼看得懂」时才写,其余一律拒绝、笔记逐字节不变。校验与写入只用这一份判断(setDefaultFolder)。
 *
 * 「简单写法」:
 * - 全文没有裸 CR(不属于 CRLF 的 \r),没有混用 CRLF 与 LF;属性区没有 U+0085、U+2028、U+2029;
 * - 属性区以单独一行 `---` 开头、以单独一行 `---` 闭合(与 parseFrontmatter 相同的认法);笔记完全没有属性区也可以(新建一块);
 * - 属性区每一行是:空行;`#` 注释行;顶格的 `键: 值` 或 `键:`(键只由字母、数字、`_`、`-`、`.` 组成且以字母、数字或 `_` 开头,
 *   冒号前没有空格,不加引号);或属于上一个顶格键的续行(以空格缩进的行、顶格的 `- ` 列表项);
 * - 缩进只用空格;任何一行(顶格或续行)里,值以引号开头时必须在同一行闭合,以 `[`/`{` 开头时括号必须在同一行配平;
 *   顶格键的值不能以 `&`、`*`、`!`、`%`、`@`、反引号开头(锚点、别名、标签);
 * - `default_folder` 不存在,或恰好出现一次:它的值只占这一行(空值、单行普通值或单行引号值),不是 `|`/`>` 块标量或 `[`/`{`,
 *   它后面直到下一个顶格键之间没有任何续行(注释与空行之后的续行也算)。
 * 不满足任何一条就拒绝,并给出能定位到的行号。拿不准就拒绝。
 */
export type FolderWriteSite =
  | { kind: 'no-frontmatter' }
  | { kind: 'absent' }
  | { kind: 'replace'; line: number }
  | { kind: 'unsafe'; reason: string; lines: number[] };

const SIMPLE_KEY = /^([\p{L}\p{N}_][\p{L}\p{N}_.-]*):(?:[ ]+(.*)|[ ]*)$/u;
const ANCHOR_START = /^[&*!%@`]/;

/** 一行里从 i 开始的值能不能在本行读完:引号要闭合、括号要配平(引号内的不算)。返回 false 表示可能跨行。 */
function valueClosesOnLine(v: string): boolean {
  if (v === '') return true;
  const c = v[0]!;
  if (c === '"') return /^"(?:[^"\\]|\\.)*"[ ]*(?:#.*)?$/.test(v);
  if (c === "'") return /^'(?:[^']|'')*'[ ]*(?:#.*)?$/.test(v);
  if (c === '[' || c === '{') {
    let depth = 0, q: string | null = null;
    for (let i = 0; i < v.length; i++) {
      const ch = v[i]!;
      if (q) { if (ch === '\\' && q === '"') i++; else if (ch === q) { if (q === "'" && v[i + 1] === "'") i++; else q = null; } continue; }
      if (ch === '"' || ch === "'") q = ch;
      else if (ch === '[' || ch === '{') depth++;
      else if (ch === ']' || ch === '}') { depth--; if (depth === 0) return /^[ ]*(?:#.*)?$/.test(v.slice(i + 1)); if (depth < 0) return false; }
      else if (ch === '#' && depth > 0 && /\s/.test(v[i - 1] ?? '')) return false;
    }
    return false;
  }
  return true;
}

/** 一行续行(缩进行或 `- ` 列表项)里出现的值能否在本行读完:剥掉 `- ` 与 `键: ` 前缀后看值的开头。 */
function continuationCloses(text: string): boolean {
  let t = text.replace(/^ +/, '');
  while (/^-(?: |$)/.test(t)) t = t.slice(1).replace(/^ +/, '');
  const kv = /^[^\s"'#?:][^:]*?:(?: +(.*)|$)/.exec(t);
  if (kv) t = kv[1] ?? '';
  return valueClosesOnLine(t);
}

export function folderWriteSite(noteContent: string): FolderWriteSite {
  const bad = (reason: string, lines: number[] = []): FolderWriteSite => ({ kind: 'unsafe', reason, lines });
  if (/\r(?!\n)/.test(noteContent)) return bad('有单独的回车符(CR)');
  if (noteContent.includes('\r\n') && /(^|[^\r])\n/.test(noteContent)) return bad('混用了两种换行(CRLF 与 LF)');
  const text = noteContent.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '');
  const all = text.split('\n');
  if (!/^---[ \t]*$/.test(all[0] ?? '')) return { kind: 'no-frontmatter' };
  if (all.length === 1) return { kind: 'no-frontmatter' }; // 只有一行 `---`、没有换行:不是属性区(与 parseFrontmatter 一致)
  const close = all.findIndex((l, i) => i > 0 && /^---[ \t]*$/.test(l));
  if (close === -1) return bad('属性区没有闭合(缺少单独一行的 ---)', [1]);
  let owner: string | null = null;
  const hits: number[] = [];
  for (let i = 1; i < close; i++) {
    const line = all[i]!, no = i + 1; // 文件行号从 1 起
    if (/[\u0085\u2028\u2029]/.test(line)) return bad('有特殊的换行字符(U+0085、U+2028 或 U+2029)', [no]);
    if (line.trim() === '' || line.startsWith('#')) continue;
    if (/^ *\t/.test(line)) return bad('用了 Tab 缩进', [no]);
    if (line.startsWith(' ') || /^-(?: |$)/.test(line)) {
      if (owner === null) return bad('有不属于任何键的续行', [no]);
      if (owner === FOLDER_KEY) return bad(`${FOLDER_KEY} 的值占了多行`, [hits.at(-1)!]);
      if (!continuationCloses(line)) return bad('有跨行的引号或括号', [no]);
      continue;
    }
    const m = SIMPLE_KEY.exec(line);
    if (!m) return bad('有插件不能确定键名的写法(带引号或转义的键、显式键 ?、锚点、冒号前有空格等)', [no]);
    const key = m[1]!, value = m[2] ?? '';
    if (ANCHOR_START.test(value)) return bad('有锚点、别名或标签', [no]);
    if (!valueClosesOnLine(value)) return bad('有跨行的引号或括号', [no]);
    owner = key;
    if (key === FOLDER_KEY) {
      hits.push(no);
      if (/^[|>[{]/.test(value)) return bad(`${FOLDER_KEY} 的值不是单行的路径`, [no]);
    }
  }
  if (hits.length > 1) return bad(`${FOLDER_KEY} 写了不止一行(重复的键)`, hits);
  return hits.length === 1 ? { kind: 'replace', line: hits[0]! } : { kind: 'absent' };
}

const refuse = (notePath: string, reason: string, lines: number[]): FolderError =>
  new FolderError(`「${notePath}」${lines.length > 0 ? `第 ${lines.join('、')} 行` : ''}${reason},这篇笔记的属性区写法插件不能安全修改,已停止,笔记没有改动。请在 Obsidian 里直接改 ${FOLDER_KEY}。`);

/**
 * 在项目笔记上登记默认材料夹:只改 default_folder 一行(没有就在属性区末尾追加一行;没有属性区就新建一块)。只记录路径,不接触磁盘。
 * 先过白名单(folderWriteSite);不满足就拒绝,笔记逐字节不变,写明笔记路径与行号。
 * 写完再自检:除了这一行(或新增的这一行)其余字节都没变,且读回的值就是要写的路径;不成立也拒绝。
 */
export function setDefaultFolder(noteContent: string, path: string, notePath = '项目笔记'): string {
  const p = normalizeFolderPath(path);
  const site = folderWriteSite(noteContent);
  if (site.kind === 'unsafe') throw refuse(notePath, site.reason, site.lines);
  const out = setFrontmatterKey(noteContent, FOLDER_KEY, p);
  const before = noteContent.split('\n'), after = out.split('\n');
  let ok: boolean;
  if (site.kind === 'replace') {
    const i = site.line - 1;
    ok = after.length === before.length && before.every((l, k) => k === i || l === after[k]);
  } else if (site.kind === 'absent') {
    const close = before.findIndex((l, k) => k > 0 && /^---[ \t]*\r?$/.test(l));
    ok = after.length === before.length + 1 && before.slice(0, close).every((l, k) => l === after[k]) && before.slice(close).every((l, k) => l === after[close + 1 + k]);
  } else {
    ok = out.endsWith(noteContent.replace(/^\uFEFF/, ''));
  }
  if (!ok || getDefaultFolder(out) !== p) throw refuse(notePath, '写入后自检没有通过', []);
  return out;
}

export function getDefaultFolder(noteContent: string): string | null {
  const v = parseFrontmatter(noteContent).data[FOLDER_KEY];
  return typeof v === 'string' && v !== '' ? v : null;
}

/** 打开材料夹前对已登记值的判断(纯函数,不碰磁盘;目录是否存在由外壳核实)。 */
export type FolderTarget =
  | { kind: 'ok'; path: string }
  | { kind: 'unregistered' }
  | { kind: 'invalid'; message: string };

/**
 * 从项目笔记读出要打开的材料夹。`default_folder` 可能被手改过,所以打开前按登记时的同一套规则再校验一次:
 * 只接受单个绝对路径,不接受相对路径、`~`、`.`/`..` 段、空串、列表或布尔值。
 */
export function folderToOpen(noteContent: string): FolderTarget {
  const dup = frontmatterKeyLines(noteContent, FOLDER_KEY);
  if (dup.length > 1) return { kind: 'invalid', message: `${FOLDER_KEY} 在第 ${dup.join('、')} 行重复登记了,不知道该打开哪一个` };
  const v = parseFrontmatter(noteContent).data[FOLDER_KEY];
  if (v === undefined || v === null || v === '') return { kind: 'unregistered' };
  if (typeof v !== 'string') return { kind: 'invalid', message: '登记的材料夹不是单个路径。' };
  try { return { kind: 'ok', path: normalizeFolderPath(v) }; }
  catch (e) {
    if (e instanceof FolderError) return { kind: 'invalid', message: `登记的材料夹路径不可用:${e.message}` };
    throw e;
  }
}

/**
 * 弹窗里展示的「已登记」:与 folderToOpen 同一口径(审计 r1 M7)。没有登记为 null;单个字符串原样显示(不规整);
 * 列表或布尔值、纯空白、重复的键显示一句可读的摘要,不显示成「还没有登记」或空白。
 */
export function registeredFolderText(noteContent: string): string | null {
  const dup = frontmatterKeyLines(noteContent, FOLDER_KEY);
  if (dup.length > 1) return `(第 ${dup.join('、')} 行重复登记了 ${FOLDER_KEY})`;
  const v = parseFrontmatter(noteContent).data[FOLDER_KEY];
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') return '(已登记的值不是单个路径)';
  if (v.trim() === '') return '(登记的是空白)';
  return v;
}

/** `shell.openPath` 成功时返回空串,失败时返回错误文本(不抛异常)。返回 null 表示成功,否则是要展示给用户的原因。 */
export function openPathError(result: unknown): string | null {
  if (result === '') return null;
  if (typeof result === 'string' && result.trim() !== '') return result.trim();
  return '未知错误';
}
