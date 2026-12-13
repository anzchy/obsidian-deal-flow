import { describe, it, expect } from 'vitest';
import { buildSave, loadReport, ReportError, PROJECT_ONLY, type BuiltSave, type Row, type ReportInput } from '../../src/core/reports';
import { parseFrontmatter, setFrontmatterKey, setNoteBody } from '../../src/core/frontmatter';
import { parseReport } from '../../src/core/reports';
import { stageEventFields } from '../../src/core/stages';

// 全部为虚构数据。
const deal = (id: string, name: string) => [`项目/${name}.md`, `---\ndeal_id: ${id}\nname: ${name}\naliases: []\ntags: [deal]\n---\n`] as const;
const eng = (id: string, dealId: string, stage: string | null, outcome: string | null = null) =>
  [`跟进/${id}.md`, `---\nengagement_id: ${id}\ndeal_id: ${dealId}\nfund_id: 主基金\nstage: ${stage ?? ''}\noutcome: ${outcome ?? ''}\nstarted: 2026-01-01\n---\n`] as const;
const W = '2026-11-30';
const RP = '周报/2026-W49-作者甲.md';
const rng = (...v: string[]) => { let i = 0; return () => v[i++] ?? `f${String(i++).padStart(7, '0')}`; };
const row = (o: Partial<Row> = {}): Row => ({ dealId: 'd-1', type: '进展', text: '与管理层电话沟通', day: '2026-12-03', ...o });
const base = (extra: Record<string, string> = {}) => new Map<string, string>([deal('d-1', '示例项目甲'), deal('d-2', '示例项目乙'), ...Object.entries(extra)]);

/** 把一次构建的结果落到内存 vault 上(与原子写入的效果相同)。 */
function apply(v: Map<string, string>, r: BuiltSave): void {
  for (const w of r.writes) { if (v.has(w.path)) throw new Error(`exists ${w.path}`); v.set(w.path, w.content); }
  for (const x of r.replaces) { expect(v.get(x.path)).toBe(x.before); v.set(x.path, x.after); }
  for (const x of r.removes) { expect(v.get(x.path)).toBe(x.before); v.delete(x.path); }
}
/** 首次保存 3 条:甲·进展、乙·待办、甲·决策 */
function saved(extra: Record<string, string> = {}, rows: Row[] = [row({ text: '第一条' }), row({ dealId: 'd-2', type: '待办', text: '第二条', day: '2026-12-04' }), row({ type: '决策', text: '第三条' })], affairs?: string[]) {
  const v = base(extra);
  apply(v, buildSave(v, { author: '作者甲', week: W, rows, ...(affairs ? { affairs } : {}) }, rng('00000001', '00000002', '00000003')));
  return v;
}
const load = (v: Map<string, string>) => loadReport(v, '作者甲', W)!;
const edit = (v: Map<string, string>, rows: Row[], o: Partial<ReportInput> = {}, random = rng('0000000a', '0000000b')) =>
  buildSave(v, { author: '作者甲', week: W, rows, base: load(v).snapshot, ...o }, random);
const events = (v: Map<string, string>) => [...v.keys()].filter(k => k.startsWith('事件/')).sort();
const fm = (v: Map<string, string>, id: string) => parseFrontmatter(v.get(`事件/${id}.md`)!);

