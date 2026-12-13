import { beforeEach, expect, it } from 'vitest';
import { LocalDrafts } from '../../src/core/local-drafts';
import { CaptureModal } from '../../src/shell/CaptureModal';
import { saveCapture } from '../../src/shell/capture';
import { createDealAndOpen } from '../../src/shell/actions';
import { makeFakeApp } from '../fakes/fake-app';
import { FakeEl } from '../mocks/obsidian';
import { unblockWrites } from '../../src/shell/lock';
import { parseFrontmatter } from '../../src/core/frontmatter';
const tick = () => new Promise(r => setTimeout(r, 25));
beforeEach(unblockWrites);
async function setup() {
  const fake = makeFakeApp(); const app = fake.app as never;
  const deal = await createDealAndOpen(app, { name: '示例初光' }, () => '12121212');
  const data = new Map<string, string>();
  const drafts = { vault: '/fictional/vault', store: new LocalDrafts({ keys: () => [...data.keys()], get: k => data.get(k) ?? null, set: (k, v) => { data.set(k, v); } }) };
  const open = async (author = '作者甲') => {
    const m = new CaptureModal(app, [deal], [], fake.store, null, '2026-12-08', author, async (r, a, base) => { await saveCapture(app, a, r, base); }, drafts);
    m.open(); await tick(); return { m, el: m.contentEl as unknown as FakeEl };
  };
  return { fake, deal, drafts, data, open };
}
const edit = (el: FakeEl, tag: string, cls: string, value: string) => { const f = el.find(tag, cls)!; f.value = value; f.fire('input'); if (cls === 'author') f.fire('change'); };
const click = async (el: FakeEl, cls: string) => { el.find('button', cls)!.fire('click'); await tick(); };

it('multiline raw text closes/reopens explicitly; split lines remain unassigned and confirmed lines never regenerate', async () => {
  const s = await setup(); const a = await s.open();
  edit(a.el, 'textarea', 'capture-raw', '首行交流\n第二行补充'); await click(a.el, 'split-raw');
  expect([...s.fake.store.keys()].filter(p => p.startsWith('事件/'))).toHaveLength(0);
  a.m.close(); const b = await s.open(); await click(b.el, 'restore-draft');
  expect(b.el.find('textarea', 'capture-raw')!.value).toBe('首行交流\n第二行补充');
  expect(b.el.find('input', 'text')!.value).toBe('首行交流');
  expect(b.el.find('select', 'deal')!.value).toBe('');
  const deal = b.el.find('select', 'deal')!; deal.value = s.deal.id; deal.fire('change'); await click(b.el, 'submit');
  expect([...s.fake.store.keys()].filter(p => p.startsWith('事件/'))).toHaveLength(1);
  await click(b.el, 'split-raw');
  const stored = s.drafts.store.list({ vault: s.drafts.vault, entry: 'quick', author: '作者甲', week: '2026-12-07' })[0]!;
  expect(stored.content.rows.map(r => r.text)).toEqual(['第二行补充']);
  expect(b.el.find('select', 'capture-select-row')!.children).toHaveLength(1);
  expect(b.el.find('input', 'text')!.value).toBe('第二行补充');
  b.m.close(); const c = await s.open(); await click(c.el, 'restore-draft'); await click(c.el, 'split-raw');
  expect(c.el.find('select', 'capture-select-row')!.children).toHaveLength(1);
});

it('inline creation preserves the current row and raw text, selects returned ID and does not navigate', async () => {
  const s = await setup(); const a = await s.open('');
  edit(a.el, 'input', 'text', '新项目的首次活动'); edit(a.el, 'input', 'author', '新作者');
  expect(a.el.find('input', 'text')!.value).toBe('新项目的首次活动');
  edit(a.el, 'textarea', 'capture-raw', '未拆分原文'); const opened = [...s.fake.opened];
  await click(a.el, 'inline-create-trigger'); edit(a.el, 'input', 'inline-deal-name', '示例新星'); await click(a.el, 'inline-create-save');
  expect(a.el.find('input', 'text')!.value).toBe('新项目的首次活动'); expect(a.el.find('textarea', 'capture-raw')!.value).toBe('未拆分原文');
  const id = a.el.find('select', 'deal')!.value; expect(id).not.toBe(''); expect(s.fake.opened).toEqual(opened);
  await click(a.el, 'submit');
  const event = [...s.fake.store].find(([p]) => p.startsWith('事件/'))![1]; expect(parseFrontmatter(event).data.deal_id).toBe(id);
});

