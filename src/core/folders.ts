import { frontmatterProblems, parseFrontmatter, propertyValueKind, setFrontmatterKey } from './frontmatter';

export class FolderError extends Error {
  constructor(message: string) { super(message); this.name = 'FolderError'; }
}

export const FOLDER_KEY = 'default_folder';

const CONTROL = /[\p{Cc}\u2028\u2029]/u;
export const hasTrailingSpace = (p: string): boolean => p.trim() !== '' && /[\s\u0085]$/u.test(p);
export const displayPath = (p: string): string => hasTrailingSpace(p) ? `${p}⎵` : p;

/** Preserve real directory-name whitespace; refuse ambiguous/non-local paths before any filesystem call. */
export function normalizeFolderPath(input: string): string {
  if (CONTROL.test(input)) throw new FolderError('路径里不能有换行、Tab 或其他控制字符。');
  if (input.trim() === '') throw new FolderError('路径不能为空。');
  if (input.includes('\\')) throw new FolderError('路径里不能有反斜杠,只支持 macOS 的绝对路径。');
  if (input.startsWith('//')) throw new FolderError('不支持以 // 开头的网络路径,请使用本机绝对路径。');
  if (!input.startsWith('/')) throw new FolderError('请使用绝对路径(以 / 开头),不支持 ~、相对路径或路径前的空格。');
  if (input.split('/').some(seg => seg === '..' || seg === '.')) throw new FolderError('路径里不能含有 . 或 .. 段,请使用完整的绝对路径。');
  return input.replace(/\/+$/, '') || '/';
}

/** 在项目笔记上登记默认材料夹:只改 default_folder 一个属性。只记录路径,不接触磁盘。 */
export function setDefaultFolder(noteContent: string, path: string): string {
  return setFrontmatterKey(noteContent, FOLDER_KEY, normalizeFolderPath(path));
}

export function getDefaultFolder(noteContent: string): string | null {
  const v = parseFrontmatter(noteContent).data[FOLDER_KEY];
  return typeof v === 'string' && v !== '' ? v : null;
}


export type FolderTarget = { kind: 'ok'; path: string } | { kind: 'unregistered' } | { kind: 'invalid'; message: string };
function propertyProblem(content: string): string | null {
  const problems = frontmatterProblems(content, [FOLDER_KEY]);
  return problems.length ? problems.map(p => `第 ${p.line} 行:${p.message}`).join('；') : null;
}
export function folderToOpen(content: string): FolderTarget {
  const problem = propertyProblem(content);
  if (problem) return { kind: 'invalid', message: problem };
  const value = parseFrontmatter(content).data[FOLDER_KEY];
  if (value === undefined || value === null || value === '') return { kind: 'unregistered' };
  if (typeof value !== 'string' || propertyValueKind(content, FOLDER_KEY) !== 'text') return { kind: 'invalid', message: '登记的材料夹不是单个路径。' };
  try { return { kind: 'ok', path: normalizeFolderPath(value) }; }
  catch (e) { if (e instanceof FolderError) return { kind: 'invalid', message: `登记的材料夹路径不可用:${e.message}` }; throw e; }
}
export function registeredFolderText(content: string): string | null {
  const problem = propertyProblem(content);
  if (problem) return `(${problem})`;
  const value = parseFrontmatter(content).data[FOLDER_KEY];
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || propertyValueKind(content, FOLDER_KEY) !== 'text') return '(已登记的值不是单个路径)';
  return value.trim() ? value : '(登记的是空白)';
}
export function openPathError(result: unknown): string | null {
  return result === '' ? null : typeof result === 'string' && result.trim() ? result.trim() : '未知错误';
}
