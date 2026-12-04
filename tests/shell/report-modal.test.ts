import { describe, it, expect } from 'vitest';
import { ReportModal } from '../../src/shell/ReportModal';
import type { FakeEl } from '../mocks/obsidian';
import type { Row, SavePlan } from '../../src/core/reports';

const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }];
const tick = () => new Promise(r => setTimeout(r, 0));
const open = (saved: Row[][], preview?: (r: Row[], a: string) => Promise<SavePlan>, authors: string[] = []) => {
  const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲',
    preview ?? (async () => ({ add: [], keep: [], remove: [], files: [] })), async (r, a) => { saved.push(r); authors.push(a); });
  m.open();
  const el = () => (m as unknown as { contentEl: FakeEl }).contentEl;
  const row = () => el().find('div', 'deal-flow-rows')!.children[0]!;
  return { m, el, row };
};

describe('ReportModal', () => {
  it('starts with one empty row dated today when today is in the week', () => {
    const { row } = open([]);
    expect(row().find('select', 'day')!.value).toBe('2026-12-03');
  });
  it('submits the edited rows', async () => {
    const saved: Row[][] = [];
    const { row, el } = open(saved);
    row().find('select', 'deal')!.value = 'd-1'; row().find('select', 'deal')!.fire('change');
    row().find('input', 'text')!.value = '电话沟通'; row().find('input', 'text')!.fire('input');
    el().find('button', 'save')!.fire('click'); await tick();
    expect(saved).toEqual([[{ dealId: 'd-1', type: '进展', text: '电话沟通', day: '2026-12-03' }]]);
  });
  it('shows the error and keeps the rows when saving fails', async () => {
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲', async () => ({ add: [], keep: [], remove: [], files: [] }), async () => { throw new Error('第 1 行请选公司。'); });
    m.open(); const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    el.find('button', 'save')!.fire('click'); await tick();
    expect((m as unknown as { contentEl: FakeEl }).contentEl.find('div', 'deal-flow-msg')!.text).toBe('第 1 行请选公司。');
    expect((m as unknown as { opened: boolean }).opened).toBe(true);
  });
  it('shows what a preview would write', async () => {
    const { el } = open([], async () => ({ add: [{ id: 'ev-1', dealName: '甲', type: '进展', text: 'x', day: '2026-12-03' }], keep: [], remove: [], files: ['事件/ev-1.md', '周报/2026-W49-作者甲.md'] }));
    el().find('button', 'preview')!.fire('click'); await tick();
    expect(el().find('div', 'deal-flow-plan')!.children[0]!.text).toContain('将新增 1 条');
  });
  it('passes the author the user typed, so two people in one vault never share a file', async () => {
    const saved: Row[][] = []; const authors: string[] = [];
    const { el, row } = open(saved, undefined, authors);
    expect(el().find('input', 'author')!.value).toBe('作者甲');
    el().find('input', 'author')!.value = '作者乙'; el().find('input', 'author')!.fire('input');
    row().find('select', 'deal')!.value = 'd-1'; row().find('select', 'deal')!.fire('change');
    row().find('input', 'text')!.value = 'x'; row().find('input', 'text')!.fire('input');
    el().find('button', 'save')!.fire('click'); await tick();
    expect(authors).toEqual(['作者乙']);
  });
  it('can add and delete rows', () => {
    const { el, row } = open([]);
    el().find('button', 'add')!.fire('click');
    expect(el().find('div', 'deal-flow-rows')!.children).toHaveLength(2);
    row().find('button', 'del')!.fire('click');
    expect(el().find('div', 'deal-flow-rows')!.children).toHaveLength(1);
  });
});

describe('ReportModal labels same-name projects (integration audit #3)', () => {
  it('shows two different company labels for same-name projects and submits the full id', async () => {
    const dup = [
      { id: 'd-1aaaaaaa', name: '示例项目庚', aliases: [], path: '项目/示例项目庚.md' },
      { id: 'd-2bbbbbbb', name: '示例项目庚', aliases: [], path: '项目/示例项目庚 (2).md' },
    ];
    const saved: Row[][] = [];
    const m = new ReportModal({} as never, dup, '2026-11-30', '2026-12-03', '作者甲',
      async () => ({ add: [], keep: [], remove: [], files: [] }), async r => { saved.push(r); });
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    const sel = el.find('div', 'deal-flow-rows')!.children[0]!.find('select', 'deal')!;
    const opts = sel.children.filter(o => o.value !== '');
    expect(new Set(opts.map(o => o.text)).size).toBe(2);
    expect(opts.map(o => o.value)).toEqual(['d-1aaaaaaa', 'd-2bbbbbbb']);
    sel.value = 'd-2bbbbbbb'; sel.fire('change');
    const row = el.find('div', 'deal-flow-rows')!.children[0]!;
    row.find('input', 'text')!.value = 'x'; row.find('input', 'text')!.fire('input');
    el.find('button', 'save')!.fire('click'); await new Promise(r => setTimeout(r, 0));
    expect(saved[0]![0]!.dealId).toBe('d-2bbbbbbb');
  });
});
