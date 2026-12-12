import { describe, it, expect, beforeEach, vi } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Modal, Notice, type Command, type FakeEl } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen } from '../../src/shell/actions';
import { JOURNAL_PATH } from '../../src/shell/journal';
import { unblockWrites } from '../../src/shell/lock';
import { parseFrontmatter, setFrontmatterKey } from '../../src/core/frontmatter';
import { ReportModal } from '../../src/shell/ReportModal';
import type { LoadedReport, SavePlan } from '../../src/core/reports';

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


describe('round 1 audit (shell)', () => {
  it('an unchanged re-save does not touch plugin data either (item 6)', async () => {
    const s = await firstReport();
    let saves = 0;
    const real = s.plugin.saveData.bind(s.plugin);
    s.plugin.saveData = async d => { saves++; await real(d); };
    const m = await s.open();
    await click(m, 'save');
    expect(m.opened).toBe(false);
    expect(saves).toBe(0);
  });

  it('the preview says plainly when nothing will be written (item 10)', async () => {
    const s = await firstReport();
    const m = await s.open();
    await click(m, 'preview');
    expect(m.contentEl.find('div', 'plan-lines')!.children[0]!.text).toBe('没有任何改动,保存不会写入任何文件。');
  });

  const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/示例项目甲.md' }];
  const noPlan = async (): Promise<SavePlan> => ({ add: [], keep: [], remove: [], files: [] });
  const author = (m: ReportModal) => (m as unknown as M).contentEl.find('input', 'author')!;

  it('when loading would fail, no 载入 button is offered; only the reason is shown (item 11)', async () => {
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '', noPlan, async () => undefined, [],
      async () => { throw new Error('「周报/x.md」第 9 行有表格之外的内容'); });
    m.open();
    const a = author(m); a.value = '作者乙'; a.fire('input'); a.fire('change'); await tick();
    const el = (m as unknown as M).contentEl;
    expect(el.find('button', 'load-saved')).toBeUndefined();
    expect(el.find('div', 'load-note')!.text).toContain('第 9 行');
  });

  it('a slow answer for an earlier author never overrides the answer for the current one, and does not wipe the error shown (item 11)', async () => {
    const resolvers: Array<(v: LoadedReport | null) => void> = [];
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '', noPlan, async () => { throw new Error('保存失败的原因'); }, [],
      () => new Promise(r => { resolvers.push(r); }));
    m.open();
    const el = (m as unknown as M).contentEl;
    const initialAuthor = author(m); initialAuthor.value = '作者甲'; initialAuthor.fire('input');
    const company = el.find('select', 'deal')!; company.value = deals[0]!.id; company.fire('change');
    const content = el.find('input', 'text')!; content.value = '有效内容'; content.fire('input');
    el.find('button', 'save')!.fire('click'); await tick();
    expect(el.find('div', 'deal-flow-msg')!.text).toBe('周报没有保存:保存失败的原因。草稿还在这里,处理好后可以再点「保存周报」。'); // issue #11:失败说明带上状态与下一步
    const a = author(m);
    a.value = '作者乙'; a.fire('input'); a.fire('change');
    a.value = '作者丙'; a.fire('input'); a.fire('change');
    resolvers[1]!(null); await tick();                       // 当前作者(丙)没有周报
    resolvers[0]!({ snapshot: { path: 'p', author: '作者乙', week: '2026-11-30', text: '', events: [] }, rows: [], affairs: [] }); await tick(); // 乙的回答晚到
    expect(el.find('button', 'load-saved')).toBeUndefined();
    expect(el.find('div', 'deal-flow-msg')!.text).toBe('周报没有保存:保存失败的原因。草稿还在这里,处理好后可以再点「保存周报」。'); // issue #11:失败说明带上状态与下一步
  });
});

