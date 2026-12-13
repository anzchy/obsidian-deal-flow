import { expect, it } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { makeFakeApp } from '../fakes/fake-app';
import { attachViewWorkspace } from '../fakes/view-app';
import { type Command, type FakeEl, type ItemView, type WorkspaceLeaf } from '../mocks/obsidian';
import { createDealAndOpen, createEngagementAndOpen, localToday } from '../../src/shell/actions';
import { ROSTER_VIEW } from '../../src/shell/RosterView';

it('the actual roster renders a bounded name element and a separate line for every parallel engagement', async () => {
  const fake = makeFakeApp(), app = fake.app as never;
  const plugin = new DealFlowPlugin(app, {} as never);
  const dock = attachViewWorkspace(fake, (plugin as unknown as { views: Map<string, (leaf: WorkspaceLeaf) => ItemView> }).views);
  await plugin.onload(); await fake.runLayoutReady(); await new Promise(resolve => setTimeout(resolve, 30));
  const name = '示例很长的公司名称与LongUnbrokenCompanyNameForWrapping';
  const deal = await createDealAndOpen(app, { name }, () => '11111111');
  for (const id of ['22222222', '33333333', '44444444', '55555555']) {
    await createEngagementAndOpen(app, { dealId: deal.id, fund: '主基金' }, () => id, localToday());
  }
  await createDealAndOpen(app, { name: '示例未接触公司' }, () => '66666666');
  const command = (plugin as unknown as { commands: Command[] }).commands.find(item => item.id === 'open-ledger')!;
  await command.callback!();
  const view = dock.leaves.find(leaf => leaf.view?.getViewType() === ROSTER_VIEW)!.view!;
  try {
    const root = view.contentEl as unknown as FakeEl;
    const rows = root.all().filter(element => element.tag === 'button' && element.cls.split(/\s+/).includes('roster-company'));
    const row = rows.find(element => element.attrs['data-deal-id'] === deal.id)!;
    expect(row.find('span', 'roster-company-name')!.text).toBe(name);
    expect(row.children.filter(element => element.cls.split(/\s+/).includes('roster-dot'))).toHaveLength(4);
    expect(rows.some(element => element.children.some(child => child.text.includes('未接触')))).toBe(true);
  } finally { await view.onClose(); }
});
