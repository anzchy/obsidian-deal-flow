import { afterEach, describe, expect, it } from 'vitest';
import { AiWorkbenchView } from '../../src/ai/AiWorkbenchView';
import type { ReportSeed } from '../../src/ai/seed';
import { WorkspaceLeaf, type FakeEl } from '../mocks/obsidian';
import type { Deal } from '../../src/core/deals';
import { memoryStorage } from './ai-helpers';

// 修复回合 F1:先写后署名、目标格有稿/无稿、切回、重开、跨作者跨周、暂存不可用或写入失败。全部虚构数据。
const tick = () => new Promise(r => setTimeout(r, 20));
const deals: Deal[] = [{ id: 'd1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }];
const views: AiWorkbenchView[] = [];
afterEach(async () => { for (const v of views.splice(0)) await v.onClose(); });
const key = (author: string, week = '2026-12-07') => 'deal-flow:ai-workbench:v1:' + JSON.stringify(['/虚构/库', author, week]);
const textIn = (storage: ReturnType<typeof memoryStorage>, k: string) => { const v = storage.map.get(k); return v ? JSON.parse(v).record.text as string : null; };

function makeView(o: { storage?: ReturnType<typeof memoryStorage> | null; author?: string } = {}) {
  const storage = o.storage === undefined ? memoryStorage() : o.storage;
  const opened: Array<{ author: string; week: string; seed: ReportSeed }> = [];
  const view = new AiWorkbenchView(new WorkspaceLeaf({}) as never, {
    getAuthor: async () => o.author ?? '', readDeals: async () => deals,
    openReport: (author, week, seed) => { opened.push({ author, week, seed }); },
    ...(storage ? { storage } : {}), vault: '/虚构/库', today: () => '2026-12-09',
  });
  views.push(view);
  const el = () => (view as unknown as { contentEl: FakeEl }).contentEl;
  const ta = () => el().find('textarea', 'ai-input')!;
  const type = (t: string) => { ta().value = t; ta().fire('input'); };
  const setAuthor = (a: string) => { const i = el().find('input', 'ai-author')!; i.value = a; i.fire('change'); };
  const setDay = (d: string) => { const i = el().find('input', 'ai-ref-day')!; i.value = d; i.fire('change'); };
  const click = async (cls: string) => { el().find('button', cls)!.fire('click'); await tick(); };
  const text = () => el().all().map(e => e.text).join('\n');
  return { view, storage, opened, el, ta, type, setAuthor, setDay, click, text };
}

describe('F1 先写后署名', () => {
  it('unsigned text follows the author into an empty slot and can be organized there', async () => {
    const t = makeView(); await t.view.onOpen();
    t.type('周一和示例项目甲通话');
    t.ta().fire('keydown', { key: 'Enter', metaKey: true, preventDefault() {} }); await tick();
    expect(t.text()).toContain('请先填写作者');
    t.setAuthor('作者甲');
    expect(t.ta().value).toBe('周一和示例项目甲通话');
    expect(t.text()).toContain('已带到「作者甲 · 2026-W50」');
    expect(textIn(t.storage!, key('作者甲'))).toBe('周一和示例项目甲通话');
    expect(t.storage!.map.has(key(''))).toBe(false);
    await t.click('ai-manual');
    expect(t.opened).toHaveLength(1);
    expect(t.opened[0]!.author).toBe('作者甲');
    expect(t.opened[0]!.seed.rows[0]!.text).toBe('周一和示例项目甲通话');
    // 切回未署名:那一格已移走,是空的;再切回作者甲,原文仍在
    t.setAuthor(''); expect(t.ta().value).toBe('');
    t.setAuthor('作者甲'); expect(t.ta().value).toBe('周一和示例项目甲通话');
  });

  it('never overwrites or silently merges into a slot that already has text; both stay until the user chooses', async () => {
    const storage = memoryStorage();
    const a = makeView({ storage, author: '作者乙' }); await a.view.onOpen();
    a.type('乙已有的原文'); await a.view.onClose();
    const t = makeView({ storage }); await t.view.onOpen();
    t.type('未署名写的');
    t.setAuthor('作者乙');
    expect(t.ta().value).toBe('乙已有的原文');
    expect(textIn(storage, key(''))).toBe('未署名写的');
    expect(t.el().find('div', 'ai-move')!.all().map(e => e.text).join()).toContain('不自动合并');
    await t.click('ai-move-keep');
    expect(t.el().find('div', 'ai-move')).toBeUndefined();
    expect(textIn(storage, key(''))).toBe('未署名写的');
    expect(textIn(storage, key('作者乙'))).toBe('乙已有的原文');
    // 重开:仍提示有一份未署名原文;显式追加后来源清空
    await t.view.onClose();
    const r = makeView({ storage, author: '作者乙' }); await r.view.onOpen();
    expect(r.el().find('div', 'ai-move')).toBeDefined();
    await r.click('ai-move-here');
    expect(r.ta().value).toBe('乙已有的原文\n未署名写的');
    expect(storage.map.has(key(''))).toBe(false);
  });

  it('a named author switch keeps slots apart but offers an explicit move; "view" goes there', async () => {
    const t = makeView({ author: '作者甲' }); await t.view.onOpen();
    t.type('甲写错了作者');
    t.setAuthor('作者丙');
    expect(t.ta().value).toBe('');
    expect(textIn(t.storage!, key('作者甲'))).toBe('甲写错了作者');
    await t.click('ai-move-here');
    expect(t.ta().value).toBe('甲写错了作者');
    expect(textIn(t.storage!, key('作者丙'))).toBe('甲写错了作者');
    expect(t.storage!.map.has(key('作者甲'))).toBe(false);
  });

  it('across weeks: unsigned text follows a week change, then the author', async () => {
    const t = makeView(); await t.view.onOpen();
    t.type('上周的事');
    t.setDay('2026-12-02');
    expect(t.ta().value).toBe('上周的事');
    t.setAuthor('作者甲');
    expect(t.ta().value).toBe('上周的事');
    expect(textIn(t.storage!, key('作者甲', '2026-11-30'))).toBe('上周的事');
    expect([...t.storage!.map.keys()]).toEqual([key('作者甲', '2026-11-30')]);
  });

  it('without local storage the text still follows the author inside the panel and the panel says so', async () => {
    const t = makeView({ storage: null }); await t.view.onOpen();
    expect(t.text()).toContain('本机暂存不可用');
    t.type('只在面板里');
    t.setAuthor('作者甲');
    expect(t.ta().value).toBe('只在面板里');
    t.setAuthor('作者乙'); t.setAuthor('作者甲');
    expect(t.ta().value).toBe('只在面板里');
  });

  it('a failing write does not switch and keeps the text exactly; a failing move keeps both copies', async () => {
    const storage = memoryStorage();
    const t = makeView({ storage }); await t.view.onOpen();
    t.type('原样保留 3.5 小时');
    const set = storage.set;
    storage.set = () => { throw new Error('配额已满(模拟)'); };
    t.setAuthor('作者甲');
    expect(t.ta().value).toBe('原样保留 3.5 小时');
    expect(t.el().find('input', 'ai-author')!.value).toBe('');
    expect(t.text()).toContain('配额已满');
    // 只有目标格写不进:不清来源,两份都在
    storage.set = (k, v) => { if (k.includes('作者甲')) throw new Error('写不进(模拟)'); set(k, v); };
    t.type('原样保留 3.5 小时');
    t.setAuthor('作者甲');
    expect(textIn(storage, key(''))).toBe('原样保留 3.5 小时');
    expect(t.text()).toContain('两份都原样保留');
  });
});

describe('M5 参考日期', () => {
  it('warns when the reference day is not today and can reset it; changing it withdraws pending consent', async () => {
    const t = makeView({ author: '作者甲' }); await t.view.onOpen();
    expect(t.el().find('div', 'ai-refday-warn')).toBeUndefined();
    t.setDay('2026-12-08');
    expect(t.el().find('div', 'ai-refday-warn')!.all().map(e => e.text).join()).toContain('不是今天(2026-12-09)');
    await t.click('ai-refday-today');
    expect(t.el().find('input', 'ai-ref-day')!.value).toBe('2026-12-09');
    expect(t.el().find('div', 'ai-refday-warn')).toBeUndefined();
  });
});
