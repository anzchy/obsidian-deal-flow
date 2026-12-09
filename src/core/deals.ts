import { aliasWriteSafety, parseFrontmatter, serializeFrontmatter, setFrontmatterKey, UnsafePropertyError, type Frontmatter } from './frontmatter';
import { FOLDERS, pathSet, sanitizeFileName, uniqueNotePath } from './paths';
import type { VaultFiles, Write } from './bases';

/** `sector`(赛道)是项目上可选的一行自由文本,只用于联想时区分同名公司,不参与任何归属。 */
export interface Deal { id: string; name: string; aliases: string[]; path: string; sector?: string; /** 笔记里没有有效的 name(缺失、空或不是文字),`name` 回退成了路径 */ nameless?: true }
export interface NewDealInput { name: string; aliases?: string[]; sector?: string }
export type DealErrorCode = 'name-empty' | 'name-unusable' | 'id-exhausted' | 'deal-not-found' | 'name-unchanged' | 'alias-empty' | 'alias-duplicate';

export class DealError extends Error {
  constructor(public readonly code: DealErrorCode, message: string) { super(message); this.name = 'DealError'; }
}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * 单值属性的值:一段文字,或只有一项文字的列表(在 Obsidian 的属性面板里把文字属性改成列表就会这样,DATA-03);其余为 null。
 * 不去首尾空白(ID 原样比较),但全是空白的算没有。
 */
export function singleText(v: unknown): string | null {
  const x = Array.isArray(v) ? (v.length === 1 ? v[0] : null) : v;
  return typeof x === 'string' && x.trim() !== '' ? x : null;
}

/** 项目笔记的 name:一段文字或只有一项文字的列表;没有可用的名字为 null。listDeals 与外壳的改名/加别名共用这一份口径(审计 r1 G1)。 */
export const dealNameOf = (data: Frontmatter): string | null => singleText(data.name);
/** 项目笔记的 aliases:列表里的非空文字;写成一段文字算一个别名。与 listDeals 同一份口径(审计 r1 G1)。 */
export function dealAliasesOf(data: Frontmatter): string[] {
  return aliasTextValues(data).filter(a => a.trim() !== '');
}

/** 写回时保留每一个文字值，含联想不使用的空白项。 */
export function aliasTextValues(data: Frontmatter): string[] {
  const raw = typeof data.aliases === 'string' ? [data.aliases] : Array.isArray(data.aliases) ? data.aliases : [];
  return raw.filter((a): a is string => typeof a === 'string');
}

/**
 * 项目目录下带 deal_id 的笔记即项目;其余笔记忽略。
 * 手工编辑后的写法都容忍(DATA-03):deal_id、name、sector 写成只有一项的列表照样读;aliases 写成一段文字算一个别名。
 * 读不懂的地方由 findDealNoteProblems(deal-notes.ts)报告,这里不抛错。
 */
export function listDeals(vault: VaultFiles): Deal[] {
  const out: Deal[] = [];
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.deals}/`) || !path.endsWith('.md')) continue;
    const { data } = parseFrontmatter(content);
    const id = singleText(data.deal_id);
    if (id === null) continue;
    const aliases = dealAliasesOf(data);
    const sector = (singleText(data.sector) ?? '').trim();
    const name = dealNameOf(data);
    out.push({ id, name: name ?? path, aliases, path, ...(sector !== '' ? { sector } : {}), ...(name !== null ? {} : { nameless: true as const }) });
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
  const sector = (input.sector ?? '').trim();
  const content = serializeFrontmatter({ deal_id: id, name, aliases, ...(sector !== '' ? { sector } : {}), tags: ['deal'], engagement_summary: [] })
    + `# ${name}\n\n## 跟进\n\n![[跟进.base]]\n\n## 时间线\n\n![[事件.base]]\n`;
  return { deal: { id, name, aliases, path, ...(sector !== '' ? { sector } : {}) }, writes: [{ path, content }] };
}

// ───── 联想:名字与别名 ─────

export interface Suggestion { deal: Deal; /** 靠正式名还是别名匹配到的(空查询时为 'all') */ via: 'all' | 'name' | 'alias'; alias?: string }

