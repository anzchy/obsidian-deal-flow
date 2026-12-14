import { describe, it, expect } from 'vitest';
import { mentionedDeals, findDealByName, manualSeed, resolveDates } from '../../src/ai/local';
import { mergeSeed, type ReportSeed } from '../../src/ai/seed';
import { WorkbenchStore } from '../../src/ai/store';
import { memoryStorage } from '../shell/ai-helpers';
import type { Deal } from '../../src/core/deals';
import type { Row } from '../../src/core/reports';

// 全部为虚构数据
const deals: Deal[] = [
  { id: 'd1', name: '示例星河科技', aliases: ['星河', 'XH'], path: '项目/示例星河科技.md' },
  { id: 'd2', name: '示例青禾', aliases: [], path: '项目/示例青禾.md' },
  { id: 'd3', name: '星河', aliases: [], path: '项目/星河.md' },
];

describe('resolveDates (相对日期按参考日期)', () => {
  const ref = '2026-12-09'; // 周三
  it('resolves day words, weekdays of this/last/next week and explicit dates', () => {
    expect(resolveDates('昨天开会', ref)).toEqual(['2026-12-08']);
    expect(resolveDates('前天、今天', ref)).toEqual(['2026-12-07', '2026-12-09']);
    expect(resolveDates('周一聊过,下周一再约', ref)).toEqual(['2026-12-07', '2026-12-14']);
    expect(resolveDates('上周五', ref)).toEqual(['2026-12-04']);
    expect(resolveDates('星期日', ref)).toEqual(['2026-12-13']);
    expect(resolveDates('12月8日见面', ref)).toEqual(['2026-12-08']);
    expect(resolveDates('2027年1月5日', ref)).toEqual(['2027-01-05']);
    expect(resolveDates('2026-12-10', ref)).toEqual(['2026-12-10']);
  });
  it('M2: "下个周一" and "这个星期五" are dates; frequency phrases are not', () => {
    expect(resolveDates('下个周一回复', ref)).toEqual(['2026-12-14']);
    expect(resolveDates('这个星期五', ref)).toEqual(['2026-12-11']);
    expect(resolveDates('上个礼拜三', ref)).toEqual(['2026-12-02']);
    for (const f of ['每周一次', '两周一轮', '一周一次', '每周一开会', '隔周一复盘', '周一次']) expect(resolveDates(f, ref), f).toEqual([]);
  });
  it('drops impossible dates and de-duplicates', () => {
    expect(resolveDates('2月30日', ref)).toEqual([]);
    expect(resolveDates('今天 今日', ref)).toEqual(['2026-12-09']);
  });
});

describe('local company matching', () => {
  it('prefers the longest name and never double-counts the inner alias', () => {
    expect(mentionedDeals('和示例星河科技通话', deals).map(d => d.id)).toEqual(['d1']);
    expect(mentionedDeals('星河 与 示例青禾', deals).map(d => d.id).sort()).toEqual(['d1', 'd2', 'd3']); // 「星河」同属两家:都列出,由用户选
  });
  it('matches aliases ignoring case and width', () => {
    expect(mentionedDeals('ｘｈ 的材料', deals).map(d => d.id)).toEqual(['d1']);
  });
  it('findDealByName refuses an ambiguous name', () => {
    expect(findDealByName('示例青禾', deals)?.id).toBe('d2');
    expect(findDealByName('星河', deals)).toBeNull(); // 既是 d1 的别名又是 d3 的正式名
    expect(findDealByName('未知公司', deals)).toBeNull();
  });
});

