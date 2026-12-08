import { parseFrontmatter, setFrontmatterKey } from './frontmatter';

export class FolderError extends Error {
  constructor(message: string) { super(message); this.name = 'FolderError'; }
}

export const FOLDER_KEY = 'default_folder';

/** 只接受绝对路径(以 / 开头),去掉末尾斜杠。`~`、相对路径、含换行的值一律拒绝。 */
export function normalizeFolderPath(input: string): string {
  const t = input.trim();
  if (t === '') throw new FolderError('路径不能为空。');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(t)) throw new FolderError('路径里不能有换行或控制字符。');
  if (!t.startsWith('/')) throw new FolderError('请使用绝对路径(以 / 开头),不支持 ~ 或相对路径。');
  if (t.split('/').some(seg => seg === '..' || seg === '.')) throw new FolderError('路径里不能含有 . 或 .. 段,请使用完整的绝对路径。');
  const stripped = t.replace(/\/+$/, '');
  return stripped === '' ? '/' : stripped;
}

/** 在项目笔记上登记默认材料夹:只改 default_folder 一个属性。只记录路径,不接触磁盘。 */
export function setDefaultFolder(noteContent: string, path: string): string {
  return setFrontmatterKey(noteContent, FOLDER_KEY, normalizeFolderPath(path));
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
  const v = parseFrontmatter(noteContent).data[FOLDER_KEY];
  if (v === undefined || v === null || v === '') return { kind: 'unregistered' };
  if (typeof v !== 'string') return { kind: 'invalid', message: '登记的材料夹不是单个路径。' };
  try { return { kind: 'ok', path: normalizeFolderPath(v) }; }
  catch (e) {
    if (e instanceof FolderError) return { kind: 'invalid', message: `登记的材料夹路径不可用:${e.message}` };
    throw e;
  }
}

/** `shell.openPath` 成功时返回空串,失败时返回错误文本(不抛异常)。返回 null 表示成功,否则是要展示给用户的原因。 */
export function openPathError(result: unknown): string | null {
  if (result === '') return null;
  if (typeof result === 'string' && result.trim() !== '') return result.trim();
  return '未知错误';
}
