import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { AiWorkbenchView, AI_WORKBENCH_VIEW } from '../../src/ai/AiWorkbenchView';
import type { ReportSeed } from '../../src/ai/seed';
import { ReportModal } from '../../src/shell/ReportModal';
import { createDealAndOpen } from '../../src/shell/actions';
import { makeTodayApp } from '../fakes/today-app';
import { Modal, Notice, WorkspaceLeaf, type Command, type FakeEl } from '../mocks/obsidian';
import type { Deal } from '../../src/core/deals';
import type { LoadedReport, Row } from '../../src/core/reports';
import { memoryStorage } from './ai-helpers';

// 全部为虚构数据
const tick = () => new Promise(r => setTimeout(r, 20));
const deals: Deal[] = [{ id: 'd1', name: '示例项目甲', aliases: ['甲公司'], path: '项目/示例项目甲.md' }, { id: 'd2', name: '示例项目乙', aliases: [], path: '项目/示例项目乙.md' }];
const views: AiWorkbenchView[] = [];
afterEach(async () => { for (const v of views.splice(0)) await v.onClose(); });
beforeEach(() => { Modal.instances.length = 0; Notice.reset(); });

function makeView(opts: { storage?: ReturnType<typeof memoryStorage>; author?: string; today?: string } = {}) {
  const storage = opts.storage ?? memoryStorage();
  const opened: Array<{ author: string; week: string; seed: ReportSeed }> = [];
  const leaf = new WorkspaceLeaf({ vault: {} });
  const view = new AiWorkbenchView(leaf as never, {
    getAuthor: async () => opts.author ?? '作者甲', readDeals: async () => deals,
    openReport: (author, week, seed) => { opened.push({ author, week, seed }); },
    storage, vault: '/虚构/库', today: () => opts.today ?? '2026-12-09',
  });
  views.push(view);
  const el = () => (view as unknown as { contentEl: FakeEl }).contentEl;
  const input = (cls: string) => el().find(cls === 'ai-input' ? 'textarea' : 'input', cls)!;
  const type = (text: string) => { const ta = input('ai-input'); ta.value = text; ta.fire('input'); };
  const click = (cls: string) => el().find('button', cls)!.fire('click');
  return { view, storage, opened, el, input, type, click };
}