describe('loadReport (WEEK-09)', () => {
  it('returns null when this author has no report this week', () => {
    expect(loadReport(base(), '作者甲', W)).toBeNull();
  });
  it('loads rows in report order with their permanent ids, project-only made explicit', () => {
    const l = load(saved());
    expect(l.rows.map(r => [r.eventId, r.dealId, r.type, r.text, r.engagementId])).toEqual([
      ['ev-00000001', 'd-1', '进展', '第一条', PROJECT_ONLY],
      ['ev-00000003', 'd-1', '决策', '第三条', PROJECT_ONLY], // 周报按项目分小节:甲的两条在一起
      ['ev-00000002', 'd-2', '待办', '第二条', PROJECT_ONLY],
    ]);
    expect(l.snapshot.path).toBe(RP);
    expect(l.snapshot.events.map(e => e.id)).toEqual(['ev-00000001', 'ev-00000003', 'ev-00000002']);
  });
  it('finds the report whatever the letter case of its file name', () => {
    const v = saved();
    const text = v.get(RP)!; v.delete(RP); v.set('周报/2026-w49-作者甲.md', text);
    expect(load(v).snapshot.path).toBe('周报/2026-w49-作者甲.md');
  });
  it('accepts CRLF line endings and a heading whose link was rewritten after a project rename', () => {
    const v = saved();
    v.set(RP, v.get(RP)!.replace('## [[项目/示例项目甲|示例项目甲]]', '## [[示例项目甲]]').replace(/\n/g, '\r\n'));
    expect(load(v).rows).toHaveLength(3);
  });
  it('refuses (option A) when the report has text outside the records, naming the line', () => {
    const v = saved();
    v.set(RP, v.get(RP)! + '\n手写的一段补充\n');
    expect(() => load(v)).toThrowError(/第 \d+ 行有表格之外的内容.*手写的一段补充/);
  });
  it('refuses (option A) when a record line no longer matches its event note, naming both', () => {
    const v = saved();
    v.set('事件/ev-00000001.md', setNoteBody(v.get('事件/ev-00000001.md')!, '在 Obsidian 里改过的正文\n'));
    expect(() => load(v)).toThrowError(/与事件笔记「事件\/ev-00000001.md」的内容不一致/);
  });
  it('refuses when a listed event note is missing', () => {
    const v = saved(); v.delete('事件/ev-00000002.md');
    expect(() => load(v)).toThrowError(/ev-00000002 找不到事件笔记/);
  });
  it('refuses when two notes carry the same event id (sync conflict copy)', () => {
    const v = saved(); v.set('事件/ev-00000002 (1).md', v.get('事件/ev-00000002.md')!);
    expect(() => load(v)).toThrowError(/有 2 篇事件笔记/);
  });
  it('refuses a marker that points at an event belonging to another report', () => {
    const v = saved();
    v.set('事件/ev-00000002.md', setFrontmatterKey(v.get('事件/ev-00000002.md')!, 'source', '[[周报/2026-W49-作者乙]]'));
    expect(() => load(v)).toThrowError(/不属于这份周报/);
  });
  it('refuses when an event says it comes from this report but is not listed', () => {
    const v = saved();
    v.set('事件/ev-0000000f.md', v.get('事件/ev-00000001.md')!.replace('ev-00000001', 'ev-0000000f'));
    expect(() => load(v)).toThrowError(/没有列出事件 ev-0000000f/);
  });
  it('marks events carrying a stage change or outcome as locked, with a readable label', () => {
    const v = saved();
    let c = v.get('事件/ev-00000003.md')!;
    for (const [k, val] of Object.entries(stageEventFields({ kind: 'advance', from: '线索', toStage: '初聊', outcome: null, reason: '' }))) c = setFrontmatterKey(c, k, val);
    v.set('事件/ev-00000003.md', c);
    const l = load(v);
    expect(l.rows.find(r => r.eventId === 'ev-00000003')!.locked).toBe('阶段:线索 → 初聊');
    expect(l.rows.find(r => r.eventId === 'ev-00000001')!.locked).toBeUndefined();
  });
  it('reads back company affairs, and a marker inside that section is not taken as a record', () => {
    const v = saved({}, [row({ text: '第一条' })], ['行政:续签办公室租约']);
    v.set(RP, v.get(RP)!.replace('- 行政:续签办公室租约', '- 行政:续签办公室租约 <!-- ev:ev-00000009 -->'));
    const l = load(v);
    expect(l.rows.map(r => r.eventId)).toEqual(['ev-00000001']);
    expect(l.affairs).toEqual(['行政:续签办公室租约 <!-- ev:ev-00000009 -->']);
  });
});

