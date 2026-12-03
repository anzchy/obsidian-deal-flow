import { parseFrontmatter, setFrontmatterKey } from './frontmatter';

export class FolderError extends Error {
  constructor(message: string) { super(message); this.name = 'FolderError'; }
}

export const FOLDER_KEY = 'default_folder';

/** 只接受绝对路径(以 / 开头),去掉末尾斜杠。`~`、相对路径、含换行的值一律拒绝。 */
export function normalizeFolderPath(input: string): string {
  const t = input.trim();
  if (t === '') throw new FolderError('路径不能为空。');
  if (/[\r\n]/.test(t)) throw new FolderError('路径里不能有换行。');
  if (!t.startsWith('/')) throw new FolderError('请使用绝对路径(以 / 开头),不支持 ~ 或相对路径。');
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