it('restoring a stale original snapshot disables formal save and preserves copy plus both windows', async () => {
  const s = await setup(); const a = await s.open(); edit(a.el, 'input', 'text', '窗口甲草稿');
  const b = await s.open(); edit(b.el, 'input', 'text', '窗口乙草稿');
  const { saveReport } = await import('../../src/shell/actions');
  await saveReport(s.fake.app as never, { author: '作者甲', week: '2026-12-07', rows: [{ dealId: s.deal.id, day: '2026-12-08', text: '别处已保存', type: '进展' }] });
  a.m.close(); const c = await s.open(); await click(c.el, 'restore-draft');
  expect(c.el.find('button', 'submit')!.disabled).toBe(true);
  expect(c.el.find('textarea', 'capture-copy')!.value).toContain('草稿');
  expect(c.el.find('textarea', 'capture-original')!.value).toBe('null');
  expect(s.drafts.store.list({ vault: s.drafts.vault, entry: 'quick', author: '作者甲', week: '2026-12-07' }).length).toBeGreaterThanOrEqual(2);
});

it('a single unconfirmed sentence follows a backfill date, while multirow context switches offer to keep input', async () => {
  const s = await setup(); const a = await s.open(); edit(a.el, 'input', 'text', '补记上周');
  const date = a.el.find('input', 'day')!; date.value = '2026-12-01'; date.fire('change'); await tick();
  expect(a.el.find('input', 'text')!.value).toBe('补记上周'); expect(a.el.find('input', 'day')!.value).toBe('2026-12-01');
  edit(a.el, 'textarea', 'capture-raw', '甲\n乙'); await click(a.el, 'split-raw');
  edit(a.el, 'input', 'author', '作者乙');
  await click(a.el, 'keep-capture-context');
  expect(a.el.find('input', 'author')!.value).toBe('作者甲'); expect(a.el.find('input', 'text')!.value).toBe('补记上周');
});


it('storage errors keep the previous bytes and provide current text for manual copy, without losing input on a scope switch', async () => {
  const s = await setup(); const a = await s.open();
  edit(a.el, 'textarea', 'capture-raw', '甲\n乙'); await click(a.el, 'split-raw');
  const before = new Map(s.data);
  s.drafts.store.write = () => { throw new Error('quota exceeded'); };
  edit(a.el, 'input', 'text', '尚未暂存的新修改');
  expect(s.data).toEqual(before); expect(a.el.find('textarea', 'capture-copy')!.value).toContain('尚未暂存的新修改');
  edit(a.el, 'input', 'author', '作者乙'); await click(a.el, 'switch-capture-context');
  expect(a.el.find('input', 'text')!.value).toBe('尚未暂存的新修改');
  expect(a.el.find('div', 'draft-status')!.text).toContain('未能安全暂存');
});

it('first author entry after splitting preserves every unassigned line', async () => {
  const s = await setup(); const a = await s.open('');
  edit(a.el, 'textarea', 'capture-raw', '第一行\n第二行'); await click(a.el, 'split-raw');
  edit(a.el, 'input', 'author', '首次作者'); await tick();
  expect(a.el.find('select', 'capture-select-row')!.children).toHaveLength(2);
  expect(a.el.find('input', 'text')!.value).toBe('第一行');
  expect(s.drafts.store.list({ vault: s.drafts.vault, entry: 'quick', author: '首次作者', week: '2026-12-07' })[0]!.content.rows.map(r => r.text)).toEqual(['第一行', '第二行']);
});
