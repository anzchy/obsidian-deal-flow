import { afterEach, expect, it } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { createDealAndOpen, createEngagementAndOpen, localToday, saveReport } from '../../src/shell/actions';
import { setFrontmatterKey } from '../../src/core/frontmatter';
import { mondayOf } from '../../src/core/weeks';
import { makeFakeApp } from '../fakes/fake-app';
import { attachViewWorkspace } from '../fakes/view-app';
import { type Command, type FakeEl, type ItemView, type WorkspaceLeaf } from '../mocks/obsidian';
import { ROSTER_VIEW, RosterView } from '../../src/shell/RosterView';

const tick = (ms = 35) => new Promise(resolve => setTimeout(resolve, ms));
const opened: ItemView[] = [];
afterEach(async () => { for (const view of opened.splice(0)) await view.onClose(); });

async function setup() {
  const fake = makeFakeApp(), app = fake.app as never;
  const plugin = new DealFlowPlugin(app, {} as never);
  plugin.folderPort = { assertDirectory: () => {} };
  plugin.folderOpener = async () => { throw new Error('本测试不应打开Finder'); };
  const docking = attachViewWorkspace(fake, (plugin as unknown as { views: Map<string, (leaf: WorkspaceLeaf) => ItemView> }).views);
  await plugin.onload(); await fake.runLayoutReady(); await tick();
  const deals = [];
  for (const [name, id] of [['示例甲公司', '11111111'], ['示例乙公司', '22222222'], ['示例丙公司', '33333333']]) {
    deals.push(await createDealAndOpen(app, { name: name! }, () => id!));
  }
  const engagement = await createEngagementAndOpen(app, { dealId: deals[0]!.id, fund: '主基金' }, () => '44444444', localToday());
  await saveReport(app, { author: '示例作者', week: mondayOf(localToday()), rows: [{ dealId: deals[0]!.id, type: '进展', text: '抽屉时间线原文', day: localToday() }] });
  fake.store.set(deals[0]!.path, setFrontmatterKey(fake.store.get(deals[0]!.path)!, 'default_folder', '/fictional/materials'));
  const command = (plugin as unknown as { commands: Command[] }).commands.find(item => item.id === 'open-ledger')!;
  await command.callback!(); await tick();
  const view = docking.leaves.find(leaf => leaf.view?.getViewType() === ROSTER_VIEW)!.view as unknown as RosterView;
  opened.push(view as unknown as ItemView);
  const root = view.contentEl as unknown as FakeEl;
  const rows = () => root.all().filter(element => element.tag === 'button' && element.cls.split(/\s+/).includes('roster-company'));
  const row = (id: string) => rows().find(element => element.attrs['data-deal-id'] === id)!;
  const drawer = () => root.find('aside', 'roster-drawer')!;
  return { fake, app, deals, engagement, view, root, rows, row, drawer };
}

it('clicking a project replaces the dossier with labelled details, preserves every persisted note, and Esc restores focus', async () => {
  const subject = await setup(), before = new Map(subject.fake.store), selected = subject.deals[0]!;
  subject.row(selected.id).fire('click');
  const drawer = subject.drawer(); expect(drawer).toBeDefined();
  expect(subject.root.find('div', 'roster-profile')!.hidden).toBe(true);
  expect((subject.root.find('div', 'roster-profile') as unknown as { inert?: boolean }).inert).not.toBe(true);
  expect(subject.row(selected.id).disabled).toBe(false);
  expect(drawer.attrs.role).toBe('region');
  const heading = drawer.find('h2', 'roster-project-title')!;
  expect(drawer.attrs['aria-labelledby']).toBe(heading.attrs.id);
  expect(subject.row(selected.id).attrs['aria-controls']).toBe(drawer.attrs.id);
  expect(subject.row(selected.id).attrs['aria-expanded']).toBe('true');
  expect(subject.root.find('div', 'roster-profile')!.find('button')).toBeUndefined();
  expect(drawer.all().map(element => element.text).join('|')).toContain('抽屉时间线原文');
  expect(drawer.find('button', 'drawer-open-folder')).toBeDefined();
  expect(drawer.find('button', 'drawer-close')!.focused).toBe(true);
  subject.root.find('div', 'df-roster')!.fire('keydown', { key: 'Escape', preventDefault() {} });
  expect(subject.drawer()).toBeUndefined();
  expect(subject.row(selected.id).focused).toBe(true);
  expect(subject.row(selected.id).attrs['aria-expanded']).toBe('false');
  expect(subject.root.find('div', 'roster-profile')!.hidden).toBe(false);
  expect((subject.root.find('div', 'roster-profile') as unknown as { inert?: boolean }).inert).not.toBe(true);
  expect(subject.fake.store).toEqual(before);
});

