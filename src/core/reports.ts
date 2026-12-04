import { parseFrontmatter, serializeFrontmatter } from './frontmatter';
import { listDeals, type Deal } from './deals';
import { FOLDERS } from './paths';
import { addDays, authorKey, isValidDate, isoWeekKey, mondayOf, reportPath } from './weeks';
import type { VaultFiles, Write } from './bases';

export type EventType = '进展' | '决策' | '待办';
export const EVENT_TYPES: readonly EventType[] = ['进展', '决策', '待办'];

/** 周报表格里的一行。 */
export interface Row { dealId: string; type: EventType; text: string; day: string }
export interface ReportInput { author: string; week: string; rows: readonly Row[] }

/** 预览里的 id 只是这次构建时随机生成的占位,保存时会重新生成;预览界面不应展示它。 */
export interface PlanItem { id: string; dealName: string; type: EventType; text: string; day: string }
/** 保存预览:将新增 / 保留 / 移除的事件,以及将写入的文件。 */
/** files 只列保存时**确定**会写入的文件(周报路径);事件笔记的编号在每次构建时随机生成,预览里不承诺具体文件名。 */
export interface SavePlan { add: PlanItem[]; keep: PlanItem[]; remove: PlanItem[]; files: string[] }

export type ReportErrorCode = 'rows-invalid' | 'empty' | 'report-exists' | 'id-exhausted';
export class ReportError extends Error {
  constructor(public readonly code: ReportErrorCode, message: string) { super(message); this.name = 'ReportError'; }
}

const ID_RE = /<!-- ev:(ev-[0-9a-f]+) -->/;

/** 逐行校验,返回每行还差什么(空数组表示该行没问题)。 */
export function validateRows(vault: VaultFiles, rows: readonly Row[], week: string): string[][] {
  const ids = new Set(listDeals(vault).map(d => d.id));
  const days = isValidDate(week) ? new Set([0, 1, 2, 3, 4, 5, 6].map(k => addDays(week, k))) : new Set<string>();
  return rows.map(r => {
    const p: string[] = [];
    if (!EVENT_TYPES.includes(r.type)) p.push('类型无效');
    if (r.dealId === '') p.push('请选公司');
    else if (!ids.has(r.dealId)) p.push('找不到这个项目');
    if (r.text.trim() === '') p.push('请写内容');
    if (!isValidDate(r.day)) p.push('日期无效');
    else if (!days.has(r.day)) p.push('日期不在这一周');
    return p;
  });
}

function newEventId(taken: Set<string>, takenPaths: Set<string>, random: () => string): string {
  for (let i = 0; i < 20; i++) {
    const id = `ev-${random()}`;
    const pathLow = `${FOLDERS.events}/${id}.md`.toLowerCase();
    if (!taken.has(id) && !takenPaths.has(pathLow)) {
      taken.add(id);
      takenPaths.add(pathLow);
      return id;
    }
  }
  throw new ReportError('id-exhausted', '无法生成不重复的事件 ID');
}

function existingEventIds(vault: VaultFiles): Set<string> {
  const out = new Set<string>();
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.events}/`)) continue;
    const id = parseFrontmatter(content).data.event_id;
    if (typeof id === 'string') out.add(id);
  }
  return out;
}

const oneLine = (s: string): string => s.trim().replace(/\s*\n\s*/g, ' ');

function renderReport(input: ReportInput, items: Array<PlanItem & { dealId: string }>, deals: Deal[]): string {
  const byDeal = new Map<string, typeof items>();
  for (const it of items) byDeal.set(it.dealId, [...(byDeal.get(it.dealId) ?? []), it]);
  const head = serializeFrontmatter({ week: input.week, author: input.author, type: 'weekly' });
  const blocks = [...byDeal].map(([dealId, list]) => {
    const d = deals.find(x => x.id === dealId)!;
    const link = `[[${d.path.replace(/\.md$/, '')}|${d.name}]]`;
    return `## ${link}\n${list.map(i => `- ${i.type}:${oneLine(i.text)} <!-- ev:${i.id} -->`).join('\n')}\n`;
  });
  return `${head}# ${isoWeekKey(input.week)} 周报\n\n${blocks.join('\n')}`;
}

/** 解析周报正文里的记录(用于以后编辑已存周报):返回每条的永久 ID。 */
export function parseReport(content: string): Array<{ id: string; type: string; text: string }> {
  const out: Array<{ id: string; type: string; text: string }> = [];
  for (const line of content.split('\n')) {
    const m = ID_RE.exec(line);
    if (!m) continue;
    const body = line.replace(/^-\s*/, '').replace(ID_RE, '').trim();
    const i = body.indexOf(':');
    out.push({ id: m[1]!, type: i === -1 ? '' : body.slice(0, i), text: i === -1 ? body : body.slice(i + 1) });
  }
  return out;
}

/**
 * 把表格行变成要写入的文件:1 篇周报 + 每行 1 篇事件笔记。事件 ID 在这里创建,之后永不改变。
 * 本票只做首次保存:该作者该周已有周报时拒绝,不覆盖(编辑已存周报是 #10)。
 */
export function buildSave(vault: VaultFiles, input: ReportInput, random: () => string): { writes: Write[]; plan: SavePlan } {
  if (!isValidDate(input.week)) throw new ReportError('rows-invalid', '周的日期无效。');
  const week = mondayOf(input.week);
  if (input.rows.length === 0) throw new ReportError('empty', '这份周报还没有任何记录。');
  const problems = validateRows(vault, input.rows, week);
  const firstBad = problems.findIndex(p => p.length > 0);
  if (firstBad !== -1) throw new ReportError('rows-invalid', `第 ${firstBad + 1} 行${problems[firstBad]!.join('、')}。`);
  const author = authorKey(input.author);
  const normalized: ReportInput = { ...input, author, week };
  const rpath = reportPath(author, week);
  const lower = new Set([...vault.keys()].map(k => k.toLowerCase()));
  if (lower.has(rpath.toLowerCase())) throw new ReportError('report-exists', `「${rpath}」已存在。本版本只支持首次保存,请在 Obsidian 里直接编辑它。`);

  const deals = listDeals(vault);
  const taken = existingEventIds(vault);
  const source = rpath.replace(/\.md$/, '');
  const items = input.rows.map(r => ({
    id: newEventId(taken, lower, random), dealId: r.dealId, dealName: deals.find(d => d.id === r.dealId)!.name,
    type: r.type, text: r.text.trim(), day: r.day,
  }));
  const writes: Write[] = items.map(i => ({
    path: `${FOLDERS.events}/${i.id}.md`,
    content: serializeFrontmatter({
      event_id: i.id, deal_id: i.dealId, engagement_id: null, type: i.type, week, day: i.day, author, source,
    }) + `${oneLine(i.text)}\n`,
  }));
  writes.push({ path: rpath, content: renderReport(normalized, items, deals) });
  const plan: SavePlan = {
    add: items.map(({ id, dealName, type, text, day }) => ({ id, dealName, type, text, day })),
    keep: [], remove: [], files: [rpath],
  };
  return { writes, plan };
}
