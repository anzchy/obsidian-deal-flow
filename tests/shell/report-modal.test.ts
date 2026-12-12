import { describe, it, expect } from 'vitest';
import { ReportModal } from '../../src/shell/ReportModal';
import type { FakeEl } from '../mocks/obsidian';
import type { Row, SavePlan } from '../../src/core/reports';

const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }];
const tick = () => new Promise(r => setTimeout(r, 0));
const complete = (el: FakeEl) => {
  const deal = el.find('select', 'deal')!; deal.value = 'd-1'; deal.fire('change');
  const text = el.find('input', 'text')!; text.value = '有效内容'; text.fire('input');
};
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
    complete(el);
    el.find('button', 'save')!.fire('click'); await tick();
    expect((m as unknown as { contentEl: FakeEl }).contentEl.find('div', 'deal-flow-msg')!.text).toBe('周报没有保存:第 1 行请选公司。草稿还在这里,处理好后可以再点「保存周报」。'); // issue #11:失败说明带上状态与下一步
    expect((m as unknown as { opened: boolean }).opened).toBe(true);
  });
  it('shows what a preview would write: the count, the certain report path, and that event ids come at save time', async () => {
    const { el } = open([], async () => ({ add: [{ id: 'ev-1', dealName: '甲', type: '进展', text: 'x', day: '2026-12-03' }], keep: [], remove: [], files: ['周报/2026-W49-作者甲.md'] }));
    el().find('button', 'preview')!.fire('click'); await tick();
    const text = el().find('div', 'plan-lines')!.children[0]!.text;
    expect(text).toContain('将新增 1 条');
    expect(text).toContain('周报/2026-W49-作者甲.md');
    expect(text).toContain('编号在保存时生成');
    expect(text).not.toContain('ev-');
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

describe('a stale preview must disappear when the user edits anything (audit high)', () => {
  const preview = async () => ({ add: [{ id: 'ev-1', dealName: '甲', type: '进展' as const, text: 'x', day: '2026-12-03' }], keep: [], remove: [], files: ['周报/2026-W49-作者甲.md'] });
  const edits: Array<[string, (el: () => FakeEl, row: () => FakeEl) => void]> = [
    ['author', (el) => { const a = el().find('input', 'author')!; a.value = '作者乙'; a.fire('input'); }],
    ['company', (_e, row) => { const s = row().find('select', 'deal')!; s.value = 'd-1'; s.fire('change'); }],
    ['type', (_e, row) => { const s = row().find('select', 'type')!; s.value = '待办'; s.fire('change'); }],
    ['content', (_e, row) => { const t = row().find('input', 'text')!; t.value = '改了'; t.fire('input'); }],
    ['day', (_e, row) => { const s = row().find('select', 'day')!; s.value = '2026-12-01'; s.fire('change'); }],
  ];
  for (const [name, edit] of edits) {
    it(`editing the ${name} clears the visible preview`, async () => {
      const { el, row } = open([], preview);
      el().find('button', 'preview')!.fire('click'); await tick();
      expect(el().find('div', 'deal-flow-plan')).toBeDefined();
      edit(el, row);
      expect(el().find('div', 'deal-flow-plan')).toBeUndefined();
    });
  }
});

describe('buttons are disabled while a save or preview is running (audit low)', () => {
  it('disables preview and save during an in-flight save and re-enables them after a failure', async () => {
    let fail!: (e: Error) => void;
    const pending = new Promise<void>((_r, rej) => { fail = rej; });
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲', async () => ({ add: [], keep: [], remove: [], files: [] }), () => pending);
    m.open();
    const el = () => (m as unknown as { contentEl: FakeEl }).contentEl;
    complete(el());
    el().find('button', 'save')!.fire('click');
    expect(el().find('button', 'save')!.disabled).toBe(true);
    expect(el().find('button', 'preview')!.disabled).toBe(true);
    fail(new Error('磁盘已满')); await tick();
    expect(el().find('button', 'save')!.disabled).toBe(false);
    expect(el().find('div', 'deal-flow-msg')!.text).toBe('周报没有保存:磁盘已满。草稿还在这里,处理好后可以再点「保存周报」。'); // issue #11:失败说明带上状态与下一步
  });
});

describe('modal state under async races (audit high, round 2)', () => {
  const plan = { add: [{ id: 'ev-1', dealName: '甲', type: '进展' as const, text: 'x', day: '2026-12-03' }], keep: [], remove: [], files: ['周报/2026-W49-作者甲.md'] };
  const mk = (preview: () => Promise<typeof plan>, save: () => Promise<void> = async () => undefined, signature = '作者甲') => {
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲', preview, save);
    m.open();
    const el = () => (m as unknown as { contentEl: FakeEl }).contentEl;
    const who = el().find('input', 'author')!; who.value = signature; who.fire('input');
    complete(el());
    return { m, el, row: () => el().find('div', 'deal-flow-rows')!.children[0]! };
  };
  const deferred = <T,>() => { let res!: (v: T) => void; let rej!: (e: Error) => void; const p = new Promise<T>((a, b) => { res = a; rej = b; }); return { p, res, rej }; };

  it('disables every control while a preview is running, then re-enables them', async () => {
    const d = deferred<typeof plan>();
    const { el, row } = mk(() => d.p);
    el().find('button', 'preview')!.fire('click');
    for (const c of [el().find('input', 'author')!, row().find('select', 'deal')!, row().find('select', 'type')!, row().find('input', 'text')!, row().find('select', 'day')!, row().find('button', 'del')!, el().find('button', 'add')!, el().find('button', 'preview')!, el().find('button', 'save')!]) {
      expect(c.disabled).toBe(true);
    }
    d.res(plan); await tick();
    expect(el().find('input', 'author')!.disabled).toBe(true); // draft keeps its author after busy ends
    expect(el().find('input', 'text')!.disabled).toBe(false);
    expect(el().find('button', 'preview')!.disabled).toBe(false);
  });

  it('discards a preview that comes back after the content changed (edit-revision check)', async () => {
    const d = deferred<typeof plan>();
    const { m, el } = mk(() => d.p);
    el().find('button', 'preview')!.fire('click');
    (m as unknown as { clearPlan(): void }).clearPlan(); // 模拟期间内容变了
    d.res(plan); await tick();
    expect(el().find('div', 'deal-flow-plan')).toBeUndefined();
  });

  it('shows a preview that comes back with no edits in between', async () => {
    const d = deferred<typeof plan>();
    const { el } = mk(() => d.p);
    el().find('button', 'preview')!.fire('click'); d.res(plan); await tick();
    expect(el().find('div', 'deal-flow-plan')).toBeDefined();
  });

  it('add and delete clear a visible preview', async () => {
    const { el, row } = mk(async () => plan);
    el().find('button', 'preview')!.fire('click'); await tick();
    expect(el().find('div', 'deal-flow-plan')).toBeDefined();
    el().find('button', 'add')!.fire('click');
    expect(el().find('div', 'deal-flow-plan')).toBeUndefined();
    el().find('button', 'preview')!.fire('click'); await tick();
    row().find('button', 'del')!.fire('click');
    expect(el().find('div', 'deal-flow-plan')).toBeUndefined();
  });

  it('re-enables both buttons after a failed save', async () => {
    const d = deferred<void>();
    const { el } = mk(async () => plan, () => d.p);
    el().find('button', 'save')!.fire('click'); d.rej(new Error('磁盘已满')); await tick();
    expect(el().find('button', 'save')!.disabled).toBe(false);
    expect(el().find('button', 'preview')!.disabled).toBe(false);
  });

  it('a preview that returns after the dialog was closed neither draws nor throws', async () => {
    const d = deferred<typeof plan>();
    const { m, el } = mk(() => d.p);
    el().find('button', 'preview')!.fire('click');
    m.close();
    d.res(plan); await tick();
    expect(el().children).toHaveLength(0);
  });

  it('a save that fails after the dialog was closed tells the user with a notice instead of drawing into a hidden dialog', async () => {
    const { Notice } = await import('../mocks/obsidian');
    Notice.reset();
    const d = deferred<void>();
    const { m, el } = mk(async () => plan, () => d.p);
    el().find('button', 'save')!.fire('click');
    m.close();
    d.rej(new Error('磁盘已满')); await tick();
    expect(Notice.messages.join('\n')).toContain('磁盘已满');
    expect(el().children).toHaveLength(0);
  });

  it('clears a stale preview when saving fails, and keeps both author and all rows intact', async () => {
    const { el, row } = mk(async () => plan, async () => { throw new Error('磁盘已满'); }, '作者丙');
    const authorInput = el().find('input', 'author')!;
    authorInput.value = '作者丙'; authorInput.fire('input');
    row().find('select', 'deal')!.value = 'd-1'; row().find('select', 'deal')!.fire('change');
    row().find('select', 'type')!.value = '决策'; row().find('select', 'type')!.fire('change');
    row().find('input', 'text')!.value = '重要结论'; row().find('input', 'text')!.fire('input');
    el().find('button', 'add')!.fire('click');
    const row2 = () => el().find('div', 'deal-flow-rows')!.children[1]!;
    row2().find('select', 'deal')!.value = 'd-1'; row2().find('select', 'deal')!.fire('change');
    row2().find('input', 'text')!.value = '第二行内容'; row2().find('input', 'text')!.fire('input');

    el().find('button', 'preview')!.fire('click'); await tick();
    expect(el().find('div', 'deal-flow-plan')).toBeDefined();

    el().find('button', 'save')!.fire('click'); await tick();
    expect(el().find('div', 'deal-flow-plan')).toBeUndefined();
    expect(el().find('div', 'deal-flow-msg')!.text).toBe('周报没有保存:磁盘已满。草稿还在这里,处理好后可以再点「保存周报」。'); // issue #11:失败说明带上状态与下一步
    expect(el().find('input', 'author')!.value).toBe('作者丙');
    expect(el().find('div', 'deal-flow-rows')!.children).toHaveLength(2);
    expect(row().find('select', 'deal')!.value).toBe('d-1');
    expect(row().find('select', 'type')!.value).toBe('决策');
    expect(row().find('input', 'text')!.value).toBe('重要结论');
    expect(row2().find('input', 'text')!.value).toBe('第二行内容');
  });

  it('disables preview, save, add, and delete while a save is in flight', async () => {
    const d = deferred<void>();
    const { el, row } = mk(async () => plan, () => d.p);
    el().find('button', 'save')!.fire('click');
    expect(el().find('button', 'preview')!.disabled).toBe(true);
    expect(el().find('button', 'save')!.disabled).toBe(true);
    expect(el().find('button', 'add')!.disabled).toBe(true);
    expect(row().find('button', 'del')!.disabled).toBe(true);
    d.res(undefined); await tick();
  });

  it('a save that succeeds after the dialog was closed does not throw or double-close', async () => {
    const d = deferred<void>();
    const { m, el } = mk(async () => plan, () => d.p);
    let closeCount = 0;
    const origClose = m.close.bind(m);
    m.close = () => { closeCount++; origClose(); };
    el().find('button', 'save')!.fire('click');
    m.close();
    expect(closeCount).toBe(1);
    d.res(undefined); await tick();
    expect(closeCount).toBe(1);
  });
});
