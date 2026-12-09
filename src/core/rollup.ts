import { parseFrontmatter, type Frontmatter } from './frontmatter';
import { dealLabels, listDeals, type Deal } from './deals';
import { listEngagements } from './engagements';
import { firstDifference, oneLine, parseBody, renderBody, sourcePointsTo, type BodyGroup } from './report-format';
import { EVENT_TYPES, type EventType } from './reports';
import { isProtectedEvent } from './stages';
import { FOLDERS } from './paths';
import { isoWeekKey, isValidDate, mondayOf } from './weeks';
import type { VaultFiles } from './bases';

/**
 * 例会汇总(VIEW-08):把某一周所有人的周报按项目合并,只读,现读现算,不写任何文件、不存派生属性。
 *
 * 口径(经 Codex 评审,2026-12-08):
 * - **来源是周报**:这一周的每篇周报(周报目录、type weekly、week 为周一),正文里列出的记录 ID 决定收哪些记录、按什么顺序;
 *   记录的内容、类型、日期、项目、跟进取自事件笔记。所以周报里删掉了但事件还残留的不会混进来;用「更改跟进阶段」单独记录、
 *   不来自任何周报的决策也不在这里(界面上说明)。
 * - **能确认的照常显示,确认不了的移出正常列表并报告**:列出的 ID 找不到事件、有几篇同 ID 的事件、事件的来源/作者/周对不上、
 *   类型或日期无效、同一 ID 在一篇周报里列了两次、事件说来自这篇却没被列出、周报正文有插件之外的改动——都进 problems(带路径),
 *   界面标「汇总不完整」。一篇坏周报不让整个汇总看不到。
 * - **项目按 deal_id 分组**,显示现名(同名的加文件名与短 ID 区分),按名称排序、名称相同按 deal_id;项目找不到的单独一组放最后,保留原 deal_id。
 * - 组内按作者名排序,同一作者保持周报里的顺序。跟进只显示基金(跟进现在的阶段不是那一周的事实);阶段变化取事件自己的字段。
 * - 公司事务单独成组,放在所有项目之后,每条标作者。
 */