describe('buildSave on a loaded report (WEEK-09 idempotent, ids stay with records)', () => {
  it('saving the loaded report unchanged writes nothing at all', () => {
    const v = saved();
    const r = edit(v, load(v).rows);
    expect(r.writes).toEqual([]); expect(r.replaces).toEqual([]); expect(r.removes).toEqual([]); expect(r.edits).toEqual([]);
    expect(r.plan.noop).toBe(true);
    expect(r.plan.keep).toHaveLength(3);
    expect(r.plan.add).toHaveLength(0);
  });
  it('saving twice in a row never duplicates events', () => {
    const v = saved();
    apply(v, edit(v, load(v).rows));
    apply(v, edit(v, load(v).rows));
    expect(events(v)).toEqual(['事件/ev-00000001.md', '事件/ev-00000002.md', '事件/ev-00000003.md']);
  });
  it('inserting a row in the middle and reordering keeps every id on its own record', () => {
    const v = saved();
    const [a, c, b] = load(v).rows;
    const fresh = row({ text: '插在中间的新记录', day: '2026-12-02' });
    const res = edit(v, [c!, fresh, a!, b!]);
    apply(v, res);
    expect(res.plan.add.map(x => x.text)).toEqual(['插在中间的新记录']);
    expect(res.removes).toEqual([]);
    expect(fm(v, 'ev-00000001').body).toBe('第一条\n');
    expect(fm(v, 'ev-00000003').body).toBe('第三条\n');
    expect(fm(v, 'ev-0000000a').body).toBe('插在中间的新记录\n');
    const again = load(v);
    expect(again.rows.map(r => [r.eventId, r.text])).toEqual([
      ['ev-00000003', '第三条'], ['ev-0000000a', '插在中间的新记录'], ['ev-00000001', '第一条'], ['ev-00000002', '第二条'],
    ]);
  });
  it('editing one record changes only that event note and only the changed parts, keeping user-added properties', () => {
    const v = saved();
    v.set('事件/ev-00000002.md', setFrontmatterKey(v.get('事件/ev-00000002.md')!, 'my_tag', '自己加的'));
    const rows = load(v).rows;
    rows[2] = { ...rows[2]!, text: '第二条(改过)', plannedDay: '2026-12-05' };
    const res = edit(v, rows);
    expect(res.replaces.map(x => x.path).sort()).toEqual([RP, '事件/ev-00000002.md'].sort());
    apply(v, res);
    expect(fm(v, 'ev-00000002').data).toMatchObject({ event_id: 'ev-00000002', day: '2026-12-04', planned_day: '2026-12-05', my_tag: '自己加的', type: '待办' });
    expect(fm(v, 'ev-00000002').body).toBe('第二条(改过)\n');
    expect(res.plan.update!.map(x => x.text)).toEqual(['第二条(改过)']);
    expect(v.get(RP)).toContain('- 待办:第二条(改过) <!-- ev:ev-00000002 -->');
  });
  it('ordinary progress record dates remain editable while todo record dates are fixed', () => {
    const v = saved();
    const rows = load(v).rows;
    rows[0] = { ...rows[0]!, day: '2026-12-05' };
    apply(v, edit(v, rows));
    expect(fm(v, 'ev-00000001').data.day).toBe('2026-12-05');
  });
  it('keeps the report frontmatter bytes (including properties the user added) when rewriting its body', () => {
    const v = saved();
    v.set(RP, setFrontmatterKey(v.get(RP)!, 'reviewed', true));
    const rows = load(v).rows;
    rows[0] = { ...rows[0]!, text: '第一条(改过)' };
    apply(v, edit(v, rows));
    expect(parseFrontmatter(v.get(RP)!).data).toMatchObject({ reviewed: true, week: W, author: '作者甲' });
  });
  it('keeps an unchanged attribution to an engagement that has since ended', () => {
    const v = saved({ [eng('eng-1', 'd-1', '初聊')[0]]: eng('eng-1', 'd-1', '初聊')[1] }, [row({ text: '第一条' })]);
    expect(fm(v, 'ev-00000001').data.engagement_id).toBe('eng-1');
    v.set('跟进/eng-1.md', eng('eng-1', 'd-1', null, '放弃')[1]);
    const rows = load(v).rows;
    rows.push(row({ dealId: 'd-2', text: '新的一条' }));
    const res = edit(v, rows);
    apply(v, res);
    expect(fm(v, 'ev-00000001').data.engagement_id).toBe('eng-1');
  });
  it('refuses when the files changed after loading (no stale overwrite)', () => {
    const v = saved();
    const l = load(v);
    v.set('事件/ev-00000001.md', v.get('事件/ev-00000001.md')! + '\n');
    expect(() => buildSave(v, { author: '作者甲', week: W, rows: l.rows, base: l.snapshot }, rng())).toThrowError(/载入之后被改动过/);
  });
  it('refuses a draft loaded from another author', () => {
    const v = saved();
    const l = load(v);
    expect(() => buildSave(v, { author: '作者乙', week: W, rows: l.rows, base: l.snapshot }, rng())).toThrowError(/另一位作者/);
  });
  it('refuses rows whose id is not in this report, or appears twice', () => {
    const v = saved();
    const rows = load(v).rows;
    expect(() => edit(v, [...rows, { ...rows[0]! }])).toThrowError(/同一条记录/);
    expect(() => edit(v, [{ ...rows[0]!, eventId: 'ev-ffffffff' }, rows[1]!, rows[2]!])).toThrowError(/不属于这份周报/);
  });
  it('still refuses to save over an existing report that was not loaded', () => {
    try { buildSave(saved(), { author: '作者甲', week: W, rows: [row()] }, rng()); expect.unreachable(); }
    catch (e) { expect((e as ReportError).code).toBe('report-exists'); expect((e as Error).message).toContain('先载入'); }
  });
  it('refuses to attach a stage change to a record that was already saved', () => {
    const v = saved({ [eng('eng-1', 'd-1', '初聊')[0]]: eng('eng-1', 'd-1', '初聊')[1] }, [row({ type: '决策', text: '已存的决策' })]);
    const rows = load(v).rows;
    rows[0] = { ...rows[0]!, stage: { toStage: '深入' } };
    expect(() => edit(v, rows)).toThrowError(/已保存的记录不能再附阶段变化/);
  });
});

