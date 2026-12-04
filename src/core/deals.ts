import { parseFrontmatter, serializeFrontmatter } from './frontmatter';
import { FOLDERS, pathSet, sanitizeFileName, uniqueNotePath } from './paths';
import type { VaultFiles, Write } from './bases';

export interface Deal { id: string; name: string; aliases: string[]; path: string }
export interface NewDealInput { name: string; aliases?: string[] }
export type DealErrorCode = 'name-empty' | 'name-unusable' | 'id-exhausted';

export class DealError extends Error {
  constructor(public readonly code: DealErrorCode, message: string) { super(message); this.name = 'DealError'; }
}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/** 项目目录下带 deal_id 的笔记即项目;其余笔记忽略。 */
export function listDeals(vault: VaultFiles): Deal[] {
  const out: Deal[] = [];
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.deals}/`) || !path.endsWith('.md')) continue;
    const { data } = parseFrontmatter(content);
    if (typeof data.deal_id !== 'string' || data.deal_id === '') continue;
    const aliases = Array.isArray(data.aliases) ? data.aliases.filter((a): a is string => typeof a === 'string') : [];
    out.push({ id: data.deal_id, name: typeof data.name === 'string' ? data.name : path, aliases, path });
  }
  return out;
}

/**
 * 选择器里用的显示名。名字(忽略大小写和首尾空格)唯一时就是名字本身;
 * 有重名时追加笔记文件名和 ID,保证任意两个项目的标签都不同——重名是允许存在的(只提示、不合并),
 * 选择器必须让人分得出来,否则会把跟进、材料夹登记到错误的项目上。
 */
export function dealLabels(deals: readonly Deal[]): Record<string, string> {
  const groups = new Map<string, Deal[]>();
  for (const d of deals) groups.set(norm(d.name), [...(groups.get(norm(d.name)) ?? []), d]);
  const out: Record<string, string> = {};
  for (const list of groups.values()) {
    if (list.length === 1) { out[list[0]!.id] = list[0]!.name; continue; }
    for (const d of list) {
      const file = d.path.replace(/^.*\//, '').replace(/\.md$/, '');
      out[d.id] = `${d.name} · ${file} · ${d.id.replace(/^d-/, '')}`;
    }
  }
  return out;
}

/** 同名或同别名的已有项目:只提示,是否仍要新建由人决定(系统永不自动合并)。 */
export function checkNewDeal(vault: VaultFiles, name: string): Deal[] {
  const key = norm(name);
  if (key === '') return [];
  return listDeals(vault).filter(d => norm(d.name) === key || d.aliases.some(a => norm(a) === key));
}

function newDealId(taken: Set<string>, random: () => string): string {
  for (let i = 0; i < 20; i++) {
    const id = `d-${random()}`;
    if (!taken.has(id)) return id;
  }
  throw new DealError('id-exhausted', '无法生成不重复的项目 ID');
}

/** 新建项目:返回要写入的文件;不依赖 Obsidian,随机源由调用方注入。 */
export function createDeal(vault: VaultFiles, input: NewDealInput, random: () => string): { deal: Deal; writes: Write[] } {
  const name = input.name.trim();
  if (name === '') throw new DealError('name-empty', '项目名不能为空');
  const fileBase = sanitizeFileName(name);
  if (fileBase === '') throw new DealError('name-unusable', '项目名里没有可用于文件名的字符');
  const aliases = (input.aliases ?? []).map(a => a.trim()).filter(a => a !== '');
  const id = newDealId(new Set(listDeals(vault).map(d => d.id)), random);
  const path = uniqueNotePath(FOLDERS.deals, fileBase, pathSet(vault.keys()));
  const content = serializeFrontmatter({ deal_id: id, name, aliases, tags: ['deal'], engagement_summary: [] })
    + `# ${name}\n\n## 跟进\n\n![[跟进.base]]\n\n## 时间线\n\n![[事件.base]]\n`;
  return { deal: { id, name, aliases, path }, writes: [{ path, content }] };
}