describe('manualSeed (离线按行整理)', () => {
  it('one line one row; prefixes pick the type; affairs never become events; unknown companies stay empty', () => {
    const s = manualSeed('- 周一和示例青禾创始人通话\n待办:周五前看示例青禾的模型\n公司事务:内部分享改到周五\n\n决策:未知公司暂不跟进', '2026-12-09', deals);
    expect(s.rows).toEqual([
      { dealId: 'd2', type: '进展', text: '周一和示例青禾创始人通话', day: '2026-12-07' },
      { dealId: 'd2', type: '待办', text: '周五前看示例青禾的模型', day: '2026-12-09', plannedDay: '2026-12-11' },
      { dealId: '', type: '决策', text: '未知公司暂不跟进', day: '2026-12-09' },
    ]);
    expect(s.affairs).toEqual(['内部分享改到周五']);
    expect(s.hints).toEqual(['', '', '没有认出公司,请选公司或用「新建项目」']);
    expect(s.rows.some(r => r.stage)).toBe(false);
  });
  it('a line naming two companies is left for the user to choose', () => {
    const s = manualSeed('示例青禾和示例星河科技一起开会', '2026-12-09', deals);
    expect(s.rows[0]!.dealId).toBe('');
    expect(s.hints[0]).toContain('提到多家');
  });
});

describe('mergeSeed (放入周报只追加,不改已有行)', () => {
  const existing: Row[] = [{ dealId: 'd1', type: '进展', text: '已存记录', day: '2026-12-07', eventId: 'e1' }];
  const seed: ReportSeed = { rows: [{ dealId: 'd1', type: '进展', text: '已存记录', day: '2026-12-07' }, { dealId: 'd2', type: '待办', text: '新待办', day: '2026-12-09', eventId: 'bogus' }], hints: ['', '没有认出公司'], affairs: ['事务甲', '事务甲'], source: '测试' };
  it('skips duplicates, strips ids and keeps existing rows untouched', () => {
    const r = mergeSeed(existing, '已有事务', seed, false);
    expect(r.rows[0]).toBe(existing[0]);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[1]!.eventId).toBeUndefined();
    expect(r.affairs).toBe('已有事务\n事务甲');
    expect(r.skipped).toBe(2);
    expect(r.addedHints).toEqual(['没有认出公司']);
  });
  it('replaces the single pristine blank row', () => {
    const r = mergeSeed([{ dealId: '', type: '进展', text: '', day: '2026-12-09' }], '', seed, true);
    expect(r.rows.map(x => x.text)).toEqual(['已存记录', '新待办']);
  });
});

describe('WorkbenchStore (本机原文按作者与周分格)', () => {
  const vault = '/虚构/库';
  it('keeps separate slots per author and week and restores them', () => {
    const st = memoryStorage(); const s = new WorkbenchStore(st, () => 1);
    s.write({ vault, author: '甲', week: '2026-12-07' }, { text: '甲的原文', refDay: '2026-12-09' });
    s.write({ vault, author: '乙', week: '2026-12-07' }, { text: '乙的原文', refDay: '2026-12-08' });
    s.write({ vault, author: '甲', week: '2026-11-30' }, { text: '上周', refDay: '2026-12-01' });
    expect(s.read({ vault, author: '甲', week: '2026-12-07' })!.text).toBe('甲的原文');
    expect(s.read({ vault, author: '乙', week: '2026-12-07' })!.text).toBe('乙的原文');
    expect(s.read({ vault: '/别的库', author: '甲', week: '2026-12-07' })).toBeNull();
    expect(s.list(vault)).toHaveLength(3);
  });
  it('removes empty slots, refuses a non-Monday week, and never overwrites a corrupt slot on read', () => {
    const st = memoryStorage(); const s = new WorkbenchStore(st);
    s.write({ vault, author: '甲', week: '2026-12-07' }, { text: 'x', refDay: '2026-12-07' });
    s.write({ vault, author: '甲', week: '2026-12-07' }, { text: '', refDay: '2026-12-07' });
    expect(st.map.size).toBe(0);
    expect(() => s.write({ vault, author: '甲', week: '2026-12-08' }, { text: 'x', refDay: '2026-12-08' })).toThrow('周一');
    s.write({ vault, author: '甲', week: '2026-12-07' }, { text: 'x', refDay: '2026-12-07' });
    const key = [...st.map.keys()][0]!; st.map.set(key, '{坏');
    expect(() => s.read({ vault, author: '甲', week: '2026-12-07' })).toThrow('损坏');
    expect(st.map.get(key)).toBe('{坏');
  });
});
