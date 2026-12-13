import { beforeEach, expect, it } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { makeFakeApp } from '../fakes/fake-app';
import { attachViewWorkspace } from '../fakes/view-app';
import { type Command, type FakeEl, type ItemView, type WorkspaceLeaf, Modal } from '../mocks/obsidian';
import { createDealAndOpen, createEngagementAndOpen, saveStageDecision, saveReport } from '../../src/shell/actions';
import { parseFrontmatter, setFrontmatterKey } from '../../src/core/frontmatter';
import { FolderError } from '../../src/core/folders';
import { ROSTER_VIEW } from '../../src/shell/RosterView';

const tick = () => new Promise(resolve => setTimeout(resolve, 40));
beforeEach(() => { Modal.instances.length = 0; });
async function setup() {
  const fake = makeFakeApp();
  const plugin = new DealFlowPlugin(fake.app as never, {} as never);
  const docking = attachViewWorkspace(fake, (plugin as unknown as { views: Map<string, (leaf: WorkspaceLeaf) => ItemView> }).views);
  const opened: string[] = [];
  plugin.folderPort = { assertDirectory: path => { if (path === '/fictional/moved') throw new FolderError('路径不存在'); } };
  plugin.folderOpener = async path => { opened.push(path); return ''; };
  await plugin.onload();
  await fake.runLayoutReady();
  await tick();
  const deal = await createDealAndOpen(fake.app as never, { name: '示例公司晨星' }, () => 'aaaa1111');
  const old = (await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '主基金' }, () => 'bbbb2222', '2026-10-01')).engagement;
  await saveStageDecision(fake.app as never, {
    engagementId: old.id, change: { outcome: '放弃', reason: '虚构测试放弃原因' }, author: '示例作者', day: '2026-10-20',
  }, () => 'cccc3333');
  fake.store.set(deal.path, setFrontmatterKey(fake.store.get(deal.path)!, 'default_folder', '/fictional/materials'));
  const command = (id: string) => (plugin as unknown as { commands: Command[] }).commands.find(candidate => candidate.id === id)!;
  const open = async () => {
    await command('open-ledger').callback!();
    await tick();
    return docking.leaves.find(leaf => leaf.view?.getViewType() === ROSTER_VIEW)!.view!.contentEl as unknown as FakeEl;
  };
  return { fake, plugin, deal, old, docking, opened, command, open };
}

it('the real daily ledger opens an archive and folder drawer, preserves source links and the original Base command', async () => {
  const subject = await setup();
  const before = new Map(subject.fake.store), root = await subject.open();
  expect(root.find('h2', 'roster-project-title')!.text).toBe(subject.deal.name);
  expect(root.all().map(element => element.text).join('|')).toContain('虚构测试放弃原因');
  root.find('button', 'roster-details')!.fire('click');
  await tick();
  root.find('button', 'drawer-open-folder')!.fire('click');
  await tick();
  expect(subject.opened).toEqual(['/fictional/materials']);
  expect(subject.fake.store).toEqual(before);
  await subject.command('open-project-table').callback!();
  expect(subject.fake.opened.at(-1)).toBe('视图/项目.base');
  await saveReport(subject.fake.app as never, {
    author: '示例作者', week: '2026-12-07', rows: [{ dealId: subject.deal.id, type: '进展', text: '来源回看', day: '2026-12-13' }],
  });
  root.find('button', 'roster-refresh')!.fire('click');
  await tick();
  root.find('button', 'roster-open-source')!.fire('click');
  await tick();
  expect(subject.fake.opened.at(-1)).toBe('周报/2026-W50-示例作者.md');
});

