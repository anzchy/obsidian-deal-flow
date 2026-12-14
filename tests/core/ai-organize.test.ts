import { describe, expect, it } from 'vitest';
import { itemFlags, itemsToSeed, parseItems, reviveItems, type DraftItem } from '../../src/ai/organize';
import { redact } from '../../src/ai/redact';
import type { Deal } from '../../src/core/deals';

// 全部为虚构数据
const deals: Deal[] = [
  { id: 'd1', name: '示例甲科技', aliases: ['甲公司'], path: '项目/甲.md' },
  { id: 'd2', name: '示例乙科技', aliases: ['小乙'], path: '项目/乙.md' },
  { id: 'd3', name: '示例丙科技', aliases: ['小乙'], path: '项目/丙.md' },
];
const refDay = '2026-12-09';
const original = '周一和甲公司通了电话,对方下周一发材料。小乙推进到深入。待办:周五前看示例乙科技模型。公司事务:内部分享改到周五';
const red = redact(original, deals);
const ctx = { redaction: red, deals, refDay, original };
const json = (items: unknown[]) => JSON.stringify({ items });
const parse = (items: unknown[]) => parseItems(json(items), ctx).items;
const flagsOf = (items: DraftItem[], i = 0) => itemFlags(items[i]!, items, { refDay, deals });

describe('parseItems: model output is an untrusted draft (#99 AC-1/AC-2)', () => {
  it('maps codes back to local companies and keeps the original wording', () => {
    expect(red.text).toContain('项目A');
    const [a] = parse([{ kind: '进展', company: '项目A', text: '与项目A创始人通话', day: '2026-12-07', quote: '周一和项目A通了电话' }]);
    expect(a).toMatchObject({ kind: '进展', dealId: 'd1', company: '示例甲科技', text: '与示例甲科技创始人通话', day: '2026-12-07', include: true, acceptStage: false, quoteFound: true });
    expect(flagsOf([a!])).toEqual([]);
  });
  it('accepts fenced JSON and a bare array; rejects non-JSON or a missing list', () => {
    expect(parseItems('```json\n' + json([{ kind: '进展', text: 'x', company: '示例甲科技' }]) + '\n```', ctx).items).toHaveLength(1);
    expect(parseItems(JSON.stringify([{ kind: '进展', text: 'x' }]), ctx).items).toHaveLength(1);
    expect(() => parseItems('好的,这是结果', ctx)).toThrow('不是约定的 JSON');
    expect(() => parseItems('{"records":[]}', ctx)).toThrow('items');
  });
  it('drops malformed entries and caps the count', () => {
    const r = parseItems(json([null, 3, { kind: '进展' }, { kind: '进展', text: '  ' }, { kind: '进展', text: '有效' }]), ctx);
    expect(r.items.map(i => i.text)).toEqual(['有效']);
    expect(r.dropped).toBe(4);
    expect(parseItems(json(Array.from({ length: 60 }, (_, i) => ({ kind: '进展', text: `第${i}` }))), ctx)).toMatchObject({ dropped: 10 });
  });
  it('an ambiguous alias becomes candidates; an unknown company is never created; affairs have no company', () => {
    const items = parse([
      { kind: '决策', company: red.codes.find(c => c.dealIds.length === 2)!.code, text: '推进', quote: '小乙推进到深入' },
      { kind: '进展', company: '新公司戊', text: '和新公司戊见面', quote: '和新公司戊见面' },
      { kind: '公司事务', company: '示例甲科技', text: '内部分享改到周五', quote: '公司事务:内部分享改到周五' },
    ]);
    expect(items[0]).toMatchObject({ dealId: '', candidates: ['d2', 'd3'] });
    expect(flagsOf(items, 0).join()).toContain('对上多家');
    expect(items[1]).toMatchObject({ dealId: '', company: '新公司戊', candidates: [] });
    expect(flagsOf(items, 1).join()).toContain('新建项目');
    expect(items[2]).toMatchObject({ kind: '公司事务', dealId: '' });
  });
  it('resolves a missing or invalid day from the quote against the reference day, and notes invalid values', () => {
    const [a, b] = parse([
      { kind: '进展', company: '项目A', text: 'x', day: '12/07', quote: '周一和项目A通了电话' },
      { kind: '进展', company: '项目A', text: 'y', day: null, quote: '没有日期的一句' },
    ]);
    expect(a!.day).toBe('2026-12-07');
    expect(a!.note).toContain('「12/07」无效');
    expect(b!.day).toBe(refDay);
  });
  it('planned day only for todos; stage suggestions validated and never pre-accepted; bad kinds noted', () => {
    const items = parse([
      { kind: '待办', company: '示例乙科技', text: '看模型', day: refDay, plannedDay: '2026-12-11', quote: '周五前看示例乙科技模型' },
      { kind: '进展', company: '示例乙科技', text: 'z', plannedDay: '2026-12-11' },
      { kind: '决策', company: '示例乙科技', text: '推进', stage: { to: '深入' }, quote: '小乙推进到深入' },
      { kind: '决策', company: '示例乙科技', text: '放弃', stage: { outcome: '放弃', reason: '估值' } },
      { kind: '决策', company: '示例乙科技', text: '乱写', stage: { to: '上市' } },
      { kind: '会议', company: '示例乙科技', text: '类型不对' },
    ]);
    expect(items[0]!.plannedDay).toBe('2026-12-11');
    expect(items[1]!.plannedDay).toBe('');
    expect(items[2]!.stage).toEqual({ toStage: '深入' });
    expect(items[3]!.stage).toEqual({ outcome: '放弃', reason: '估值' });
    expect(items[4]!.stage).toBeNull();
    expect(items[4]!.note).toContain('上市');
    expect(items[5]!.kind).toBe('进展');
    expect(items[5]!.note).toContain('会议');
    expect(items.every(i => !i.acceptStage)).toBe(true);
  });
});

