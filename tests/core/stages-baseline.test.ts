import { describe, it, expect } from 'vitest';
import { applyNoteEdit, baselineCandidates, baselineEdit, findStageViolations, stateLabel } from '../../src/core/stages';
import { buildStageDecision } from '../../src/core/reports';
import { listEngagements } from '../../src/core/engagements';
import { parseFrontmatter } from '../../src/core/frontmatter';

const deal = (id: string, name: string) => [`项目/${name}.md`, `---\ndeal_id: ${id}\nname: ${name}\naliases: []\ntags: [deal]\nengagement_summary: []\n---\n# ${name}\n`] as const;
const eng = (id: string, dealId: string, o: { stage?: string; outcome?: string; drop?: string; baseline?: string; fund?: string } = {}) =>
  [`跟进/${id}.md`, `---\nengagement_id: ${id}\ndeal_id: ${dealId}\nfund_id: ${o.fund ?? '主基金'}\nstage: ${o.outcome ? '' : (o.stage ?? '线索')}\noutcome: ${o.outcome ?? ''}\ndrop_reason: ${o.drop ?? ''}\n${o.baseline ? `stage_baseline: ${o.baseline}\n` : ''}started: 2026-11-01\n---\n跟进\n`] as const;
const ev = (id: string, engId: string, extra: string) =>
  [`事件/${id}.md`, `---\nevent_id: ${id}\ndeal_id: d-1\nengagement_id: ${engId}\ntype: 决策\nweek: 2026-11-30\nday: 2026-12-03\nauthor: 作者甲\n${extra}---\n决策\n`] as const;
const vault = (...es: Array<readonly [string, string]>) => new Map<string, string>([deal('d-1', '示例项目甲'), ...es]);
const rng = () => { let i = 0; return () => String(50000000 + i++); };
const apply = (v: Map<string, string>, id: string): void => {
  const c = baselineCandidates(v).find(x => x.engagement.id === id)!; // 与界面一样:先看候选,再按候选记
  v.set(c.engagement.path, applyNoteEdit(v.get(c.engagement.path)!, baselineEdit(c)));
};

