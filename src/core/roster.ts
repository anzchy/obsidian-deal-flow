import type { VaultFiles } from './bases';
import { dealStatuses, type DealStatusItem } from './activity';
import { listDeals, singleText, suggestDeals, type Deal } from './deals';
import { listEngagements, type Engagement } from './engagements';
import { parseFrontmatter } from './frontmatter';
import { registeredFolderText } from './folders';
import { sourcePointsTo } from './report-format';
import { EVENT_TYPES } from './reports';
import { FOLDERS } from './paths';
import { isValidDate } from './weeks';
import { readTodos, nextSteps, type Todo, type TodoProblem } from './todo-state';

export const ROSTER_GROUPS = [
  ['needs', '需要你处理'], ['active', '进行中'], ['invested', '已投'],
  ['ended', '已结束'], ['untouched', '未接触'],
] as const;
export type RosterGroup = typeof ROSTER_GROUPS[number][0];
export interface RosterEngagement extends DealStatusItem {
  engagement: Engagement;
  dot: 'stale' | 'invested' | 'other';
  dropReason: string | null;
}
export interface RosterEvent {
  id: string; path: string; day: string; type: string; author: string;
  text: string; sourcePath: string | null;
}
export interface RosterNextStep { todo: Todo; engagementLabel: string; overdue: boolean }
export interface RosterProject {
  deal: Deal; group: RosterGroup; engagements: RosterEngagement[];
  events: RosterEvent[]; folderShown: string | null; ambiguous: boolean;
  nextStep: RosterNextStep | null; todoProblems: TodoProblem[];
}

/** Only one existing weekly note can be the source; arbitrary links never reach an external opener. */
export function rosterSource(files: VaultFiles, source: unknown): string | null {
  const hits = [...files.keys()].filter(path =>
    path.startsWith(`${FOLDERS.reports}/`) && path.endsWith('.md') && sourcePointsTo(source, path));
  return hits.length === 1 ? hits[0]! : null;
}

function readRosterEvents(files: VaultFiles): Array<RosterEvent & { dealId: string }> {
  const events: Array<RosterEvent & { dealId: string }> = [];
  for (const [path, text] of files) {
    if (!path.startsWith(`${FOLDERS.events}/`) || !path.endsWith('.md')) continue;
    const { data, body } = parseFrontmatter(text);
    const id = singleText(data.event_id), dealId = singleText(data.deal_id);
    const day = singleText(data.day), type = singleText(data.type);
    if (!id || !dealId || !day || !isValidDate(day) || !EVENT_TYPES.some(t => t === type)) continue;
    events.push({
      id, dealId, path, day, type: type!, author: singleText(data.author) ?? '',
      text: body.trim(), sourcePath: rosterSource(files, data.source),
    });
  }
  return events.sort((a, b) => b.day.localeCompare(a.day) || a.id.localeCompare(b.id) || a.path.localeCompare(b.path));
}

function groupFor(engagements: readonly RosterEngagement[]): RosterGroup {
  if (engagements.some(e => e.stale)) return 'needs';
  if (engagements.some(e => e.engagement.outcome === null)) return 'active';
  if (engagements.some(e => e.engagement.outcome === '已投')) return 'invested';
  return engagements.length ? 'ended' : 'untouched';
}

export function rosterProjects(files: VaultFiles, today: string): RosterProject[] {
  const engagements = listEngagements(files);
  const counts = new Map<string, number>();
  for (const deal of listDeals(files)) counts.set(deal.id, (counts.get(deal.id) ?? 0) + 1);
  const events = readRosterEvents(files);
  const todoState = readTodos(files), next = nextSteps(todoState.todos);
  const projects = dealStatuses(files, today).map(status => {
    const items: RosterEngagement[] = status.items.map(item => {
      const engagement = engagements.find(e => e.id === item.engagementId && e.dealId === status.deal.id)!;
      const data = parseFrontmatter(files.get(engagement.path) ?? '').data;
      return {
        ...item, engagement, dropReason: singleText(data.drop_reason),
        dot: item.stale ? 'stale' : engagement.outcome === '已投' ? 'invested' : 'other',
      };
    });
    items.sort((a, b) => Number(b.stale) - Number(a.stale)
      || a.engagement.started.localeCompare(b.engagement.started)
      || a.engagement.id.localeCompare(b.engagement.id));
    const todo = next.get(status.deal.id);
    const problems = todoState.problems.filter(problem =>
      singleText(parseFrontmatter(files.get(problem.path) ?? '').data.deal_id) === status.deal.id);
    const nextStep: RosterNextStep | null = todo && !problems.length ? {
      todo, overdue: !!todo.plannedDay && todo.plannedDay < today,
      engagementLabel: todo.engagementId ? items.find(item => item.engagement.id === todo.engagementId)?.label ?? '原跟进不可读取' : '仅项目',
    } : null;
    return {
      deal: status.deal, group: groupFor(items), engagements: items,
      events: events.filter(e => e.dealId === status.deal.id),
      folderShown: registeredFolderText(files.get(status.deal.path) ?? ''),
      ambiguous: (counts.get(status.deal.id) ?? 0) > 1, nextStep, todoProblems: problems,
    };
  });
  const priority = (group: RosterGroup): number => ROSTER_GROUPS.findIndex(g => g[0] === group);
  const staleAge = (project: RosterProject): number => Math.max(0, ...project.engagements.map(e => e.staleDays ?? 0));
  return projects.sort((a, b) => priority(a.group) - priority(b.group) || staleAge(b) - staleAge(a)
    || a.deal.name.localeCompare(b.deal.name) || a.deal.id.localeCompare(b.deal.id)
    || a.deal.path.localeCompare(b.deal.path));
}

export function filterRoster(projects: readonly RosterProject[], query: string, group: RosterGroup | 'all'): RosterProject[] {
  const ids = new Set(suggestDeals(projects.map(p => p.deal), query).map(s => s.deal.id));
  return projects.filter(p => (group === 'all' || p.group === group) && ids.has(p.deal.id));
}
