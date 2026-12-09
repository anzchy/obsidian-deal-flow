import { describe, it, expect } from 'vitest';
import { createEngagement, listEngagements, summarize, EngagementError } from '../../src/core/engagements';
import { FUNDS_PATH } from '../../src/core/funds';
import { parseFrontmatter, setFrontmatterKey } from '../../src/core/frontmatter';

const rng = (...v: string[]) => { let i = 0; return () => v[i++] ?? 'ffffffff'; };
const deal = (id: string, name: string, extra = '') => `---\ndeal_id: ${id}\nname: ${name}\naliases: []\ntags: [deal]\nengagement_summary: []\n${extra}---\n# ${name}\n`;
const funds = `---\nfunds: [主基金, 专项基金A]\n---\n`;
const vault = (o: Record<string, string> = {}) => new Map(Object.entries({ '项目/甲.md': deal('d-1', '示例项目甲'), [FUNDS_PATH]: funds, ...o }));
const TODAY = '2026-12-03';

describe('createEngagement', () => {
  it('writes one flat note at the 线索 stage and patches the project summary', () => {
    const r = createEngagement(vault(), { dealId: 'd-1', fund: '主基金' }, rng('a1b2c3d4'), TODAY);
    expect(r.writes).toHaveLength(1);
    const w = r.writes[0]!;
    expect(w.path).toBe('跟进/eng-a1b2c3d4.md');
    expect(parseFrontmatter(w.content).data).toEqual({
      engagement_id: 'eng-a1b2c3d4', deal_id: 'd-1', fund_id: '主基金', stage: '线索', outcome: null, drop_reason: null, started: TODAY,
    });
    expect(r.patches).toEqual([{ path: '项目/甲.md', key: 'engagement_summary', value: ['主基金 · 线索'] }]);
  });

  it('allows several engagements on one deal and lists them all in the summary', () => {
    const first = createEngagement(vault(), { dealId: 'd-1', fund: '主基金' }, rng('11111111'), TODAY);
    const v = vault({ [first.writes[0]!.path]: first.writes[0]!.content });
    const second = createEngagement(v, { dealId: 'd-1', fund: '专项基金A' }, rng('22222222'), TODAY);
    expect(second.patches[0]!.value).toEqual(['主基金 · 线索', '专项基金A · 线索']);
    expect(listEngagements(new Map([...v, ...second.writes.map(w => [w.path, w.content] as const)])).filter(e => e.dealId === 'd-1')).toHaveLength(2);
  });

  it('only accepts a fund from the list, and stores its canonical spelling', () => {
    const ok = createEngagement(vault(), { dealId: 'd-1', fund: '专项基金a' }, rng('a1b2c3d4'), TODAY);
    expect(parseFrontmatter(ok.writes[0]!.content).data.fund_id).toBe('专项基金A');
    expect(() => createEngagement(vault(), { dealId: 'd-1', fund: '随便写的基金' }, rng('a1b2c3d4'), TODAY)).toThrowError(EngagementError);
  });

  it('refuses an unknown deal', () => {
    try { createEngagement(vault(), { dealId: 'd-nope', fund: '主基金' }, rng('a1b2c3d4'), TODAY); expect.unreachable(); }
    catch (e) { expect((e as EngagementError).code).toBe('deal-not-found'); }
  });

  it('re-rolls the id on collision', () => {
    const existing = '---\nengagement_id: eng-aaaaaaaa\ndeal_id: d-1\nfund_id: 主基金\nstage: 线索\noutcome:\n---\n';
    const r = createEngagement(vault({ '跟进/eng-aaaaaaaa.md': existing }), { dealId: 'd-1', fund: '专项基金A' }, rng('aaaaaaaa', 'bbbbbbbb'), TODAY);
    expect(r.engagement.id).toBe('eng-bbbbbbbb');
  });

  it('patches only the summary line and leaves hand-edited properties alone', () => {
    const v = vault({ '项目/甲.md': deal('d-1', '示例项目甲', 'owner: 作者甲\n# 手写\n') });
    const r = createEngagement(v, { dealId: 'd-1', fund: '主基金' }, rng('a1b2c3d4'), TODAY);
    const p = r.patches[0]!;
    expect(setFrontmatterKey(v.get(p.path)!, p.key, p.value)).toContain('owner: 作者甲\n# 手写\n');
    // 审计 r3:有嵌套属性的项目笔记不是简单属性区,写入拒绝
    expect(() => setFrontmatterKey(deal('d-1', '示例项目甲', 'nested:\n  a: 1\n'), p.key, p.value)).toThrowError(/不能安全修改/);
  });
});

describe('summarize', () => {
  it('shows outcome instead of stage for finished engagements, in start order', () => {
    expect(summarize([
      { id: 'e2', dealId: 'd-1', fund: '专项基金A', stage: '尽调', outcome: null, started: '2026-10-01', path: 'p2' },
      { id: 'e1', dealId: 'd-1', fund: '主基金', stage: null, outcome: '已投', started: '2026-01-01', path: 'p1' },
    ])).toEqual(['主基金 · 已投', '专项基金A · 尽调']);
  });
  it('is empty for a deal without engagements', () => { expect(summarize([])).toEqual([]); });
});

describe('engagement id vs existing files (audit #7)', () => {
  it('skips an id whose file already exists even without frontmatter, case-insensitively', () => {
    const v = vault({ '跟进/ENG-aaaaaaaa.md': '用户随手建的文件' });
    expect(createEngagement(v, { dealId: 'd-1', fund: '主基金' }, rng('aaaaaaaa', 'bbbbbbbb'), TODAY).engagement.id).toBe('eng-bbbbbbbb');
  });
});