describe('AI 工作台 · 输入与本机暂存 (#97)', () => {
  it('offers a large input, a dictation entry with guidance and the target week', async () => {
    const t = makeView(); await t.view.onOpen();
    expect(t.input('ai-input').attrs.rows).toBe('10');
    expect(t.el().find('div', 'ai-week')!.text).toContain('2026-W50');
    t.click('ai-dictate');
    expect(t.input('ai-input').focused).toBe(true);
    const guide = t.el().find('div', 'ai-dictation-guide')!.all().map(c => c.text).join('\n');
    expect(guide).toContain('Fn');
    expect(guide).toContain('不录音');
    expect(guide).toContain('直接键入');
  });

  it('stores typed text locally per author and week, restores it after closing, and never mixes slots', async () => {
    const t = makeView(); await t.view.onOpen();
    t.type('甲本周原文');
    expect(t.el().find('div', 'ai-status')!.text).toContain('已暂存本机');
    const author = t.input('ai-author'); author.value = '作者乙'; author.fire('change');
    expect(t.input('ai-input').value).toBe('');
    t.type('乙本周原文');
    const day = t.input('ai-ref-day'); day.value = '2026-12-02'; day.fire('change');
    expect(t.input('ai-input').value).toBe('');
    t.type('乙上周原文');
    await t.view.onClose();
    const again = makeView({ storage: t.storage }); await again.view.onOpen();
    expect(again.input('ai-input').value).toBe('甲本周原文');
    const a2 = again.input('ai-author'); a2.value = '作者乙'; a2.fire('change');
    expect(again.input('ai-input').value).toBe('乙本周原文');
    const d2 = again.input('ai-ref-day'); d2.value = '2026-12-03'; d2.fire('change');
    expect(again.input('ai-input').value).toBe('乙上周原文');
    expect(t.storage.map.size).toBe(3);
  });

  it('changing the reference day inside the same week keeps the text and remembers the day', async () => {
    const t = makeView(); await t.view.onOpen();
    t.type('原文');
    const day = t.input('ai-ref-day'); day.value = '2026-12-11'; day.fire('change');
    expect(t.input('ai-input').value).toBe('原文');
    await t.view.onClose();
    const again = makeView({ storage: t.storage }); await again.view.onOpen();
    expect(again.input('ai-ref-day').value).toBe('2026-12-11');
  });

  it('clearing needs a second click and only clears this slot', async () => {
    const t = makeView(); await t.view.onOpen();
    t.type('要清除的');
    const author = t.input('ai-author'); author.value = '作者乙'; author.fire('change'); t.type('保留的');
    author.value = '作者甲'; t.input('ai-author').value = '作者甲'; t.input('ai-author').fire('change');
    t.click('ai-clear');
    expect(t.storage.map.size).toBe(2);
    t.click('ai-clear');
    expect(t.storage.map.size).toBe(1);
    expect(t.input('ai-input').value).toBe('');
    expect([...t.storage.map.values()][0]).toContain('保留的');
  });

  it('a corrupt slot is shown, not overwritten, and the input is locked', async () => {
    const storage = memoryStorage();
    storage.map.set('deal-flow:ai-workbench:v1:' + JSON.stringify(['/虚构/库', '作者甲', '2026-12-07']), '{坏');
    const t = makeView({ storage }); await t.view.onOpen();
    expect(t.el().find('div', 'ai-error')!.text).toContain('损坏');
    expect(t.input('ai-input').disabled).toBe(true);
    await t.view.onClose();
    expect([...storage.map.values()][0]).toBe('{坏');
  });

  it('offline: hands a line-by-line seed to the report and never writes the vault itself', async () => {
    const t = makeView(); await t.view.onOpen();
    t.type('周一和甲公司通话\n待办:下周一前看示例项目乙材料\n公司事务:例会改到周五');
    t.click('ai-manual'); await tick();
    expect(t.opened).toHaveLength(1);
    expect(t.opened[0]!.author).toBe('作者甲');
    expect(t.opened[0]!.week).toBe('2026-12-07');
    expect(t.opened[0]!.seed.rows).toEqual([
      { dealId: 'd1', type: '进展', text: '周一和甲公司通话', day: '2026-12-07' },
      { dealId: 'd2', type: '待办', text: '下周一前看示例项目乙材料', day: '2026-12-09', plannedDay: '2026-12-14' },
    ]);
    expect(t.opened[0]!.seed.affairs).toEqual(['例会改到周五']);
    t.click('ai-manual'); await tick();
    expect(t.el().find('div', 'ai-msg')!.text).toContain('第 2 次');
  });

  it('Mod+Enter runs the primary action; an empty author is refused', async () => {
    const t = makeView({ author: '' }); await t.view.onOpen();
    t.type('一行');
    t.input('ai-input').fire('keydown', { key: 'Enter', metaKey: true, preventDefault() {} }); await tick();
    expect(t.opened).toHaveLength(0);
    expect(t.el().find('div', 'ai-error')!.text).toContain('作者');
  });
});

describe('ReportModal 接收工作台内容 (#97/#99 薄接入)', () => {
  const seed: ReportSeed = {
    rows: [{ dealId: 'd1', type: '进展', text: '已存的记录', day: '2026-12-07' }, { dealId: '', type: '进展', text: '新公司的事', day: '2026-12-09' }],
    hints: ['', '没有认出公司'], affairs: ['事务甲'], source: '手动整理',
  };
  it('appends after loading the saved report, keeps saved rows and their ids, skips duplicates and still needs preview + save', async () => {
    const loaded: LoadedReport = {
      snapshot: { path: '周报/2026-W50-作者甲.md', author: '作者甲', week: '2026-12-07', text: 'x', events: [] },
      rows: [{ dealId: 'd1', type: '进展', text: '已存的记录', day: '2026-12-07', eventId: 'e-1' }], affairs: ['旧事务'],
    };
    const saved: Row[][] = [];
    const m = new ReportModal({} as never, deals, '2026-12-07', '2026-12-09', '作者甲', async () => ({ add: [], keep: [], remove: [], files: [] }),
      async rows => { saved.push(rows); }, [], async () => loaded, undefined, undefined, seed);
    m.open(); await tick();
    const state = m as unknown as { rows: Row[]; affairs: string };
    expect(state.rows.map(r => [r.text, r.eventId])).toEqual([['已存的记录', 'e-1'], ['新公司的事', undefined]]);
    expect(state.affairs).toBe('旧事务\n事务甲');
    const msg = (m.contentEl as unknown as FakeEl).find('div', 'deal-flow-msg')!.text;
    expect(msg).toContain('跳过');
    expect(msg).toContain('第 2 行:没有认出公司');
    expect(saved).toHaveLength(0);
  });
});

