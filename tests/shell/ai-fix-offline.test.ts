import { beforeEach, expect, it } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { AI_WORKBENCH_VIEW } from '../../src/ai/AiWorkbenchView';
import { ReportModal } from '../../src/shell/ReportModal';
import { createDealAndOpen } from '../../src/shell/actions';
import { listDeals } from '../../src/core/deals';
import { addDays, mondayOf } from '../../src/core/weeks';
import { makeTodayApp } from '../fakes/today-app';
import { Modal, Notice, type Command, type FakeEl } from '../mocks/obsidian';

// 修复回合 F2/M2:离线整理保真,走真实面板 → 周报草稿 → 预览 → 保存落盘。全部虚构数据。
const tick = () => new Promise(r => setTimeout(r, 30));
beforeEach(() => { Modal.instances.length = 0; Notice.reset(); });

async function boot() {
  const t = makeTodayApp();
  await createDealAndOpen(t.app as never, { name: '示例青禾' });
  await createDealAndOpen(t.app as never, { name: '示例松舟' });
  const ws = (t.app as { workspace: Record<string, unknown> }).workspace;
  ws.getRightLeaf = () => (ws.getLeaf as (f: boolean) => unknown)(true);
  const plugin = new DealFlowPlugin(t.app as never, {} as never);
  await plugin.onload(); await t.runLayoutReady();
  t.bindViews((plugin as unknown as { views: Map<string, never> }).views);
  await (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'open-ai-workbench')!.callback!(); await tick();
  const view = t.leaves.find(l => l.type === AI_WORKBENCH_VIEW)!.view!;
  const el = () => (view as unknown as { contentEl: FakeEl }).contentEl;
  const author = el().find('input', 'ai-author')!; author.value = '作者甲'; author.fire('change');
  const refDay = el().find('input', 'ai-ref-day')!.value;
  const type = (text: string) => { const ta = el().find('textarea', 'ai-input')!; ta.value = text; ta.fire('input'); };
  const manual = async () => { el().find('button', 'ai-manual')!.fire('click'); await tick(); await tick(); return Modal.instances.find(m => m instanceof ReportModal)!; };
  return { t, view, el, type, manual, refDay, deals: listDeals(t.store) };
}
type R = { dealId: string; type: string; text: string; day: string; plannedDay?: string };
const rowsOf = (m: unknown) => (m as { rows: R[] }).rows;
const affairsOf = (m: unknown) => (m as { affairs: string }).affairs;
const msgOf = (m: Modal) => (m.contentEl as unknown as FakeEl).find('div', 'deal-flow-msg')!.text;

it('keeps numbers, decimals, dates, negatives, percentages and product names exactly; only real list markers and colon fields are syntax', async () => {
  const s = await boot();
  const lines = [
    '3.5小时完成示例青禾复核',
    '12.08 和示例青禾通话',
    '-5% 的回撤,示例松舟已说明',
    '50% 的示例松舟股权待确认',
    'iPhone 15 渠道,示例松舟在谈',
    '2024 年示例青禾收入翻倍',
    '- 示例青禾补充了材料',
    '1. 3.5亿估值的示例松舟签了意向',
    '2) 示例青禾约了访谈',
    '3、示例松舟交了清单',
    '待办:示例青禾的模型',
    '待办：示例松舟的合同',
    'TODO: 示例青禾回访',
    '待办事项已梳理完,示例青禾',
    '进展顺利的示例松舟',
    '决策会议推迟,示例青禾',
    '公司事务：内部分享改期',
    '事务:行政续签',
  ];
  s.type(lines.join('\n'));
  const m = await s.manual();
  const rows = rowsOf(m);
  expect(rows.map(r => [r.type, r.text])).toEqual([
    ['进展', '3.5小时完成示例青禾复核'],
    ['进展', '12.08 和示例青禾通话'],
    ['进展', '-5% 的回撤,示例松舟已说明'],
    ['进展', '50% 的示例松舟股权待确认'],
    ['进展', 'iPhone 15 渠道,示例松舟在谈'],
    ['进展', '2024 年示例青禾收入翻倍'],
    ['进展', '示例青禾补充了材料'],
    ['进展', '3.5亿估值的示例松舟签了意向'],
    ['进展', '示例青禾约了访谈'],
    ['进展', '示例松舟交了清单'],
    ['待办', '示例青禾的模型'],
    ['待办', '示例松舟的合同'],
    ['待办', '示例青禾回访'],
    ['进展', '待办事项已梳理完,示例青禾'],
    ['进展', '进展顺利的示例松舟'],
    ['进展', '决策会议推迟,示例青禾'],
  ]);
  expect(rows.every(r => r.dealId !== '')).toBe(true);
  expect(affairsOf(m)).toBe('内部分享改期\n行政续签');
  // 落盘:预览 → 保存,周报与事件笔记里是原文
  const el = m.contentEl as unknown as FakeEl;
  el.find('button', 'preview')!.fire('click'); await tick();
  el.find('button', 'save')!.fire('click'); await tick(); await tick();
  const report = [...s.t.store.entries()].find(([p]) => p.startsWith('周报/'))![1];
  for (const t of ['3.5小时完成示例青禾复核', '12.08 和示例青禾通话', '-5% 的回撤', '3.5亿估值的示例松舟签了意向', 'iPhone 15 渠道']) expect(report).toContain(t);
  const events = [...s.t.store.entries()].filter(([p]) => p.startsWith('事件/')).map(([, t]) => t).join('\n');
  expect(events).toContain('3.5小时完成示例青禾复核');
  expect(events).not.toMatch(/(^|[^.\d])5小时完成/);
});

it('lines that become empty after removing a marker are reported, not silently dropped', async () => {
  const s = await boot();
  s.type('- \n待办:\n示例青禾补充材料\n公司事务：');
  const m = await s.manual();
  expect(rowsOf(m).map(r => r.text)).toEqual(['示例青禾补充材料']);
  const msg = msgOf(m);
  expect(msg).toContain('「-」');
  expect(msg).toContain('「待办:」');
  expect(msg).toContain('「公司事务：」');
  expect(s.el().all().map(e => e.text).join('\n')).toContain('只有标记');
});

it('M2: "下个周一", frequency words and unadopted/ambiguous/cross-week dates are hinted for review', async () => {
  const s = await boot();
  const monday = mondayOf(s.refDay);
  s.type(['示例青禾每周一次例会', '示例松舟两周一轮复盘', '待办:下个周一前回复示例青禾', '上周五和示例松舟通话', '示例青禾今天和明天各开一次会'].join('\n'));
  const m = await s.manual();
  const rows = rowsOf(m);
  expect(rows[0]!.day).toBe(s.refDay);
  expect(rows[1]!.day).toBe(s.refDay);
  expect(rows[2]!.plannedDay).toBe(addDays(monday, 7));
  expect(rows[3]!.day).toBe(s.refDay);
  const msg = msgOf(m);
  expect(msg).not.toContain('第 1 行');
  expect(msg).not.toContain('第 2 行');
  expect(msg).toContain(`第 4 行:行内日期 ${addDays(monday, -3)} 不在目标周`);
  expect(msg).toMatch(/第 5 行:提到多个日期/);
});
