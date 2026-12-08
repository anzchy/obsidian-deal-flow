import { describe, it, expect, beforeEach } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Notice, __setApiVersion, type Command } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen, createEngagementAndOpen, ensureScaffold, loadSavedReport, saveReport } from '../../src/shell/actions';
import { JOURNAL_PATH } from '../../src/shell/journal';
import { unblockWrites } from '../../src/shell/lock';
import { ReportError, type Row } from '../../src/core/reports';
import { ReportModal } from '../../src/shell/ReportModal';
import { CommitPendingError } from '../../src/shell/journal';
import type { FakeEl } from '../mocks/obsidian';

/** issue #11 / DATA-03 / DATA-04 在外壳里的样子:启动提示、「检查跟进数据」、保存被拒时磁盘不变、弹窗里的失败说明。全部为虚构数据。 */
const W = '2026-11-30';
const RP = '周报/2026-W49-作者甲.md';
const rng = (start: number) => { let i = start; return () => String(i++); };
beforeEach(() => { Notice.reset(); __setApiVersion('1.15.1'); unblockWrites(); });

const boot = async (initial: Record<string, string> = {}) => {
  const fake = makeFakeApp(initial);
  const plugin = new DealFlowPlugin(fake.app as never, {} as never);
  await plugin.onload();
  await fake.runLayoutReady();
  const cmd = (id: string) => (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === id)!;
  return { fake, plugin, cmd };
};
/** 项目甲(带一条跟进)、项目乙,作者甲本周已存一份周报。 */
const seed = async () => {
  const fake = makeFakeApp();
  await ensureScaffold(fake.app as never);
  const a = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  await createDealAndOpen(fake.app as never, { name: '示例项目乙' }, () => 'b2c3d4e5');
  await createEngagementAndOpen(fake.app as never, { dealId: a.id, fund: '主基金' }, () => '11111111', '2026-12-01');
  await saveReport(fake.app as never, { author: '作者甲', week: W, rows: [{ dealId: a.id, type: '进展', text: '第一条', day: '2026-12-03' }] }, rng(10000000));
  return { fake, files: Object.fromEntries(fake.store), dealId: a.id };
};

describe('hand-edited deal notes at start-up and in 检查跟进数据 (DATA-03)', () => {
  it('a clean vault: no deal-note notice at start-up, and the check says all is well', async () => {
    const { files } = await seed();
    const { cmd } = await boot(files);
    expect(Notice.messages.filter(m => m.includes('项目笔记'))).toEqual([]);
    Notice.reset();
    await cmd('check-stages').callback!();
    expect(Notice.messages).toHaveLength(1);
    expect(Notice.messages[0]).toContain('跟进数据一致');
    expect(Notice.messages[0]).toContain('项目笔记的属性都能读懂');
  });

  it('broken YAML in a deal note: start-up names the note and line, nothing throws, the other deal still works', async () => {
    const { files } = await seed();
    files['项目/示例项目乙.md'] = files['项目/示例项目乙.md']!.replace('name: 示例项目乙', 'name:示例项目乙');
    const { fake, cmd } = await boot(files);
    const msg = Notice.messages.find(m => m.includes('项目笔记'))!;
    expect(msg).toContain('项目/示例项目乙.md 第 3 行:冒号后面要有一个空格');
    expect(Notice.messages.filter(m => m.includes('操作失败'))).toEqual([]);
    Notice.reset();
    await cmd('check-stages').callback!();
    expect(Notice.messages.join('\n')).toContain('项目/示例项目乙.md 第 3 行');
    // 甲的周报照常能载入
    expect((await loadSavedReport(fake.app as never, '作者甲', W))!.rows).toHaveLength(1);
  });

  it('derived properties deleted and names/aliases changed by hand: start-up rebuilds them from events on disk, no warning', async () => {
    const { files } = await seed();
    const p = '项目/示例项目甲.md';
    files[p] = files[p]!.replace(/last_activity: .*\n/, '').replace(/stale_from: .*\n/, '').replace(/engagement_summary: .*\n/, '')
      .replace('name: 示例项目甲', "name: '示例项目甲(新名)'").replace('aliases: []', 'aliases: 甲');
    expect(files[p]).not.toContain('last_activity');
    const { fake } = await boot(files);
    expect(fake.store.get(p)).toContain('last_activity: 2026-12-03'); // 读盘:按事件重建并写回
    expect(fake.store.get(p)).toContain('engagement_summary: [主基金 · 线索]');
    expect(fake.store.get(p)).toContain("name: '示例项目甲(新名)'"); // 用户的写法原样保留
    expect(fake.store.get(p)).toContain('aliases: 甲');
    expect(Notice.messages.filter(m => m.includes('项目笔记的属性'))).toEqual([]);
  });

  it('the deal-note check failing never blocks start-up', async () => {
    const { files } = await seed();
    files['项目/坏.md'] = '\u0000'.repeat(3) + '---\ndeal_id: [\n';
    await expect(boot(files)).resolves.toBeDefined();
    expect(Notice.messages.filter(m => m.includes('操作失败'))).toEqual([]);
  });
});

