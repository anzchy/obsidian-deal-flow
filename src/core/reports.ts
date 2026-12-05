import { parseFrontmatter, serializeFrontmatter } from './frontmatter';
import { listDeals, type Deal } from './deals';
import { attributableEngagements, listEngagements, type Engagement } from './engagements';
import { describeStageChange, resolveStageChange, stageChangeEdits, stageEventFields, type NoteEdit, type StageChange, type StageChangeInput } from './stages';
import { FOLDERS } from './paths';
import { addDays, authorKey, isValidDate, isoWeekKey, mondayOf, reportPath } from './weeks';
import type { VaultFiles, Write } from './bases';

export type EventType = '进展' | '决策' | '待办';
export const EVENT_TYPES: readonly EventType[] = ['进展', '决策', '待办'];

/** 「仅项目」:这条记录只属于项目,不归属任何跟进(哨兵值,不会与跟进 ID 重复)。 */
export const PROJECT_ONLY = 'project-only';

/**
 * 周报表格里的一行。engagementId 为空表示「没选」:项目恰有一条可归属跟进时自动归到它,
 * 没有时只属于项目,有多条时必须选;PROJECT_ONLY 表示明确选了「仅项目」。
 */
export interface Row { dealId: string; type: EventType; text: string; day: string; engagementId?: string; /** 决策可附阶段变化(WEEK-05);必须指向一条跟进 */ stage?: StageChangeInput }
export interface ReportInput { author: string; week: string; rows: readonly Row[] }

/** 预览里的 id 只是这次构建时随机生成的占位,保存时会重新生成;预览界面不应展示它。 */
export interface PlanItem { id: string; dealName: string; type: EventType; text: string; day: string }
/** 保存预览:将新增 / 保留 / 移除的事件,以及将写入的文件。 */
/** files 只列保存时**确定**会写入的文件(周报路径);事件笔记的编号在每次构建时随机生成,预览里不承诺具体文件名。 */
export interface SavePlan { add: PlanItem[]; keep: PlanItem[]; remove: PlanItem[]; files: string[]; /** 将改动的跟进(有阶段变化时才出现),例如「示例项目甲 · 主基金:初聊 → 深入」 */ changes?: string[] }

export type ReportErrorCode = 'rows-invalid' | 'empty' | 'report-exists' | 'id-exhausted';
export class ReportError extends Error {
  constructor(public readonly code: ReportErrorCode, message: string) { super(message); this.name = 'ReportError'; }
}

const ID_RE = /<!-- ev:(ev-[0-9a-f]+) -->/;

/** 一行记录归属到哪条跟进:返回跟进 ID(null 表示只属于项目),或还差什么。归属永远由人选择或唯一时自动,不做任何模糊匹配。 */
export function resolveEngagement(es: readonly Engagement[], row: Row): { id: string | null } | { problem: string } {
  const options = attributableEngagements(es, row.dealId);
  const chosen = row.engagementId ?? '';
  if (chosen === PROJECT_ONLY) return { id: null };
  if (chosen === '') {
    if (options.length > 1) return { problem: '请选跟进或「仅项目」' };
    return { id: options[0]?.id ?? null };
  }
  const hit = options.find(e => e.id === chosen);
  return hit ? { id: hit.id } : { problem: '这条跟进不属于这个项目或已结束' };
}

const hasStageChange = (r: Row): boolean => r.stage !== undefined && ((r.stage.toStage ?? '') !== '' || (r.stage.outcome ?? '') !== '' || (r.stage.reason ?? '').trim() !== '');

/** 一行附了阶段变化时还差什么:只有决策可以附;必须指向一条跟进;变化本身合法;同一条跟进一份周报只能变一次。 */
function stageProblems(r: Row, engagementId: string | null, es: readonly Engagement[], changed: Set<string>): string[] {
  if (r.type !== '决策') return ['只有「决策」可以附阶段变化'];
  if (engagementId === null) return ['阶段变化必须指向一条跟进(不能选「仅项目」或没有跟进)'];
  const e = es.find(x => x.id === engagementId);
  if (!e) return ['找不到这条跟进'];
  if (changed.has(engagementId)) return ['同一条跟进在一份周报里只能有一次阶段变化'];
  changed.add(engagementId);
  const res = resolveStageChange(e, r.stage ?? {});
  return 'problem' in res ? [res.problem] : [];
}

