import { beforeEach, expect, it, vi } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Modal, Notice, type FakeEl, type Command } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen, loadSavedReport, localToday, saveReport } from '../../src/shell/actions';
import { JOURNAL_PATH } from '../../src/shell/journal';
import { unblockWrites } from '../../src/shell/lock';
import { parseFrontmatter, setFrontmatterKey } from '../../src/core/frontmatter';
import { mondayOf, reportPath } from '../../src/core/weeks';

const tick = () => new Promise(r => setTimeout(r, 30));
type M = { contentEl: FakeEl; opened: boolean };
beforeEach(() => { unblockWrites(); Modal.instances.length = 0; Notice.reset(); });
async function setup(active = true) {
  const fake = makeFakeApp();
  const plugin = new DealFlowPlugin(fake.app as never, {} as never);
  await plugin.onload(); await fake.runLayoutReady(); await tick();
  const deal = await createDealAndOpen(fake.app as never, { name: '示例星云', aliases: ['星云甲'] }, () => 'a1b2c3d4');
  if (active) fake.state.active = deal.path;
  await plugin.saveData({ author: '作者甲' });
  const cmd = (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'quick-capture');
  expect(cmd).toBeDefined();
  await cmd!.callback!(); await tick();
  const m = Modal.instances.at(-1) as unknown as M;
  return { fake, plugin, deal, m };
}
const field = (m: M, tag: string, cls: string) => m.contentEl.find(tag, cls)!;
const input = (m: M, cls: string, value: string) => { const el = field(m, 'input', cls); el.value = value; el.fire('input'); el.fire('change'); };
const save = async (m: M) => { field(m, 'button', 'submit').fire('click'); await tick(); };
const events = (s: Awaited<ReturnType<typeof setup>>) => [...s.fake.store].filter(([p]) => p.startsWith('事件/'));

it('real command carries the project by path, remembers author and saves consecutive records exactly once', async () => {
  const s = await setup();
  expect(field(s.m, 'select', 'deal').value).toBe(s.deal.id);
  expect(field(s.m, 'input', 'author').value).toBe('作者甲');
  expect(field(s.m, 'select', 'type').value).toBe('进展');
  const day = field(s.m, 'input', 'day').value;
  input(s.m, 'text', '初次交流');
  field(s.m, 'button', 'submit').fire('click'); field(s.m, 'button', 'submit').fire('click'); await tick();
  expect(events(s)).toHaveLength(1);
  expect(field(s.m, 'input', 'text').value).toBe('');
  const [ep, original] = events(s)[0]!;
  input(s.m, 'text', '继续跟进'); await save(s.m);
  expect(events(s)).toHaveLength(2); expect(s.fake.store.get(ep)).toBe(original);
  const loaded = await loadSavedReport(s.fake.app as never, '作者甲', mondayOf(day));
  expect(loaded!.rows.map(r => r.text)).toEqual(['初次交流', '继续跟进']);
  expect(parseFrontmatter(original).data.source).toContain(reportPath('作者甲', day).replace(/\.md$/, ''));
});

it('non-project entry requires explicit selection even when filtering one alias', async () => {
  const s = await setup(false);
  expect(field(s.m, 'select', 'deal').value).toBe('');
  input(s.m, 'deal-filter', '星云甲'); input(s.m, 'text', '访谈');
  await save(s.m); expect(events(s)).toHaveLength(0);
  const select = field(s.m, 'select', 'deal'); select.value = s.deal.id; select.fire('change');
  await save(s.m); expect(events(s)).toHaveLength(1);
});

it('failure preserves input, retry appends once, and changing date isolates weeks and authors', async () => {
  const s = await setup();
  input(s.m, 'day', '2026-12-08'); input(s.m, 'text', '补记交流');
  s.fake.failOn.create = p => p.startsWith('事件/') ? new Error('磁盘已满') : undefined;
  await save(s.m); expect(events(s)).toHaveLength(0);
  expect(field(s.m, 'input', 'text').value).toBe('补记交流');
  s.fake.failOn.create = undefined; await save(s.m); expect(events(s)).toHaveLength(1);
  const prior = new Map(events(s)); const report = s.fake.store.get(reportPath('作者甲', '2026-12-08'));
  input(s.m, 'day', '2026-12-15'); input(s.m, 'text', '次周进展'); await save(s.m);
  input(s.m, 'author', '作者乙'); input(s.m, 'text', '其他作者'); await save(s.m);
  expect(events(s)).toHaveLength(3);
  for (const [p, text] of prior) expect(s.fake.store.get(p)).toBe(text);
  expect(s.fake.store.get(reportPath('作者甲', '2026-12-08'))).toBe(report);
});

it('unreadable saved report rejects append and preserves disk and input', async () => {
  const s = await setup();
  input(s.m, 'day', '2026-12-08');
  await saveReport(s.fake.app as never, { author: '作者甲', week: '2026-12-07', rows: [{ dealId: s.deal.id, type: '进展', text: '已有内容', day: '2026-12-08' }], affairs: ['行政:虚构事项'] });
  const rp = reportPath('作者甲', '2026-12-08'); s.fake.externalWrite(rp, `${s.fake.store.get(rp)}\n手写补充\n`);
  const before = new Map(s.fake.store);
  input(s.m, 'text', '新输入'); await save(s.m);
  expect(s.fake.store).toEqual(before); expect(field(s.m, 'input', 'text').value).toBe('新输入');
  expect(s.m.contentEl.all().map(e => e.text).join('\n')).toContain('手写补充');
});