/**
 * 按输入联想项目:正式名或别名(忽略大小写与多余空白)包含输入即命中,完全相等 > 前缀 > 包含;同级保持原顺序。
 * 只做字面匹配,不做模糊/拼音/相似度猜测——归属永远由人选,这里只是帮人找到。空输入返回全部。
 */
export function suggestDeals(deals: readonly Deal[], query: string): Suggestion[] {
  const q = norm(query);
  if (q === '') return deals.map(deal => ({ deal, via: 'all' as const }));
  const scored: Array<{ s: Suggestion; rank: number; i: number }> = [];
  deals.forEach((deal, i) => {
    const n = norm(deal.name);
    let best: { rank: number; s: Suggestion } | null = null;
    const consider = (rank: number, s: Suggestion): void => { if (best === null || rank < best.rank) best = { rank, s }; };
    if (n === q) consider(0, { deal, via: 'name' });
    else if (n.startsWith(q)) consider(2, { deal, via: 'name' });
    else if (n.includes(q)) consider(4, { deal, via: 'name' });
    for (const a of deal.aliases) {
      const na = norm(a);
      if (na === q) consider(1, { deal, via: 'alias', alias: a });
      else if (na.startsWith(q)) consider(3, { deal, via: 'alias', alias: a });
      else if (na.includes(q)) consider(5, { deal, via: 'alias', alias: a });
    }
    if (best !== null) scored.push({ s: (best as { s: Suggestion }).s, rank: (best as { rank: number }).rank, i });
  });
  return scored.sort((a, b) => a.rank - b.rank || a.i - b.i).map(x => x.s);
}

/** 项目的首次接触年份:它名下所有跟进里最早的开始日期的年份;还没有跟进(或日期缺失)时为空。 */
export function firstContactYear(dealId: string, engagements: ReadonlyArray<{ dealId: string; started: string }>): string {
  let min = '';
  for (const e of engagements) {
    if (e.dealId !== dealId || !/^\d{4}-\d{2}-\d{2}/.test(e.started)) continue;
    if (min === '' || e.started < min) min = e.started;
  }
  return min.slice(0, 4);
}

/**
 * 联想项的显示名:「正式名 · 赛道 · 首次接触年份」(没有的部分省略)。两家完全同名同赛道同年份时,
 * 再追加笔记文件名和 ID,保证任意两个选项的标签都不同——否则分不清选的是哪家,会把记录记到错误的项目上。
 */