describe('stage_baseline: accepting the current state as the starting point', () => {
  it('an engagement hand-moved before the plugin existed is reported, and is baselinable', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '尽调' }));
    const r = findStageViolations(v);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ engagementId: 'eng-a', baselinable: true });
    expect(baselineCandidates(v).map(c => c.engagement.id)).toEqual(['eng-a']);
  });

  it('after accepting it, the check is quiet — and only the two baseline lines were added to the note', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '尽调' }));
    const before = v.get('跟进/eng-a.md')!;
    apply(v, 'eng-a');
    expect(findStageViolations(v)).toEqual([]);
    expect(v.get('跟进/eng-a.md')).toBe(before.replace(/\n---\n跟进/, '\nstage_baseline: 尽调\nstage_baseline_events: []\n---\n跟进')); // 只多了两行,其余字节不动
    expect(parseFrontmatter(v.get('跟进/eng-a.md')!).data.stage_baseline).toBe('尽调');
  });

  it('plugin changes after the baseline are consistent: the chain starts at the baseline, not at 线索', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '初聊' }));
    apply(v, 'eng-a');
    const step = (to: string | undefined, outcome?: string, reason?: string) => {
      const r = buildStageDecision(v, { engagementId: 'eng-a', change: { toStage: to, outcome, reason }, author: '作者甲', day: '2026-12-03' }, rng());
      for (const w of r.writes) v.set(w.path, w.content);
      for (const e of r.edits) v.set(e.path, applyNoteEdit(v.get(e.path)!, e));
    };
    step('深入'); expect(findStageViolations(v)).toEqual([]);
    step('初聊', undefined, '回头看'); expect(findStageViolations(v)).toEqual([]);
    step(undefined, '放弃', '团队不稳'); expect(findStageViolations(v)).toEqual([]);
  });

  it('a legacy engagement that already ended (放弃 with a drop reason) can be accepted too', () => {
    const v = vault(eng('eng-a', 'd-1', { outcome: '放弃', drop: '赛道太拥挤' }));
    expect(baselineCandidates(v)).toHaveLength(1);
    apply(v, 'eng-a');
    expect(parseFrontmatter(v.get('跟进/eng-a.md')!).data.stage_baseline).toBe('结局:放弃');
    expect(findStageViolations(v)).toEqual([]);
  });

  it('a history with a hole (a hand-made jump, then a legitimate step) is baselinable too', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '投决' }), ev('ev-1', 'eng-a', 'stage_from: 尽调\nstage_to: 投决\n'));
    expect(baselineCandidates(v).map(c => c.engagement.id)).toEqual(['eng-a']);
    apply(v, 'eng-a');
    expect(findStageViolations(v)).toEqual([]);
  });

  it('the events that existed at that moment are recorded as absorbed (they describe the history before the baseline)', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '投决' }), ev('ev-1', 'eng-a', 'stage_from: 尽调\nstage_to: 投决\n'));
    apply(v, 'eng-a');
    expect(parseFrontmatter(v.get('跟进/eng-a.md')!).data.stage_baseline_events).toEqual(['ev-1']);
  });

  it('events written after the baseline still count: a legitimate chain continues, a deleted one is noticed', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '投决' }), ev('ev-1', 'eng-a', 'stage_from: 尽调\nstage_to: 投决\n'));
    apply(v, 'eng-a');
    const r = buildStageDecision(v, { engagementId: 'eng-a', change: { toStage: '尽调', reason: '再看看' }, author: '作者甲', day: '2026-12-04' }, rng());
    for (const w of r.writes) v.set(w.path, w.content);
    for (const e of r.edits) v.set(e.path, applyNoteEdit(v.get(e.path)!, e));
    expect(findStageViolations(v)).toEqual([]);
    v.delete(r.writes[0]!.path); // 把回退事件删掉,而跟进还停在「尽调」
    expect(findStageViolations(v)).toHaveLength(1);
  });

  it('re-accepting after a later hand edit keeps absorbing every event that exists then', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '投决' }), ev('ev-1', 'eng-a', 'stage_from: 尽调\nstage_to: 投决\n'));
    apply(v, 'eng-a');
    v.set('跟进/eng-a.md', v.get('跟进/eng-a.md')!.replace('stage: 投决', 'stage: 立项'));
    expect(findStageViolations(v)).toHaveLength(1);
    apply(v, 'eng-a');
    expect(findStageViolations(v)).toEqual([]);
    expect(parseFrontmatter(v.get('跟进/eng-a.md')!).data.stage_baseline).toBe('立项');
  });

  it('data that is itself invalid is reported but can NOT be hidden with a baseline', () => {
    const cases: Array<[string, Array<readonly [string, string]>]> = [
      ['stage and outcome both set', [['跟进/eng-a.md', '---\nengagement_id: eng-a\ndeal_id: d-1\nstage: 初聊\noutcome: 放弃\ndrop_reason: x\n---\n']]],
      ['unknown stage', [eng('eng-a', 'd-1', { stage: '终面' })]],
      ['unknown outcome', [eng('eng-a', 'd-1', { outcome: '搁置' })]],
      ['放弃 without a reason', [eng('eng-a', 'd-1', { outcome: '放弃' })]],
      ['project missing', [eng('eng-a', 'd-zzz')]],
      ['neither stage nor outcome', [['跟进/eng-a.md', '---\nengagement_id: eng-a\ndeal_id: d-1\nstage:\noutcome:\n---\n']]],
    ];
    for (const [name, es] of cases) {
      const v = vault(...es);
      const r = findStageViolations(v);
      expect(r, name).toHaveLength(1);
      expect(r[0]!.baselinable, name).toBe(false);
      expect(baselineCandidates(v), name).toEqual([]);
    }
  });

  it('an invalid stage_baseline value is itself a (non-baselinable) problem', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '初聊', baseline: '乱写' }));
    const r = findStageViolations(v);
    expect(r[0]!.problems.join()).toContain('起点记录「乱写」无效');
    expect(r[0]!.baselinable).toBe(false);
  });

  it('a hand edit AFTER the baseline is caught again', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '尽调', baseline: '尽调' }));
    expect(findStageViolations(v)).toEqual([]);
    v.set('跟进/eng-a.md', v.get('跟进/eng-a.md')!.replace('stage: 尽调', 'stage: 投决'));
    const r = findStageViolations(v);
    expect(r).toHaveLength(1);
    expect(r[0]!.baselinable).toBe(true); // 用户可以再次确认,但那是一次明确的动作
  });

  it('a baseline of the wrong state does not excuse the real one (guarded: it records exactly what was seen)', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '尽调' }));
    const c = baselineCandidates(v)[0]!;
    const edit = baselineEdit(c);
    const path = c.engagement.path;
    v.set(path, v.get(path)!.replace('stage: 尽调', 'stage: 投决')); // 记录之前被别处改了
    expect(() => applyNoteEdit(v.get(path)!, edit)).toThrow(/被改动过/);
  });

  it('a fresh 线索 engagement and one explained by its events are not candidates', () => {
    const v = vault(eng('eng-a', 'd-1'), eng('eng-b', 'd-1', { stage: '初聊' }), ev('ev-1', 'eng-b', 'stage_from: 线索\nstage_to: 初聊\n'));
    expect(baselineCandidates(v)).toEqual([]);
  });

  it('candidates are labelled with the project, fund, current state and id, and carry the reason', () => {
    const v = vault(eng('eng-a', 'd-1', { stage: '尽调' }));
    const [c] = baselineCandidates(v);
    expect(c!.label).toContain('示例项目甲');
    expect(c!.label).toContain('主基金');
    expect(c!.label).toContain('当前「尽调」');
    expect(c!.problem).toContain('没有任何记录这次变化');
  });

  it('stateLabel writes outcomes as 结局:X and stages as themselves', () => {
    expect(stateLabel('初聊', null)).toBe('初聊');
    expect(stateLabel(null, '放弃')).toBe('结局:放弃');
  });
});
