import type { VaultFiles } from './bases';
import { staleEngagements, type StaleEngagement } from './activity';
import { listDeals } from './deals';
import { parseFrontmatter } from './frontmatter';
import { EVENT_TYPES, loadReport, type EventType, type LoadedReport } from './reports';
import { oneLine, sourcePointsTo } from './report-format';
import { isValidDate, mondayOf, reportPath } from './weeks';
import { FOLDERS } from './paths';
import { isLockedEvent } from './stages';
import { readTodos, type Todo, type TodoProblem } from './todo-state';

export interface TodayRecord {
  id: string; path: string; dealId: string; author: string; day: string;
  type: EventType; text: string; source: string | null; time: string | null;
}
export interface TodayModel {
  day: string; due: Todo[]; overdue: Todo[]; unplanned: Todo[]; upcoming: Todo[];
  attention: StaleEngagement[]; records: TodayRecord[]; problems: TodoProblem[];
}

function diagnose(problems: Map<string, TodoProblem>, path: string, error: unknown): void {
  if (!problems.has(path)) problems.set(path, { path, message: error instanceof Error ? error.message : String(error) });
}

function recordsFor(files: VaultFiles, day: string, author: string, problems: Map<string, TodoProblem>): TodayRecord[] {
  const notes = [...files].filter(([path]) => path.startsWith(`${FOLDERS.events}/`) && path.endsWith('.md'))
    .map(([path, raw]) => ({ path, ...parseFrontmatter(raw) }));
  const counts = new Map<unknown, number>();
  for (const note of notes) counts.set(note.data.event_id, (counts.get(note.data.event_id) ?? 0) + 1);
  const reports = new Map<string, LoadedReport | Error | null>();
  const deals = new Set(listDeals(files).map(deal => deal.id));
  const paths = new Map([...files.keys()].map(path => [path.toLowerCase(), path]));
  const records: TodayRecord[] = [];
  for (const note of notes) {
    const data = note.data;
    if (problems.has(note.path)) continue; // The todo reader owns lifecycle diagnostics for this note.
    if (!EVENT_TYPES.includes(data.type as EventType)) {
      if (data.event_id) diagnose(problems, note.path, '事件类型无效');
      continue;
    }
    try {
      if (typeof data.event_id !== 'string' || !data.event_id) throw new Error('事件缺少 event_id');
      if (counts.get(data.event_id) !== 1) throw new Error('事件 ID 重复，请核对同步副本');
      if (typeof data.day !== 'string' || !isValidDate(data.day)) throw new Error('事件日期无效');
      if (typeof data.author !== 'string' || !data.author.trim()) throw new Error('事件缺少作者');
      if (typeof data.deal_id !== 'string' || !deals.has(data.deal_id)) throw new Error('事件找不到所属项目');
      if (data.week !== mondayOf(data.day)) throw new Error('事件周次与记录日期不一致');
      // Standalone stage decisions are deliberately not owned by a weekly note.
      const independent = data.source == null && data.type === '决策' && isLockedEvent(data);
      const source = independent ? null : paths.get(reportPath(data.author, data.day).toLowerCase());
      if (!independent && (!source || !sourcePointsTo(data.source, source))) throw new Error('事件来源周报缺失或不一致');
      if (data.day !== day || (author && data.author !== author)) continue;
      if (source) {
        if (!reports.has(source)) {
          try { reports.set(source, loadReport(files, data.author, data.day)); }
          catch (error) { reports.set(source, error instanceof Error ? error : new Error(String(error))); }
        }
        const report = reports.get(source);
        if (report instanceof Error) { diagnose(problems, source, report); continue; }
        if (!report?.rows.some(row => row.eventId === data.event_id)) throw new Error('来源周报没有列出这条事件');
      }
      // The existing event format has a day but no activity clock. File mtime is
      // not an activity time, so the homepage must not invent hour/minute values.
      records.push({
        id: data.event_id, path: note.path, dealId: data.deal_id, author: data.author,
        day, type: data.type as EventType, text: oneLine(note.body), source: source ?? null, time: null,
      });
    } catch (error) {
      diagnose(problems, note.path, error);
    }
  }
  return records.sort((a, b) => a.id.localeCompare(b.id));
}

/** No writes, no copied weekly tasks: all buckets point to the same event IDs. */
export function deriveToday(files: VaultFiles, day: string, author = ''): TodayModel {
  if (!isValidDate(day)) throw new Error('工作台日期无效。');
  const read = readTodos(files);
  const problems = new Map<string, TodoProblem>();
  for (const problem of read.problems) diagnose(problems, problem.path, problem.message);
  const open = read.todos.filter(todo => !todo.completedDay && (!author.trim() || todo.author === author.trim()))
    .sort((a, b) => (a.plannedDay ?? '').localeCompare(b.plannedDay ?? '') || a.id.localeCompare(b.id));
  const records = recordsFor(files, day, author.trim(), problems);
  return {
    day,
    due: open.filter(todo => todo.plannedDay === day),
    overdue: open.filter(todo => todo.plannedDay !== null && todo.plannedDay < day),
    unplanned: open.filter(todo => todo.plannedDay === null),
    upcoming: open.filter(todo => todo.plannedDay !== null && todo.plannedDay > day),
    attention: staleEngagements(files, day),
    records,
    problems: [...problems.values()],
  };
}
