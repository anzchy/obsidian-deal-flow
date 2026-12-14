/**
 * #99 AI 整理的本机部分:模型返回只当**不可信草稿**。这里校验结构、换回代号、在本机匹配公司、按参考日期核对日期、
 * 标出歧义与可能虚构的内容,生成逐条可改、可排除的待核对条目;最后只把用户留下的条目交给「写周报」。
 * 模型输出不触发任何工具、不写任何文件、不新建公司;阶段与结局建议默认不采用。本模块不引用 obsidian。
 */
import type { Deal } from '../core/deals';
import type { EventType, Row } from '../core/reports';
import { OUTCOMES, STAGES } from '../core/stages';
import { isValidDate, mondayOf } from '../core/weeks';
import { AiError } from './client';
import { findDealByName, mentionedDeals, resolveDates } from './local';
import { codeOwner, restore, type Redaction } from './redact';
import type { ReportSeed } from './seed';

export type ItemKind = EventType | '公司事务';
export const ITEM_KINDS: readonly ItemKind[] = ['进展', '决策', '待办', '公司事务'];
export interface StageSuggestion { toStage?: string; outcome?: string; reason?: string }

export interface DraftItem {
  id: string;
  /** 用户可排除;默认留下 */ include: boolean;
  kind: ItemKind;
  /** 本机匹配到的公司;'' 表示未选(未匹配或提到多家) */ dealId: string;
  /** 模型给的公司称呼(代号已换回),给用户核对用 */ company: string;
  /** 一个称呼对上多家时的候选 */ candidates: string[];
  text: string; day: string; plannedDay: string;
  /** 模型的阶段建议;只有用户勾选 acceptStage 且类型是决策时才带进周报 */ stage: StageSuggestion | null; acceptStage: boolean;
  /** 模型摘录的原文片段(代号已换回) */ quote: string;
  /** 模型自己标注的拿不准之处 */ note: string;
  /** 整理时摘录能否在原文里找到(忽略标点与空白;代号换回后的写法也算) */ quoteFound: boolean;
}

const MAX_ITEMS = 50;
const str = (v: unknown, max: number): string => typeof v === 'string' ? v.trim().slice(0, max) : '';
let seq = 0;
const newId = () => `ai-${Date.now().toString(36)}-${(seq++).toString(36)}`;

