import { describe, it, expect } from 'vitest';
import { applyNoteEdit, describeStageChange, engagementPatches, findStageViolations, isLockedEvent, isProtectedEvent, parseStageChoice, resolveStageChange, stageChangeEdits, stageEventFields, stageOptions, STAGES, type StageChange } from '../../src/core/stages';
import { buildSave, validateRows, PROJECT_ONLY, type Row } from '../../src/core/reports';
import { listEngagements } from '../../src/core/engagements';
import { parseFrontmatter } from '../../src/core/frontmatter';

const at = (stage: string | null, outcome: string | null = null) => ({ stage, outcome });
const ok = (e: ReturnType<typeof at>, i: Parameters<typeof resolveStageChange>[1]): StageChange => {
  const r = resolveStageChange(e, i);
  if ('problem' in r) throw new Error(`unexpected problem: ${r.problem}`);
  return r.change;
};
const bad = (e: ReturnType<typeof at>, i: Parameters<typeof resolveStageChange>[1]): string => {
  const r = resolveStageChange(e, i);
  if ('change' in r) throw new Error('expected a problem');
  return r.problem;
};

describe('resolveStageChange (ENG-02, ENG-03, ENG-04)', () => {
  it('advances exactly one step', () => {
    expect(ok(at('线索'), { toStage: '初聊' })).toMatchObject({ kind: 'advance', from: '线索', toStage: '初聊', outcome: null });
    expect(ok(at('尽调'), { toStage: '投决' })).toMatchObject({ kind: 'advance' });
  });
  it('rejects skipping a stage, naming the only legal next step', () => {
    expect(bad(at('线索'), { toStage: '深入' })).toMatch(/不能跳级.*线索.*初聊/);
    expect(bad(at('初聊'), { toStage: '投决' })).toMatch(/不能跳级/);
  });
  it('rejects "changing" to the stage it is already in', () => expect(bad(at('深入'), { toStage: '深入' })).toMatch(/已经在/));
  it('rejects regressing without a reason, and accepts it with one (trimmed, one line)', () => {
    expect(bad(at('尽调'), { toStage: '初聊' })).toMatch(/回退必须填回退原因/);
    expect(bad(at('尽调'), { toStage: '初聊', reason: '   ' })).toMatch(/回退必须填回退原因/);
    expect(ok(at('尽调'), { toStage: '初聊', reason: ' 估值谈不拢\n再看看 ' })).toMatchObject({ kind: 'regress', toStage: '初聊', reason: '估值谈不拢 再看看' });
  });
  it('a reason on an advance is allowed and kept', () => expect(ok(at('线索'), { toStage: '初聊', reason: '创始人回复了' }).reason).toBe('创始人回复了'));
  it('放弃 needs a drop reason; 已投 and 观察池 do not', () => {
    expect(bad(at('尽调'), { outcome: '放弃' })).toMatch(/放弃必须填放弃原因/);
    expect(bad(at('尽调'), { outcome: '放弃', reason: ' ' })).toMatch(/放弃必须填放弃原因/);
    expect(ok(at('尽调'), { outcome: '放弃', reason: '团队不稳' })).toMatchObject({ kind: 'outcome', outcome: '放弃', toStage: null, reason: '团队不稳' });
    expect(ok(at('投决'), { outcome: '已投' })).toMatchObject({ kind: 'outcome', outcome: '已投' });
    expect(ok(at('初聊'), { outcome: '观察池' })).toMatchObject({ kind: 'outcome', outcome: '观察池' });
  });
  it('rejects unknown stages and outcomes', () => {
    expect(bad(at('线索'), { toStage: '终面' })).toMatch(/无效/);
    expect(bad(at('线索'), { outcome: '搁置', reason: 'x' })).toMatch(/无效/);
  });
  it('rejects asking for both a stage and an outcome, or for neither', () => {
    expect(bad(at('线索'), { toStage: '初聊', outcome: '放弃', reason: 'x' })).toMatch(/不能同时选/);
    expect(bad(at('线索'), {})).toMatch(/请选/);
    expect(bad(at('线索'), { reason: '只写了原因' })).toMatch(/请选/);
  });
  it('after an outcome the engagement has no stage and cannot change again (including 已投)', () => {
    for (const o of ['已投', '放弃', '观察池']) expect(bad(at(null, o), { toStage: '初聊' })).toMatch(/已经有结局/);
    expect(bad(at(null, '已投'), { outcome: '放弃', reason: 'x' })).toMatch(/已经有结局/);
  });
  it('refuses to guess when the current stage is unrecognisable', () => {
    expect(bad(at('随便写的'), { toStage: '初聊' })).toMatch(/无法识别/);
    expect(bad(at(null), { toStage: '初聊' })).toMatch(/无法识别/);
  });
  it('walks the whole ladder one step at a time', () => {
    let s: string = STAGES[0];
    for (const next of STAGES.slice(1)) { expect(ok(at(s), { toStage: next }).toStage).toBe(next); s = next; }
  });
});

