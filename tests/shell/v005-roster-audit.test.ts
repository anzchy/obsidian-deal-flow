import { afterEach, beforeEach, expect, it } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { makeFakeApp } from '../fakes/fake-app';
import { attachViewWorkspace } from '../fakes/view-app';
import { Modal, type Command, type FakeEl, type ItemView, type WorkspaceLeaf } from '../mocks/obsidian';
import { createDealAndOpen, loadSavedReport, localToday, saveReport } from '../../src/shell/actions';
import { ROSTER_VIEW } from '../../src/shell/RosterView';
import { blockWrites, unblockWrites } from '../../src/shell/lock';
import { setFrontmatterKey } from '../../src/core/frontmatter';
import { completeTodo } from '../../src/shell/todos';
import { addDays, mondayOf } from '../../src/core/weeks';
import { validateRowsWithEntities } from '../../src/core/reports';
import { listDeals } from '../../src/core/deals';
import { listEngagements } from '../../src/core/engagements';

const tick = (ms = 35) => new Promise(resolve => setTimeout(resolve, ms));
const views: ItemView[] = [];
beforeEach(() => { unblockWrites(); Modal.instances.length = 0; });
afterEach(async () => { for (const view of views.splice(0)) await view.onClose(); unblockWrites(); });

async function setup() {
  const fake = makeFakeApp(), app = fake.app as never;
  const plugin = new DealFlowPlugin(app, {} as never);
  const dock = attachViewWorkspace(fake, (plugin as unknown as { views: Map<string, (leaf: WorkspaceLeaf) => ItemView> }).views);
  const opened: string[] = [];
  plugin.folderPort = { assertDirectory: () => {} };
  plugin.folderOpener = async path => { opened.push(path); return ''; };
  await plugin.onload();
  await fake.runLayoutReady();
  await tick();
  const deal = await createDealAndOpen(app, { name: '示例审计项目' }, () => '81818181');
  await plugin.saveData({ author: '作者甲' });
  const command = (id: string) => (plugin as unknown as { commands: Command[] }).commands.find(candidate => candidate.id === id)!;
  const roster = async () => {
    await command('open-ledger').callback!(); await tick();
    const view = dock.leaves.find(leaf => leaf.view?.getViewType() === ROSTER_VIEW)!.view!;
    if (!views.includes(view)) views.push(view);
    return view.contentEl as unknown as FakeEl;
  };
  const modal = async (id: string) => {
    await command(id).callback!(); await tick();
    return Modal.instances.at(-1)!.contentEl as unknown as FakeEl;
  };
  return { fake, app, plugin, deal, opened, command, roster, modal };
}

async function seedTodo(subject: Awaited<ReturnType<typeof setup>>) {
  const day = localToday(), week = mondayOf(day), plannedDay = addDays(day, 2);
  await saveReport(subject.app, {
    author: '作者甲', week, rows: [{ dealId: subject.deal.id, type: '待办', text: '保留计划日期的事项', day, plannedDay }],
  });
  const saved = (await loadSavedReport(subject.app, '作者甲', week))!;
  return { day, week, plannedDay, saved, todo: saved.rows[0]! };
}

it('M1: the real roster command remains readable while writes are paused, without allowing a new project write', async () => {
  const subject = await setup();
  blockWrites('审计故障注入：保存日志待确认');
  const before = new Map(subject.fake.store), root = await subject.roster();
  expect(root.find('h2', 'roster-project-title')!.text).toBe(subject.deal.name);
  root.find('button', 'roster-new-project')!.fire('click'); await tick();
  const create = Modal.instances.at(-1)!.contentEl;
  create.find('input')!.value = '不应落盘的新项目';
  create.find('button', 'submit')!.fire('click'); await tick();
  expect(subject.fake.store).toEqual(before);
  expect(create.find('div', 'deal-flow-warning')!.text).toContain('保存日志待确认');
});

it('M3: moving a project out of the managed root refreshes the real roster using rename oldPath', async () => {
  const subject = await setup(), root = await subject.roster();
  await subject.fake.app.vault.rename(subject.fake.app.vault.getAbstractFileByPath(subject.deal.path) as never, '归档/移出的项目.md');
  await tick(130);
  expect(subject.fake.store.has('归档/移出的项目.md')).toBe(true);
  expect(root.find('h2', 'roster-project-title')).toBeUndefined();
  expect(root.find('button', 'roster-company')).toBeUndefined();
});

it('M3: a folder change updates the displayed confirmation path and keeps its warning through automatic refresh', async () => {
  const subject = await setup();
  subject.fake.store.set(subject.deal.path, setFrontmatterKey(subject.fake.store.get(subject.deal.path)!, 'default_folder', '/fictional/before'));
  const root = await subject.roster();
  subject.fake.store.set(subject.deal.path, setFrontmatterKey(subject.fake.store.get(subject.deal.path)!, 'default_folder', '/fictional/after'));
  root.find('button', 'roster-open-folder')!.fire('click'); await tick();
  expect(subject.opened).toEqual([]);
  expect(root.find('div', 'roster-folder-path')!.text).toContain('/fictional/after');
  expect(root.find('div', 'roster-message')!.text).toContain('请确认后再点');
  subject.fake.emit('modify', subject.deal.path); await tick(130);
  expect(root.find('div', 'roster-message')!.text).toContain('请确认后再点');
  root.find('button', 'roster-open-folder')!.fire('click'); await tick();
  expect(subject.opened).toEqual(['/fictional/after']);
  expect(root.find('div', 'roster-message')!.text).toBe('');
});

