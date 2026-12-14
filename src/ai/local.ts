/**
 * 不联网的本机整理(#97 AC-2、#99 AC-1/AC-2 的本机核对部分):相对日期按参考日期解析、在本机按正式名与别名匹配公司、
 * 把原文按行拆成待核对的周报草稿。AI 关闭、没有 key、离线时这是唯一的整理方式;AI 整理的结果也用这里的函数复核。
 * 本模块不引用 obsidian,只读入参,不读 vault。
 */
import type { Deal } from '../core/deals';
import type { EventType, Row } from '../core/reports';
import { addDays, isValidDate, mondayOf } from '../core/weeks';
import type { ReportSeed } from './seed';

const WEEKDAY: Record<string, number> = { 一: 0, 二: 1, 三: 2, 四: 3, 五: 4, 六: 5, 日: 6, 天: 6 };
const RELATIVE: Record<string, number> = { 大前天: -3, 前天: -2, 昨天: -1, 昨日: -1, 今天: 0, 今日: 0, 明天: 1, 明日: 1, 后天: 2, 大后天: 3 };
const WEEK_SHIFT: Record<string, number> = { 上上: -14, 上: -7, 本: 0, 这: 0, 下: 7, 下下: 14 };
const pad = (n: number) => String(n).padStart(2, '0');

/** 文中出现的日期(相对日期按参考日期换算),去重后按出现先后。无法成立的日期(2 月 30 日)不计入。 */
export function resolveDates(text: string, refDay: string): string[] {
  if (!isValidDate(refDay)) return [];
  const found: Array<{ at: number; day: string }> = [];
  const push = (at: number, day: string) => { if (isValidDate(day)) found.push({ at, day }); };
  for (const m of text.matchAll(/大前天|大后天|前天|昨天|昨日|今天|今日|明天|明日|后天/g)) push(m.index!, addDays(refDay, RELATIVE[m[0]]!));
  for (const m of text.matchAll(/(上上|下下|上|下|本|这)?(?:周|星期|礼拜)([一二三四五六日天])/g)) {
    push(m.index!, addDays(mondayOf(refDay), WEEK_SHIFT[m[1] ?? '本']! + WEEKDAY[m[2]!]!));
  }
  for (const m of text.matchAll(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})[日号]?/g)) push(m.index!, `${m[1]}-${pad(+m[2]!)}-${pad(+m[3]!)}`);
  for (const m of text.matchAll(/(?<![\d年/.-])(\d{1,2})月(\d{1,2})[日号]/g)) push(m.index!, `${refDay.slice(0, 4)}-${pad(+m[1]!)}-${pad(+m[2]!)}`);
  const seen = new Set<string>();
  return found.sort((a, b) => a.at - b.at).map(f => f.day).filter(d => !seen.has(d) && (seen.add(d), true));
}

const fold = (s: string) => s.normalize('NFKC').toLowerCase();

/** 文中提到的已知公司(正式名或别名,忽略大小写与全半角)。长名优先,一段文字只算给一家(「星河」不会再从「星河科技」里匹配)。 */
export function mentionedDeals(text: string, deals: readonly Deal[]): Deal[] {
  const byName = new Map<string, Deal[]>();
  for (const d of deals) for (const raw of [d.name, ...d.aliases]) {
    const n = fold(raw.trim());
    if (n && !(byName.get(n) ?? []).includes(d)) byName.set(n, [...(byName.get(n) ?? []), d]);
  }
  let hay = fold(text);
  const hit: Deal[] = [];
  for (const n of [...byName.keys()].sort((a, b) => b.length - a.length)) {
    if (!hay.includes(n)) continue;
    hay = hay.split(n).join('\u0000'.repeat(n.length));
    // 同一个名字属于多家(一家的别名恰是另一家的正式名):都算提到,交给用户选
    for (const d of byName.get(n)!) if (!hit.includes(d)) hit.push(d);
  }
  return hit;
}

/** 按名称在本机找一家公司:正式名或别名完全一致(忽略大小写、全半角与首尾空白);对不上或对上多家返回 null。 */
export function findDealByName(name: string, deals: readonly Deal[]): Deal | null {
  const want = fold(name.trim());
  if (!want) return null;
  const hits = deals.filter(d => [d.name, ...d.aliases].some(n => fold(n.trim()) === want));
  return hits.length === 1 ? hits[0]! : null;
}

const PREFIXES: Array<[RegExp, EventType | '公司事务']> = [
  [/^(?:公司事务|事务)\s*[::]\s*/, '公司事务'], [/^(?:待办|todo)\s*[::]?\s*/i, '待办'], [/^(?:决策|决定)\s*[::]\s*/, '决策'], [/^进展\s*[::]\s*/, '进展'],
];

/**
 * 手动整理:一行一条。行首写「待办:」「决策:」「公司事务:」可指定类型,否则记为进展;
 * 只提到一家已知公司时自动选上,提到零家或多家时留空,由用户在周报表格里选或新建;
 * 日期:行内第一个落在目标周内的日期作记录日,否则用参考日期;待办提到的晚于参考日期的日期作为计划日。
 * 不推断阶段变化,不新建公司。
 */
export function manualSeed(text: string, refDay: string, deals: readonly Deal[]): ReportSeed {
  const week = mondayOf(refDay);
  const rows: Row[] = [], hints: string[] = [], affairs: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim().replace(/^(?:[-*•·]|\d+[.、)])\s*/, '');
    if (!line) continue;
    let kind: EventType | '公司事务' = '进展';
    for (const [re, k] of PREFIXES) if (re.test(line)) { kind = k; line = line.replace(re, ''); break; }
    if (!line) continue;
    if (kind === '公司事务') { affairs.push(line); continue; }
    const found = mentionedDeals(line, deals);
    const dates = resolveDates(line, refDay);
    const inWeek = dates.find(d => mondayOf(d) === week && d <= refDay);
    const row: Row = { dealId: found.length === 1 ? found[0]!.id : '', type: kind, text: line, day: inWeek ?? refDay };
    const later = dates.find(d => d > refDay);
    if (kind === '待办' && later) row.plannedDay = later;
    rows.push(row);
    hints.push(found.length > 1 ? `提到多家:${found.map(d => d.name).join('、')}` : found.length === 0 ? '没有认出公司' : '');
  }
  return { rows, affairs, hints, source: '手动整理' };
}
