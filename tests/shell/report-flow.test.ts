import { describe, it, expect, beforeEach } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Modal, Notice, type Command, type FakeEl } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen } from '../../src/shell/actions';
import { JOURNAL_PATH } from '../../src/shell/journal';

const tick = () => new Promise(r => setTimeout(r, 20));
beforeEach(() => { Notice.reset(); Modal.instances.length = 0; });

/** 走真实的 main.ts 接线:命令 → 弹窗 → 保存。失败时弹窗必须保持打开、草稿保留(审计 #2)。 */
const open = async () => {
  const fake = makeFakeApp();
  const plugin = new DealFlowPlugin(fake.app as never, {} as never);
  await plugin.onload(); await fake.runLayoutReady();
  const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  const cmd = (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'write-report')!;
  await cmd.callback!(); await tick();
  if (!Modal.instances.length) throw new Error('modal not created; notices=' + JSON.stringify(Notice.messages));
  const modal = Modal.instances.at(-1) as unknown as { opened: boolean; contentEl: FakeEl };
  const row = () => modal.contentEl.find('div', 'deal-flow-rows')!.children[0]!;
  const fill = (text: string, dealId = deal.id) => {
    const sel = row().find('select', 'deal')!; sel.value = dealId; sel.fire('change');
    const t = row().find('input', 'text')!; t.value = text; t.fire('input');
  };
  const who = (name: string) => { const a = modal.contentEl.find('input', 'author')!; a.value = name; a.fire('input'); };
  const save = () => modal.contentEl.find('button', 'save')!;
  return { fake, plugin, deal, modal, fill, save, row, who };
};

describe('write-report command wiring', () => {
  it('saves a valid row: report and event written, modal closes, user is told', async () => {
    const { fake, modal, fill, save, who } = await open();
    who('作者甲'); fill('电话沟通'); save().fire('click'); await tick();
    expect([...fake.store.keys()].filter(k => k.startsWith('事件/'))).toHaveLength(1);
    expect([...fake.store.keys()].some(k => k.startsWith('周报/'))).toBe(true);
    expect(modal.opened).toBe(false);
    expect(Notice.messages.join('\n')).toContain('已保存周报');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('refuses to save without an author name and says so', async () => {
    const { modal, fill, save } = await open();
    fill('x'); save().fire('click'); await tick();
    expect(modal.opened).toBe(true);
    expect(save().disabled).toBe(true);
    expect(modal.contentEl.find('div', 'report-validation')!.text).toContain('作者');
  });

  it('keeps the modal open and the draft when validation fails, showing the reason inline', async () => {
    const { fake, modal, save, row } = await open();
    save().fire('click'); await tick();
    expect(modal.opened).toBe(true);
    expect(save().disabled).toBe(true);
    expect(modal.contentEl.find('div', 'row-problems')!.text).toContain('第 1 行');
    expect([...fake.store.keys()].some(k => k.startsWith('事件/'))).toBe(false);
    expect(row()).toBeDefined();
  });

  it('keeps the modal open, the typed author and rows, and writes nothing when the disk write fails', async () => {
    const { fake, modal, fill, save, row, who } = await open();
    who('作者甲'); fill('不能丢的内容');
    fake.failOn.create = p => (p.startsWith('周报/') ? new Error('磁盘已满') : undefined);
    save().fire('click'); await tick();
    expect(modal.opened).toBe(true);
    expect(modal.contentEl.find('div', 'deal-flow-msg')!.text).toContain('磁盘已满');
    expect(modal.contentEl.find('input', 'author')!.value).toBe('作者甲');
    expect(row().find('input', 'text')!.value).toBe('不能丢的内容');
    expect([...fake.store.keys()].some(k => k.startsWith('事件/') || k.startsWith('周报/'))).toBe(false);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('merges remembered author into existing plugin data instead of overwriting other fields', async () => {
    const { plugin, modal, fill, save, who } = await open();
    await plugin.saveData({ otherSetting: 'keep-me', count: 3 });
    who('  作者/甲:  '); fill('电话沟通'); save().fire('click'); await tick();
    expect(modal.opened).toBe(false);
    expect(await plugin.loadData()).toEqual({ otherSetting: 'keep-me', count: 3, author: '作者甲' });
  });

  it('warns without failing the committed save when saveData throws', async () => {
    const { fake, plugin, modal, fill, save, who } = await open();
    plugin.saveData = async () => { throw new Error('写入设置失败'); };
    who('作者甲'); fill('已提交的内容'); save().fire('click'); await tick();
    expect(modal.opened).toBe(false);
    expect([...fake.store.keys()].some(k => k.startsWith('周报/'))).toBe(true);
    expect([...fake.store.keys()].filter(k => k.startsWith('事件/'))).toHaveLength(1);
    const notices = Notice.messages.join('\n');
    expect(notices).toContain('未能记住作者名');
    expect(notices).toContain('已保存周报');
  });
});
