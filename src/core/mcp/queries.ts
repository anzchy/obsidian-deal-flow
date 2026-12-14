/**
 * 本地 MCP 的只读查询:全部是纯函数,输入是外壳读出的 vault 文件快照。
 * 只返回最小必要字段(ID、名称、类型、日期、截断后的正文),数量有上限,不返回文件路径、不提供按路径读取或整库导出。
 */
import type { VaultFiles } from '../bases';
import { checkNewDeal, listDeals, suggestDeals, type Deal } from '../deals';
import { listEngagements } from '../engagements';
import { parseFrontmatter } from '../frontmatter';
import { FOLDERS } from '../paths';
import { EVENT_TYPES, loadReport, PROJECT_ONLY, type EventType } from '../reports';
import { meetingRollup } from '../rollup';
import { staleEngagements } from '../activity';
import { readTodos } from '../todo-state';
import { isProtectedEvent } from '../stages';
import { addDays, isoWeekKey, isValidDate, mondayOf } from '../weeks';
import { clip } from './protocol';

export class McpQueryError extends Error {
  constructor(message: string) { super(message); this.name = 'McpQueryError'; }
}

const MAX_SPAN_DAYS = 366;
const DEFAULT_SPAN_DAYS = 90;
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const cap = (n: unknown, def: number, max: number): number => (typeof n === 'number' && Number.isInteger(n) && n >= 1 ? Math.min(n, max) : def);
const dealBrief = (d: Deal) => ({ dealId: d.id, name: d.name, aliases: d.aliases.slice(0, 5), ...(d.sector ? { sector: d.sector } : {}) });

function findDeal(files: VaultFiles, dealId: string): Deal {
  const hits = listDeals(files).filter(d => d.id === dealId);
  if (hits.length > 1) throw new McpQueryError('这个项目 ID 对应多篇项目笔记,请先在 Obsidian 里核对。');
  if (!hits[0]) throw new McpQueryError('找不到这个项目 ID,请先用 deal_flow_search_deals 查。');
  return hits[0];
}

function day(value: unknown, what: string): string {
  if (typeof value !== 'string' || !isValidDate(value)) throw new McpQueryError(`${what}不是有效日期(YYYY-MM-DD)`);
  return value;
}

export function searchDeals(files: VaultFiles, args: { query: string; limit?: number }) {
  const n = cap(args.limit, 10, 20);
  const hits = suggestDeals(listDeals(files), args.query);
  return {
    total: hits.length, truncated: hits.length > n,
    deals: hits.slice(0, n).map(h => ({ ...dealBrief(h.deal), matchedBy: h.via === 'alias' ? `别名:${h.alias}` : '正式名' })),
  };
}

export function checkDuplicateDeal(files: VaultFiles, args: { name: string }) {
  const dup = checkNewDeal(files, args.name);
  return { duplicates: dup.slice(0, 10).map(dealBrief), canCreate: dup.length === 0 };
}

interface EventBrief {
  eventId: string; type: EventType; day: string; author: string | null; engagementId: string | null;
  text: string; plannedDay?: string; completedDay?: string; stageChange?: string;
}

function eventsOf(files: VaultFiles, dealId: string): EventBrief[] {
  const out: EventBrief[] = [];
  for (const [path, raw] of files) {
    if (!path.startsWith(`${FOLDERS.events}/`) || !path.endsWith('.md')) continue;
    const { data, body } = parseFrontmatter(raw);
    if (data.deal_id !== dealId) continue;
    const id = text(data.event_id), d = text(data.day);
    if (!id || !d || !isValidDate(d) || !EVENT_TYPES.includes(data.type as EventType)) continue;
    const eng = text(data.engagement_id);
    const planned = text(data.planned_day), done = text(data.completed_day);
    const to = text(data.stage_to), outcome = text(data.outcome);
    out.push({
      eventId: id, type: data.type as EventType, day: d, author: text(data.author), engagementId: eng,
      text: clip(body),
      ...(planned ? { plannedDay: planned } : {}), ...(done ? { completedDay: done } : {}),
      ...(isProtectedEvent(data) ? { stageChange: outcome ? `结局:${outcome}` : to ? `${text(data.stage_from) ?? '?'} → ${to}` : '阶段字段不完整' } : {}),
    });
  }
  return out.sort((a, b) => b.day.localeCompare(a.day) || a.eventId.localeCompare(b.eventId));
}