it('M4: changing a saved todo type keeps its record date fixed in the real weekly table', async () => {
  const subject = await setup(); await seedTodo(subject);
  const root = await subject.modal('write-report');
  const type = root.find('select', 'type')!;
  type.value = '进展'; type.fire('change');
  expect(root.find('select', 'day')!.disabled).toBe(true);
});

it('M4: the common validator and actual save both reject a changed record date after a todo type change', async () => {
  const subject = await setup(), seeded = await seedTodo(subject);
  const day = seeded.day === seeded.week ? addDays(seeded.week, 1) : seeded.week;
  const rows = [{ ...seeded.todo, type: '进展' as const, plannedDay: undefined, day }];
  const problems = validateRowsWithEntities(listDeals(subject.fake.store), listEngagements(subject.fake.store), rows, seeded.week, new Map([[seeded.todo.eventId!, seeded.todo]]));
  const before = new Map(subject.fake.store);
  await expect(saveReport(subject.app, { author: '作者甲', week: seeded.week, rows, base: seeded.saved.snapshot })).rejects.toThrow('待办的记录日不能修改');
  expect(problems[0]!.join('、')).toContain('待办的记录日不能修改');
  expect(subject.fake.store).toEqual(before);
});

it('M5: a completed todo plan change is rejected explicitly instead of silently saved as a noop', async () => {
  const subject = await setup(), seeded = await seedTodo(subject);
  await completeTodo(subject.app, seeded.todo.eventId!, seeded.day);
  const saved = (await loadSavedReport(subject.app, '作者甲', seeded.week))!;
  const rows = saved.rows.map(row => row.eventId === seeded.todo.eventId ? { ...row, plannedDay: addDays(seeded.day, 4) } : row);
  const before = new Map(subject.fake.store);
  await expect(saveReport(subject.app, { author: '作者甲', week: seeded.week, rows, base: saved.snapshot })).rejects.toThrow('不可修改');
  expect(subject.fake.store).toEqual(before);
});

it('M5: the real report failure copy retains each planned date', async () => {
  const subject = await setup(), seeded = await seedTodo(subject);
  const root = await subject.modal('write-report');
  const text = root.find('input', 'text')!; text.value = '修改后仍保留计划日'; text.fire('input');
  blockWrites('审计故障注入：写入暂停');
  root.find('button', 'save')!.fire('click'); await tick();
  expect(root.find('textarea', 'draft-text')!.value).toContain(`计划日期 ${seeded.plannedDay}`);
  expect((await loadSavedReport(subject.app, '作者甲', seeded.week))!.rows[0]!.plannedDay).toBe(seeded.plannedDay);
});

it('M5: the real quick-capture failure copy retains an unsaved planned date', async () => {
  const subject = await setup(), root = await subject.modal('quick-capture');
  const type = root.find('select', 'type')!; type.value = '待办'; type.fire('change');
  const deal = root.find('select', 'deal')!; deal.value = subject.deal.id; deal.fire('change');
  const plannedDay = addDays(localToday(), 3), planned = root.find('input', 'planned-day')!;
  planned.value = plannedDay; planned.fire('change');
  const text = root.find('input', 'text')!; text.value = 'Quick保留原计划'; text.fire('input');
  const before = new Map(subject.fake.store);
  blockWrites('审计故障注入：写入暂停');
  root.find('button', 'submit')!.fire('click'); await tick();
  expect(root.find('textarea', 'capture-copy')!.value).toContain(`计划日期 ${plannedDay}`);
  expect(subject.fake.store).toEqual(before);
});

it('M1: permitting paused reads still waits for an active real save instead of reading its partial files', async () => {
  const subject = await setup();
  const create = subject.fake.app.vault.create;
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { started = resolve; });
  subject.fake.app.vault.create = async (path, content) => {
    const file = await create(path, content);
    if (path.startsWith('事件/')) { started(); await gate; }
    return file;
  };
  const day = localToday();
  const saving = saveReport(subject.app, { author: '作者甲', week: mondayOf(day), rows: [{ dealId: subject.deal.id, type: '进展', text: '事务完成后再读', day }] });
  await entered;
  let loaded = false;
  const opening = subject.roster().then(root => { loaded = true; return root; });
  try {
    await tick(100);
    expect(loaded).toBe(false);
  } finally { release(); }
  await saving;
  const root = await opening;
  expect(root.find('div', 'roster-event')!.all().map(element => element.text).join('|')).toContain('事务完成后再读');
});

it('M3: moving an event out of the managed root removes it from the real dossier timeline', async () => {
  const subject = await setup(), day = localToday();
  await saveReport(subject.app, { author: '作者甲', week: mondayOf(day), rows: [{ dealId: subject.deal.id, type: '进展', text: '移出的事件', day }] });
  const root = await subject.roster();
  const path = [...subject.fake.store.keys()].find(path => path.startsWith('事件/'))!;
  expect(root.find('div', 'roster-event')).toBeDefined();
  await subject.fake.app.vault.rename(subject.fake.app.vault.getAbstractFileByPath(path) as never, '归档/移出的事件.md');
  await tick(130);
  expect(subject.fake.store.has('归档/移出的事件.md')).toBe(true);
  expect(root.find('div', 'roster-event')).toBeUndefined();
});
