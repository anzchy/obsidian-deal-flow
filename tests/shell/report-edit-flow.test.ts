import { describe, it, expect, beforeEach } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Modal, Notice, type Command, type FakeEl } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen } from '../../src/shell/actions';
import { unblockWrites } from '../../src/shell/lock';
import { parseFrontmatter, setFrontmatterKey } from '../../src/core/frontmatter';

// 走真实的 main.ts 接线:命令 → 弹窗(自动载入)→ 编辑 → 预览 → 保存。全部为虚构数据。
const tick = () => new Promise(r => setTimeout(r, 20));
beforeEach(() => { Notice.reset(); Modal.instances.length = 0; unblockWrites(); });
type M = { opened: boolean; contentEl: FakeEl };

async function setup() {
  const fake = makeFakeApp();
  const plugin = new DealFlowPlugin(fake.app as never, {} as never);
  await plugin.onload(); await fake.runLayoutReady();
  const a = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  const b = await createDealAndOpen(fake.app as never, { name: '示例项目乙' }, () => 'b1b2c3d4');
  const cmd = (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'write-report')!;
  const open = async (): Promise<M> => { await cmd.callback!(); await tick(); return Modal.instances.at(-1) as unknown as M; };
  return { fake, plugin, a, b, open };
}
const rows = (m: M) => m.contentEl.find('div', 'deal-flow-rows')!.children;
const fillRow = (m: M, i: number, dealId: string, text: string) => {
  const sel = rows(m)[i]!.find('select', 'deal')!; sel.value = dealId; sel.fire('change');
  const t = rows(m)[i]!.find('input', 'text')!; t.value = text; t.fire('input');
};
const click = async (m: M, cls: string, row?: number) => { (row === undefined ? m.contentEl : rows(m)[row]!).find('button', cls)!.fire('click'); await tick(); };
const texts = (m: M) => rows(m).map(r => r.find('input', 'text')!.value);
const eventFiles = (fake: ReturnType<typeof makeFakeApp>) => [...fake.store.keys()].filter(k => k.startsWith('事件/'));
const eventByText = (fake: ReturnType<typeof makeFakeApp>, text: string) => eventFiles(fake).find(k => parseFrontmatter(fake.store.get(k)!).body === `${text}\n`);

/** 首次写一份周报:甲·第一条、乙·第二条。 */
async function firstReport() {
  const s = await setup();
  const m = await s.open();
  const who = m.contentEl.find('input', 'author')!; who.value = '作者甲'; who.fire('input');
  fillRow(m, 0, s.a.id, '第一条');
  await click(m, 'add');
  fillRow(m, 1, s.b.id, '第二条');
  await click(m, 'save');
  expect(m.opened).toBe(false);
  return s;
}