describe('removing records (WEEK-10)', () => {
  it('the preview lists what will be removed; saving removes exactly those event notes', () => {
    const v = saved();
    const [a, c] = load(v).rows;
    const preview = buildSave(v, { author: '作者甲', week: W, rows: [a!, c!], base: load(v).snapshot }, rng(), { preview: true });
    expect(preview.plan.remove.map(x => [x.id, x.dealName, x.type, x.text])).toEqual([['ev-00000002', '示例项目乙', '待办', '第二条']]);
    const res = edit(v, [a!, c!], { confirmedRemovals: preview.plan.remove.map(x => x.id) });
    apply(v, res);
    expect(events(v)).toEqual(['事件/ev-00000001.md', '事件/ev-00000003.md']);
    expect(v.get(RP)).not.toContain('ev-00000002');
    expect(v.get(RP)).not.toContain('示例项目乙');
  });
  it('refuses to remove anything that was not confirmed in a preview', () => {
    const v = saved();
    const [a, c] = load(v).rows;
    try { edit(v, [a!, c!]); expect.unreachable(); } catch (e) { expect((e as ReportError).code).toBe('confirm-removal'); }
    expect(() => edit(v, [a!], { confirmedRemovals: ['ev-00000002'] })).toThrowError(/请先点「预览」/); // 确认的少于实际要移除的
  });
  it('a record with a stage change or outcome cannot be removed, and says why', () => {
    const v = saved();
    let c = v.get('事件/ev-00000003.md')!;
    for (const [k, val] of Object.entries(stageEventFields({ kind: 'outcome', from: '初聊', toStage: null, outcome: '放弃', reason: '估值过高' }))) c = setFrontmatterKey(c, k, val);
    v.set('事件/ev-00000003.md', c);
    const [a, , b] = load(v).rows;
    try { edit(v, [a!, b!], { confirmedRemovals: ['ev-00000003'] }); expect.unreachable(); }
    catch (e) { expect((e as ReportError).code).toBe('locked'); expect((e as Error).message).toMatch(/已记录结局:放弃,不可删除,只能用新事件更正/); }
  });
  it('a locked record cannot be modified either, but can be moved', () => {
    const v = saved();
    let c = v.get('事件/ev-00000003.md')!;
    for (const [k, val] of Object.entries(stageEventFields({ kind: 'advance', from: '线索', toStage: '初聊', outcome: null, reason: '' }))) c = setFrontmatterKey(c, k, val);
    v.set('事件/ev-00000003.md', c);
    const [a, locked, b] = load(v).rows;
    expect(() => edit(v, [a!, { ...locked!, text: '改掉' }, b!])).toThrowError(/不可修改/);
    expect(() => edit(v, [a!, { ...locked!, day: '2026-12-01' }, b!])).toThrowError(/不可修改/);
    const moved = edit(v, [locked!, a!, b!]);
    expect(moved.replaces.map(x => x.path)).not.toContain('事件/ev-00000003.md');
  });
  it('a locked record in this report counts as this engagement\'s one stage change', () => {
    const v = saved({ [eng('eng-1', 'd-1', '初聊')[0]]: eng('eng-1', 'd-1', '初聊')[1] }, [row({ type: '决策', text: '推进' })]);
    let c = v.get('事件/ev-00000001.md')!;
    for (const [k, val] of Object.entries(stageEventFields({ kind: 'advance', from: '线索', toStage: '初聊', outcome: null, reason: '' }))) c = setFrontmatterKey(c, k, val);
    v.set('事件/ev-00000001.md', c);
    const rows = [...load(v).rows, row({ type: '决策', text: '再推进', stage: { toStage: '深入' } })];
    expect(() => edit(v, rows)).toThrowError(/同一条跟进在一份周报里只能有一次阶段变化/);
  });
});

