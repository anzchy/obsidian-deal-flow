import { describe, it, expect } from 'vitest';
import { ReportModal } from '../../src/shell/ReportModal';
import type { FakeEl } from '../mocks/obsidian';
import type { Row } from '../../src/core/reports';
import type { Engagement } from '../../src/core/engagements';

const deals = [
  { id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' },
  { id: 'd-2', name: '示例项目乙', aliases: [], path: '项目/乙.md' },
];
const eng = (id: string, dealId: string, fund: string, o: Partial<Engagement> = {}): Engagement =>
  ({ id, dealId, fund, stage: '线索', outcome: null, started: '2026-11-01', path: `跟进/${id}.md`, ...o });
const tick = () => new Promise(r => setTimeout(r, 0));

const open = (engagements: Engagement[], saved: Row[][]) => {
  const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲',
    async () => ({ add: [], keep: [], remove: [], files: [] }), async r => { saved.push(r); }, engagements);
  m.open();
  const el = () => (m as unknown as { contentEl: FakeEl }).contentEl;
  const row = () => el().find('div', 'deal-flow-rows')!.children[0]!;
  const pickDeal = (id: string) => { const s = row().find('select', 'deal')!; s.value = id; s.fire('change'); };
  const fillText = () => { const t = row().find('input', 'text')!; t.value = '电话沟通'; t.fire('input'); };
  const save = async () => { el().find('button', 'save')!.fire('click'); await tick(); };
  return { row, pickDeal, fillText, save };
};
const optionTexts = (sel: FakeEl) => sel.children.map(c => c.text);