it('re-engaging retains old bytes, refreshes in place and automatically attributes the next report', async () => {
  const subject = await setup();
  const before = new Map([...subject.fake.store].filter(([path]) => path === subject.old.path || path.startsWith('事件/')));
  const root = await subject.open(), openedBefore = [...subject.fake.opened];
  root.find('button', 'roster-new-engagement')!.fire('click');
  await tick();
  Modal.instances.at(-1)!.contentEl.find('button', 'submit')!.fire('click');
  await tick();
  const notes = [...subject.fake.store].filter(([path]) => path.startsWith('跟进/') && path !== subject.old.path);
  expect(notes).toHaveLength(1);
  expect(parseFrontmatter(notes[0]![1]).data.stage).toBe('线索');
  for (const [path, text] of before) expect(subject.fake.store.get(path)).toBe(text);
  expect(subject.fake.opened).toEqual(openedBefore);
  expect(root.all().map(element => element.text).join('|')).toContain('虚构测试放弃原因');
  expect(root.all().map(element => element.text).join('|')).toContain('线索');
  await saveReport(subject.fake.app as never, {
    author: '示例作者', week: '2026-12-07', rows: [{ dealId: subject.deal.id, type: '进展', text: '重新沟通', day: '2026-12-13' }],
  });
  const event = [...subject.fake.store].find(([path, text]) => path.startsWith('事件/') && parseFrontmatter(text).body === '重新沟通\n')!;
  expect(parseFrontmatter(event[1]).data.engagement_id).toBe(parseFrontmatter(notes[0]![1]).data.engagement_id);
});

it('Enter opens details and Escape closes them with focus returned to the selected company', async () => {
  const subject = await setup(), root = await subject.open();
  root.find('button', 'roster-company')!.fire('keydown', { key: 'Enter', isComposing: false, preventDefault() {} });
  expect(root.find('aside', 'roster-drawer')).toBeDefined();
  expect(root.find('button', 'drawer-close')!.focused).toBe(true);
  root.find('div', 'df-roster')!.fire('keydown', { key: 'Escape', preventDefault() {} });
  expect(root.find('aside', 'roster-drawer')).toBeUndefined();
  expect(root.find('button', 'roster-company')!.focused).toBe(true);
});

it('company selection, group filtering and alias search do not reread the vault on each keystroke', async () => {
  const subject = await setup();
  const urgent = await createDealAndOpen(subject.fake.app as never, { name: '示例超期公司', aliases: ['虚构检索别名'] }, () => 'dddd4444');
  await createEngagementAndOpen(subject.fake.app as never, { dealId: urgent.id, fund: '主基金' }, () => 'eeee5555', '2026-10-01');
  const root = await subject.open();
  expect(root.find('h2', 'roster-project-title')!.text).toBe(urgent.name);
  const urgentGroup = root.find('select', 'roster-filter')!;
  urgentGroup.value = 'needs'; urgentGroup.fire('change');
  expect(root.find('h2', 'roster-project-title')!.text).toBe(urgent.name);
  urgentGroup.value = 'all'; urgentGroup.fire('change');
  let reads = 0;
  const read = subject.fake.app.vault.read;
  subject.fake.app.vault.read = async file => { reads++; return read(file); };
  const search = root.find('input', 'roster-search')!;
  for (const query of ['虚', '虚构', '虚构检索别名']) { search.value = query; search.fire('input'); }
  expect(root.find('h2', 'roster-project-title')!.text).toBe(urgent.name);
  expect(reads).toBe(0);
  const group = root.find('select', 'roster-filter')!;
  search.value = ''; search.fire('input'); group.value = 'ended'; group.fire('change');
  expect(root.find('h2', 'roster-project-title')!.text).toBe(subject.deal.name);
});

it('creating a project from the roster keeps the workspace and displays its uncontacted dossier', async () => {
  const subject = await setup(), root = await subject.open(), before = [...subject.fake.opened];
  root.find('button', 'roster-new-project')!.fire('click');
  await tick();
  const dialog = Modal.instances.at(-1)!.contentEl;
  dialog.find('input')!.value = '示例新公司';
  dialog.find('button', 'submit')!.fire('click');
  await tick();
  expect(root.find('h2', 'roster-project-title')!.text).toBe('示例新公司');
  expect(root.all().map(element => element.text).join('|')).toContain('未接触');
  expect(subject.fake.opened).toEqual(before);
});