describe('plugin wiring', () => {
  it('registers the command and view; Today has an entry; the workbench opens the report with the seed', async () => {
    const t = makeTodayApp();
    await createDealAndOpen(t.app as never, { name: '示例项目甲' });
    const ws = (t.app as { workspace: Record<string, unknown> }).workspace;
    ws.getRightLeaf = () => (ws.getLeaf as (f: boolean) => unknown)(true);
    const plugin = new DealFlowPlugin(t.app as never, {} as never);
    await plugin.onload(); await t.runLayoutReady();
    t.bindViews((plugin as unknown as { views: Map<string, never> }).views);
    const cmd = (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'open-ai-workbench')!;
    expect(cmd.name).toBe('打开 AI 工作台');
    await cmd.callback!(); await tick();
    const leaf = t.leaves.find(l => l.type === AI_WORKBENCH_VIEW)!;
    expect(leaf.view).toBeInstanceOf(AiWorkbenchView);
    await cmd.callback!(); await tick();
    expect(t.leaves.filter(l => l.type === AI_WORKBENCH_VIEW)).toHaveLength(1);
    // 今日页导航入口打开的是同一个面板(审计 M6 ①);连点也不叠开
    const todayCmd = (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'open-today')!;
    await todayCmd.callback!(); await tick();
    const today = t.leaves.find(l => l.type === 'deal-flow-today')!.view as unknown as { contentEl: FakeEl };
    today.contentEl.find('button', 'nav-ai')!.fire('click'); today.contentEl.find('button', 'nav-ai')!.fire('click'); await tick();
    expect(t.leaves.filter(l => l.type === AI_WORKBENCH_VIEW)).toHaveLength(1);
    const before = new Map(t.store);
    const el = (leaf.view as unknown as { contentEl: FakeEl }).contentEl;
    const author = el.find('input', 'ai-author')!; author.value = '作者甲'; author.fire('change');
    const ta = el.find('textarea', 'ai-input')!; ta.value = '和示例项目甲聊了'; ta.fire('input');
    el.find('button', 'ai-manual')!.fire('click'); await tick(); await tick();
    const report = Modal.instances.find(m => m instanceof ReportModal) as unknown as { rows: Row[] } | undefined;
    expect(report).toBeDefined();
    expect(report!.rows.map(r => r.text)).toEqual(['和示例项目甲聊了']);
    expect(new Map(t.store)).toEqual(before);
  });
});

it('two quick opens share one open and create a single panel', async () => {
  const { openWorkbench } = await import('../../src/ai/AiWorkbenchView');
  // 极简替身:setViewState 先等一拍才登记视图类型(真实 Obsidian 的视图加载是异步的)
  const leaves: Array<{ type: string; setViewState(s: { type: string }): Promise<void> }> = [];
  const app = { workspace: {
    getLeavesOfType: (type: string) => leaves.filter(l => l.type === type),
    getRightLeaf: () => { const l = { type: 'empty', async setViewState(st: { type: string }) { await tick(); l.type = st.type; } }; leaves.push(l); return l; },
    revealLeaf: async () => undefined,
  } };
  await Promise.all([openWorkbench(app as never), openWorkbench(app as never)]);
  expect(leaves.filter(l => l.type === AI_WORKBENCH_VIEW)).toHaveLength(1);
  expect(leaves).toHaveLength(1);
});