describe('company affairs (WEEK-06)', () => {
  it('are saved in their own section and create no events', () => {
    const v = base();
    const r = buildSave(v, { author: '作者甲', week: W, rows: [], affairs: ['行政:续签办公室租约', '', '  内控:季度审计  '] }, rng());
    expect(r.writes.map(w => w.path)).toEqual([RP]);
    expect(r.plan.affairs).toBe(2);
    apply(v, r);
    expect(v.get(RP)).toContain('## 公司事务\n- 行政:续签办公室租约\n- 内控:季度审计\n');
    expect(events(v)).toEqual([]);
    expect(load(v).affairs).toEqual(['行政:续签办公室租约', '内控:季度审计']);
  });
  it('sit after the project sections and are edited like the rest', () => {
    const v = saved({}, [row()], ['行政:续签办公室租约']);
    const l = load(v);
    apply(v, buildSave(v, { author: '作者甲', week: W, rows: l.rows, affairs: ['行政:续签办公室租约', '人事:新同事入职'], base: l.snapshot }, rng()));
    expect(load(v).affairs).toEqual(['行政:续签办公室租约', '人事:新同事入职']);
    expect(events(v)).toHaveLength(1);
  });
  it('refuse a line containing an HTML comment opener', () => {
    expect(() => buildSave(base(), { author: '作者甲', week: W, rows: [], affairs: ['看起来像标记 <!-- ev:ev-00000001 -->'] }, rng())).toThrowError(/<!--/);
  });
  it('an empty report (no records, no affairs) is still refused', () => {
    expect(() => buildSave(base(), { author: '作者甲', week: W, rows: [], affairs: ['  '] }, rng())).toThrowError(ReportError);
  });
});