it('Cmd/Ctrl+Enter saves except while IME is composing', async () => {
  const s = await setup(); input(s.m, 'text', '输入法内容');
  s.m.contentEl.fire('keydown', { key: 'Enter', metaKey: true, isComposing: true }); await tick(); expect(events(s)).toHaveLength(0);
  s.m.contentEl.fire('keydown', { key: 'Enter', ctrlKey: true, isComposing: false, preventDefault() {} }); await tick(); expect(events(s)).toHaveLength(1);
});

// 系统时钟只在本用例内固定(只伪造 Date,计时器保持真实),覆盖「今天」与已存周相同、相邻、跨年三种情况。
it.each([
  ['same week as the saved report', '2026-12-09T10:00:00'],
  ['a later week', '2026-12-16T09:00:00'],
  ['a later year, late evening local time', '2027-01-04T23:30:00'],
])('appending preserves locked decisions, company affairs and the original event bytes; write-report reopens it (today in %s)', async (_label, now) => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
  try {
    const s = await setup();
    input(s.m, 'day', '2026-12-08');
    await saveReport(s.fake.app as never, { author: '作者甲', week: '2026-12-07', rows: [{ dealId: s.deal.id, type: '进展', text: '已有决策', day: '2026-12-08' }], affairs: ['行政:虚构事项'] });
    const [ep, text] = events(s)[0]!;
    const locked = setFrontmatterKey(text, 'outcome', '观察池');
    s.fake.externalWrite(ep, locked);
    const quick = (s.plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'quick-capture')!;
    await quick.callback!(); await tick(); s.m = Modal.instances.at(-1) as unknown as M;
    // 新开的快速记录默认今天;同周补记要明确把日期改回原周。
    expect(field(s.m, 'input', 'day').value).toBe(localToday());
    input(s.m, 'day', '2026-12-09');
    input(s.m, 'text', '补充普通记录'); await save(s.m);
    expect(events(s)).toHaveLength(2); expect(s.fake.store.get(ep)).toBe(locked);
    const loaded = await loadSavedReport(s.fake.app as never, '作者甲', '2026-12-07');
    expect(loaded!.rows[0]!.locked).toBeDefined(); expect(loaded!.affairs).toEqual(['行政:虚构事项']);
    const cmd = (s.plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'write-report')!;
    await cmd.callback!(); await tick();
    const report = Modal.instances.at(-1) as unknown as M;
    // 写周报默认打开本周;重开原周要选日期后点「切换到该日期所在周」。
    const date = field(report, 'input', 'week-date'); date.value = '2026-12-08'; date.fire('input');
    field(report, 'button', 'choose-week').fire('click'); await tick();
    expect(report.opened).toBe(true);
    expect(report.contentEl.find('div', 'deal-flow-rows')!.children.map(r => r.find('input', 'text')!.value)).toEqual(['已有决策', '补充普通记录']);
    expect(loaded!.rows.map(r => r.text)).toEqual(['已有决策', '补充普通记录']);
  } finally { vi.useRealTimers(); }
});

it('a change between loading and saving rejects append without overwriting; retry preserves the external change', async () => {
  const s = await setup(); input(s.m, 'day', '2026-12-08'); input(s.m, 'text', '已有记录'); await save(s.m);
  const rp = reportPath('作者甲', '2026-12-08');
  const realRead = s.fake.app.vault.read;
  let changed = false;
  let external = '';
  s.fake.app.vault.read = async f => {
    const result = await realRead(f);
    if (!changed && f.path === rp) { changed = true; external = setFrontmatterKey(result, 'external_note', '保留'); s.fake.externalWrite(rp, external); }
    return result;
  };
  input(s.m, 'text', '冲突中的输入'); await save(s.m);
  expect(events(s)).toHaveLength(1); expect(s.fake.store.get(rp)).toBe(external);
  expect(field(s.m, 'input', 'text').value).toBe('冲突中的输入');
  s.fake.app.vault.read = realRead;
  field(s.m, 'button', 'refresh-capture-target').fire('click'); await tick(); await save(s.m);
  expect(events(s), s.m.contentEl.all().map(e => e.text).join(' | ')).toHaveLength(2); expect(s.fake.store.get(rp)).toContain('external_note: 保留');
});

it('a late commit conflict retains the input and prevents a second append while recovery is pending', async () => {
  const s = await setup(); input(s.m, 'day', '2026-12-08'); input(s.m, 'text', '原有记录'); await save(s.m);
  const event = events(s)[0]![0];
  const realProcess = s.fake.app.vault.process;
  s.fake.app.vault.process = (file, fn) => realProcess(file, text => {
    const next = fn(text);
    if (file.path === JOURNAL_PATH) s.fake.externalWrite(event, setFrontmatterKey(s.fake.store.get(event)!, '外部备注', '必须保留'));
    return next;
  });
  input(s.m, 'text', '结果待确认的新记录'); await save(s.m);
  expect(field(s.m, 'input', 'text').value).toBe('结果待确认的新记录');
  expect(s.m.contentEl.all().map(e => e.text).join('\n')).toContain('待确认');
  expect(field(s.m, 'button', 'submit').disabled).toBe(true);
  const before = new Map(s.fake.store);
  s.m.contentEl.fire('keydown', { key: 'Enter', ctrlKey: true, preventDefault() {} }); await tick();
  expect(s.fake.store).toEqual(before);
});