describe('saving next to a hand-broken saved report (DATA-04)', () => {
  it('a fresh save is refused with file + line, and the disk is not touched at all', async () => {
    const { fake, dealId } = await seed();
    fake.store.set(RP, fake.store.get(RP)!.replace('week: 2026-11-30', 'week: 2026-12-07'));
    const before = new Map(fake.store);
    const err = await saveReport(fake.app as never, { author: '作者甲', week: W, rows: [{ dealId, type: '进展', text: '新草稿', day: '2026-12-04' }] }, rng(20000000)).catch(e => e);
    expect(err).toBeInstanceOf(ReportError);
    expect((err as Error).message).toMatch(/「周报\/2026-W49-作者甲\.md」第 2 行:属性 week 是 2026-12-07/);
    expect(fake.store).toEqual(before);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('loading it in the dialog flow gives the same location', async () => {
    const { fake } = await seed();
    fake.store.set(RP, fake.store.get(RP)!.replace(/(- 进展:第一条 <!-- ev:ev-10000000 -->)/, '$1\n$1'));
    await expect(loadSavedReport(fake.app as never, '作者甲', W)).rejects.toThrow(/第 \d+ 行和第 \d+ 行是同一条记录\(ev-10000000\)/);
  });
});

describe('ReportModal failure text (issue #11: what happened, data state, what to do; draft kept)', () => {
  const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }];
  const mk = (fail: () => Error) => {
    const m = new ReportModal({} as never, deals, W, '2026-12-03', '作者甲',
      async () => ({ add: [], keep: [], remove: [], files: [] }), async () => { throw fail(); });
    m.open();
    const el = () => (m as unknown as { contentEl: FakeEl }).contentEl;
    const row = () => el().find('div', 'deal-flow-rows')!.children[0]!;
    row().find('select', 'deal')!.value = 'd-1'; row().find('select', 'deal')!.fire('change');
    row().find('input', 'text')!.value = '电话沟通'; row().find('input', 'text')!.fire('input');
    return { m, el, row };
  };
  const shown = (el: () => FakeEl) => el().all().filter(c => (c.cls ?? '').includes('df-error')).map(c => c.text).join('\n');

  it('an ordinary failure: not saved, the reason, draft still here; the row is still filled in', async () => {
    const { el, row } = mk(() => new Error('磁盘已满'));
    el().find('button', 'save')!.fire('click'); await new Promise(r => setTimeout(r, 0));
    const t = shown(el);
    expect(t).toContain('周报没有保存:磁盘已满');
    expect(t).toContain('草稿还在');
    expect(row().find('input', 'text')!.value).toBe('电话沟通');
  });

  it('a validation problem is shown exactly as the core wrote it', async () => {
    const { el } = mk(() => new ReportError('report-exists', '这位作者本周已经有一篇周报,但插件载入不了它'));
    el().find('button', 'save')!.fire('click'); await new Promise(r => setTimeout(r, 0));
    expect(shown(el)).toBe('这位作者本周已经有一篇周报,但插件载入不了它');
  });

  it('a pending commit says the result is to be confirmed', async () => {
    const { el } = mk(() => new CommitPendingError('提交状态无法确认'));
    el().find('button', 'save')!.fire('click'); await new Promise(r => setTimeout(r, 0));
    expect(shown(el)).toContain('周报保存的结果待确认:提交状态无法确认');
  });
});