describe('editing a saved weekly report from the command palette (WEEK-09, WEEK-10, WEEK-06)', () => {
  it('reopening loads the saved report; saving it again unchanged creates no duplicate events', async () => {
    const s = await firstReport();
    const m = await s.open();
    expect(texts(m)).toEqual(['第一条', '第二条']);
    expect(m.contentEl.find('input', 'author')!.disabled).toBe(true); // 草稿属于这份周报
    const before = new Map(s.fake.store);
    await click(m, 'save');
    expect(m.opened).toBe(false);
    expect(eventFiles(s.fake)).toHaveLength(2);
    expect(s.fake.store).toEqual(before);
    expect(Notice.messages.join('\n')).toContain('没有改动');
  });

  it('insert in the middle, reorder, delete: the preview lists the removal first, then the save applies it with ids intact', async () => {
    const s = await firstReport();
    const first = eventByText(s.fake, '第一条')!;
    const second = eventByText(s.fake, '第二条')!;
    const m = await s.open();
    await click(m, 'ins', 0);             // 在第一条下面插入
    fillRow(m, 1, s.b.id, '插在中间');
    await click(m, 'up', 1);              // 把新行挪到最上面
    expect(texts(m)).toEqual(['插在中间', '第一条', '第二条']);
    await click(m, 'del', 2);             // 删掉第二条
    await click(m, 'save');               // 有移除:先出预览,不写
    expect(m.opened).toBe(true);
    expect(s.fake.store.has(second)).toBe(true);
    const removal = m.contentEl.find('div', 'plan-remove')!;
    expect(removal.all().map(c => c.text).join('\n')).toContain('示例项目乙 · 进展');
    expect(removal.all().map(c => c.text).join('\n')).toContain('第二条');
    await click(m, 'save');               // 看过预览后再点:保存
    expect(m.opened).toBe(false);
    expect(s.fake.store.has(second)).toBe(false);
    expect(parseFrontmatter(s.fake.store.get(first)!).body).toBe('第一条\n'); // 原 ID 仍是原记录
    expect(eventFiles(s.fake)).toHaveLength(2);
    const again = await s.open();
    expect(texts(again)).toEqual(['插在中间', '第一条']); // 周报按项目分小节,小节顺序 = 表格里项目第一次出现的顺序(乙先出现)
  });

  it('a record with a recorded stage change is locked: no delete button, its fields disabled, with the reason shown', async () => {
    const s = await firstReport();
    const path = eventByText(s.fake, '第一条')!;
    let c = s.fake.store.get(path)!;
    c = setFrontmatterKey(c, 'stage_from', '线索'); c = setFrontmatterKey(c, 'stage_to', '初聊');
    s.fake.store.set(path, c);
    const m = await s.open();
    const row = rows(m)[0]!;
    expect(row.find('button', 'del')).toBeUndefined();
    expect(row.find('input', 'text')!.disabled).toBe(true);
    expect(row.find('select', 'type')!.disabled).toBe(true);
    expect(row.find('div', 'lock-note')!.text).toContain('不可删除或修改,只能用新事件更正');
    expect(rows(m)[1]!.find('button', 'del')).toBeDefined();
  });

  it('company affairs are saved into the report, create no event, and come back on reopen', async () => {
    const s = await firstReport();
    const m = await s.open();
    const ta = m.contentEl.find('textarea', 'affairs')!; ta.value = '行政:续签办公室租约\n人事:新同事入职'; ta.fire('input');
    await click(m, 'save');
    expect(m.opened).toBe(false);
    const report = [...s.fake.store].find(([k]) => k.startsWith('周报/'))![1];
    expect(report).toContain('## 公司事务\n- 行政:续签办公室租约\n- 人事:新同事入职');
    expect(eventFiles(s.fake)).toHaveLength(2);
    const again = await s.open();
    expect(again.contentEl.find('textarea', 'affairs')!.value).toBe('行政:续签办公室租约\n人事:新同事入职');
  });

  it('a report edited by hand outside the records is not loaded; the reason is shown in the dialog and nothing is overwritten', async () => {
    const s = await firstReport();
    const [rp, text] = [...s.fake.store].find(([k]) => k.startsWith('周报/'))!;
    s.fake.store.set(rp, `${text}\n手写的会议补充\n`);
    const m = await s.open();
    expect(m.opened).toBe(true);
    expect(m.contentEl.find('div', 'load-note')!.text).toContain('手写的会议补充');
    fillRow(m, 0, s.a.id, '想新写的一条');
    await click(m, 'save');
    expect(m.opened).toBe(true);
    expect(s.fake.store.get(rp)).toContain('手写的会议补充');
  });

  it('changing to an author who already has a report offers to load it instead of replacing the draft silently', async () => {
    const s = await firstReport();
    const m = await s.open();
    await click(m, 'switch-author');
    const who = m.contentEl.find('input', 'author')!;
    expect(who.disabled).toBe(false);
    expect(texts(m)).toEqual(['']);
    who.value = '作者甲'; who.fire('input'); who.fire('change'); await tick();
    expect(texts(m)).toEqual(['']);
    await click(m, 'load-saved');
    expect(texts(m)).toEqual(['第一条', '第二条']);
  });
});