export function dealSuggestionLabels(
  deals: readonly Deal[], engagements: ReadonlyArray<{ dealId: string; started: string }> = [],
): Record<string, string> {
  const base = (d: Deal): string => [d.name, d.sector ?? '', firstContactYear(d.id, engagements)].filter(x => x !== '').join(' · ');
  const groups = new Map<string, Deal[]>();
  for (const d of deals) groups.set(norm(base(d)), [...(groups.get(norm(base(d))) ?? []), d]);
  const out: Record<string, string> = {};
  for (const list of groups.values()) {
    for (const d of list) {
      if (list.length === 1) { out[d.id] = base(d); continue; }
      const file = d.path.replace(/^.*\//, '').replace(/\.md$/, '');
      out[d.id] = `${base(d)} · ${file} · ${d.id.replace(/^d-/, '')}`;
    }
  }
  // 极端情形:展开后的标签与别的项目撞车(例如某项目的名字恰好等于另一项目展开后的串,甚至等于再追加完整 ID 之后的串)。
  // 按顺序给每个项目定标签,撞了就追加完整 ID,仍撞就追加序号,直到不重复——保证两两不同,不论怎么构造。
  const used = new Set<string>();
  for (const d of deals) {
    let label = out[d.id]!;
    if (used.has(norm(label))) label = `${label} · ${d.id}`;
    for (let n = 2; used.has(norm(label)); n++) label = `${out[d.id]} · ${d.id} · ${n}`;
    used.add(norm(label));
    out[d.id] = label;
  }
  return out;
}

// ───── 别名与改名(项目身份稳定) ─────

/** 给项目加一个别名:返回 aliases 的新取值。已是正式名或已有别名(忽略大小写)时拒绝,不写重复项。 */
export function addAlias(vault: VaultFiles, dealId: string, alias: string): { deal: Deal; aliases: string[] } {
  const deal = listDeals(vault).find(d => d.id === dealId);
  if (!deal) throw new DealError('deal-not-found', '找不到这个项目');
  const a = alias.trim().replace(/\s+/g, ' ');
  if (a === '') throw new DealError('alias-empty', '别名不能为空');
  if (norm(a) === norm(deal.name) || deal.aliases.some(x => norm(x) === norm(a))) throw new DealError('alias-duplicate', `「${a}」已经是这个项目的名字或别名`);
  return { deal, aliases: [...aliasTextValues(parseFrontmatter(vault.get(deal.path)!).data), a] };
}

export interface RenamePlan {
  deal: Deal; oldName: string; newName: string; aliases: string[];
  /** 笔记要移到的新路径;不需要移动(文件名不是按旧项目名起的,或名字对应的文件名没变)时等于原路径 */
  toPath: string;
}

/**
 * 改名:`deal_id` 不变;旧名自动成为别名(已是别名或与新名相同则不重复加);新名若原本是别名,从别名里去掉。
 * 只在笔记文件名是按旧名起的(旧名或其「(2)」变体)时才建议改文件名;用户自己起了别的文件名就不动它。
 * 文件改名由外壳用 Obsidian 的文件管理器执行,这样别处指向该笔记的链接会被 Obsidian 自动更新。
 */
export function renameDeal(vault: VaultFiles, dealId: string, newNameRaw: string): RenamePlan {
  const deal = listDeals(vault).find(d => d.id === dealId);
  if (!deal) throw new DealError('deal-not-found', '找不到这个项目');
  const newName = newNameRaw.trim().replace(/\s+/g, ' ');
  if (newName === '') throw new DealError('name-empty', '项目名不能为空');
  if (newName === deal.name.trim().replace(/\s+/g, ' ')) throw new DealError('name-unchanged', '新名字和现在的名字一样');
  const fileBase = sanitizeFileName(newName);
  if (fileBase === '') throw new DealError('name-unusable', '项目名里没有可用于文件名的字符');
  const aliases = aliasTextValues(parseFrontmatter(vault.get(deal.path)!).data).filter(a => norm(a) !== norm(newName));
  // 笔记里本来没有名字时,回退用的路径不是「旧名」,不能留成别名
  if (!deal.nameless && norm(deal.name) !== norm(newName) && !aliases.some(a => norm(a) === norm(deal.name))) aliases.push(deal.name);
  const currentFile = deal.path.replace(/^.*\//, '').replace(/\.md$/, '');
  const oldBase = sanitizeFileName(deal.name);
  const followsName = oldBase !== '' && (currentFile === oldBase || new RegExp(`^${oldBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(\\d+\\)$`).test(currentFile));
  let toPath = deal.path;
  if (followsName) {
    const others = [...vault.keys()].filter(k => k !== deal.path);
    const dir = deal.path.slice(0, deal.path.lastIndexOf('/')); // 用户可能把项目放在「项目/」的子目录里,改名不能把它挪走
    toPath = uniqueNotePath(dir, fileBase, pathSet(others));
  }
  return { deal, oldName: deal.name, newName, aliases, toPath };
}

/** 把改名写进笔记内容:改 name 与 aliases 两个属性(其余字节原样),并把正文里的首个 `# 旧名` 标题同步成新名。 */
export function applyRenameToContent(content: string, plan: RenamePlan): string {
  if (!plan.deal.nameless) {
    const safety = aliasWriteSafety(content, true);
    if (!safety.ok) throw new UnsafePropertyError('name、aliases', safety.line, safety.why);
  }
  let out = setFrontmatterKey(content, 'name', plan.newName);
  out = setFrontmatterKey(out, 'aliases', plan.aliases);
  const eol = out.includes('\r\n') ? '\r\n' : '\n';
  const lines = out.split(eol);
  // 只在 frontmatter 之后找标题(frontmatter 里的 `# …` 是注释,不能动)
  let from = 0;
  const fence = /^---[ \t]*$/;
  if (fence.test((lines[0] ?? '').replace(/^\uFEFF/, ''))) { const close = lines.findIndex((l, k) => k >= 1 && fence.test(l)); if (close !== -1) from = close + 1; }
  const i = lines.findIndex((l, k) => k >= from && l === `# ${plan.oldName}`);
  if (i !== -1) lines[i] = `# ${plan.newName}`;
  return lines.join(eol);
}
