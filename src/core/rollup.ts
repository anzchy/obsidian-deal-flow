import { parseFrontmatter, type Frontmatter } from './frontmatter';
import { dealLabels, listDeals } from './deals';
import { listEngagements } from './engagements';
import { loadReport, PROJECT_ONLY, type EventType } from './reports';
import { sourcePointsTo } from './report-format';
import { isProtectedEvent } from './stages';
import { FOLDERS } from './paths';
import { isoWeekKey, isValidDate, mondayOf } from './weeks';
import type { VaultFiles } from './bases';

// Adapted from #77: retain project-ID grouping, author/report order, separate
// affairs and explicit source links; use the current report reader as authority.
export interface RollupItem {
  eventId: string; eventPath: string; reportPath: string; author: string;
  type: EventType; text: string; day: string; fund: string | null; change: string | null;
}
export interface RollupProject { dealId: string; name: string; items: RollupItem[] }
export interface RollupAffair { author: string; text: string; reportPath: string }
export interface RollupReport { author: string; path: string; records: number; affairs: number; problems: number }
export interface RollupProblem { path: string; message: string }
export interface MeetingRollup {
  week: string; isoWeek: string; reports: RollupReport[]; projects: RollupProject[];
  affairs: RollupAffair[]; problems: RollupProblem[];
}
interface WeeklyNote { path: string; author: string; week: string | null; typeProblem: string | null }
const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null;
const byText = (a: string, b: string): number => a.localeCompare(b, 'zh');

function weeklyNotes(files: VaultFiles): WeeklyNote[] {
  const notes: WeeklyNote[] = [];
  const eventSources = [...files].filter(([path]) => path.startsWith(`${FOLDERS.events}/`) && path.endsWith('.md'))
    .map(([, raw]) => parseFrontmatter(raw).data.source);
  for (const [path, raw] of files) {
    if (!path.startsWith(`${FOLDERS.reports}/`) || !path.endsWith('.md')) continue;
    const { data } = parseFrontmatter(raw);
    // A managed filename or an explicit event back-link remains evidence of a
    // report even when its type was damaged. Other notes in this folder are not reports.
    const managedName = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])-.+\.md$/i.test(path.split('/').at(-1)!);
    if (data.type !== 'weekly' && !managedName && !eventSources.some(source => sourcePointsTo(source, path))) continue;
    const typeProblem = data.type === 'weekly' ? null : '周报属性 type 缺失或损坏（应为 weekly），本篇未计入，请核对原文。';
    const week = text(data.week);
    notes.push({ path, author: text(data.author) ?? '(没有作者)', week: week && isValidDate(week) ? mondayOf(week) : null, typeProblem });
  }
  return notes;
}

/** Available weeks only; malformed weekly metadata is reported by meetingRollup. */
export function weeksWithReports(files: VaultFiles): string[] {
  return [...new Set(weeklyNotes(files).flatMap(note => note.week ? [note.week] : []))].sort().reverse();
}

function changeLabel(data: Frontmatter): string | null {
  if (!isProtectedEvent(data)) return null;
  const reason = text(data.reason), outcome = text(data.outcome), to = text(data.stage_to);
  const why = reason ? `(原因:${reason})` : '';
  if (outcome) return `结局:${outcome}${why}`;
  return to ? `阶段:${text(data.stage_from) ?? '?'} → ${to}${why}` : '阶段字段不完整';
}

/** Strict per-report confirmation: a bad report has a visible source problem,
 * contributes no partial records/affairs, and cannot hide other authors. */
export function meetingRollup(files: VaultFiles, dateInWeek: string): MeetingRollup {
  if (!isValidDate(dateInWeek)) throw new Error(`日期无效:${dateInWeek}`);
  const week = mondayOf(dateInWeek), deals = listDeals(files), labels = dealLabels(deals);
  const engagements = listEngagements(files);
  const notes = weeklyNotes(files);
  const selected = notes.filter(note => note.week === week)
    .sort((a, b) => byText(a.author, b.author) || a.path.localeCompare(b.path));
  const problems: RollupProblem[] = notes.filter(note => !note.week)
    .map(note => ({ path: note.path, message: [note.typeProblem, '周报周次缺失或无效，无法确定所属周，请核对。'].filter(Boolean).join(' ') }));
  const reports: RollupReport[] = [], affairs: RollupAffair[] = [];
  const groups = new Map<string, RollupItem[]>();
  const authors = new Map<string, number>();
  for (const note of selected) authors.set(note.author, (authors.get(note.author) ?? 0) + 1);
  for (const note of selected) {
    const report: RollupReport = { author: note.author, path: note.path, records: 0, affairs: 0, problems: 0 };
    reports.push(report);
    try {
      if (note.typeProblem) throw new Error(note.typeProblem);
      if ((authors.get(note.author) ?? 0) > 1) throw new Error('同一位作者在这一周有多份周报，请核对同步副本；本作者暂未计入汇总。');
      const loaded = loadReport(files, note.author, week);
      if (!loaded || loaded.snapshot.path !== note.path) throw new Error('无法按当前作者与周次确认这份周报，请核对文件名和属性。');
      const events = new Map(loaded.snapshot.events.map(event => [event.id, event]));
      const items = loaded.rows.map(row => {
        const event = events.get(row.eventId!)!;
        const data = parseFrontmatter(event.text).data;
        const id = row.engagementId === PROJECT_ONLY ? null : row.engagementId;
        const matches = id ? engagements.filter(item => item.id === id && item.dealId === row.dealId) : [];
        if (id && matches.length !== 1) throw new Error(`事件「${event.path}」的原跟进缺失、重复或属于别的项目，无法确认归属。`);
        return {
          dealId: row.dealId, eventId: row.eventId!, eventPath: event.path, reportPath: note.path,
          author: note.author, type: row.type, text: row.text, day: row.day,
          fund: matches[0]?.fund ?? null, change: changeLabel(data),
        };
      });
      for (const item of items) {
        const group = groups.get(item.dealId) ?? [];
        group.push(item);
        groups.set(item.dealId, group);
      }
      affairs.push(...loaded.affairs.map(value => ({ author: note.author, text: value, reportPath: note.path })));
      report.records = items.length;
      report.affairs = loaded.affairs.length;
    } catch (error) {
      report.problems = 1;
      problems.push({ path: note.path, message: error instanceof Error ? error.message : String(error) });
    }
  }
  const projects = [...groups].map(([dealId, items]) => ({ dealId, name: labels[dealId] ?? dealId, items }));
  projects.sort((a, b) => byText(deals.find(deal => deal.id === a.dealId)!.name, deals.find(deal => deal.id === b.dealId)!.name) || a.dealId.localeCompare(b.dealId));
  return { week, isoWeek: isoWeekKey(week), reports, projects, affairs, problems };
}
