import { expect, it } from 'vitest';
import { ReportModal } from '../../src/shell/ReportModal';
import type { FakeEl } from '../mocks/obsidian';
const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }];
const tick = () => new Promise(r => setTimeout(r, 0));
const open = async () => {
  const m = new ReportModal({} as never, deals, '2026-12-07', '2026-12-09', '作者甲', async () => ({ add: [], keep: [], remove: [], files: [] }), async () => {}, [], async () => null);
  m.open(); await tick(); return { m, el: () => m.contentEl as unknown as FakeEl };
};
const day = (el: FakeEl, date: string) => el.all().find(e => e.tag === 'button' && e.attrs['data-day'] === date)!;
const click = async (el: FakeEl, cls: string) => { el.find('button', cls)!.fire('click'); await tick(); };
it('selecting a day updates the new-row default without moving existing text to another date', async () => {
  const { el } = await open(); await click(el(), 'calendar-toggle'); day(el(), '2026-12-11').fire('click'); await tick();
  expect(el().find('select', 'day')!.value).toBe('2026-12-11');
  const t = el().find('input', 'text')!; t.value = '保留日期'; t.fire('input');
  expect(el().find('button', 'calendar-toggle')!.attrs['aria-expanded']).toBe('true'); day(el(), '2026-12-10').fire('click'); await tick();
  expect(el().find('select', 'day')!.value).toBe('2026-12-11');
  el().find('button', 'add')!.fire('click');
  expect(el().find('div', 'deal-flow-rows')!.children[1]!.find('select', 'day')!.value).toBe('2026-12-10');
});
it('cross-week calendar selection keeps current draft until explicit discard, then uses the selected day', async () => {
  const { el } = await open(); const t = el().find('input', 'text')!; t.value = '不能丢'; t.fire('input');
  await click(el(), 'calendar-toggle'); await click(el(), 'calendar-next'); day(el(), '2026-12-16').fire('click'); await tick();
  expect(el().find('input', 'text')!.value).toBe('不能丢'); expect(el().find('div', 'week-note')!.text).toContain('未保存');
  await click(el(), 'keep-week-draft'); expect(el().find('div', 'df-sub')!.text).toContain('2026-W50');
  day(el(), '2026-12-16').fire('click'); await tick();
  await click(el(), 'discard-week-draft');
  expect(el().find('div', 'df-sub')!.text).toContain('2026-W51'); expect(el().find('input', 'text')!.value).toBe('');
  expect(el().find('select', 'day')!.value).toBe('2026-12-16');
});
it('closing destroys the calendar and late coverage does not redraw a closed dialog', async () => {
  let resolve!: (v: null) => void;
  let count = 0;
  const m = new ReportModal({} as never, deals, '2026-12-07', '2026-12-09', '作者甲', async () => ({ add: [], keep: [], remove: [], files: [] }), async () => {}, [], () => ++count === 1 ? Promise.resolve(null) : new Promise(r => { resolve = r; }));
  m.open(); await tick(); const el = m.contentEl as unknown as FakeEl; el.find('button', 'calendar-toggle')!.fire('click'); m.close(); resolve(null); await tick(); expect(el.children).toEqual([]);
});