export function dealTimeline(files: VaultFiles, args: { dealId: string; from?: string; to?: string; limit?: number }, today: string) {
  const deal = findDeal(files, args.dealId);
  const to = args.to !== undefined ? day(args.to, '结束日') : today;
  const from = args.from !== undefined ? day(args.from, '起始日') : addDays(to, -DEFAULT_SPAN_DAYS);
  if (from > to) throw new McpQueryError('起始日晚于结束日');
  if (from < addDays(to, -MAX_SPAN_DAYS)) throw new McpQueryError(`日期范围最长 ${MAX_SPAN_DAYS} 天,请缩小范围`);
  const n = cap(args.limit, 20, 50);
  const inRange = eventsOf(files, deal.id).filter(e => e.day >= from && e.day <= to);
  const engagements = listEngagements(files).filter(e => e.dealId === deal.id)
    .sort((a, b) => a.started.localeCompare(b.started) || a.id.localeCompare(b.id))
    .map(e => ({ engagementId: e.id, fund: e.fund, stage: e.outcome ? null : e.stage, outcome: e.outcome, started: e.started }));
  const open = readTodos(files).todos.filter(t => t.dealId === deal.id && !t.completedDay)
    .sort((a, b) => (a.plannedDay ?? '9999').localeCompare(b.plannedDay ?? '9999') || a.id.localeCompare(b.id));
  return {
    deal: dealBrief(deal), range: { from, to }, engagements,
    events: inRange.slice(0, n), eventsTotal: inRange.length, truncated: inRange.length > n,
    openTodos: open.slice(0, 20).map(t => ({ todoId: t.id, text: clip(t.text), day: t.day, plannedDay: t.plannedDay, author: t.author, engagementId: t.engagementId })),
  };
}

export function readReport(files: VaultFiles, args: { author: string; week: string }) {
  const week = mondayOf(day(args.week, '周'));
  const loaded = loadReport(files, args.author, week);
  if (!loaded) return { found: false, author: args.author.trim(), week, isoWeek: isoWeekKey(week) };
  const names = new Map(listDeals(files).map(d => [d.id, d.name]));
  return {
    found: true, author: loaded.snapshot.author, week, isoWeek: isoWeekKey(week),
    rows: loaded.rows.map(r => ({
      eventId: r.eventId!, dealId: r.dealId, dealName: names.get(r.dealId) ?? r.dealId, type: r.type, day: r.day,
      engagementId: r.engagementId === PROJECT_ONLY ? null : (r.engagementId ?? null), text: clip(r.text),
      ...(r.plannedDay ? { plannedDay: r.plannedDay } : {}), ...(r.locked ? { locked: true } : {}),
    })),
    affairs: loaded.affairs.map(a => clip(a)),
  };
}

export function meetingWeek(files: VaultFiles, args: { week: string; limit?: number }) {
  const r = meetingRollup(files, day(args.week, '周'));
  const n = cap(args.limit, 50, 100);
  let left = n, total = 0;
  const projects = r.projects.map(p => {
    total += p.items.length;
    const items = p.items.slice(0, Math.max(0, left)).map(i => ({
      eventId: i.eventId, author: i.author, type: i.type, day: i.day, fund: i.fund, text: clip(i.text), ...(i.change ? { stageChange: i.change } : {}),
    }));
    left -= items.length;
    return { dealId: p.dealId, name: p.name, items };
  }).filter(p => p.items.length > 0);
  return {
    week: r.week, isoWeek: r.isoWeek,
    reports: r.reports.map(x => ({ author: x.author, records: x.records, affairs: x.affairs, hasProblem: x.problems > 0 })),
    projects, itemsTotal: total, truncated: total > n,
    affairs: r.affairs.slice(0, 30).map(a => ({ author: a.author, text: clip(a.text) })),
    problems: r.problems.length,
  };
}

export function overdue(files: VaultFiles, args: { author?: string; limit?: number }, today: string) {
  const n = cap(args.limit, 20, 50);
  const names = new Map(listDeals(files).map(d => [d.id, d.name]));
  const author = args.author?.trim() ?? '';
  const todos = readTodos(files).todos
    .filter(t => !t.completedDay && t.plannedDay !== null && t.plannedDay < today && (!author || t.author === author))
    .sort((a, b) => a.plannedDay!.localeCompare(b.plannedDay!) || a.id.localeCompare(b.id));
  const stale = staleEngagements(files, today);
  return {
    today,
    overdueTodos: todos.slice(0, n).map(t => ({ todoId: t.id, dealId: t.dealId, dealName: names.get(t.dealId) ?? t.dealId, text: clip(t.text), plannedDay: t.plannedDay, author: t.author })),
    overdueTotal: todos.length,
    staleEngagements: stale.slice(0, n).map(s => ({
      engagementId: s.engagement.id, dealId: s.engagement.dealId, dealName: names.get(s.engagement.dealId) ?? s.engagement.dealId,
      fund: s.engagement.fund, stage: s.engagement.stage, lastActivity: s.lastActivity, staleDays: s.staleDays,
    })),
    staleTotal: stale.length,
  };
}

/** 按工具名分派只读查询。参数已按 protocol 的规则校验过。 */
export function runQuery(tool: string, files: VaultFiles, args: Record<string, unknown>, today: string): unknown {
  switch (tool) {
    case 'deal_flow_search_deals': return searchDeals(files, args as { query: string; limit?: number });
    case 'deal_flow_check_new_deal': return checkDuplicateDeal(files, args as { name: string });
    case 'deal_flow_deal_timeline': return dealTimeline(files, args as { dealId: string }, today);
    case 'deal_flow_read_report': return readReport(files, args as { author: string; week: string });
    case 'deal_flow_meeting_week': return meetingWeek(files, args as { week: string });
    case 'deal_flow_overdue': return overdue(files, args as { author?: string }, today);
    default: throw new McpQueryError('不认识的查询');
  }
}