describe('round 1 audit fixes (core)', () => {
  it('a record whose text contains an HTML comment opener is refused, so no report that cannot be loaded back is ever written', () => {
    expect(() => buildSave(base(), { author: '作者甲', week: W, rows: [row({ text: '见 <!-- ev:ev-00000002 --> 这条' })] }, rng())).toThrowError(/内容里不能有「<!--」/);
    const v = saved();
    const rows = load(v).rows;
    rows[0] = { ...rows[0]!, text: '改成 <!-- ev:ev-00000002 -->' };
    expect(() => edit(v, rows)).toThrowError(/内容里不能有「<!--」/);
  });
  it('only the marker at the end of a line counts: a legacy note whose text contains a marker-like string loads and re-saves unchanged', () => {
    const v = saved();
    const p = '事件/ev-00000001.md';
    v.set(p, setNoteBody(v.get(p)!, '粘贴来的 <!-- ev:ev-00000002 --> 文字\n'));
    v.set(RP, v.get(RP)!.replace('- 进展:第一条 <!-- ev:ev-00000001 -->', '- 进展:粘贴来的 <!-- ev:ev-00000002 --> 文字 <!-- ev:ev-00000001 -->'));
    expect(parseReport(v.get(RP)!).map(x => x.id)).toEqual(['ev-00000001', 'ev-00000003', 'ev-00000002']);
    const l = load(v);
    expect(l.rows[0]).toMatchObject({ eventId: 'ev-00000001', text: '粘贴来的 <!-- ev:ev-00000002 --> 文字' });
    expect(edit(v, l.rows).plan.noop).toBe(true);
  });
  it('company affairs starting with "- " survive save → load → save unchanged', () => {
    const v = saved({}, [row()], ['- 行政:续签办公室租约', '- - 两层']);
    const l = load(v);
    expect(l.affairs).toEqual(['- 行政:续签办公室租约', '- - 两层']);
    const r = buildSave(v, { author: '作者甲', week: W, rows: l.rows, affairs: l.affairs, base: l.snapshot }, rng());
    expect(r.plan.noop).toBe(true);
  });
  it('extra blank lines or a renamed heading link alone do not make an unchanged save rewrite the report', () => {
    const v = saved();
    v.set(RP, v.get(RP)!.replace('## [[项目/示例项目甲|示例项目甲]]', '## [[示例项目甲]]') + '\n\n\n');
    const r = edit(v, load(v).rows);
    expect(r.replaces).toEqual([]);
    expect(r.plan.noop).toBe(true);
  });
  it('an event dated outside this week is refused on load', () => {
    const v = saved();
    v.set('事件/ev-00000002.md', setFrontmatterKey(v.get('事件/ev-00000002.md')!, 'day', '2026-12-20'));
    expect(() => load(v)).toThrowError(/2026-12-20 不在这一周/);
  });
  it('a decision event left with only stage_from or reason (damaged) is still protected from removal and edits', () => {
    for (const [k, val] of [['stage_from', '线索'], ['reason', '估值过高']] as const) {
      const v = saved();
      v.set('事件/ev-00000003.md', setFrontmatterKey(v.get('事件/ev-00000003.md')!, k, val));
      const l = load(v);
      expect(l.rows.find(r => r.eventId === 'ev-00000003')!.locked).toBe('阶段变化(记录不完整)');
      const [a, , b] = l.rows;
      expect(() => edit(v, [a!, b!], { confirmedRemovals: ['ev-00000003'] })).toThrowError(/不可删除/);
    }
  });
});

describe('setNoteBody', () => {
  it('replaces only the body, keeping frontmatter bytes, comments and BOM', () => {
    const c = '\uFEFF---\nkey: v # 注释\nother: [a, b]\n---\nold body\nline 2\n';
    expect(setNoteBody(c, 'new\n')).toBe('\uFEFF---\nkey: v # 注释\nother: [a, b]\n---\nnew\n');
  });
  it('keeps CRLF notes CRLF and refuses mixed line endings', () => {
    expect(setNoteBody('---\r\na: 1\r\n---\r\nold\r\n', 'x\ny\n')).toBe('---\r\na: 1\r\n---\r\nx\r\ny\r\n');
    expect(() => setNoteBody('---\r\na: 1\n---\nold\n', 'x\n')).toThrowError(/混用/);
  });
  it('handles a note without frontmatter and refuses an unclosed one', () => {
    expect(setNoteBody('just text\n', 'new\n')).toBe('new\n');
    expect(() => setNoteBody('---\na: 1\nno close\n', 'x')).toThrowError(/没有闭合/);
  });
  it('handles a closing fence with no newline after it', () => {
    expect(setNoteBody('---\na: 1\n---', 'b\n')).toBe('---\na: 1\n---\nb\n');
  });
});

