import { describe, it, expect } from 'vitest';
import { buildSave, parseReport, validateRows, ReportError, type Row } from '../../src/core/reports';
import { parseFrontmatter } from '../../src/core/frontmatter';

const deal = (id: string, name: string, path = `项目/${name}.md`) => [path, `---\ndeal_id: ${id}\nname: ${name}\naliases: []\ntags: [deal]\n---\n`] as const;
const vault = (extra: Record<string, string> = {}) => new Map<string, string>([deal('d-1', '示例项目甲'), deal('d-2', '示例项目乙'), ...Object.entries(extra)]);
const rng = (...v: string[]) => { let i = 0; return () => v[i++] ?? `${(0xf0000000 + i++).toString(16)}`; };
const row = (o: Partial<Row> = {}): Row => ({ dealId: 'd-1', type: '进展', text: '与管理层电话沟通', day: '2026-12-03', ...o });
const base = { author: '作者甲', week: '2026-11-30' };
const W = '2026-11-30';

describe('validateRows', () => {
  it('reports what is missing, per row', () => {
    const v = vault();
    expect(validateRows(v, [row()], W)).toEqual([[]]);
    expect(validateRows(v, [row({ dealId: '' })], W)[0]).toEqual(['请选公司']);
    expect(validateRows(v, [row({ text: '  ' })], W)[0]).toEqual(['请写内容']);
    expect(validateRows(v, [row({ dealId: 'd-nope' })], W)[0]).toEqual(['找不到这个项目']);
    expect(validateRows(v, [row({ day: '2026-12-20' })], W)[0]).toEqual(['日期不在这一周']);
    expect(validateRows(v, [row({ type: '乱写' as never })], W)[0]).toEqual(['类型无效']);
  });
});

describe('buildSave', () => {
  it('writes one report and one event note per row, with permanent ids', () => {
    const r = buildSave(vault(), { ...base, rows: [row(), row({ dealId: 'd-2', type: '待办', text: '约技术交流', day: '2026-12-04' })] }, rng('11111111', '22222222'));
    expect(r.plan.add).toHaveLength(2);
    const paths = r.writes.map(w => w.path).sort();
    expect(paths).toEqual(['事件/ev-11111111.md', '事件/ev-22222222.md', '周报/2026-W49-作者甲.md']);
    const ev = parseFrontmatter(r.writes.find(w => w.path === '事件/ev-11111111.md')!.content);
    expect(ev.data).toEqual({ event_id: 'ev-11111111', deal_id: 'd-1', engagement_id: null, type: '进展', week: '2026-11-30', day: '2026-12-03', author: '作者甲', source: '[[周报/2026-W49-作者甲]]' });
    expect(ev.body).toContain('与管理层电话沟通');
  });

  it('the report groups rows by project and keeps each event id in an inline comment', () => {
    const r = buildSave(vault(), { ...base, rows: [row(), row({ text: '补充一条' }), row({ dealId: 'd-2', text: '乙的进展' })] }, rng('11111111', '22222222', '33333333'));
    const report = r.writes.find(w => w.path.startsWith('周报/'))!.content;
    expect(parseFrontmatter(report).data).toMatchObject({ week: '2026-11-30', author: '作者甲', type: 'weekly' });
    expect(report).toContain('## [[项目/示例项目甲|示例项目甲]]');
    expect(report).toContain('- 进展:与管理层电话沟通 <!-- ev:ev-11111111 -->');
    expect(report).toContain('## [[项目/示例项目乙|示例项目乙]]');
    expect(parseReport(report).map(x => x.id)).toEqual(['ev-11111111', 'ev-22222222', 'ev-33333333']);
  });

  it('refuses to save when any row is incomplete, writing nothing', () => {
    try { buildSave(vault(), { ...base, rows: [row(), row({ dealId: '' })] }, rng('11111111')); expect.unreachable(); }
    catch (e) { expect(e).toBeInstanceOf(ReportError); expect((e as ReportError).code).toBe('rows-invalid'); }
  });

  it('refuses an empty report', () => {
    expect(() => buildSave(vault(), { ...base, rows: [] }, rng('11111111'))).toThrowError(ReportError);
  });

  it('keeps two authors in separate files in the same week', () => {
    const a = buildSave(vault(), { author: '作者甲', week: '2026-11-30', rows: [row()] }, rng('11111111'));
    const b = buildSave(vault(), { author: '作者乙', week: '2026-11-30', rows: [row()] }, rng('22222222'));
    expect(a.writes.find(w => w.path.startsWith('周报/'))!.path).not.toBe(b.writes.find(w => w.path.startsWith('周报/'))!.path);
  });

  it('refuses to overwrite an existing report for that author and week', () => {
    const v = vault({ '周报/2026-W49-作者甲.md': '---\nweek: 2026-11-30\n---\n' });
    try { buildSave(v, { ...base, rows: [row()] }, rng('11111111')); expect.unreachable(); }
    catch (e) { expect((e as ReportError).code).toBe('report-exists'); }
  });

  it('re-rolls an event id that collides with an existing one', () => {
    const v = vault({ '事件/ev-11111111.md': '---\nevent_id: ev-11111111\n---\n' });
    const r = buildSave(v, { ...base, rows: [row()] }, rng('11111111', '22222222'));
    expect(r.plan.add[0]!.id).toBe('ev-22222222');
  });

  it('the preview only names files that a later save will really write (Codex W5)', () => {
    // 预览和保存各自调用一次 buildSave,事件 ID 是随机生成的:预览绝不能把会变的事件文件名当成"将写入的文件"。
    const preview = buildSave(vault(), { ...base, rows: [row(), row({ text: '第二条' })] }, rng('11111111', '22222222'));
    const save = buildSave(vault(), { ...base, rows: [row(), row({ text: '第二条' })] }, rng('aaaaaaaa', 'bbbbbbbb'));
    expect(preview.writes.map(w => w.path)).not.toEqual(save.writes.map(w => w.path)); // 事实:两次的事件文件名确实不同
    for (const f of preview.plan.files) expect(save.writes.map(w => w.path)).toContain(f); // 预览列出的每个文件,保存都会写
    expect(preview.plan.files.some(f => f.startsWith('事件/'))).toBe(false);
    expect(preview.plan.files).toEqual(['周报/2026-W49-作者甲.md']);
    expect(preview.plan.add).toHaveLength(2);
  });
});

