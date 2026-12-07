import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Modal, Notice, type Command, type FakeEl } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen } from '../../src/shell/actions';
import { parseFrontmatter } from '../../src/core/frontmatter';

const tick = () => new Promise(r => setTimeout(r, 20));
// 周报默认是「本周」:把时钟钉在 2026-W49 的周三(本地正午),否则断言里的 W49 会随真实日期过期(CI 在 2026-12-07 起失败)。
// 只假 Date,setTimeout 照常走(tick 依赖它)。
beforeEach(() => {
  Notice.reset(); Modal.instances.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 11, 2, 12));
});
afterEach(() => { vi.useRealTimers(); });

const engNote = (id: string, dealId: string, o: { fund?: string; outcome?: string } = {}) =>
  `---\nengagement_id: ${id}\ndeal_id: ${dealId}\nfund_id: ${o.fund ?? '主基金'}\nstage: ${o.outcome ? '' : '初聊'}\noutcome: ${o.outcome ?? ''}\nstarted: 2026-11-01\n---\n`;

/** 走真实的 main.ts 接线:命令 → 弹窗(带跟进下拉)→ 预览/保存 → 落盘。 */
const open = async (seed: (dealId: string, store: Map<string, string>) => void) => {
  const fake = makeFakeApp();
  const plugin = new DealFlowPlugin(fake.app as never, {} as never);
  await plugin.onload(); await fake.runLayoutReady();
  const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  seed(deal.id, fake.store);
  const cmd = (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'write-report')!;
  await cmd.callback!(); await tick();
  const modal = Modal.instances.at(-1) as unknown as { opened: boolean; contentEl: FakeEl };
  const row = () => modal.contentEl.find('div', 'deal-flow-rows')!.children[0]!;
  const fill = (dealId: string) => {
    const s = row().find('select', 'deal')!; s.value = dealId; s.fire('change');
    const t = row().find('input', 'text')!; t.value = '电话沟通'; t.fire('input');
    const a = modal.contentEl.find('input', 'author')!; a.value = '作者甲'; a.fire('input');
  };
  const events = () => [...fake.store].filter(([k]) => k.startsWith('事件/')).map(([, v]) => parseFrontmatter(v).data);
  return { fake, deal, modal, row, fill, events, save: () => modal.contentEl.find('button', 'save')!, preview: () => modal.contentEl.find('button', 'preview')! };
};

describe('write-report wiring with engagement attribution (WEEK-04)', () => {
  it('auto-attributes to the only active engagement and writes a linked source', async () => {
    const { deal, fill, save, events } = await open((id, s) => s.set('跟进/eng-a.md', engNote('eng-a', id)));
    fill(deal.id); save().fire('click'); await tick();
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ deal_id: deal.id, engagement_id: 'eng-a', source: '[[周报/2026-W49-作者甲]]' });
  });

  it('refuses to save when several engagements are attributable and none is chosen; the preview refuses too', async () => {
    const { deal, modal, fill, save, preview, events } = await open((id, s) => {
      s.set('跟进/eng-a.md', engNote('eng-a', id)); s.set('跟进/eng-b.md', engNote('eng-b', id, { fund: '专项基金A' }));
    });
    fill(deal.id);
    preview().fire('click'); await tick();
    expect(modal.contentEl.find('div', 'deal-flow-msg')!.text).toContain('第 1 行请选跟进或「仅项目」');
    save().fire('click'); await tick();
    expect(events()).toHaveLength(0);
    expect(modal.opened).toBe(true);
  });

  it('saves with the engagement the user picked', async () => {
    const { deal, row, fill, save, events } = await open((id, s) => {
      s.set('跟进/eng-a.md', engNote('eng-a', id)); s.set('跟进/eng-b.md', engNote('eng-b', id, { fund: '专项基金A' }));
    });
    fill(deal.id);
    const sel = row().find('select', 'engagement')!; sel.value = 'eng-b'; sel.fire('change');
    save().fire('click'); await tick();
    expect(events()[0]).toMatchObject({ engagement_id: 'eng-b' });
  });

  it('does not attribute to an engagement that ended in 放弃', async () => {
    const { deal, fill, save, events } = await open((id, s) => s.set('跟进/eng-a.md', engNote('eng-a', id, { outcome: '放弃' })));
    fill(deal.id); save().fire('click'); await tick();
    expect(events()[0]!.engagement_id).toBeNull();
  });
});