/** 逐行校验,返回每行还差什么(空数组表示该行没问题)。 */
export function validateRows(vault: VaultFiles, rows: readonly Row[], week: string): string[][] {
  const ids = new Set(listDeals(vault).map(d => d.id));
  const engagements = listEngagements(vault);
  const days = isValidDate(week) ? new Set([0, 1, 2, 3, 4, 5, 6].map(k => addDays(week, k))) : new Set<string>();
  const changed = new Set<string>(); // 本份周报里已经有阶段变化的跟进:同一条跟进一份周报只能变一次
  return rows.map(r => {
    const p: string[] = [];
    if (!EVENT_TYPES.includes(r.type)) p.push('类型无效');
    if (r.dealId === '') p.push('请选公司');
    else if (!ids.has(r.dealId)) p.push('找不到这个项目');
    else {
      const a = resolveEngagement(engagements, r);
      if ('problem' in a) p.push(a.problem);
      else if (hasStageChange(r)) p.push(...stageProblems(r, a.id, engagements, changed));
    }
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
export function buildSave(vault: VaultFiles, input: ReportInput, random: () => string): { writes: Write[]; plan: SavePlan; edits: NoteEdit[] } {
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
  const engagements = listEngagements(vault);
  const items = input.rows.map(r => {
    const engagementId = (resolveEngagement(engagements, r) as { id: string | null }).id; // 上面已校验过,不会是 problem
    const e = engagementId === null ? undefined : engagements.find(x => x.id === engagementId);
    const res = hasStageChange(r) && e ? resolveStageChange(e, r.stage ?? {}) : null;
    return {
      id: newEventId(taken, lower, random), dealId: r.dealId, dealName: deals.find(d => d.id === r.dealId)!.name,
      type: r.type, text: r.text.trim(), day: r.day, engagementId,
      change: res && 'change' in res ? res.change : null as StageChange | null, // 已校验过,不会是 problem
    };
  });
  const writes: Write[] = items.map(i => ({
    path: `${FOLDERS.events}/${i.id}.md`,
    content: serializeFrontmatter({
      event_id: i.id, deal_id: i.dealId, engagement_id: i.engagementId, type: i.type, week, day: i.day, author,
      source: `[[${source}]]`, // 带链接,时间线里点一下就能跳回周报原文
      ...(i.change ? stageEventFields(i.change) : {}), // 带阶段变化的决策:记下变化前后与原因,这样的事件不可删除
    }) + `${oneLine(i.text)}\n`,
  }));
  writes.push({ path: rpath, content: renderReport(normalized, items, deals) });
  // 阶段变化:改跟进笔记与项目摘要(同一项目有多条变化时,摘要要把它们都算进去)
  const edits: NoteEdit[] = [];
  const changes: string[] = [];
  let working = engagements;
  for (const i of items) {
    if (!i.change || i.engagementId === null) continue;
    const e = working.find(x => x.id === i.engagementId)!;
    const deal = deals.find(d => d.id === i.dealId)!;
    edits.push(...stageChangeEdits(working, e, i.change, deal.path));
    changes.push(`${i.dealName} · ${e.fund}:${i.change.kind === 'outcome' ? `${i.change.from} → 结局「${i.change.outcome}」` : `${i.change.from} → ${i.change.toStage}`}`);
    working = working.map(x => (x.id === e.id ? { ...x, stage: i.change!.kind === 'outcome' ? null : i.change!.toStage, outcome: i.change!.kind === 'outcome' ? i.change!.outcome : null } : x));
  }
  const plan: SavePlan = {
    add: items.map(({ id, dealName, type, text, day }) => ({ id, dealName, type, text, day })),
    keep: [], remove: [], files: [rpath],
    ...(changes.length > 0 ? { changes } : {}),
  };
  return { writes, plan, edits: mergeEdits(edits) };
}

/** 同一篇笔记的多次修改合并成一次(同一项目有几条阶段变化时,项目笔记只改一次摘要,取最后一次算出的值;guards 保留第一次的)。 */
function mergeEdits(edits: readonly NoteEdit[]): NoteEdit[] {
  const byPath = new Map<string, NoteEdit>();
  for (const e of edits) {
    const prev = byPath.get(e.path);
    if (!prev) { byPath.set(e.path, { ...e, guards: [...e.guards], patches: [...e.patches] }); continue; }
    prev.guards.push(...e.guards);
    for (const p of e.patches) {
      const i = prev.patches.findIndex(x => x.key === p.key);
      if (i === -1) prev.patches.push(p); else prev.patches[i] = p;
    }
  }
  return [...byPath.values()];
}

export interface StageDecisionInput { engagementId: string; change: StageChangeInput; author: string; day: string; text?: string }

/**
 * 单独记录一次阶段变化(不经周报):一条「决策」事件 + 跟进笔记与项目摘要的修改。校验与周报里的阶段变化完全相同。
 * 事件没有 source(它不属于任何周报)。核心不读系统时钟,日期由调用方给。
 */
export function buildStageDecision(vault: VaultFiles, input: StageDecisionInput, random: () => string): { writes: Write[]; edits: NoteEdit[]; change: StageChange; summary: string } {
  if (!isValidDate(input.day)) throw new ReportError('rows-invalid', '日期无效。');
  const author = authorKey(input.author); // 空作者在这里抛错
  const engagements = listEngagements(vault);
  const e = engagements.find(x => x.id === input.engagementId);
  if (!e) throw new ReportError('rows-invalid', '找不到这条跟进,请重新选择。');
  const deal = listDeals(vault).find(d => d.id === e.dealId);
  if (!deal) throw new ReportError('rows-invalid', '这条跟进指向的项目不存在。');
  const res = resolveStageChange(e, input.change);
  if ('problem' in res) throw new ReportError('rows-invalid', res.problem);
  const week = mondayOf(input.day);
  const id = newEventId(existingEventIds(vault), new Set([...vault.keys()].map(k => k.toLowerCase())), random);
  const body = oneLine(input.text ?? '') || describeStageChange(res.change);
  const content = serializeFrontmatter({
    event_id: id, deal_id: e.dealId, engagement_id: e.id, type: '决策', week, day: input.day, author, ...stageEventFields(res.change),
  }) + `${body}\n`;
  const summary = res.change.kind === 'outcome' ? `${res.change.from} → 结局「${res.change.outcome}」` : `${res.change.from} → ${res.change.toStage}`;
  return {
    writes: [{ path: `${FOLDERS.events}/${id}.md`, content }],
    edits: stageChangeEdits(engagements, e, res.change, deal.path),
    change: res.change,
    summary: `${deal.name} · ${e.fund}:${summary}`,
  };
}