describe('ReportModal engagement picker (WEEK-04)', () => {
  it('shows no picker before a project is chosen', () => {
    const { row } = open([eng('eng-a', 'd-1', '主基金')], []);
    expect(row().find('select', 'engagement')).toBeUndefined();
  });

  it('says the record belongs to the project only when it has no attributable engagement', () => {
    const { row, pickDeal } = open([eng('eng-x', 'd-1', '主基金', { outcome: '放弃', stage: null })], []);
    pickDeal('d-1');
    expect(row().find('select', 'engagement')).toBeUndefined();
    expect(row().find('div', 'engagement-note')!.text).toContain('仅属于项目');
  });

  it('with one attributable engagement it is attributed automatically and the row stays unchosen', async () => {
    const saved: Row[][] = [];
    const { row, pickDeal, fillText, save } = open([eng('eng-a', 'd-1', '主基金', { stage: '初聊' })], saved);
    pickDeal('d-1'); fillText();
    const sel = row().find('select', 'engagement')!;
    expect(optionTexts(sel)).toEqual(['自动归到:主基金 · 初聊', '仅项目']);
    await save();
    expect(saved[0]![0]!.engagementId).toBeUndefined();
  });

  it('with several attributable engagements it asks the user to choose, and passes the choice on', async () => {
    const saved: Row[][] = [];
    const { row, pickDeal, fillText, save } = open([eng('eng-a', 'd-1', '主基金'), eng('eng-b', 'd-1', '专项基金A', { stage: '尽调' })], saved);
    pickDeal('d-1'); fillText();
    const sel = row().find('select', 'engagement')!;
    expect(optionTexts(sel)).toEqual(['选择跟进…', '主基金 · 线索', '专项基金A · 尽调', '仅项目']);
    sel.value = 'eng-b'; sel.fire('change');
    await save();
    expect(saved[0]![0]!.engagementId).toBe('eng-b');
  });

  it('tells apart two engagements of the same fund and stage (so the user cannot pick the wrong one)', () => {
    const { row, pickDeal } = open([eng('eng-aaaa1111', 'd-1', '主基金', { started: '2026-10-01' }), eng('eng-bbbb2222', 'd-1', '主基金', { started: '2026-11-01' })], []);
    pickDeal('d-1');
    const texts = optionTexts(row().find('select', 'engagement')!);
    expect(new Set(texts).size).toBe(texts.length);
    expect(texts[1]).toBe('主基金 · 线索 · 2026-10-01 · aaaa1111');
    expect(texts[2]).toBe('主基金 · 线索 · 2026-11-01 · bbbb2222');
  });

  it('lists engagements in a stable order (by start date, then id)', () => {
    const { row, pickDeal } = open([eng('eng-b', 'd-1', '专项基金A', { started: '2026-11-05' }), eng('eng-a', 'd-1', '主基金', { started: '2026-11-01' })], []);
    pickDeal('d-1');
    expect(optionTexts(row().find('select', 'engagement')!).slice(1, 3)).toEqual(['主基金 · 线索', '专项基金A · 线索']);
  });

  it('changing the engagement removes a stale preview', async () => {
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲',
      async () => ({ add: [], keep: [], remove: [], files: ['周报/x.md'] }), async () => undefined, [eng('eng-a', 'd-1', '主基金'), eng('eng-b', 'd-1', '专项基金A')]);
    m.open();
    const el = () => (m as unknown as { contentEl: FakeEl }).contentEl;
    const row = () => el().find('div', 'deal-flow-rows')!.children[0]!;
    row().find('select', 'deal')!.value = 'd-1'; row().find('select', 'deal')!.fire('change');
    el().find('button', 'preview')!.fire('click'); await tick();
    expect(el().find('div', 'deal-flow-plan')).toBeDefined();
    const sel = row().find('select', 'engagement')!; sel.value = 'eng-b'; sel.fire('change');
    expect(el().find('div', 'deal-flow-plan')).toBeUndefined();
  });

  it('disables the engagement picker while a preview is running', async () => {
    let release: (p: { add: []; keep: []; remove: []; files: [] }) => void = () => undefined;
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲',
      () => new Promise(r => { release = r; }), async () => undefined, [eng('eng-a', 'd-1', '主基金'), eng('eng-b', 'd-1', '专项基金A')]);
    m.open();
    const el = () => (m as unknown as { contentEl: FakeEl }).contentEl;
    const row = () => el().find('div', 'deal-flow-rows')!.children[0]!;
    row().find('select', 'deal')!.value = 'd-1'; row().find('select', 'deal')!.fire('change');
    el().find('button', 'preview')!.fire('click'); await tick();
    expect(row().find('select', 'engagement')!.disabled).toBe(true);
    release({ add: [], keep: [], remove: [], files: [] }); await tick();
    expect(row().find('select', 'engagement')!.disabled).toBe(false);
  });

  it('can explicitly choose 仅项目', async () => {
    const saved: Row[][] = [];
    const { row, pickDeal, fillText, save } = open([eng('eng-a', 'd-1', '主基金')], saved);
    pickDeal('d-1'); fillText();
    const sel = row().find('select', 'engagement')!;
    sel.value = 'project-only'; sel.fire('change');
    await save();
    expect(saved[0]![0]!.engagementId).toBe('project-only');
  });

  it("changing the project drops the previous choice so it can't leak onto another company", async () => {
    const saved: Row[][] = [];
    const { row, pickDeal, fillText, save } = open([eng('eng-a', 'd-1', '主基金'), eng('eng-b', 'd-1', '专项基金A')], saved);
    pickDeal('d-1'); fillText();
    const sel = row().find('select', 'engagement')!;
    sel.value = 'eng-b'; sel.fire('change');
    pickDeal('d-2');
    expect(row().find('select', 'engagement')).toBeUndefined();
    await save();
    expect(saved[0]![0]!.engagementId).toBeUndefined();
  });

  it('keeps what the user typed when the project is changed', () => {
    const { row, pickDeal, fillText } = open([], []);
    pickDeal('d-1'); fillText(); pickDeal('d-2');
    expect(row().find('input', 'text')!.value).toBe('电话沟通');
  });
});