describe('itemFlags: ambiguity, cross-week, fabrication, duplicates', () => {
  it('flags quotes not in the original, date mismatches, multiple dates, cross-week and stage on non-decisions', () => {
    const items = parse([
      { kind: '进展', company: '项目A', text: '签了投资协议', day: '2026-12-08', quote: '我们签了投资协议' },
      { kind: '进展', company: '项目A', text: '通话', day: '2026-12-08', quote: '周一和项目A通了电话' },
      { kind: '进展', company: '项目A', text: '材料', day: '2026-12-07', quote: '周一和项目A通了电话,对方下周一发材料' },
      { kind: '进展', company: '项目A', text: '下周的事', day: '2026-12-14', quote: '对方下周一发材料' },
      { kind: '进展', company: '项目A', text: '有阶段', stage: { to: '深入' }, quote: '小乙推进到深入' },
      { kind: '进展', company: '项目A', text: '没有摘录' },
    ]);
    expect(flagsOf(items, 0).join()).toContain('原文里找不到');
    expect(flagsOf(items, 1).join()).toContain('2026-12-07 不一致');
    expect(flagsOf(items, 2).join()).toContain('多个日期');
    expect(flagsOf(items, 3).join()).toContain('跨周');
    expect(flagsOf(items, 4).join()).toContain('只能附在决策上');
    expect(flagsOf(items, 5).join()).toContain('没有原文摘录');
  });
  it('flags the later of two identical kept items only', () => {
    const items = parse([
      { kind: '进展', company: '项目A', text: '通话。', quote: '周一和项目A通了电话', day: '2026-12-07' },
      { kind: '进展', company: '项目A', text: '通话', quote: '周一和项目A通了电话', day: '2026-12-07' },
    ]);
    expect(flagsOf(items, 0).join()).not.toContain('重复');
    expect(flagsOf(items, 1).join()).toContain('与第 1 条重复');
    items[0]!.include = false;
    expect(flagsOf(items, 1).join()).not.toContain('重复');
  });
});

describe('itemsToSeed: only what the user kept', () => {
  it('skips excluded items, routes affairs, carries an accepted stage only on decisions, never ids', () => {
    const items = parse([
      { kind: '决策', company: '示例乙科技', text: '推进', stage: { to: '深入' }, quote: '小乙推进到深入' },
      { kind: '决策', company: '示例乙科技', text: '不采用的建议', stage: { to: '立项' } },
      { kind: '进展', company: '新公司戊', text: '未匹配' },
      { kind: '进展', company: '示例甲科技', text: '排除的' },
      { kind: '公司事务', text: '内部分享改到周五' },
    ]);
    items[0]!.acceptStage = true;
    items[3]!.include = false;
    const seed = itemsToSeed(items, deals);
    expect(seed.rows).toEqual([
      { dealId: 'd2', type: '决策', text: '推进', day: refDay, stage: { toStage: '深入', reason: '' } },
      { dealId: 'd2', type: '决策', text: '不采用的建议', day: refDay },
      { dealId: '', type: '进展', text: '未匹配', day: refDay },
    ]);
    expect(seed.hints).toEqual(['', '', '没有匹配到公司「新公司戊」,请选公司或用「新建项目」']);
    expect(seed.affairs).toEqual(['内部分享改到周五']);
    expect(seed.source).toBe('AI 整理');
  });
  it('a company deleted since organizing is cleared', () => {
    const [a] = parse([{ kind: '进展', company: '示例甲科技', text: 'x' }]);
    expect(itemsToSeed([a!], deals.slice(1)).rows[0]!.dealId).toBe('');
  });
  it('reviveItems drops malformed stored items', () => {
    const [a] = parse([{ kind: '进展', company: '示例甲科技', text: 'x' }]);
    expect(reviveItems([a, { ...a, kind: '会议' }, { id: 1 }, null])).toEqual([a]);
    expect(reviveItems('x')).toEqual([]);
  });
});