describe('stageOptions / parseStageChoice', () => {
  it('offers only the next step forward, every earlier stage backward (with a reason), and the three outcomes', () => {
    const o = stageOptions(at('深入'));
    expect(o.map(x => x.label)).toEqual(['推进到「立项」', '回退到「初聊」', '回退到「线索」', '结局:已投', '结局:放弃', '结局:观察池']);
    expect(o.filter(x => x.reasonRequired).map(x => x.label)).toEqual(['回退到「初聊」', '回退到「线索」', '结局:放弃']);
    expect(o.find(x => x.label === '结局:已投')).toMatchObject({ needsReason: true, reasonRequired: false });
  });
  it('the first stage has nothing to roll back to; the last has nothing to advance to', () => {
    expect(stageOptions(at('线索')).map(x => x.label)).toEqual(['推进到「初聊」', '结局:已投', '结局:放弃', '结局:观察池']);
    expect(stageOptions(at('投决')).map(x => x.label)[0]).toBe('回退到「尽调」');
  });
  it('offers nothing for an ended or unrecognisable engagement', () => {
    expect(stageOptions(at(null, '放弃'))).toEqual([]);
    expect(stageOptions(at('乱写'))).toEqual([]);
  });
  it('every offered option resolves (reason supplied where required) — the UI can never offer something the core rejects', () => {
    for (const s of STAGES) for (const o of stageOptions(at(s))) {
      const input = parseStageChoice(o.value, o.reasonRequired ? '原因' : '')!;
      expect(resolveStageChange(at(s), input), `${s} → ${o.label}`).toHaveProperty('change');
    }
  });
  it('parseStageChoice: empty means no change', () => {
    expect(parseStageChoice('', '原因')).toBeNull();
    expect(parseStageChoice('to:初聊', 'r')).toEqual({ toStage: '初聊', reason: 'r' });
    expect(parseStageChoice('out:放弃', 'r')).toEqual({ outcome: '放弃', reason: 'r' });
  });
});

describe('what a change writes', () => {
  const adv = ok(at('线索'), { toStage: '初聊' });
  const drop = ok(at('尽调'), { outcome: '放弃', reason: '团队不稳' });
  const won = ok(at('投决'), { outcome: '已投', reason: '全票通过' });
  it('stage changes touch only the stage key', () => {
    expect(engagementPatches('跟进/e.md', adv)).toEqual([{ path: '跟进/e.md', key: 'stage', value: '初聊' }]);
  });
  it('an outcome clears the stage and records the drop reason only for 放弃', () => {
    expect(engagementPatches('跟进/e.md', drop).map(p => [p.key, p.value])).toEqual([['stage', null], ['outcome', '放弃'], ['drop_reason', '团队不稳']]);
    expect(engagementPatches('跟进/e.md', won).map(p => [p.key, p.value])).toEqual([['stage', null], ['outcome', '已投'], ['drop_reason', null]]);
  });
  it('the decision event records from/to/outcome/reason; ordinary events have none of these keys', () => {
    expect(stageEventFields(adv)).toEqual({ stage_from: '线索', stage_to: '初聊', outcome: null, reason: null });
    expect(stageEventFields(drop)).toEqual({ stage_from: '尽调', stage_to: null, outcome: '放弃', reason: '团队不稳' });
  });
  it('describes each kind of change in one line', () => {
    expect(describeStageChange(adv)).toBe('阶段由「线索」推进到「初聊」');
    expect(describeStageChange(ok(at('尽调'), { toStage: '初聊', reason: '估值' }))).toBe('阶段由「尽调」回退到「初聊」(原因:估值)');
    expect(describeStageChange(drop)).toBe('结局:放弃(原因:团队不稳)');
  });
});

