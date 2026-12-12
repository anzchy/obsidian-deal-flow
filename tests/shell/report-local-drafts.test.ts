import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { LocalDrafts } from '../../src/core/local-drafts';
import { ReportModal } from '../../src/shell/ReportModal';
import type { LoadedReport, Row } from '../../src/core/reports';
import type { FakeEl } from '../mocks/obsidian';
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const settle = () => new Promise(r => setTimeout(r, 0));
const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }];
function setup(initial: LoadedReport | null = null) {
  const dir = mkdtempSync(join(tmpdir(), 'odf-report-drafts-')); dirs.push(dir);
  const store = new LocalDrafts({ keys: () => readdirSync(dir).map(decodeURIComponent), get: k => { try { return readFileSync(join(dir, encodeURIComponent(k)), 'utf8'); } catch { return null; } }, set: (k, v) => writeFileSync(join(dir, encodeURIComponent(k)), v) });
  let current = initial; let fail = false; const saved: Row[][] = [];
  const open = async (author = '作者甲') => {
    const m = new ReportModal({} as never, deals, '2026-12-07', '2026-12-09', author,
      async () => ({ add: [], keep: [], remove: [], files: [] }), async rows => { if (fail) throw new Error('磁盘已满'); saved.push(rows); }, [], async () => current, { store, vault: '/fake/vault' });
    m.open(); await settle(); return m;
  };
  return { open, store, saved, setCurrent: (c: LoadedReport | null) => { current = c; }, fail: () => { fail = true; }, scope: { vault: '/fake/vault', entry: 'report' as const, week: '2026-12-07', author: '作者甲' } };
}
const el = (m: ReportModal) => (m as unknown as { contentEl: FakeEl }).contentEl;
const text = (m: ReportModal, value: string) => { const t = el(m).find('input', 'text')!; t.value = value; t.fire('input'); };
const click = async (m: ReportModal, cls: string) => { el(m).find('button', cls)!.fire('click'); await settle(); };
it('recovers only on explicit choice after close, keeps multiline unassigned text, and isolates authors', async () => {
  const s = setup(); let m = await s.open(); text(m, '第一行\n第二行'); m.close();
  const other = await s.open('作者乙'); expect(el(other).find('button', 'restore-draft')).toBeUndefined(); other.close();
  m = await s.open(); expect(el(m).find('input', 'text')!.value).toBe('');
  await click(m, 'restore-draft'); expect(el(m).find('input', 'text')!.value).toBe('第一行\n第二行');
});
it('does not clear durable drafts on failed formal save; successful save retires the exact slot and reopening has no offer', async () => {
  const s = setup(); const m = await s.open(); text(m, '保留'); const pick = el(m).find('select', 'deal')!; pick.value = 'd-1'; pick.fire('change'); s.fail(); await click(m, 'save'); m.close();
  expect(s.store.list(s.scope)).toHaveLength(1);
  const success = setup(); const n = await success.open(); text(n, '完成'); const selected = el(n).find('select', 'deal')!; selected.value = 'd-1'; selected.fire('change'); await click(n, 'save');
  expect(success.saved).toHaveLength(1); expect(success.store.list(success.scope)).toEqual([]);
  const reopened = await success.open(); expect(el(reopened).find('button', 'restore-draft')).toBeUndefined();
});
it('preserves original snapshot and text when the report changed, blocking preview/save and providing copy', async () => {
  const s = setup(); let m = await s.open(); text(m, '旧草稿'); m.close();
  s.setCurrent({ snapshot: { path: '周报/甲.md', author: '作者甲', week: '2026-12-07', text: '新内容', events: [] }, rows: [], affairs: [] });
  m = await s.open(); await click(m, 'restore-draft');
  expect(el(m).find('div', 'draft-status')!.text).toContain('已变化');
  expect(el(m).find('button', 'save')!.disabled).toBe(true);
  expect(el(m).find('button', 'preview')!.disabled).toBe(true);
  expect(el(m).find('textarea', 'draft-text')!.value).toContain('旧草稿');
  expect(s.saved).toEqual([]);
});
it('restores existing ids and locked rows without granting deletion confirmation', async () => {
  const row: Row = { eventId: 'ev-1', dealId: 'd-1', type: '决策', text: '已记录', day: '2026-12-09', locked: '阶段变化' };
  const loaded = { snapshot: { path: '周报/甲.md', author: '作者甲', week: '2026-12-07', text: '原文', events: [] }, rows: [row], affairs: [] };
  const s = setup(loaded); let m = await s.open();
  await click(m, 'add'); text(m, '不应改到锁定行');
  const second = el(m).find('div', 'deal-flow-rows')!.children[1]!.find('input', 'text')!; second.value = '新行'; second.fire('input'); m.close();
  m = await s.open(); await click(m, 'restore-draft');
  expect(el(m).find('input', 'text')!.disabled).toBe(true);
  expect(el(m).find('input', 'text')!.value).toBe('已记录');
  expect(el(m).find('div', 'deal-flow-rows')!.children).toHaveLength(2);
});
it('explicit discard removes the current draft durably and double windows keep independent text', async () => {
  const s = setup(); const a = await s.open(); const b = await s.open(); text(a, '窗口甲'); text(b, '窗口乙');
  expect(s.store.list(s.scope).map(d => d.content.rows[0]!.text).sort()).toEqual(['窗口乙', '窗口甲'].sort());
  await click(a, 'discard-current-draft'); a.close(); b.close();
  expect(s.store.list(s.scope).map(d => d.content.rows[0]!.text)).toEqual(['窗口乙']);
});
it('reverting every edit to the original leaves no obsolete recoverable draft', async () => {
  const s = setup(); const m = await s.open(); text(m, '临时内容'); text(m, ''); m.close();
  expect(s.store.list(s.scope)).toEqual([]);
});
it('keeps original snapshot bytes available during a conflict', async () => {
  const original: LoadedReport = { snapshot: { path: '周报/甲.md', author: '作者甲', week: '2026-12-07', text: '原快照内容', events: [] }, rows: [{ dealId: 'd-1', text: '原行', type: '进展', day: '2026-12-09' }], affairs: [] };
  const s = setup(original); let m = await s.open(); text(m, '修改文字'); m.close();
  s.setCurrent({ ...original, snapshot: { ...original.snapshot, text: '外部新版本' } });
  m = await s.open(); await click(m, 'restore-draft');
  expect(el(m).find('textarea', 'draft-original')!.value).toContain('原快照内容');
  await click(m, 'discard-current-draft');
  expect(el(m).find('button', 'save')!.disabled).toBe(false);
  expect(el(m).find('input', 'text')!.value).toBe('原行');
});
it('a local storage failure exposes a copy channel while preserving the last durable version', async () => {
  const s = setup(); const m = await s.open(); text(m, '上次落盘');
  const original = s.store.write.bind(s.store); s.store.write = () => { throw new Error('本机空间已满'); };
  text(m, '最新未落盘');
  expect(el(m).find('div', 'draft-status')!.text).toContain('暂存失败');
  expect(el(m).find('textarea', 'draft-text')!.value).toContain('最新未落盘');
  expect(s.store.list(s.scope)[0]!.content.rows[0]!.text).toBe('上次落盘');
  s.store.write = original; m.close();
  expect(s.store.list(s.scope)[0]!.content.rows[0]!.text).toBe('最新未落盘');
});
it('saving a draft restored across multiple reopenings also retires its original ancestors', async () => {
  const s = setup(); let m = await s.open(); text(m, '跨次恢复'); const company = el(m).find('select', 'deal')!; company.value = 'd-1'; company.fire('change'); m.close();
  for (let n = 0; n < 2; n++) { m = await s.open(); await click(m, 'restore-draft'); m.close(); }
  m = await s.open(); await click(m, 'restore-draft'); await click(m, 'save');
  expect(s.store.list(s.scope)).toEqual([]);
});

it('editing a new report signature moves its durable slot without leaving intermediate author drafts', async () => {
  const s = setup(); const m = await s.open(); text(m, '同一草稿改署名');
  const author = el(m).find('input', 'author')!;
  for (const name of ['作', '作者', '作者乙']) { author.value = name; author.fire('input'); }
  m.close();
  for (const name of ['作者甲', '作', '作者']) expect(s.store.list({ ...s.scope, author: name })).toEqual([]);
  expect(s.store.list({ ...s.scope, author: '作者乙' })[0]!.content.rows[0]!.text).toBe('同一草稿改署名');
});
