import { expect, it } from 'vitest';
import { rosterProjects, filterRoster } from '../../src/core/roster';
import { serializeFrontmatter } from '../../src/core/frontmatter';

const note = (value: Record<string, unknown>) => serializeFrontmatter(value as never);
const deal = (id: string) => [`项目/${id}.md`, note({ deal_id: id, name: `示例${id}`, aliases: [`别名${id}`], tags: ['deal'] })] as const;
const engagement = (id: string, dealId: string, outcome: string | null, started = '2026-01-01') => [
  `跟进/${id}.md`, note({
    engagement_id: id, deal_id: dealId, fund_id: '主基金', stage: outcome ? null : '线索',
    outcome, drop_reason: outcome === '放弃' ? '虚构原因' : null, started,
  }),
] as const;

it('groups overdue first, preserves every parallel status, and keeps untouched companies distinct', () => {
  const files = new Map<string, string>([
    ...['late', 'live', 'invested', 'ended', 'untouched'].map(deal),
    engagement('e-late', 'late', null), engagement('e-invested', 'late', '已投'),
    engagement('e-live', 'live', null, '2026-12-01'), engagement('e-onlyinvested', 'invested', '已投'),
    engagement('e-end', 'ended', '放弃'),
  ]);
  const models = rosterProjects(files, '2026-12-13');
  expect(models.map(project => [project.deal.id, project.group])).toEqual([
    ['late', 'needs'], ['live', 'active'], ['invested', 'invested'], ['ended', 'ended'], ['untouched', 'untouched'],
  ]);
  expect(models[0]!.engagements.map(item => item.dot)).toEqual(['stale', 'invested']);
  expect(models.find(project => project.deal.id === 'ended')!.engagements[0]!.dropReason).toBe('虚构原因');
  expect(filterRoster(models, '别名late', 'all').map(project => project.deal.id)).toEqual(['late']);
  expect(filterRoster(models, '', 'ended').map(project => project.deal.id)).toEqual(['ended']);
});

it('only attributed progress/decisions reset stale timing; timeline resolves the saved source', () => {
  const report = '周报/2026-W50-示例作者.md';
  const files = new Map<string, string>([
    deal('d'), engagement('e', 'd', null, '2026-10-01'), [report, '虚构周报'],
    ['事件/a.md', note({ event_id: 'a', deal_id: 'd', engagement_id: 'e', day: '2026-12-13', type: '待办', author: '示例作者', source: `[[${report.replace('.md', '')}]]` }) + '未完成待办\n'],
    ['事件/b.md', note({ event_id: 'b', deal_id: 'd', day: '2026-12-13', type: '进展' }) + '仅项目事件\n'],
  ]);
  const model = rosterProjects(files, '2026-12-13')[0]!;
  expect(model.engagements[0]!.staleDays).toBe(73);
  expect(model.group).toBe('needs');
  expect(model.events.find(event => event.id === 'a')!.sourcePath).toBe(report);
  expect(model.events.map(event => event.text)).toEqual(['未完成待办', '仅项目事件']);
});

it('uses the earliest planned open todo with its owner, attribution and overdue state without changing notes', () => {
  const report = '周报/2026-W50-示例作者.md';
  const files = new Map<string, string>([
    deal('d'), engagement('e', 'd', null, '2026-12-01'), [report, '虚构周报'],
    ['事件/todo.md', note({
      event_id: 'todo', deal_id: 'd', engagement_id: 'e', type: '待办', day: '2026-12-08', week: '2026-12-07',
      author: '示例作者', source: `[[${report.replace('.md', '')}]]`, planned_day: '2026-12-01',
    }) + '安排虚构访谈\n'],
  ]);
  const before = new Map(files);
  const project = rosterProjects(files, '2026-12-13')[0]!;
  expect(project.nextStep?.todo.text).toBe('安排虚构访谈');
  expect(project.nextStep?.todo.author).toBe('示例作者');
  expect(project.nextStep?.engagementLabel).toBe('主基金 · 线索');
  expect(project.nextStep?.overdue).toBe(true);
  expect(files).toEqual(before);
});