describe('isLockedEvent (an edge in the stage history: has stage_to or outcome)', () => {
  it('locks events that carry a stage change or an outcome, and only those', () => {
    expect(isLockedEvent({ type: '决策', stage_to: '初聊' })).toBe(true);
    expect(isLockedEvent({ type: '决策', outcome: '放弃' })).toBe(true);
    expect(isLockedEvent({ type: '决策' })).toBe(false);
    expect(isLockedEvent({ type: '进展', stage_to: null, outcome: null })).toBe(false);
    expect(isLockedEvent({ stage_to: '  ' })).toBe(false);
  });
  it('an event built by the plugin for a stage change is locked, a plain one is not', () => {
    expect(isLockedEvent(stageEventFields(ok(at('线索'), { toStage: '初聊' })))).toBe(true);
    expect(isLockedEvent({ event_id: 'ev-1', type: '进展' })).toBe(false);
  });
});

describe('applyNoteEdit', () => {
  const note = '---\nengagement_id: e1\nstage: 线索\noutcome:\nstarted: 2026-11-01\n# 备注\n---\n正文\n';
  it('changes only the listed keys and keeps every other byte', () => {
    const out = applyNoteEdit(note, { path: 'p', guards: [{ key: 'stage', equals: '线索' }], patches: [{ key: 'stage', value: '初聊' }] });
    expect(out).toBe(note.replace('stage: 线索', 'stage: 初聊'));
  });
  it('refuses when the note changed since the plan was built, and says which key', () => {
    expect(() => applyNoteEdit(note.replace('线索', '深入'), { path: '跟进/e1.md', guards: [{ key: 'stage', equals: '线索' }], patches: [{ key: 'stage', value: '初聊' }] }))
      .toThrow(/跟进\/e1\.md.*被改动过.*stage/);
  });
  it('a blank or empty-string value equals null in a guard (an engagement written with outcome: "" is still in progress)', () => {
    const blank = '---\nengagement_id: e1\nstage: 线索\noutcome: ""\n---\n';
    expect(() => applyNoteEdit(blank, { path: 'p', guards: [{ key: 'outcome', equals: null }], patches: [{ key: 'stage', value: '初聊' }] })).not.toThrow();
    expect(() => applyNoteEdit(blank.replace('""', "'  '"), { path: 'p', guards: [{ key: 'outcome', equals: null }], patches: [] })).not.toThrow();
  });
  it('an empty outcome equals null in a guard', () => {
    expect(() => applyNoteEdit(note, { path: 'p', guards: [{ key: 'outcome', equals: null }], patches: [] })).not.toThrow();
    expect(() => applyNoteEdit(note.replace('outcome:', 'outcome: 放弃'), { path: 'p', guards: [{ key: 'outcome', equals: null }], patches: [] })).toThrow();
  });
});

// ───── 周报里的阶段变化(WEEK-05) ─────
const deal = (id: string, name: string) => [`项目/${name}.md`, `---\ndeal_id: ${id}\nname: ${name}\naliases: []\ntags: [deal]\nengagement_summary: []\n---\n# ${name}\n`] as const;
const eng = (id: string, dealId: string, o: { fund?: string; stage?: string; outcome?: string; drop?: string } = {}) =>
  [`跟进/${id}.md`, `---\nengagement_id: ${id}\ndeal_id: ${dealId}\nfund_id: ${o.fund ?? '主基金'}\nstage: ${o.outcome ? '' : (o.stage ?? '线索')}\noutcome: ${o.outcome ?? ''}\ndrop_reason: ${o.drop ?? ''}\nstarted: 2026-11-01\n---\n跟进\n`] as const;