export interface RollupItem {
  eventId: string; eventPath: string; reportPath: string; author: string;
  type: EventType; text: string; day: string;
  /** 归属跟进的基金;仅项目或归属有问题时为 null */ fund: string | null;
  /** 这条事件记录的阶段变化(推进、回退、结局与原因);普通记录为 null */ change: string | null;
  /** 归属跟进有问题(找不到、属于别的项目)时的一句话 */ problem: string | null;
}
export interface RollupProject { dealId: string; name: string; missing: boolean; items: RollupItem[] }
export interface RollupAffair { author: string; text: string; reportPath: string }
export interface RollupReport { author: string; path: string; records: number; affairs: number; problems: number }
export interface RollupProblem { path: string; message: string }
export interface MeetingRollup {
  week: string; isoWeek: string;
  reports: RollupReport[]; projects: RollupProject[]; affairs: RollupAffair[]; problems: RollupProblem[];
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const byText = (a: string, b: string): number => a.localeCompare(b, 'zh');
const byPath = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface WeeklyNote { path: string; author: string; week: string; body: string }

/** 周报目录里 type 为 weekly、week 是有效日期的笔记。 */
function weeklyNotes(vault: VaultFiles): WeeklyNote[] {
  const out: WeeklyNote[] = [];
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.reports}/`) || !path.endsWith('.md')) continue;
    const { data, body } = parseFrontmatter(content);
    const week = str(data.week);
    if (data.type !== 'weekly' || week === null || !isValidDate(week)) continue;
    out.push({ path, author: str(data.author) ?? '(没有作者)', week: mondayOf(week), body });
  }
  return out;
}

/** 有周报的周(周一),新的在前;给界面的周选择用。 */
export function weeksWithReports(vault: VaultFiles): string[] {
  return [...new Set(weeklyNotes(vault).map(n => n.week))].sort().reverse();
}

/** 事件自己记录的阶段变化;不是阶段变化的普通记录返回 null。 */
function changeLabel(data: Frontmatter): string | null {
  if (!isProtectedEvent(data)) return null;
  const reason = str(data.reason);
  const why = reason === null ? '' : `(原因:${reason})`;
  const outcome = str(data.outcome);
  if (outcome !== null) return `结局:${outcome}${why}`;
  const to = str(data.stage_to);
  if (to !== null) return `阶段:${str(data.stage_from) ?? '?'} → ${to}${why}`;
  return '决策记录不完整';
}

interface EventNote { path: string; data: Frontmatter; body: string }

export function meetingRollup(vault: VaultFiles, dateInWeek: string): MeetingRollup {
  if (!isValidDate(dateInWeek)) throw new Error(`日期无效:${dateInWeek}`);
  const week = mondayOf(dateInWeek);
  const deals = listDeals(vault);
  const dealById = new Map(deals.map(d => [d.id, d] as const));
  const labels = dealLabels(deals);
  const engagements = new Map(listEngagements(vault).map(e => [e.id, e] as const));

  const events = new Map<string, EventNote[]>();
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.events}/`) || !path.endsWith('.md')) continue;
    const { data, body } = parseFrontmatter(content);
    const id = str(data.event_id);
    if (id !== null) events.set(id, [...(events.get(id) ?? []), { path, data, body }]);
  }

  const notes = weeklyNotes(vault).filter(n => n.week === week).sort((a, b) => byText(a.author, b.author) || byPath(a.path, b.path));
  const problems: RollupProblem[] = [];
  const reports: RollupReport[] = [];
  const items: RollupItem[] = [];
  const affairs: RollupAffair[] = [];
  const authorCount = new Map<string, number>();
  for (const n of notes) authorCount.set(n.author, (authorCount.get(n.author) ?? 0) + 1);

  for (const n of notes) {
    const before = problems.length;
    const report = (message: string): void => { problems.push({ path: n.path, message }); };
    if ((authorCount.get(n.author) ?? 0) > 1) report(`同一位作者(${n.author})这一周有两份周报,可能是同步冲突的副本;两份都按各自能确认的记录显示,请在 Obsidian 里检查。`);
    const { ids, affairs: lines } = parseBody(n.body);
    const seen = new Set<string>();
    const mine: RollupItem[] = [];
    let clean = true;
    for (const id of ids) {
      if (seen.has(id)) { report(`记录 ${id} 在这份周报里出现了两次,只显示一次。`); clean = false; continue; }
      seen.add(id);
      const list = events.get(id) ?? [];
      if (list.length === 0) { report(`列出的记录 ${id} 找不到事件笔记,没有显示。`); clean = false; continue; }
      if (list.length > 1) { report(`列出的记录 ${id} 有 ${list.length} 篇事件笔记(${list.map(e => e.path).join('、')}),不知道该用哪一篇,没有显示。`); clean = false; continue; }
      const ev = list[0]!;
      if (!sourcePointsTo(ev.data.source, n.path) || str(ev.data.author) !== n.author || str(ev.data.week) !== week) {
        report(`列出的记录 ${id} 的事件笔记「${ev.path}」不属于这份周报(来源、作者或周对不上),没有显示。`); clean = false; continue;
      }
      const type = ev.data.type as EventType;
      if (!EVENT_TYPES.includes(type)) { report(`记录 ${id}(「${ev.path}」)的类型无效,没有显示。`); clean = false; continue; }
      const day = str(ev.data.day) ?? '';
      if (!isValidDate(day) || mondayOf(day) !== week) { report(`记录 ${id}(「${ev.path}」)的日期 ${day || '(空)'} 不在这一周,没有显示。`); clean = false; continue; }
      const dealId = str(ev.data.deal_id) ?? '(没有项目)';
      const engId = str(ev.data.engagement_id);
      const eng = engId === null ? undefined : engagements.get(engId);
      const problem = engId === null ? null : !eng ? `跟进找不到(${engId})` : eng.dealId !== dealId ? `跟进属于别的项目(${engId})` : null;
      mine.push({
        eventId: id, eventPath: ev.path, reportPath: n.path, author: n.author, type, text: oneLine(ev.body), day,
        fund: problem === null && eng ? eng.fund : null, change: changeLabel(ev.data), problem,
      });
    }
    // 事件说来自这篇周报,却没有被列出(周报里删了这一行,或别处多出来的事件)
    for (const [id, list] of events) {
      if (seen.has(id)) continue;
      for (const ev of list) if (sourcePointsTo(ev.data.source, n.path)) { report(`事件「${ev.path}」说它来自这份周报,但周报里没有列出它,没有显示。`); clean = false; }
    }
    // 记录都能确认时,再看正文是否就是插件写出的样子;不是就说明有插件之外的改动(汇总以事件笔记为准)
    if (clean && mine.every(i => dealById.has(str(events.get(i.eventId)![0]!.data.deal_id) ?? ''))) {
      const groups: BodyGroup[] = [];
      for (const i of mine) {
        const d = dealById.get(str(events.get(i.eventId)![0]!.data.deal_id)!)!;
        const g = groups.at(-1)?.deal.id === d.id ? groups.at(-1)! : groups.find(x => x.deal.id === d.id) ?? (groups.push({ deal: d, items: [] }), groups.at(-1)!);
        g.items.push({ id: i.eventId, type: i.type, text: i.text });
      }
      const diff = firstDifference(n.body, renderBody(week, groups, lines), deals);
      if (diff) report(`周报正文有插件之外的改动(「${diff.actual || diff.expected}」),汇总里的记录以事件笔记为准。`);
    }
    items.push(...mine);
    affairs.push(...lines.map(text => ({ author: n.author, text, reportPath: n.path })));
    reports.push({ author: n.author, path: n.path, records: mine.length, affairs: lines.length, problems: problems.length - before });
  }

  const groups = new Map<string, RollupItem[]>();
  for (const i of items) {
    const dealId = str(events.get(i.eventId)![0]!.data.deal_id) ?? '(没有项目)';
    groups.set(dealId, [...(groups.get(dealId) ?? []), i]);
  }
  const order = new Map(notes.map((n, k) => [n.path, k] as const));
  const sortName = new Map<string, string>();
  const projects: RollupProject[] = [...groups].map(([dealId, list]) => {
    const d: Deal | undefined = dealById.get(dealId);
    sortName.set(dealId, d?.name ?? dealId);
    return {
      dealId, missing: !d, name: d ? labels[dealId] ?? d.name : `项目找不到(${dealId})`,
      // 报告已按作者排好;稳定排序保留同一作者周报里的顺序
      items: [...list].sort((a, b) => order.get(a.reportPath)! - order.get(b.reportPath)!),
    };
  });
  // 按项目名排序(同名的显示名里带了文件名,但排序只看项目名),名称相同按 deal_id;项目找不到的放最后
  projects.sort((a, b) => Number(a.missing) - Number(b.missing) || byText(sortName.get(a.dealId)!, sortName.get(b.dealId)!) || byPath(a.dealId, b.dealId));
  return { week, isoWeek: isoWeekKey(week), reports, projects, affairs, problems };
}