it('Enter opens details but IME confirmation does not; the close button restores the current company', async () => {
  const subject = await setup(), selected = subject.deals[1]!;
  for (const event of [{ key: 'Enter', isComposing: true }, { key: 'Enter', keyCode: 229 }]) {
    subject.row(selected.id).fire('keydown', event); expect(subject.drawer()).toBeUndefined();
  }
  subject.row(selected.id).fire('keydown', { key: 'Enter', isComposing: false, preventDefault() {} });
  expect(subject.drawer().find('h2', 'roster-project-title')!.text).toBe(selected.name);
  subject.drawer().find('button', 'drawer-close')!.fire('click'); await tick();
  expect(subject.drawer()).toBeUndefined(); expect(subject.row(selected.id).focused).toBe(true);
});

it('drawer project navigation and another row click switch dossiers without losing a reachable focus target', async () => {
  const subject = await setup();
  const ids = subject.rows().map(element => element.attrs['data-deal-id']!);
  const names = new Map(subject.deals.map(deal => [deal.id, deal.name]));
  subject.row(ids[0]!).fire('click');
  expect(subject.drawer().find('button', 'drawer-next-project')!.attrs['aria-label']).toContain(names.get(ids[1]!));
  subject.drawer().find('button', 'drawer-next-project')!.fire('click'); await tick();
  expect(subject.drawer().find('h2', 'roster-project-title')!.text).toBe(names.get(ids[1]!));
  expect(subject.drawer().find('button', 'drawer-next-project')!.focused).toBe(true);
  subject.drawer().find('button', 'drawer-next-project')!.fire('click'); await tick();
  expect(subject.drawer().find('button', 'drawer-next-project')!.disabled).toBe(true);
  expect(subject.drawer().find('button', 'drawer-previous-project')!.focused).toBe(true);
  subject.row(ids[0]!).fire('click');
  expect(subject.drawer().find('h2', 'roster-project-title')!.text).toBe(names.get(ids[0]!));
  expect(subject.drawer().find('button', 'drawer-close')!.focused).toBe(true);
  subject.root.find('div', 'df-roster')!.fire('keydown', { key: 'Escape', preventDefault() {} });
  expect(subject.row(ids[0]!).focused).toBe(true);
});

it('arrow navigation moves between visible companies while keeping the drawer and list keyboard focus usable', async () => {
  const subject = await setup(), ids = subject.rows().map(element => element.attrs['data-deal-id']!);
  subject.row(ids[0]!).fire('click');
  subject.row(ids[0]!).fire('keydown', { key: 'ArrowDown', preventDefault() {} });
  expect(subject.row(ids[1]!).focused).toBe(true);
  expect(subject.row(ids[1]!).attrs['aria-expanded']).toBe('true');
  subject.row(ids[1]!).fire('keydown', { key: 'Home', preventDefault() {} });
  expect(subject.row(ids[0]!).focused).toBe(true);
  expect(subject.row(ids[0]!).attrs['aria-expanded']).toBe('true');
});

