import { describe, it, expect } from 'vitest';
import { NewEngagementModal } from '../../src/shell/NewEngagementModal';
import type { FakeEl } from '../mocks/obsidian';

const deals = [
  { id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' },
  { id: 'd-2', name: '示例项目乙', aliases: [], path: '项目/乙.md' },
];
const open = (ds: typeof deals, funds: string[], pre: string | null, out: Array<[string, string]>) => {
  const m = new NewEngagementModal({} as never, ds, funds, pre, async (d, f) => { out.push([d, f]); });
  m.open();
  const el = (m as unknown as { contentEl: FakeEl }).contentEl;
  return { el, selects: el.all().filter(c => c.tag === 'select'), button: el.find('button', 'submit')! };
};
const tick = () => new Promise(r => setTimeout(r, 0));

describe('NewEngagementModal', () => {
  it('lists only the funds from the controlled list', () => {
    const { selects } = open(deals, ['主基金', '专项基金A'], null, []);
    expect(selects[1]!.children.map(o => o.value)).toEqual(['主基金', '专项基金A']);
  });
  it('preselects the project of the open note and submits the selected values', async () => {
    const out: Array<[string, string]> = [];
    const { selects, button } = open(deals, ['主基金', '专项基金A'], 'd-2', out);
    expect(selects[0]!.value).toBe('d-2');
    selects[1]!.value = '专项基金A';
    button.fire('click'); await tick();
    expect(out).toEqual([['d-2', '专项基金A']]);
  });
  it('tells the user to create a project first when there are none', () => {
    const { el, button } = open([], ['主基金'], null, []);
    expect(button).toBeUndefined();
    expect(el.all().some(c => c.text.includes('新建项目'))).toBe(true);
  });
});

describe('NewEngagementModal failure handling (re-audit #4)', () => {
  it('stays open and shows the reason when creating fails, closes only on success', async () => {
    const fail = new NewEngagementModal({} as never, deals, ['主基金'], null, async () => { throw new Error('基金列表读不出来'); });
    fail.open();
    const el = (fail as unknown as { contentEl: FakeEl }).contentEl;
    el.find('button', 'submit')!.fire('click'); await tick();
    expect((fail as unknown as { opened: boolean }).opened).toBe(true);
    expect(el.find('div', 'deal-flow-error')!.text).toBe('基金列表读不出来');
    const ok = new NewEngagementModal({} as never, deals, ['主基金'], null, async () => undefined);
    ok.open();
    (ok as unknown as { contentEl: FakeEl }).contentEl.find('button', 'submit')!.fire('click'); await tick();
    expect((ok as unknown as { opened: boolean }).opened).toBe(false);
  });
});

describe('project picker with same-name projects (regression from Codex run B1)', () => {
  const dup = [
    { id: 'd-d01c8e87', name: '示例项目庚', aliases: [], path: '项目/示例项目庚.md' },
    { id: 'd-4e443730', name: '示例项目庚', aliases: [], path: '项目/示例项目庚 (2).md' },
  ];
  it('shows two clearly different labels, and the option values still carry the right ids', () => {
    const { selects } = open(dup, ['主基金'], 'd-4e443730', []);
    const opts = selects[0]!.children;
    expect(opts.map(o => o.value)).toEqual(['d-d01c8e87', 'd-4e443730']);
    expect(new Set(opts.map(o => o.text)).size).toBe(2);
    expect(selects[0]!.value).toBe('d-4e443730');
  });
});