const vault = (...es: Array<readonly [string, string]>) => new Map<string, string>([deal('d-1', '示例项目甲'), deal('d-2', '示例项目乙'), ...es]);
const rng = (...v: string[]) => { let i = 0; return () => v[i++] ?? `${(0xf0000000 + i++).toString(16)}`; };
const row = (o: Partial<Row> = {}): Row => ({ dealId: 'd-1', type: '决策', text: '投委会通过立项', day: '2026-12-03', ...o });
const W = '2026-11-30';
const base = { author: '作者甲', week: W };
const problems = (v: Map<string, string>, rows: Row[]) => validateRows(v, rows, W);

// 保存时插件还会顺带更新派生属性(「最近一次」、超期起算日,见 tests/core/activity.test.ts);这里只看阶段相关的修改
const DERIVED = new Set(['deal', 'last_activity', 'stale_from', 'stale_next']);
const stageOnly = (patches: ReadonlyArray<{ key: string }>) => patches.filter(p => !DERIVED.has(p.key));

describe('WEEK-05: a decision can carry a stage change', () => {
  it('saves the change: event fields, engagement edit, project summary, preview line', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '初聊' }));
    const r = buildSave(v, { ...base, rows: [row({ stage: { toStage: '深入' } })] }, rng('11111111'));
    const ev = parseFrontmatter(r.writes.find(w => w.path.startsWith('事件/'))!.content).data;
    expect(ev).toMatchObject({ type: '决策', engagement_id: 'eng-a', stage_from: '初聊', stage_to: '深入' });
    expect(isLockedEvent(ev)).toBe(true);
    const engEdit = r.edits.find(e => e.path === '跟进/eng-a.md')!;
    expect(stageOnly(engEdit.guards)).toEqual([{ key: 'stage', equals: '初聊' }, { key: 'outcome', equals: null }]);
    expect(parseFrontmatter(applyNoteEdit(v.get('跟进/eng-a.md')!, engEdit)).data).toMatchObject({ stage: '深入', outcome: null });
    expect(stageOnly(r.edits.find(e => e.path === '项目/示例项目甲.md')!.patches)).toEqual([{ key: 'engagement_summary', value: ['主基金 · 深入'] }]);
    expect(r.edits.find(e => e.path === '项目/示例项目甲.md')!.patches).toContainEqual({ key: 'last_activity', value: '2026-12-03' }); // 决策是一次实际动静
    expect(r.plan.changes).toEqual(['示例项目甲 · 主基金:初聊 → 深入']);
  });
  it('an outcome ends the engagement: no stage afterwards, drop reason kept, summary shows the outcome', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '尽调' }));
    const r = buildSave(v, { ...base, rows: [row({ stage: { outcome: '放弃', reason: '团队不稳' } })] }, rng('11111111'));
    const after = parseFrontmatter(applyNoteEdit(v.get('跟进/eng-a.md')!, r.edits.find(e => e.path === '跟进/eng-a.md')!)).data;
    expect(after).toMatchObject({ stage: null, outcome: '放弃', drop_reason: '团队不稳' });
    expect(r.plan.changes).toEqual(['示例项目甲 · 主基金:尽调 → 结局「放弃」']);
    const ev = parseFrontmatter(r.writes.find(w => w.path.startsWith('事件/'))!.content).data;
    expect(ev).toMatchObject({ outcome: '放弃', reason: '团队不稳', stage_to: null });
  });
  it('rows without a stage change write exactly what they wrote before (no extra keys, no stage edits, no plan.changes)', () => {
    const r = buildSave(vault(eng('eng-a', 'd-1')), { ...base, rows: [row({ type: '进展' })] }, rng('11111111'));
    const ev = parseFrontmatter(r.writes.find(w => w.path.startsWith('事件/'))!.content).data;
    expect(Object.keys(ev)).toEqual(['event_id', 'deal_id', 'engagement_id', 'type', 'week', 'day', 'author', 'source']);
    // 只有派生属性(最近一次等;夹具里项目摘要是空的,也一并按跟进修好),没有阶段改动
    expect(r.edits.flatMap(e => stageOnly(e.patches)).map(p => p.key)).toEqual(['engagement_summary']);
    expect(r.edits.flatMap(e => e.patches.map(p => p.key))).not.toContain('stage');
    expect(r.edits.flatMap(e => stageOnly(e.guards)).map(g => g.key)).toEqual(['engagement_summary']); // 只守卫派生属性自己的旧值
    expect(r.plan).not.toHaveProperty('changes');
  });
  it('rejects a skip, a regress without reason, a drop without reason — each naming its row', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '初聊' }));
    expect(problems(v, [row({ stage: { toStage: '立项' } })])[0]).toEqual([expect.stringMatching(/不能跳级/)]);
    expect(problems(v, [row({ stage: { toStage: '线索' } })])[0]).toEqual([expect.stringMatching(/回退必须填回退原因/)]);
    expect(problems(v, [row({ stage: { outcome: '放弃' } })])[0]).toEqual([expect.stringMatching(/放弃必须填放弃原因/)]);
    expect(() => buildSave(v, { ...base, rows: [row(), row({ stage: { toStage: '立项' } })] }, rng('11111111', '22222222'))).toThrowError(/第 2 行.*不能跳级/);
  });
  it('a regress with a reason is accepted and the reason lands in the event', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '尽调' }));
    const r = buildSave(v, { ...base, rows: [row({ stage: { toStage: '深入', reason: '财务数据存疑' } })] }, rng('11111111'));
    expect(parseFrontmatter(r.writes.find(w => w.path.startsWith('事件/'))!.content).data).toMatchObject({ stage_from: '尽调', stage_to: '深入', reason: '财务数据存疑' });
  });
  it('only a 决策 can carry it', () => {
    const v = vault(eng('eng-a', 'd-1'));
    for (const type of ['进展', '待办'] as const) expect(problems(v, [row({ type, stage: { toStage: '初聊' } })])[0]).toEqual(['只有「决策」可以附阶段变化']);
  });
  it('must point to an engagement: 仅项目 and a project with none are refused', () => {
    expect(problems(vault(eng('eng-a', 'd-1')), [row({ engagementId: PROJECT_ONLY, stage: { toStage: '初聊' } })])[0]).toEqual([expect.stringMatching(/必须指向一条跟进/)]);
    expect(problems(vault(), [row({ stage: { toStage: '初聊' } })])[0]).toEqual([expect.stringMatching(/必须指向一条跟进/)]);
  });
  it('with several engagements the user must pick which one changes; the other is untouched', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '线索' }), eng('eng-b', 'd-1', { fund: '专项基金A', stage: '深入' }));
    expect(problems(v, [row({ stage: { toStage: '立项' } })])[0]).toEqual(['请选跟进或「仅项目」']);
    const r = buildSave(v, { ...base, rows: [row({ engagementId: 'eng-b', stage: { toStage: '立项' } })] }, rng('11111111'));
    expect(r.edits.map(e => e.path).sort()).toEqual(['跟进/eng-b.md', '项目/示例项目甲.md']);
    expect(r.edits.find(e => e.path === '项目/示例项目甲.md')!.patches[0]!.value).toEqual(['主基金 · 线索', '专项基金A · 立项']);
    expect(r.edits.find(e => e.path === '跟进/eng-b.md')!.patches).toContainEqual({ key: 'last_activity', value: '2026-12-03' });
  });
  it('cannot change an engagement that already ended — including 已投, which is still attributable', () => {
    const v = vault(eng('eng-a', 'd-1', { outcome: '已投' }));
    expect(problems(v, [row({ stage: { toStage: '初聊' } })])[0]).toEqual([expect.stringMatching(/已经有结局/)]);
  });
  it('one engagement can change only once per report', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '线索' }));
    const p = problems(v, [row({ stage: { toStage: '初聊' } }), row({ stage: { toStage: '深入' } })]);
    expect(p[0]).toEqual([]);
    expect(p[1]).toEqual([expect.stringMatching(/只能有一次/)]);
  });
  it('two engagements of one project changing in one report: one merged edit to the project summary that counts both', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '线索' }), eng('eng-b', 'd-1', { fund: '专项基金A', stage: '深入' }));
    const r = buildSave(v, { ...base, rows: [row({ engagementId: 'eng-a', stage: { toStage: '初聊' } }), row({ engagementId: 'eng-b', stage: { outcome: '放弃', reason: '估值过高' } })] }, rng('11111111', '22222222'));
    const proj = r.edits.filter(e => e.path === '项目/示例项目甲.md');
    expect(proj).toHaveLength(1);
    expect(stageOnly(proj[0]!.patches)).toEqual([{ key: 'engagement_summary', value: ['主基金 · 初聊', '专项基金A · 放弃'] }]);
  });
  it('an empty stage object (nothing chosen) is not a stage change', () => {
    expect(problems(vault(eng('eng-a', 'd-1')), [row({ type: '进展', stage: { reason: '' } })])[0]).toEqual([]);
    expect(problems(vault(eng('eng-a', 'd-1')), [row({ type: '进展', stage: {} })])[0]).toEqual([]);
  });
  it('the edits keep the engagement list consistent: reading them back gives the new state', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '初聊' }));
    const r = buildSave(v, { ...base, rows: [row({ stage: { toStage: '深入' } })] }, rng('11111111'));
    for (const e of r.edits) v.set(e.path, applyNoteEdit(v.get(e.path)!, e));
    expect(listEngagements(v)[0]).toMatchObject({ id: 'eng-a', stage: '深入', outcome: null });
  });
  it('stageChangeEdits guards the engagement state it saw', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '初聊' }));
    const e = listEngagements(v)[0]!;
    const edits = stageChangeEdits([e], e, ok(e, { toStage: '深入' }), '项目/示例项目甲.md');
    v.set(e.path, v.get(e.path)!.replace('stage: 初聊', 'stage: 立项')); // 别处改过
    expect(() => applyNoteEdit(v.get(e.path)!, edits[0]!)).toThrow(/被改动过/);
  });
});

