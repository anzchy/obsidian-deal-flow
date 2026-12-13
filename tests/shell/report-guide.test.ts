import { expect, it } from 'vitest';
import { ReportModal } from '../../src/shell/ReportModal';
import type { Row } from '../../src/core/reports';
import type { FakeEl } from '../mocks/obsidian';
const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }];
const tick = () => new Promise(r => setTimeout(r, 0));
it('shows three steps and examples, fills an unbound draft, and requires project selection before normal preview/save', async () => {
  const saved: Row[][] = []; let previewed = 0;
  const m = new ReportModal({} as never, deals, '2026-12-07', '2026-12-09', '作者甲', async () => { previewed++; return { add: [], keep: [], remove: [], files: [] }; }, async rows => { saved.push(rows); });
  m.open(); const el = () => m.contentEl as unknown as FakeEl;
  const guide = el().find('div', 'report-guide')!;
  expect(guide.find('ol')!.children).toHaveLength(3);
  expect(guide.all().filter(e => e.cls.includes('report-example'))).toHaveLength(3);
  expect(saved).toEqual([]);
  guide.find('button', 'guide-start')!.fire('click');
  expect(el().find('input', 'text')!.value).not.toBe('');
  expect(el().find('select', 'deal')!.value).toBe('');
  expect(el().find('button', 'save')!.disabled).toBe(true); expect(saved).toEqual([]);
  const pick = el().find('select', 'deal')!; pick.value = 'd-1'; pick.fire('change');
  el().find('button', 'preview')!.fire('click'); await tick(); expect(previewed).toBe(1);
  el().find('button', 'save')!.fire('click'); await tick(); expect(saved).toHaveLength(1); expect(saved[0]![0]!.eventId).toBeUndefined();
});
it('templates never add a company, a stage change, or an event id, and the paste box stays disabled', () => {
  for (const cls of ['example-progress', 'example-decision', 'example-todo']) {
    const m = new ReportModal({} as never, deals, '2026-12-07', '2026-12-09', '作者甲', async () => ({ add: [], keep: [], remove: [], files: [] }), async () => {});
    m.open(); const el = m.contentEl as unknown as FakeEl; el.find('button', cls)!.fire('click');
    const state = m as unknown as { rows: Row[] };
    expect(state.rows).toHaveLength(1); expect(state.rows[0]!.dealId).toBe('');
    expect(state.rows[0]!.stage).toBeUndefined(); expect(state.rows[0]!.eventId).toBeUndefined();
    expect(el.find('textarea', 'report-paste')!.disabled).toBe(true);
    expect(el.find('textarea', 'report-paste')!.attrs.placeholder).toContain('即将推出');
  }
});
