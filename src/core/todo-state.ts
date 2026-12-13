import type { VaultFiles } from './bases';
import { parseFrontmatter, type Frontmatter } from './frontmatter';
import { listDeals } from './deals';
import { listEngagements } from './engagements';
import { FOLDERS } from './paths';
import { oneLine, sourcePointsTo } from './report-format';
import { authorKey, isValidDate, mondayOf, reportPath } from './weeks';

export interface Todo {
  id: string;
  path: string;
  dealId: string;
  engagementId: string | null;
  author: string;
  day: string;
  source: string;
  plannedDay: string | null;
  completedDay: string | null;
  completionEventId: string | null;
  text: string;
}
export interface TodoProblem { path: string; message: string }
type EventNote = { path: string; data: Frontmatter; body: string };

export const completionProtected = (data: Record<string, unknown>): boolean =>
  ['completed_day', 'completion_event_id', 'completed_todo_id'].some(key =>
    data[key] !== undefined && data[key] !== null && data[key] !== '');

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

function optional(data: Frontmatter, key: string): string | null {
  if (data[key] === undefined || data[key] === null || data[key] === '') return null;
  const value = text(data[key]);
  if (value === null) throw new Error(`${key} 应为文字或留空`);
  return value;
}

function indexNotes(notes: readonly EventNote[], key: string): Map<string, EventNote[]> {
  const index = new Map<string, EventNote[]>();
  for (const note of notes) {
    const id = text(note.data[key]);
    if (id) index.set(id, [...(index.get(id) ?? []), note]);
  }
  return index;
}

function validateCompletion(todo: Todo, byId: Map<string, EventNote[]>, byTodo: Map<string, EventNote[]>): void {
  if (!!todo.completedDay !== !!todo.completionEventId || (todo.completedDay && !isValidDate(todo.completedDay))) {
    throw new Error('待办完成信息不完整或日期无效');
  }
  const linked = byTodo.get(todo.id) ?? [];
  if (linked.length !== (todo.completedDay ? 1 : 0)) throw new Error('关联完成进展与待办完成状态不一致');
  if (!todo.completedDay || !todo.completionEventId) return;
  const matches = byId.get(todo.completionEventId);
  const progress = matches?.length === 1 ? matches[0]!.data : null;
  if (!progress || progress.type !== '进展' || progress.completed_todo_id !== todo.id
    || progress.day !== todo.completedDay || progress.week !== mondayOf(todo.completedDay)
    || !sourcePointsTo(progress.source, reportPath(todo.author, todo.completedDay))
    || progress.author !== todo.author || progress.deal_id !== todo.dealId
    || (text(progress.engagement_id) !== null && text(progress.engagement_id) !== todo.engagementId)) {
    throw new Error('关联完成进展缺失、重复或归属不一致');
  }
}

/** Legacy events without lifecycle fields are open and unplanned. Partial or
 * invalid completion is visible as a problem, never silently reopened. */
export function readTodos(files: VaultFiles): { todos: Todo[]; problems: TodoProblem[] } {
  const notes: EventNote[] = [...files]
    .filter(([path]) => path.startsWith(`${FOLDERS.events}/`) && path.endsWith('.md'))
    .map(([path, raw]) => ({ path, ...parseFrontmatter(raw) }));
  const byId = indexNotes(notes, 'event_id');
  const byTodo = indexNotes(notes, 'completed_todo_id');
  const dealIds = new Set(listDeals(files).map(deal => deal.id));
  const engagements = listEngagements(files);
  const paths = new Map([...files.keys()].map(path => [path.toLowerCase(), path]));
  const todos: Todo[] = [];
  const problems: TodoProblem[] = [];
  for (const note of notes) {
    if (note.data.type !== '待办') continue;
    try {
      const data = note.data;
      const id = text(data.event_id), dealId = text(data.deal_id), author = text(data.author), day = text(data.day);
      if (!id || byId.get(id)?.length !== 1) throw new Error('待办 event_id 缺失或重复');
      if (!dealId || !dealIds.has(dealId)) throw new Error('待办项目缺失或找不到');
      if (!author || authorKey(author) !== author || !day || !isValidDate(day) || data.week !== mondayOf(day)) {
        throw new Error('待办作者、记录日或周次不合法');
      }
      const source = paths.get(reportPath(author, day).toLowerCase());
      if (!source || !sourcePointsTo(data.source, source)) throw new Error('待办来源周报缺失或不一致');
      const engagementId = optional(data, 'engagement_id');
      if (engagementId && engagements.filter(e => e.id === engagementId && e.dealId === dealId).length !== 1) {
        throw new Error('原跟进找不到、重复或不属于本项目');
      }
      const plannedDay = optional(data, 'planned_day');
      if (plannedDay && !isValidDate(plannedDay)) throw new Error('计划日期 planned_day 无效');
      const body = oneLine(note.body);
      if (!body) throw new Error('待办内容为空');
      const todo: Todo = {
        id, path: note.path, dealId, engagementId, author, day, source, plannedDay,
        completedDay: optional(data, 'completed_day'),
        completionEventId: optional(data, 'completion_event_id'), text: body,
      };
      validateCompletion(todo, byId, byTodo);
      todos.push(todo);
    } catch (error) {
      problems.push({ path: note.path, message: error instanceof Error ? error.message : String(error) });
    }
  }
  for (const [id, linked] of byTodo) {
    if (!byId.get(id)?.some(note => note.data.type === '待办')) {
      for (const note of linked) problems.push({ path: note.path, message: `关联待办 ${id} 找不到` });
    }
  }
  return { todos: todos.sort((a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id)), problems };
}

/** A project with only undated todos has no next step: callers show 未安排. */
export function nextSteps(todos: readonly Todo[]): Map<string, Todo> {
  const next = new Map<string, Todo>();
  const planned = [...todos].filter(todo => !todo.completedDay && todo.plannedDay)
    .sort((a, b) => a.plannedDay!.localeCompare(b.plannedDay!) || a.day.localeCompare(b.day) || a.id.localeCompare(b.id));
  for (const todo of planned) if (!next.has(todo.dealId)) next.set(todo.dealId, todo);
  return next;
}
