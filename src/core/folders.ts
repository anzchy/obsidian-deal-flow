import { frontmatterKeyLines, frontmatterKeyState, parseFrontmatter, replaceSpacedKeyLine, setFrontmatterKey } from './frontmatter';

export class FolderError extends Error {
  constructor(message: string) { super(message); this.name = 'FolderError'; }
}

export const FOLDER_KEY = 'default_folder';

/**
 * 只接受 macOS 的绝对路径(以单个 / 开头),去掉末尾斜杠。**不 trim**:已登记路径里的首尾空白可能是目录名的一部分,
 * trim 掉会打开另一个目录(审计 r1 M1);误粘贴的末尾空白由登记弹窗提示确认。
 * 先在原值上检查控制字符(含 Tab、NUL、换行);拒绝 `~`、相对路径、`//` 开头的网络路径、任何反斜杠、`.`/`..` 段。
 */
export function normalizeFolderPath(input: string): string {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(input)) throw new FolderError('路径里不能有换行、Tab 或其他控制字符。');
  if (input.trim() === '') throw new FolderError('路径不能为空。');
  if (input.includes('\\')) throw new FolderError('路径里不能有反斜杠(\\):只支持 macOS 的路径,用 / 分隔。');
  if (input.startsWith('//')) throw new FolderError('不支持以 // 开头的网络路径,请使用本机的绝对路径(以单个 / 开头)。');
  if (!input.startsWith('/')) throw new FolderError('请使用绝对路径(以 / 开头),不支持 ~ 或相对路径,路径前面也不能有空格。');
  if (input.split('/').some(seg => seg === '..' || seg === '.')) throw new FolderError('路径里不能含有 . 或 .. 段,请使用完整的绝对路径。');
  const stripped = input.replace(/\/+$/, '');
  return stripped === '' ? '/' : stripped;
}

/**
 * 在项目笔记上登记默认材料夹:只改 default_folder 一行。只记录路径,不接触磁盘。
 * 先判断这一行能不能安全定位(审计 r1 H1):没有就追加;恰有一行(含 `default_folder : …`、带引号的键、行尾注释)就只换这一行;
 * 重复的键、值占多行、frontmatter 没闭合或混用换行时**拒绝**,笔记不动,并写明是哪篇笔记、第几行。
 */
export function setDefaultFolder(noteContent: string, path: string, notePath = '项目笔记'): string {
  const p = normalizeFolderPath(path);
  if (frontmatterKeyState(noteContent, FOLDER_KEY) !== 'unsafe') return setFrontmatterKey(noteContent, FOLDER_KEY, p);
  const spaced = replaceSpacedKeyLine(noteContent, FOLDER_KEY, p);
  if (spaced !== null) return spaced;
  const lines = frontmatterKeyLines(noteContent, FOLDER_KEY);
  if (lines.length > 1) throw new FolderError(`「${notePath}」第 ${lines.join('、')} 行都写了 ${FOLDER_KEY}(重复的键),插件不知道该改哪一行,已停止,笔记没有改动。请在笔记里只留一行后再登记。`);
  if (lines.length === 1) throw new FolderError(`「${notePath}」第 ${lines[0]} 行的 ${FOLDER_KEY} 写法插件无法安全替换(值占了多行),已停止,笔记没有改动。请改成单行「${FOLDER_KEY}: /路径」后再登记。`);
  throw new FolderError(`「${notePath}」的属性区无法安全修改(没有闭合,或混用了两种换行),已停止,笔记没有改动。请先修好它。`);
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