const squash = (s: string) => s.normalize('NFKC').replace(/[\s,,。.;;::!!??、"“”'‘’()()]/g, '');

function stripFence(s: string): string {
  const t = s.trim();
  const m = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  return m ? m[1]! : t;
}

export interface ParseContext { redaction: Redaction | null; deals: readonly Deal[]; refDay: string; /** 用户的原文(未脱敏) */ original: string }

/** 解析模型文字。整体不是约定的 JSON 时抛 AiError('format');单条无效的丢弃并计数。 */
export function parseItems(content: string, ctx: ParseContext): { items: DraftItem[]; dropped: number } {
  let v: unknown;
  try { v = JSON.parse(stripFence(content)); } catch { throw new AiError('format', '模型返回的不是约定的 JSON,没有生成任何条目。可以重新整理,或改用「按行整理到周报(离线)」。'); }
  const list = Array.isArray(v) ? v : (v as { items?: unknown } | null)?.items;
  if (!Array.isArray(list)) throw new AiError('format', '模型返回里没有 items 列表,没有生成任何条目。可以重新整理,或改用离线整理。');
  const back = (s: string) => restore(s, ctx.redaction);
  const bases = [ctx.original, ctx.redaction ? restore(ctx.redaction.text, ctx.redaction) : ctx.original].map(squash);
  const items: DraftItem[] = [];
  let dropped = Math.max(0, list.length - MAX_ITEMS);
  for (const raw of list.slice(0, MAX_ITEMS)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { dropped++; continue; }
    const r = raw as Record<string, unknown>;
    const text = back(str(r.text, 500));
    if (!text) { dropped++; continue; }
    const notes: string[] = [];
    let kind = r.kind as ItemKind;
    if (!ITEM_KINDS.includes(kind)) { notes.push(`类型「${str(r.kind, 20)}」无法识别,先记为进展`); kind = '进展'; }
    const rawCompany = str(r.company, 100);
    const company = back(rawCompany);
    let dealId = '', candidates: string[] = [];
    if (kind !== '公司事务') {
      const owner = codeOwner(rawCompany, ctx.redaction);
      const ids = owner ? owner.dealIds
        : company ? (findDealByName(company, ctx.deals) ? [findDealByName(company, ctx.deals)!.id] : mentionedDeals(company, ctx.deals).map(d => d.id))
        : mentionedDeals(text, ctx.deals).map(d => d.id);
      if (ids.length === 1) dealId = ids[0]!; else candidates = ids;
    }
    const quote = back(str(r.quote, 500));
    let day = str(r.day, 10);
    if (!isValidDate(day)) {
      if (day) notes.push(`模型给的日期「${day}」无效`);
      day = resolveDates(quote || text, ctx.refDay)[0] ?? ctx.refDay;
    }
    const planned = str(r.plannedDay, 10);
    const plannedDay = kind === '待办' && isValidDate(planned) ? planned : '';
    let stage: StageSuggestion | null = null;
    const s = r.stage as Record<string, unknown> | null | undefined;
    if (s && typeof s === 'object') {
      const to = str(s.to ?? s.toStage, 10), outcome = str(s.outcome, 10), reason = back(str(s.reason, 200));
      if ((STAGES as readonly string[]).includes(to)) stage = { toStage: to };
      else if ((OUTCOMES as readonly string[]).includes(outcome)) stage = { outcome, ...(reason ? { reason } : {}) };
      else if (to || outcome) notes.push(`阶段建议「${to || outcome}」不是有效的阶段或结局,已忽略`);
    }
    const note = [back(str(r.note, 300)), ...notes].filter(Boolean).join(';');
    const quoteFound = quote !== '' && bases.some(b => b.includes(squash(quote)));
    items.push({ id: newId(), include: true, kind, dealId, company, candidates, text, day, plannedDay, stage, acceptStage: false, quote, note, quoteFound });
  }
  return { items, dropped };
}

/** 每条待核对条目的提示:未选公司、跨周、日期与原文对不上、原文找不到、重复、歧义。只提示,不改条目。 */
export function itemFlags(item: DraftItem, all: readonly DraftItem[], ctx: { refDay: string; deals: readonly Deal[] }): string[] {
  const f: string[] = [];
  const week = mondayOf(ctx.refDay);
  if (item.kind !== '公司事务' && !item.dealId) {
    f.push(item.candidates.length > 1
      ? `「${item.company || '这条'}」对上多家公司,请选一家`
      : `没有匹配到公司${item.company ? `「${item.company}」` : ''}:请手选;新公司请在周报里用「新建项目」显式新建`);
  }
  if (item.dealId && !ctx.deals.some(d => d.id === item.dealId)) f.push('所选公司已不存在,请重新选择');
  if (!isValidDate(item.day)) f.push('日期无效');
  else if (mondayOf(item.day) !== week) f.push(`跨周:${item.day} 不在目标周(${week} 起),请改日期或排除这条`);
  if (item.kind === '待办' && item.plannedDay && isValidDate(item.day) && item.plannedDay < item.day) f.push('计划日期早于记录日');
  if (!item.quote) f.push('没有原文摘录,请核对是否有原文依据');
  else if (!item.quoteFound) f.push('原文里找不到这句摘录,请核对内容是否被改写或虚构');
  else {
    const dates = resolveDates(item.quote, ctx.refDay);
    if (dates.length > 1) f.push(`原文这句提到多个日期(${dates.join('、')}),请核对`);
    else if (dates.length === 1 && item.kind !== '待办' && dates[0] !== item.day) f.push(`日期与原文按参考日期算出的 ${dates[0]} 不一致`);
    else if (dates.length === 1 && item.kind === '待办' && dates[0] !== item.day && dates[0] !== item.plannedDay) f.push(`日期与原文按参考日期算出的 ${dates[0]} 不一致`);
  }
  if (item.stage && item.kind !== '决策') f.push('阶段建议只能附在决策上;要采用请把类型改成决策');
  const twin = all.findIndex(o => o !== item && o.include && o.kind === item.kind && o.dealId === item.dealId && squash(o.text) === squash(item.text));
  if (item.include && twin >= 0 && twin < all.indexOf(item)) f.push(`与第 ${twin + 1} 条重复`);
  if (item.note) f.push(`模型标注:${item.note}`);
  return f;
}

/** 只把留下的条目交给「写周报」:公司事务进公司事务,阶段建议只有勾选且是决策时才带上。不带事件 ID,不会新建公司。 */
export function itemsToSeed(items: readonly DraftItem[], deals: readonly Deal[]): ReportSeed {
  const rows: Row[] = [], hints: string[] = [], affairs: string[] = [];
  for (const it of items) {
    if (!it.include) continue;
    if (it.kind === '公司事务') { affairs.push(it.text); continue; }
    const dealId = deals.some(d => d.id === it.dealId) ? it.dealId : '';
    const row: Row = { dealId, type: it.kind, text: it.text, day: it.day };
    if (it.kind === '待办' && isValidDate(it.plannedDay)) row.plannedDay = it.plannedDay;
    if (it.kind === '决策' && it.acceptStage && it.stage) row.stage = { ...it.stage, reason: it.stage.reason ?? '' };
    rows.push(row);
    hints.push(dealId ? '' : `${it.company ? `没有匹配到公司「${it.company}」` : '没有选公司'},请选公司或用「新建项目」`);
  }
  return { rows, hints, affairs, source: 'AI 整理' };
}

/** 读回本机暂存的条目:结构不对的丢弃(本机数据也不盲信)。 */
export function reviveItems(raw: unknown): DraftItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is DraftItem => !!x && typeof x === 'object'
    && typeof x.id === 'string' && typeof x.include === 'boolean' && ITEM_KINDS.includes(x.kind) && typeof x.dealId === 'string'
    && typeof x.company === 'string' && Array.isArray(x.candidates) && typeof x.text === 'string' && typeof x.day === 'string'
    && typeof x.plannedDay === 'string' && typeof x.acceptStage === 'boolean' && typeof x.quote === 'string' && typeof x.note === 'string' && typeof x.quoteFound === 'boolean'
    && (x.stage === null || typeof x.stage === 'object'));
}