describe('round 2 audit (dialog)', () => {
  const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/示例项目甲.md' }];
  const noPlan = async (): Promise<SavePlan> => ({ add: [], keep: [], remove: [], files: [] });
  const saved = (who: string): LoadedReport => ({ snapshot: { path: 'p', author: who, week: '2026-11-30', text: '', events: [] }, rows: [], affairs: [] });

  it('two checks for the same author answered out of order: the earlier, slower "no report" does not wipe the offer (item 5)', async () => {
    const resolvers: Array<(v: LoadedReport | null) => void> = [];
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '', noPlan, async () => undefined, [],
      () => new Promise(r => { resolvers.push(r); }));
    m.open();
    const el = (m as unknown as M).contentEl;
    const a = el.find('input', 'author')!;
    a.value = '作者乙'; a.fire('input'); a.fire('change');
    a.fire('change');                                   // 同一作者再查一次(例如失焦两次)
    resolvers[1]!(saved('作者乙')); await tick();        // 后发的先回来:有周报
    expect(el.find('button', 'load-saved')).toBeDefined();
    resolvers[0]!(null); await tick();                  // 先发的晚回来:说「没有」
    expect(el.find('button', 'load-saved')).toBeDefined();
  });

  it('typing a new author voids a check still in flight even when nothing is shown yet (low item)', async () => {
    const resolvers: Array<(v: LoadedReport | null) => void> = [];
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '', noPlan, async () => undefined, [],
      () => new Promise(r => { resolvers.push(r); }));
    m.open();
    const el = (m as unknown as M).contentEl;
    const a = el.find('input', 'author')!;
    a.value = '作者乙'; a.fire('input'); a.fire('change');
    a.value = '作者乙二'; a.fire('input');               // 改了名字,还没触发 change
    a.value = '作者乙'; a.fire('input');                 // 又改回来:旧检查不能再算数
    resolvers[0]!(saved('作者乙')); await tick();
    expect(el.find('button', 'load-saved')).toBeUndefined();
  });

  it('clicking 载入 when loading then fails shows only the reason, with no 载入 button left beside it (item 5)', async () => {
    let calls = 0;
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '', noPlan, async () => undefined, [],
      async (who: string) => { calls++; if (calls === 1) return saved(who); throw new Error('周报第 7 行与事件笔记不一致'); });
    m.open();
    const el = (m as unknown as M).contentEl;
    const a = el.find('input', 'author')!;
    a.value = '作者乙'; a.fire('input'); a.fire('change'); await tick();
    el.find('button', 'load-saved')!.fire('click'); await tick();
    expect(el.find('div', 'load-note')!.text).toContain('第 7 行');
    expect(el.find('button', 'load-saved')).toBeUndefined();
  });

  it('redrawing the load area does not keep detached 载入 buttons in the busy-state list (low item)', async () => {
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '', noPlan, async () => undefined, [],
      async (who: string) => saved(who));
    m.open();
    const el = (m as unknown as M).contentEl;
    const a = el.find('input', 'author')!;
    a.value = '作者乙'; a.fire('input');
    for (let i = 0; i < 3; i++) { a.fire('change'); await tick(); } // 同一作者查三次:载入区重画三次
    const isLoad = (c: FakeEl) => c.cls.split(/\s+/).includes('load-saved');
    expect(el.all().filter(isLoad)).toHaveLength(1);
    const controls = (m as unknown as { controls: FakeEl[] }).controls;
    expect(controls.filter(isLoad)).toHaveLength(1);
  });
});

describe('device test follow-up: the confirm button says what it will delete', () => {
  it('after the removal preview the save button reads 「确认并保存(将删除 N 条)」; editing again turns it back', async () => {
    const s = await firstReport();
    const m = await s.open();
    const save = () => m.contentEl.find('button', 'save')!;
    expect(save().text).toBe('保存周报');
    await click(m, 'del', 1);
    expect(save().text).toBe('保存周报');          // 还没看过预览
    await click(m, 'save');                          // 先出预览,不写
    expect(m.opened).toBe(true);
    expect(save().text).toBe('确认并保存(将删除 1 条)');
    const t = rows(m)[0]!.find('input', 'text')!; t.value = '第一条(又改了)'; t.fire('input');
    expect(save().text).toBe('保存周报');          // 预览作废:按钮也回到普通保存
    await click(m, 'save');
    expect(save().text).toBe('确认并保存(将删除 1 条)');
    await click(m, 'save');
    expect(m.opened).toBe(false);
  });
});


it('a real late commit conflict offers the dialog draft without issuing a save-success notice', async () => {
  const { fake, open } = await firstReport();
  const event = eventByText(fake, '第一条')!;
  const m = await open();
  const field = rows(m)[0]!.find('input', 'text')!;
  field.value = '表格里的修改'; field.fire('input');
  const process = fake.app.vault.process;
  let external = '';
  fake.app.vault.process = (file, fn) => process(file, text => {
    const next = fn(text);
    if (file.path === JOURNAL_PATH) {
      external = setFrontmatterKey(fake.store.get(event)!, '外部备注', '保留此值');
      fake.externalWrite(event, external);
    }
    return next;
  });
  const clipboard = vi.fn(async (_text: string) => {});
  vi.stubGlobal('navigator', { clipboard: { writeText: clipboard } });
  try {
    Notice.reset();
    await click(m, 'save');
    expect(m.opened).toBe(true);
    expect(Notice.messages.join('\n')).not.toContain('已保存周报');
    expect(m.contentEl.all().map(el => el.text).join('\n')).toContain('周报保存的结果待确认');
    expect(field.value).toBe('表格里的修改');
    const draft = m.contentEl.find('textarea', 'draft-text')!.value;
    expect(draft).toContain('表格里的修改');
    await click(m, 'copy-draft');
    expect(clipboard).toHaveBeenCalledWith(draft);
    expect(fake.store.get(event)).toBe(external);
    expect(JSON.parse(fake.store.get(JOURNAL_PATH)!).committed).toBe(true);
  } finally { vi.unstubAllGlobals(); }
});
