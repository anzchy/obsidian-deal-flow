import { describe, it, expect } from 'vitest';
import { buildSave, validateRows, PROJECT_ONLY, type Row } from '../../src/core/reports';
import { parseFrontmatter } from '../../src/core/frontmatter';

const deal = (id: string, name: string) => [`项目/${name}.md`, `---\ndeal_id: ${id}\nname: ${name}\naliases: []\ntags: [deal]\n---\n`] as const;
const eng = (id: string, dealId: string, o: { fund?: string; stage?: string; outcome?: string } = {}) =>
  [`跟进/${id}.md`, `---\nengagement_id: ${id}\ndeal_id: ${dealId}\nfund_id: ${o.fund ?? '主基金'}\nstage: ${o.outcome ? '' : (o.stage ?? '线索')}\noutcome: ${o.outcome ?? ''}\nstarted: 2026-11-01\n---\n`] as const;
const vault = (...es: Array<readonly [string, string]>) => new Map<string, string>([deal('d-1', '示例项目甲'), deal('d-2', '示例项目乙'), ...es]);
const rng = (...v: string[]) => { let i = 0; return () => v[i++] ?? `${(0xf0000000 + i++).toString(16)}`; };
const row = (o: Partial<Row> = {}): Row => ({ dealId: 'd-1', type: '进展', text: '与管理层电话沟通', day: '2026-12-03', ...o });
const base = { author: '作者甲', week: '2026-11-30' };
const W = '2026-11-30';
const evOf = (r: { writes: Array<{ path: string; content: string }> }) => parseFrontmatter(r.writes.find(w => w.path.startsWith('事件/'))!.content).data;

describe('event attribution to an engagement (WEEK-04)', () => {
  it('attributes to the only attributable engagement automatically', () => {
    const v = vault(eng('eng-a', 'd-1'));
    expect(evOf(buildSave(v, { ...base, rows: [row()] }, rng('11111111')))).toMatchObject({ deal_id: 'd-1', engagement_id: 'eng-a' });
  });
  it('a project with no engagement keeps the event on the project only', () => {
    expect(evOf(buildSave(vault(), { ...base, rows: [row()] }, rng('11111111'))).engagement_id).toBeNull();
  });
  it('ignores engagements that ended in 放弃 or 观察池, but keeps 已投 (post-investment)', () => {
    const mixed = vault(eng('eng-a', 'd-1', { outcome: '放弃' }), eng('eng-b', 'd-1', { outcome: '已投' }));
    expect(evOf(buildSave(mixed, { ...base, rows: [row()] }, rng('11111111'))).engagement_id).toBe('eng-b');
    const none = vault(eng('eng-a', 'd-1', { outcome: '观察池' }));
    expect(evOf(buildSave(none, { ...base, rows: [row()] }, rng('11111111'))).engagement_id).toBeNull();
  });
  it("never attributes to another project's engagement", () => {
    expect(evOf(buildSave(vault(eng('eng-x', 'd-2')), { ...base, rows: [row()] }, rng('11111111'))).engagement_id).toBeNull();
  });
  it('with several attributable engagements the row must choose one or 仅项目', () => {
    const v = vault(eng('eng-a', 'd-1'), eng('eng-b', 'd-1', { fund: '专项基金A' }));
    expect(validateRows(v, [row()], W)[0]).toEqual(['请选跟进或「仅项目」']);
    expect(() => buildSave(v, { ...base, rows: [row()] }, rng('11111111'))).toThrow(/第 1 行请选跟进或「仅项目」/);
    expect(evOf(buildSave(v, { ...base, rows: [row({ engagementId: 'eng-b' })] }, rng('11111111'))).engagement_id).toBe('eng-b');
    expect(evOf(buildSave(v, { ...base, rows: [row({ engagementId: PROJECT_ONLY })] }, rng('11111111'))).engagement_id).toBeNull();
  });
  it('rejects a chosen engagement that is not an attributable engagement of that project', () => {
    const v = vault(eng('eng-a', 'd-1'), eng('eng-x', 'd-2'), eng('eng-z', 'd-1', { outcome: '放弃' }));
    for (const bad of ['eng-x', 'eng-z', 'eng-nope']) expect(validateRows(v, [row({ engagementId: bad })], W)[0]).toEqual(['这条跟进不属于这个项目或已结束']);
  });
  it('an explicit 仅项目 is allowed even when exactly one engagement exists', () => {
    const v = vault(eng('eng-a', 'd-1'));
    expect(evOf(buildSave(v, { ...base, rows: [row({ engagementId: PROJECT_ONLY })] }, rng('11111111'))).engagement_id).toBeNull();
  });
});

describe('event source is a link back to the report (#37)', () => {
  it('writes source as a quoted wikilink to the weekly report note', () => {
    const r = buildSave(vault(), { ...base, rows: [row()] }, rng('11111111'));
    expect(r.writes.find(w => w.path.startsWith('事件/'))!.content).toContain('source: "[[周报/2026-W49-作者甲]]"');
    expect(evOf(r).source).toBe('[[周报/2026-W49-作者甲]]');
  });
});