// ───── 一致性检查 ─────
const ev = (id: string, engId: string, day: string, extra: string) =>
  [`事件/${id}.md`, `---\nevent_id: ${id}\ndeal_id: d-1\nengagement_id: ${engId}\ntype: 决策\nweek: 2026-11-30\nday: ${day}\nauthor: 作者甲\n${extra}---\n决策\n`] as const;

describe('findStageViolations (property edits cannot silently bypass the rules)', () => {
  it('a fresh 线索 engagement with no events is fine', () => expect(findStageViolations(vault(eng('eng-a', 'd-1')))).toEqual([]));
  it('a state that the decision events explain is fine, including after an outcome', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '深入' }), ev('ev-1', 'eng-a', '2026-12-01', 'stage_from: 线索\nstage_to: 初聊\n'), ev('ev-2', 'eng-a', '2026-12-03', 'stage_from: 初聊\nstage_to: 深入\n'));
    expect(findStageViolations(v)).toEqual([]);
    const ended = vault(eng('eng-b', 'd-1', { outcome: '放弃', drop: '团队不稳' }),
      ev('ev-3', 'eng-b', '2026-12-01', 'stage_from: 线索\nstage_to: 初聊\n'), ev('ev-4', 'eng-b', '2026-12-02', 'stage_from: 初聊\nstage_to: 尽调\n'),
      ev('ev-5', 'eng-b', '2026-12-03', 'stage_from: 尽调\noutcome: 放弃\nreason: 团队不稳\n'));
    expect(findStageViolations(ended)).toEqual([]);
  });
  it('flags a stage edited by hand with no decision event behind it', () => {
    const r = findStageViolations(vault(eng('eng-a', 'd-1', { stage: '尽调' })));
    expect(r).toHaveLength(1);
    expect(r[0]!.problems[0]).toMatch(/没有任何记录这次变化的决策事件/);
  });
  it('flags a hand edit to a state that no decision event ever produced', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '投决' }), ev('ev-1', 'eng-a', '2026-12-03', 'stage_from: 线索\nstage_to: 初聊\n'));
    expect(findStageViolations(v)[0]!.problems[0]).toMatch(/变化链走不到这个状态/);
  });
  describe('the chain of decision events must reach the current state (no loopholes)', () => {
    const chain = (...steps: string[]) => steps.map((s, i) => ev(`ev-${i + 1}`, 'eng-a', `2026-12-0${i + 1}`, s));
    const up = (a: string, b: string) => `stage_from: ${a}\nstage_to: ${b}\n`;
    it('a legitimate advance / regress / advance history is consistent in any file order and with back-dated days', () => {
      const evs = chain(up('线索', '初聊'), up('初聊', '深入'), `${up('深入', '初聊')}reason: 回头看\n`, up('初聊', '深入'));
      expect(findStageViolations(vault(eng('eng-a', 'd-1', { stage: '深入' }), ...evs))).toEqual([]);
      expect(findStageViolations(vault(eng('eng-a', 'd-1', { stage: '深入' }), ...[...evs].reverse()))).toEqual([]);
    });
    it('back to 线索 through a regress is consistent', () => {
      const evs = chain(up('线索', '初聊'), `${up('初聊', '线索')}reason: 暂缓\n`);
      expect(findStageViolations(vault(eng('eng-a', 'd-1', { stage: '线索' }), ...evs))).toEqual([]);
    });
    it('hand-resurrecting an ended engagement (outcome removed, stage put back) is found', () => {
      const evs = chain(up('线索', '初聊'), up('初聊', '深入'), 'stage_from: 深入\noutcome: 放弃\nreason: 估值\n');
      expect(findStageViolations(vault(eng('eng-a', 'd-1', { stage: '深入' }), ...evs))).toHaveLength(1);
    });
    it('hand-moving back to a stage that was passed through earlier (skipping the regress reason) is found', () => {
      const evs = chain(up('线索', '初聊'), up('初聊', '深入'), up('深入', '立项'));
      expect(findStageViolations(vault(eng('eng-a', 'd-1', { stage: '初聊' }), ...evs))).toHaveLength(1);
    });
    it('deleting the last (regress) event is found even though an earlier event also led to the same stage', () => {
      const evs = chain(up('线索', '初聊'), up('初聊', '深入')); // 第三条「深入 → 初聊」被删了
      expect(findStageViolations(vault(eng('eng-a', 'd-1', { stage: '初聊' }), ...evs))).toHaveLength(1);
    });
    it('a hand-made jump followed by a legitimate step does not make the jump disappear', () => {
      const evs = chain(up('尽调', '投决')); // 手改线索 → 尽调(没有事件),再用插件推进到投决
      expect(findStageViolations(vault(eng('eng-a', 'd-1', { stage: '投决' }), ...evs))).toHaveLength(1);
    });
    it('a hand-made event without stage_from does not excuse a state that nothing led to, even when that state equals the starting point', () => {
      const evs = [ev('ev-1', 'eng-a', '2026-12-01', 'stage_to: 深入\n')];
      // 现状是起点「线索」,但唯一的事件把它带到了「深入」——没有任何事件回到线索,必须报
      expect(findStageViolations(vault(eng('eng-a', 'd-1', { stage: '线索' }), ...evs))).toHaveLength(1);
    });
    it('events written by hand without stage_from cannot be chain-checked: only "some event produced this state" is required', () => {
      const evs = [ev('ev-1', 'eng-a', '2026-12-01', 'stage_to: 深入\n')];
      expect(findStageViolations(vault(eng('eng-a', 'd-1', { stage: '深入' }), ...evs))).toEqual([]);
      expect(findStageViolations(vault(eng('eng-a', 'd-1', { stage: '投决' }), ...evs))).toHaveLength(1);
    });
  });
  it('flags an engagement reset to 线索 by hand after it had moved on (no event ever led back to 线索)', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '线索' }), ev('ev-1', 'eng-a', '2026-12-03', 'stage_from: 线索\nstage_to: 初聊\n'));
    expect(findStageViolations(v)).toHaveLength(1);
  });
  it('does not use event dates as an order: a weekly report may back-date a decision to earlier in the week (no false alarm)', () => {
    // 周四用「更改跟进阶段」推进到初聊;随后同一天写周报,把周二例会的决策记成推进到深入(日期更早)
    const v = vault(eng('eng-a', 'd-1', { stage: '深入' }), ev('ev-1', 'eng-a', '2026-12-03', 'stage_from: 线索\nstage_to: 初聊\n'), ev('ev-2', 'eng-a', '2026-12-01', 'stage_from: 初聊\nstage_to: 深入\n'));
    expect(findStageViolations(v)).toEqual([]);
  });
  it('flags a deleted decision event (the history no longer explains the state)', () => {
    expect(findStageViolations(vault(eng('eng-a', 'd-1', { stage: '初聊' })))[0]!.problems[0]).toMatch(/没有任何记录/);
  });
  it('flags stage and outcome both set, neither set, unknown values, and a drop without a reason', () => {
    const both = vault(['跟进/eng-a.md', '---\nengagement_id: eng-a\ndeal_id: d-1\nstage: 初聊\noutcome: 放弃\ndrop_reason: x\n---\n']);
    expect(findStageViolations(both)[0]!.problems.join()).toMatch(/互斥/);
    const none = vault(['跟进/eng-a.md', '---\nengagement_id: eng-a\ndeal_id: d-1\nstage:\noutcome:\n---\n']);
    expect(findStageViolations(none)[0]!.problems.join()).toMatch(/既没有阶段也没有结局/);
    const unknown = vault(eng('eng-a', 'd-1', { stage: '终面' }), eng('eng-b', 'd-1', { outcome: '搁置' }));
    expect(findStageViolations(unknown).flatMap(x => x.problems).join()).toMatch(/终面.*不在.*搁置.*不在/);
    const drop = vault(eng('eng-a', 'd-1', { outcome: '放弃' }), ev('ev-1', 'eng-a', '2026-12-03', 'stage_from: 尽调\noutcome: 放弃\n'));
    expect(findStageViolations(drop)[0]!.problems).toEqual(['放弃但没有放弃原因']);
  });
  it('flags an engagement pointing at a project that does not exist', () => {
    expect(findStageViolations(vault(eng('eng-a', 'd-zzz')))[0]!.problems.join()).toMatch(/项目不存在/);
  });
  it('on the same day, any of that day\'s events may explain the state (order within a day is not recorded)', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '初聊' }), ev('ev-1', 'eng-a', '2026-12-03', 'stage_from: 线索\nstage_to: 初聊\n'), ev('ev-2', 'eng-a', '2026-12-03', 'stage_from: 初聊\nstage_to: 深入\n'), ev('ev-3', 'eng-a', '2026-12-03', 'stage_from: 深入\nstage_to: 初聊\nreason: 回头看\n'));
    expect(findStageViolations(v)).toEqual([]);
  });
});

describe('isProtectedEvent (WEEK-10: may not be removed or modified in the weekly report)', () => {
  it('protects an event with any of stage_from, stage_to, outcome, reason', () => {
    for (const k of ['stage_from', 'stage_to', 'outcome', 'reason']) expect(isProtectedEvent({ type: '决策', [k]: '某值' })).toBe(true);
    expect(isProtectedEvent(stageEventFields(ok(at('线索'), { toStage: '初聊' })))).toBe(true);
  });
  it('does not protect a plain event, or one whose four keys are empty', () => {
    expect(isProtectedEvent({ event_id: 'ev-1', type: '进展' })).toBe(false);
    expect(isProtectedEvent({ stage_from: null, stage_to: '  ', outcome: [], reason: false })).toBe(false);
  });
  it('protects malformed non-text values too (a list or true), rather than letting them be deleted', () => {
    expect(isProtectedEvent({ stage_to: ['初聊'] })).toBe(true);
    expect(isProtectedEvent({ outcome: true })).toBe(true);
    expect(isLockedEvent({ stage_to: ['初聊'] })).toBe(false); // 阶段历史只认文字,两个谓词用途不同
  });
});