describe('strict dates and collisions (audit fixes)', () => {
  it('rejects calendar-impossible and malformed dates', () => {
    for (const day of ['2026-11-31', '2026-12-00', '2026-12-03abc', '12/03/2026', '']) {
      expect(validateRows(vault(), [row({ day })], '2026-11-30')[0]![0]).toBe('日期无效');
    }
  });
  it('accepts exactly the seven days of the week', () => {
    for (const day of ['2026-11-30', '2026-12-06']) expect(validateRows(vault(), [row({ day })], '2026-11-30')).toEqual([[]]);
    expect(validateRows(vault(), [row({ day: '2026-12-07' })], '2026-11-30')[0]).toEqual(['日期不在这一周']);
  });
  it('turns a malformed week into a ReportError, not an uncaught RangeError', () => {
    expect(() => buildSave(vault(), { author: '作者甲', week: '不是日期', rows: [row()] }, rng('11111111'))).toThrowError(ReportError);
  });
  it('avoids an event id whose file already exists even if its frontmatter has no event_id', () => {
    const v = vault({ '事件/ev-11111111.md': '用户随手建的文件' });
    expect(buildSave(v, { ...base, rows: [row()] }, rng('11111111', '22222222')).plan.add[0]!.id).toBe('ev-22222222');
  });
  it('detects an existing report whose name differs only by letter case', () => {
    const v = vault({ '周报/2026-w49-作者甲.md': '---\n---\n' });
    expect(() => buildSave(v, { ...base, rows: [row()] }, rng('11111111'))).toThrowError(ReportError);
  });
  it('trims and sanitizes the author before writing report and event frontmatter', () => {
    const r = buildSave(vault(), { author: '  作者/甲:  ', week: '2026-11-30', rows: [row()] }, rng('11111111'));
    const ev = parseFrontmatter(r.writes.find(w => w.path.startsWith('事件/'))!.content);
    const rep = parseFrontmatter(r.writes.find(w => w.path.startsWith('周报/'))!.content);
    expect(ev.data.author).toBe('作者甲');
    expect(rep.data.author).toBe('作者甲');
    expect(r.plan.files).toEqual(['周报/2026-W49-作者甲.md']);
  });
  it('newEventId records lowercase paths so case-only collisions within one save are avoided', () => {
    const r = buildSave(vault(), { ...base, rows: [row(), row({ text: '第二条' })] }, rng('ABCDEF01', 'abcdef01', '12345678'));
    expect(r.plan.add.map(a => a.id)).toEqual(['ev-ABCDEF01', 'ev-12345678']);
  });
});