describe('round 2 audit: protected is not the same as "already changed stage" (item 1)', () => {
  it('a record that is only protected (e.g. a stray reason) does not use up the engagement\'s one stage change in this report', () => {
    const v = saved({ [eng('eng-1', 'd-1', '初聊')[0]]: eng('eng-1', 'd-1', '初聊')[1] }, [row({ type: '决策', text: '只带原因' })]);
    v.set('事件/ev-00000001.md', setFrontmatterKey(v.get('事件/ev-00000001.md')!, 'reason', '手工加的原因'));
    const l = load(v);
    expect(l.rows[0]!.locked).toBe('阶段变化(记录不完整)');
    const r = edit(v, [...l.rows, row({ type: '决策', text: '推进', stage: { toStage: '深入' } })]);
    expect(r.plan.changes).toEqual(['示例项目甲 · 主基金:初聊 → 深入']);
  });
  it('a record that really recorded a stage change still uses it up', () => {
    const v = saved({ [eng('eng-1', 'd-1', '初聊')[0]]: eng('eng-1', 'd-1', '初聊')[1] }, [row({ type: '决策', text: '推进过' })]);
    let c = v.get('事件/ev-00000001.md')!;
    for (const [k, val] of Object.entries(stageEventFields({ kind: 'advance', from: '线索', toStage: '初聊', outcome: null, reason: '' }))) c = setFrontmatterKey(c, k, val);
    v.set('事件/ev-00000001.md', c);
    expect(() => edit(v, [...load(v).rows, row({ type: '决策', text: '再推进', stage: { toStage: '深入' } })])).toThrowError(/只能有一次阶段变化/);
  });
});

describe('round 2 audit: line endings and headings', () => {
  it('a report with mixed CRLF/LF line endings is refused on load with a clear message, instead of failing on save (item 6)', () => {
    const v = saved();
    v.set(RP, v.get(RP)!.replace('\n', '\r\n'));
    expect(() => load(v)).toThrowError(/混用了两种换行符/);
  });
  it('an event note with mixed line endings is refused on load too', () => {
    const v = saved();
    v.set('事件/ev-00000002.md', v.get('事件/ev-00000002.md')!.replace('\n', '\r\n'));
    expect(() => load(v)).toThrowError(/ev-00000002.md」混用了两种换行符/);
  });
  it('a CRLF report still re-saves unchanged without errors', () => {
    const v = saved();
    v.set(RP, v.get(RP)!.replace(/\n/g, '\r\n'));
    expect(edit(v, load(v).rows).plan.noop).toBe(true);
  });
  it('setNoteBody does not double the CR when the new body already uses CRLF', () => {
    expect(setNoteBody('---\r\na: 1\r\n---\r\nold\r\n', 'x\r\ny\r\n')).toBe('---\r\na: 1\r\n---\r\nx\r\ny\r\n');
  });
  it('a project whose name contains "]" still matches its heading after a rename-style rewrite', () => {
    const v = base({ '项目/示例项目丙.md': '---\ndeal_id: d-3\nname: 示例]项目丙\naliases: []\ntags: [deal]\n---\n' }); // 文件名不会含 ](插件会去掉),显示名可以
    apply(v, buildSave(v, { author: '作者甲', week: W, rows: [row({ dealId: 'd-3', text: '丙的记录' })] }, rng('00000001')));
    expect(v.get(RP)).toContain('## [[项目/示例项目丙|示例]项目丙]]');
    expect(load(v).rows).toHaveLength(1);
    v.set(RP, v.get(RP)!.replace('|示例]项目丙]]', '|丙的新显示名]]'));
    expect(load(v).rows).toHaveLength(1);
  });
});