it('shows the earliest planned next step with owner, project-only attribution and source navigation', async () => {
  const subject = await setup();
  await saveReport(subject.fake.app as never, {
    author: '下一步负责人', week: '2026-12-07', rows: [{ dealId: subject.deal.id, type: '待办', text: '安排下一次访谈', day: '2026-12-13' }],
  });
  const todo = [...subject.fake.store].find(([path, text]) => path.startsWith('事件/') && parseFrontmatter(text).data.type === '待办')!;
  subject.fake.store.set(todo[0], setFrontmatterKey(todo[1], 'planned_day', '2026-12-01'));
  const root = await subject.open(), next = root.find('div', 'roster-next-step')!;
  expect(next.all().map(element => element.text).join('|')).toContain('2026-12-01 · 安排下一次访谈');
  expect(next.all().map(element => element.text).join('|')).toContain('负责人：下一步负责人 · 归属：仅项目 · 已逾期');
  const before = new Map(subject.fake.store);
  root.find('button', 'roster-open-todo')!.fire('click'); await tick();
  expect(subject.fake.opened.at(-1)).toBe(todo[0]);
  root.find('button', 'roster-open-todo-source')!.fire('click'); await tick();
  expect(subject.fake.opened.at(-1)).toBe('周报/2026-W50-下一步负责人.md');
  expect(subject.fake.store).toEqual(before);
});

it('the dossier drawer uses the existing validated stage command and preserves the old dropped engagement', async () => {
  const subject = await setup();
  const live = (await createEngagementAndOpen(subject.fake.app as never, { dealId: subject.deal.id, fund: '主基金' }, () => 'ffff6666', '2026-12-01')).engagement;
  const oldBytes = subject.fake.store.get(subject.old.path), root = await subject.open();
  root.find('button', 'roster-details')!.fire('click'); await tick();
  root.find('button', 'drawer-change-stage')!.fire('click'); await tick();
  const modal = Modal.instances.at(-1)!.contentEl;
  expect(modal.find('select', 'stage-engagement')!.value).toBe(live.id);
  const choice = modal.find('select', 'stage-choice')!;
  const advance = choice.children.find(option => option.text.includes('初聊'))!;
  choice.value = advance.value; choice.fire('change');
  modal.find('input', 'author')!.value = '阶段负责人';
  modal.find('button', 'submit')!.fire('click'); await tick();
  expect(parseFrontmatter(subject.fake.store.get(live.path)!).data.stage).toBe('初聊');
  expect(subject.fake.store.get(subject.old.path)).toBe(oldBytes);
  expect([...subject.fake.store].some(([path, text]) => path.startsWith('事件/') && parseFrontmatter(text).data.stage_to === '初聊')).toBe(true);
});

it('a moved directory can be reselected from the detail drawer without changing any engagement', async () => {
  const subject = await setup();
  subject.fake.store.set(subject.deal.path, setFrontmatterKey(subject.fake.store.get(subject.deal.path)!, 'default_folder', '/fictional/moved'));
  const before = new Map([...subject.fake.store].filter(([path]) => path.startsWith('跟进/') || path.startsWith('事件/')));
  const root = await subject.open(); root.find('button', 'roster-details')!.fire('click'); await tick();
  root.find('button', 'drawer-open-folder')!.fire('click'); await tick();
  const register = Modal.instances.at(-1)!.contentEl;
  expect(register.find('div', 'deal-flow-error')!.text).toContain('路径不存在');
  register.find('input')!.value = '/fictional/reselected'; register.find('button', 'submit')!.fire('click'); await tick();
  expect(subject.opened).toEqual(['/fictional/reselected']);
  expect(parseFrontmatter(subject.fake.store.get(subject.deal.path)!).data.default_folder).toBe('/fictional/reselected');
  for (const [path, text] of before) expect(subject.fake.store.get(path)).toBe(text);
});
