import { expect, it } from 'vitest';
import { ReportModal } from '../../src/shell/ReportModal';
import type { Row } from '../../src/core/reports';
import type { Engagement } from '../../src/core/engagements';
import type { FakeEl } from '../mocks/obsidian';
const deals = [{ id: 'd-a', name: '示例项目甲', aliases: [], path: '项目/甲.md' }, { id: 'd-b', name: '示例项目甲', aliases: [], path: '项目/甲2.md' }];
const es: Engagement[] = [
  { id: 'eng-a', dealId: 'd-a', fund: '主基金', stage: '初聊', outcome: null, started: '2026-11-01', path: '跟进/a.md' },
  { id: 'eng-b', dealId: 'd-a', fund: '专项基金', stage: '尽调', outcome: null, started: '2026-11-02', path: '跟进/b.md' },
];
const tick = () => new Promise(r => setTimeout(r, 0));
const open = (engagements: Engagement[] = []) => {
  const saved: Row[][] = [];
  const m = new ReportModal({} as never, deals, '2026-12-07', '2026-12-09', '作者甲', async () => ({ add: [], keep: [], remove: [], files: [] }), async rows => { saved.push(rows); }, engagements);
  m.open(); return { m, saved, el: () => (m as unknown as { contentEl: FakeEl }).contentEl };
};
const rows = (el: FakeEl) => el.find('div', 'deal-flow-rows')!.children;
const enter = (el: FakeEl, value: string, event = 'input') => { el.value = value; el.fire(event); };
it('renders accessible columns in tab order and leaves Tab to native focus navigation', () => {
  const { el } = open();
  expect(el().find('div', 'report-table')!.attrs.role).toBe('table');
  expect(el().find('div', 'report-table-head')!.children.map(c => c.text)).toEqual(['公司', '类型', '内容', '日期', '归属', '阶段变化', '操作']);
  const row = rows(el())[0]!; const fields = row.all().filter(c => ['input','select'].includes(c.tag));
  expect(fields.map(f => f.attrs['aria-label'])).toEqual(['按名字或别名筛选公司','公司','类型','内容','日期']);
  let prevented = false; fields[2]!.fire('keydown', { key: 'Tab', preventDefault: () => { prevented = true; } }); expect(prevented).toBe(false);
});
it('shows per-row missing content and disables save until attribution and required reason are complete', async () => {
  const { el, saved } = open(es);
  expect(el().find('button', 'save')!.disabled).toBe(true);
  expect(el().find('div', 'row-problems')!.text).toContain('请选公司');
  enter(rows(el())[0]!.find('select', 'deal')!, 'd-a', 'change');
  enter(rows(el())[0]!.find('input', 'text')!, '结论');
  expect(el().find('div', 'row-problems')!.text).toContain('请选跟进');
  enter(rows(el())[0]!.find('select', 'engagement')!, 'eng-a', 'change');
  enter(rows(el())[0]!.find('select', 'type')!, '决策', 'change');
  enter(rows(el())[0]!.find('select', 'stage-choice')!, 'out:放弃', 'change');
  expect(el().find('div', 'row-problems')!.text).toContain('放弃必须填');
  expect(el().find('div', 'report-validation')!.text).toContain('1 行');
  enter(rows(el())[0]!.find('input', 'stage-reason')!, '方向变化');
  expect(el().find('button', 'save')!.disabled).toBe(false);
  el().find('button', 'save')!.fire('click'); await tick(); expect(saved).toHaveLength(1);
});
it('Enter adds a clean same-project row, ignores IME and clears a prior multi-fund attribution', () => {
  const { el } = open(es); enter(rows(el())[0]!.find('select', 'deal')!, 'd-a', 'change');
  enter(rows(el())[0]!.find('select', 'engagement')!, 'eng-b', 'change');
  enter(rows(el())[0]!.find('input', 'text')!, '第一条');
  const key = { key: 'Enter', preventDefault() {} };
  rows(el())[0]!.find('input', 'text')!.fire('keydown', { ...key, isComposing: true }); expect(rows(el())).toHaveLength(1);
  rows(el())[0]!.find('input', 'text')!.fire('keydown', key);
  expect(rows(el())).toHaveLength(2); const second = rows(el())[1]!;
  expect(second.find('select', 'deal')!.value).toBe('d-a');
  expect(second.find('select', 'engagement')!.value).toBe('');
  expect(second.find('input', 'text')!.value).toBe('');
  expect(second.find('input', 'text')!.focused).toBe(true);
  expect(second.find('div', 'row-problems')!.text).toContain('请选跟进');
});
it('recent project buttons distinguish same-name IDs and plain add does not carry a company', () => {
  const { el } = open();
  const recent = el().find('div', 'recent-projects')!.children.filter(c => c.tag === 'button');
  expect(recent).toHaveLength(2); expect(new Set(recent.map(c => c.text)).size).toBe(2);
  recent[1]!.fire('click'); expect(rows(el()).at(-1)!.find('select', 'deal')!.value).toBe('d-b');
  el().find('button', 'add')!.fire('click'); expect(rows(el()).at(-1)!.find('select', 'deal')!.value).toBe('');
});
