import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LocalDrafts } from '../../src/core/local-drafts';
import { ReportModal } from '../../src/shell/ReportModal';
import { createDealAndOpen, loadSavedReport, previewReport, saveReport } from '../../src/shell/actions';
import { listDeals } from '../../src/core/deals';
import { readVaultFiles } from '../../src/shell/vault-port';
import { unblockWrites, WritesPausedError } from '../../src/shell/lock';
import type { FakeEl } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
let dir: string;
beforeEach(() => { unblockWrites(); dir = mkdtempSync(join(tmpdir(), 'odf-audit-report-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const tick = () => new Promise(r => setTimeout(r, 10));
const el = (m: ReportModal) => m.contentEl as unknown as FakeEl;
const enter = (node: FakeEl, value: string, event = 'input') => { node.value = value; node.fire(event); };
const text = (m: ReportModal, value: string) => enter(el(m).find('input', 'text')!, value);
const click = async (m: ReportModal, cls: string) => { el(m).find('button', cls)!.fire('click'); await tick(); };
async function setup(withDeal = true) {
  const fake = makeFakeApp(); const app = fake.app as never;
  const set = fake.store.set.bind(fake.store);
  vi.spyOn(fake.store, 'set').mockImplementation((path, value) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), value); return set(path, value); });
  const deal = withDeal ? await createDealAndOpen(app, { name: '示例修复项目' }, () => '11111111') : null;
  const draftDir = join(dir, 'local'); mkdirSync(draftDir);
  const store = new LocalDrafts({ keys: () => readdirSync(draftDir).map(decodeURIComponent), get: key => { try { return readFileSync(join(draftDir, encodeURIComponent(key)), 'utf8'); } catch { return null; } }, set: (key, value) => writeFileSync(join(draftDir, encodeURIComponent(key)), value) });
  const scope = (author: string) => ({ vault: '/fake/vault', entry: 'report' as const, author, week: '2026-12-07' });
  const open = async (author = '作者甲', failSave = false) => {
    const files = await readVaultFiles(app, true);
    const m = new ReportModal(app, listDeals(files), '2026-12-07', '2026-12-09', author,
      (rows, a, extra) => previewReport(app, { rows, author: a, ...extra }),
      async (rows, a, extra) => { if (failSave) throw new WritesPausedError('等待核对保存结果'); await saveReport(app, { rows, author: a, ...extra }); }, [],
      (a, week) => loadSavedReport(app, a, week), { store, vault: '/fake/vault' });
    m.open(); await tick(); return m;
  };
  return { fake, app, deal, store, scope, open };
}
it('C1 restored and edited authored drafts require explicit switching and survive loading another author report', async () => {
  const s = await setup(); await saveReport(s.app, { author: '作者乙', week: '2026-12-07', rows: [], affairs: ['作者乙事务'] });
  let m = await s.open(); text(m, '作者甲不得丢失'); m.close(); m = await s.open(); await click(m, 'restore-draft');
  expect(el(m).find('input', 'author')!.disabled).toBe(true);
  await click(m, 'switch-author'); enter(el(m).find('input', 'author')!, '作者乙'); el(m).find('input', 'author')!.fire('change'); await tick(); await click(m, 'load-saved');
  expect(el(m).find('textarea', 'affairs')!.value).toBe('作者乙事务');
  expect(s.store.list(s.scope('作者甲')).some(d => d.content.rows[0]?.text === '作者甲不得丢失')).toBe(true);
  m.close(); m = await s.open('作者甲'); await click(m, 'restore-draft'); expect(el(m).find('input', 'text')!.value).toBe('作者甲不得丢失');
});
it('C1 loading a saved report explicitly preserves a newly edited unsaved draft', async () => {
  const s = await setup(); const m = await s.open(); text(m, '本机先写的内容');
  await saveReport(s.app, { author: '作者甲', week: '2026-12-07', rows: [], affairs: ['稍后已保存内容'] });
  await (m as unknown as { load(a: string, auto: boolean): Promise<void> }).load('作者甲', false);
  expect(s.store.list(s.scope('作者甲')).some(d => d.content.rows[0]?.text === '本机先写的内容')).toBe(true);
});
it('H1 empty-author recovery skips invalid report lookup and can receive its first signature and save', async () => {
  const s = await setup(); let m = await s.open(''); text(m, '首次尚未署名'); m.close(); m = await s.open(''); await click(m, 'restore-draft');
  expect(el(m).find('input', 'author')!.disabled).toBe(false);
  enter(el(m).find('input', 'author')!, '作者甲'); el(m).find('input', 'author')!.fire('change');
  enter(el(m).find('select', 'deal')!, s.deal!.id, 'change'); await click(m, 'save');
  expect((await loadSavedReport(s.app, '作者甲', '2026-12-07'))!.rows[0]!.text).toBe('首次尚未署名');
  expect(s.store.list(s.scope(''))).toEqual([]);
});
it('H2 continuous typing during local failure keeps the live copy channel on every key', async () => {
  const s = await setup(); const m = await s.open(); text(m, '已落盘');
  const write = s.store.write.bind(s.store); s.store.write = () => { throw new Error('磁盘已满'); };
  for (const value of ['新', '新字', '新字继续']) { text(m, value); expect(el(m).find('textarea', 'draft-text')!.value).toContain(value); expect(el(m).find('button', 'copy-draft')).toBeDefined(); }
  expect(s.store.list(s.scope('作者甲'))[0]!.content.rows[0]!.text).toBe('已落盘');
  s.store.write = write; m.close(); expect(s.store.list(s.scope('作者甲'))[0]!.content.rows[0]!.text).toBe('新字继续');
});
it('H2 restoring cannot replace current text if preserving that text fails', async () => {
  const s = await setup(); let m = await s.open(); text(m, '旧可恢复稿'); m.close(); m = await s.open();
  const write = s.store.write.bind(s.store); s.store.write = () => { throw new Error('无法暂存'); };
  text(m, '刚输入的新文字');
  await click(m, 'restore-draft'); expect(el(m).find('input', 'text')!.value).toBe('刚输入的新文字');
  expect(el(m).find('textarea', 'draft-text')!.value).toContain('刚输入的新文字');
  s.store.write = write; m.close(); expect(s.store.list(s.scope('作者甲')).some(d => d.content.rows[0]?.text === '刚输入的新文字')).toBe(true);
});
it('H6 a company-affairs-only report in a zero-project vault reopens and edits the same file', async () => {
  const s = await setup(false); let m = await s.open(); await click(m, 'del'); enter(el(m).find('textarea', 'affairs')!, '只有公司事务'); await click(m, 'save');
  m = await s.open(); expect(el(m).find('textarea', 'affairs')!.value).toBe('只有公司事务');
  enter(el(m).find('textarea', 'affairs')!, '公司事务已补充'); await click(m, 'save');
  const report = (await loadSavedReport(s.app, '作者甲', '2026-12-07'))!; expect(readFileSync(join(dir, report.snapshot.path), 'utf8')).toContain('公司事务已补充');
});
it('M2 padded author draft keys are visible under the trimmed author', async () => {
  const s = await setup(); const m = await s.open(' 作者甲 '); text(m, '带空格的署名'); m.close();
  expect(s.store.list(s.scope('作者甲'))[0]!.content.rows[0]!.text).toBe('带空格的署名');
  const reopened = await s.open('作者甲'); await click(reopened, 'restore-draft'); expect(el(reopened).find('input', 'text')!.value).toBe('带空格的署名');
});
it('M4 discarding a historical restored draft also ends all its ancestors', async () => {
  const s = await setup(); const content = { rows: [{ dealId: '', type: '进展' as const, text: '原稿', day: '2026-12-09' }], affairs: '', loaded: null };
  s.store.write(s.scope('作者甲'), 'ancestor', content); await tick(); s.store.write(s.scope('作者甲'), 'latest', { ...content, sourceIds: ['ancestor'] });
  const m = await s.open(); const area = el(m).find('div', 'local-draft-area')!;
  const latest = area.children.findIndex(c => c.cls.includes('restore-draft'));
  area.children[latest + 1]!.fire('click'); await tick(); expect(s.store.list(s.scope('作者甲'))).toEqual([]);
});
it('M4 conflict and paused state prevent secondary writes, including after discarding local text', async () => {
  const s = await setup(); let m = await s.open(); text(m, '原草稿'); m.close(); await saveReport(s.app, { author: '作者甲', week: '2026-12-07', rows: [], affairs: ['外部报告'] });
  m = await s.open(); await click(m, 'restore-draft'); expect(el(m).find('button', 'recent-project')!.disabled).toBe(true);
  enter(el(m).find('input', 'deal-filter')!, '未有的新项目');
  expect(el(m).find('fieldset', 'report-inline')!.disabled).toBe(true);
  const other = await s.open('作者乙', true); enter(el(other).find('select', 'deal')!, s.deal!.id, 'change'); text(other, '暂停测试'); await click(other, 'save'); await click(other, 'discard-current-draft');
  enter(el(other).find('select', 'deal')!, s.deal!.id, 'change'); text(other, '丢弃后仍不可写');
  expect(el(other).find('button', 'save')!.disabled).toBe(true);
});
it('C1 a newly edited authored draft has an immediate explicit switch action', async () => {
  const s = await setup(); const m = await s.open(); text(m, '刚编辑原作者');
  expect(el(m).find('button', 'switch-author')).toBeDefined(); await click(m, 'switch-author');
  expect(el(m).find('input', 'text')!.value).toBe(''); expect(s.store.list(s.scope('作者甲'))[0]!.content.rows[0]!.text).toBe('刚编辑原作者');
});
it('H5 calendar month, browsing anchor and cache survive table redraw and preview busy state', async () => {
  const s = await setup(); const m = await s.open(); await click(m, 'calendar-toggle'); await click(m, 'calendar-month'); await click(m, 'calendar-next');
  const before = el(m).all().filter(c => c.cls.includes('calendar-day')).map(c => c.attrs['data-day']);
  enter(el(m).find('select', 'deal')!, s.deal!.id, 'change'); text(m, '日历不应消失'); await click(m, 'add'); await click(m, 'preview');
  expect(el(m).find('button', 'calendar-toggle')!.attrs['aria-expanded']).toBe('true');
  expect(el(m).find('button', 'calendar-month')!.attrs['aria-pressed']).toBe('true');
  expect(el(m).all().filter(c => c.cls.includes('calendar-day')).map(c => c.attrs['data-day'])).toEqual(before);
  const second = el(m).find('div', 'deal-flow-rows')!.children[1]!; enter(second.find('select', 'deal')!, s.deal!.id, 'change'); enter(el(m).find('div', 'deal-flow-rows')!.children[1]!.find('input', 'text')!, '第二行');
  await click(m, 'save'); const report = (await loadSavedReport(s.app, '作者甲', '2026-12-07'))!; expect(readFileSync(join(dir, report.snapshot.path), 'utf8')).toContain('日历不应消失');
});
it('M1 month coverage performs one disk snapshot and typing an author does not scan each character', async () => {
  const s = await setup(); const m = await s.open(''); const read = vi.spyOn(s.fake.app.vault, 'read');
  enter(el(m).find('input', 'author')!, '作'); enter(el(m).find('input', 'author')!, '作者'); enter(el(m).find('input', 'author')!, '作者甲');
  await tick(); expect(read).not.toHaveBeenCalled(); el(m).find('input', 'author')!.fire('change'); await tick();
  await click(m, 'calendar-toggle'); read.mockClear(); await click(m, 'calendar-month');
  const paths = read.mock.calls.map(([file]) => file.path);
  expect(paths.length).toBeGreaterThan(0); expect(new Set(paths).size).toBe(paths.length);
});
it('M4 an already mounted inline creator becomes visually disabled when local storage fails', async () => {
  const s = await setup(); const m = await s.open(); enter(el(m).find('input', 'deal-filter')!, '尚未建立');
  expect(el(m).find('fieldset', 'report-inline')!.disabled).toBe(false);
  s.store.write = () => { throw new Error('空间已满'); }; text(m, '未落盘');
  expect(el(m).find('fieldset', 'report-inline')!.disabled).toBe(true);
  el(m).find('button', 'inline-create-trigger')!.fire('click'); expect(el(m).find('input', 'inline-deal-name')).toBeUndefined();
  expect(el(m).find('textarea', 'draft-text')!.value).toContain('未落盘');
});
it('M1 opening with the command snapshot does not reread vault notes', async () => {
  const s = await setup(); const files = await readVaultFiles(s.app, true); const read = vi.spyOn(s.fake.app.vault, 'read');
  const m = new ReportModal(s.app, listDeals(files), '2026-12-07', '2026-12-09', '作者甲', async () => ({ add: [], keep: [], remove: [], files: [] }), async () => {}, [], (a, w) => loadSavedReport(s.app, a, w), undefined, files);
  m.open(); await tick(); expect(read).not.toHaveBeenCalled(); m.close();
});
it('M3 row problems span the grid and action-cell identity does not depend on being the last div', async () => {
  const s = await setup(); const m = await s.open(); const row = el(m).find('div', 'deal-flow-rows')!.children[0]!;
  expect(row.find('div', 'row-problems')!.parent).toBe(row);
  expect(row.find('div', 'report-actions')).toBeDefined();
});
