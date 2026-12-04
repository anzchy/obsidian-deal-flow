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