it('a background refresh preserves drawer navigation focus and does not rewrite the updated project', async () => {
  const subject = await setup(), selected = subject.deals[0]!;
  subject.row(selected.id).fire('click'); const previous = subject.drawer().find('button', 'drawer-close')!;
  const content = setFrontmatterKey(subject.fake.store.get(selected.path)!, 'sector', '虚构赛道');
  subject.fake.externalWrite(selected.path, content); await tick(130);
  expect(subject.drawer().find('button', 'drawer-close')).not.toBe(previous);
  expect(subject.drawer().find('button', 'drawer-close')!.focused).toBe(true);
  expect(subject.fake.store.get(selected.path)).toBe(content);
});

it('a focused timeline control is restored by its event key rather than its position after refresh', async () => {
  const subject = await setup(), selected = subject.deals[0]!;
  subject.row(selected.id).fire('click');
  const source = subject.drawer().find('button', 'roster-open-source')!;
  source.focus(); source.fire('focus');
  const content = setFrontmatterKey(subject.fake.store.get(selected.path)!, 'sector', '更新后的虚构赛道');
  subject.fake.externalWrite(selected.path, content); await tick(130);
  const refreshed = subject.drawer().find('button', 'roster-open-source')!;
  expect(refreshed).not.toBe(source); expect(refreshed.focused).toBe(true);
  expect(subject.fake.store.get(selected.path)).toBe(content);
});

it('the roster offers the native project table without rewriting a user-customized Base', async () => {
  const subject = await setup();
  const path = '视图/项目.base';
  const custom = 'filters:\n  and:\n    - sector == "虚构赛道"\nviews:\n  - type: table\n    name: 用户自定列与过滤\n    order:\n      - file.name\n      - sector\n';
  await subject.fake.app.vault.process(subject.fake.app.vault.getAbstractFileByPath(path) as never, () => custom);
  const before = new Map(subject.fake.store);
  subject.root.find('button', 'roster-open-base')!.fire('click'); await tick();
  expect(subject.fake.opened.at(-1)).toBe(path);
  expect(subject.fake.store).toEqual(before);
});

it('F1: opening details replaces the dossier in its layout slot so no visible inactive controls remain', async () => {
  const subject = await setup(), selected = subject.deals[0]!;
  const before = new Map(subject.fake.store);
  subject.row(selected.id).fire('click');
  const profile = subject.root.find('div', 'roster-profile')!;
  const existingButton = profile.find('button', 'roster-open-project');
  console.info('F1 interaction state', JSON.stringify({
    profileHidden: profile.hidden,
    profileInert: (profile as unknown as { inert?: boolean }).inert ?? false,
    profileOpenButtonExists: !!existingButton,
    profileOpenButtonDisabled: existingButton?.disabled ?? null,
    drawerParent: subject.drawer().parentElement?.cls,
  }));
  expect(profile.hidden).toBe(true);
  expect((profile as unknown as { inert?: boolean }).inert).not.toBe(true);
  expect(profile.find('button')).toBeUndefined();
  expect(subject.drawer().parentElement?.cls).toBe('roster-layout');
  const count = subject.fake.opened.length;
  subject.drawer().find('button', 'roster-open-project')!.fire('click'); await tick();
  expect(subject.fake.opened.length).toBe(count + 1);
  expect(subject.fake.opened.at(-1)).toBe(selected.path);
  subject.root.find('div', 'df-roster')!.fire('keydown', { key: 'Escape', preventDefault() {} });
  const restored = subject.root.find('div', 'roster-profile')!;
  expect(restored.hidden).toBe(false);
  expect(restored.find('h2', 'roster-project-title')!.text).toBe(selected.name);
  restored.find('button', 'roster-open-project')!.fire('click'); await tick();
  expect(subject.fake.opened.length).toBe(count + 2);
  expect(subject.row(selected.id).attrs['aria-expanded']).toBe('false');
  expect(subject.fake.store).toEqual(before);
});
