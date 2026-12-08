import { describe, it, expect } from 'vitest';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen, createEngagementAndOpen, ensureScaffold, previewReport, saveReport, saveStageDecision } from '../../src/shell/actions';
import { JOURNAL_PATH, recoverPending } from '../../src/shell/journal';
import { parseFrontmatter } from '../../src/core/frontmatter';
import { findStageViolations } from '../../src/core/stages';
import { listEngagements } from '../../src/core/engagements';

const rng = () => { let i = 0; return () => String(20000000 + i++); };
const seed = async () => {
  const fake = makeFakeApp();
  await ensureScaffold(fake.app as never);
  const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  const { engagement } = await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '主基金' }, () => '11111111', '2026-12-01');
  return { fake, deal, eng: engagement };
};
const fm = (fake: ReturnType<typeof makeFakeApp>, path: string) => parseFrontmatter(fake.store.get(path)!).data;
const stageOf = (fake: ReturnType<typeof makeFakeApp>, path: string) => { const d = fm(fake, path); return [d.stage, d.outcome, d.drop_reason]; };
const snapshot = (fake: ReturnType<typeof makeFakeApp>) => new Map(fake.store);
const events = (fake: ReturnType<typeof makeFakeApp>) => [...fake.store.keys()].filter(k => k.startsWith('事件/'));
const report = (dealId: string, stage: object, extra: object = {}) =>
  ({ author: '作者甲', week: '2026-11-30', rows: [{ dealId, type: '决策' as const, text: '例会上定了', day: '2026-12-03', stage, ...extra }] });

describe('saveStageDecision (ENG-02, ENG-03, ENG-04)', () => {
  it('advances one step: event + engagement + project summary change together, journal gone', async () => {
    const { fake, deal, eng } = await seed();
    const { summary, warnings } = await saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng());
    expect(warnings).toEqual([]);
    expect(summary).toBe('示例项目甲 · 主基金:线索 → 初聊');
    expect(stageOf(fake, eng.path)).toEqual(['初聊', null, null]);
    expect(fm(fake, deal.path).engagement_summary).toEqual(['主基金 · 初聊']);
    const [evPath] = events(fake);
    expect(fm(fake, evPath!)).toMatchObject({ type: '决策', deal_id: deal.id, engagement_id: eng.id, stage_from: '线索', stage_to: '初聊', author: '作者甲', day: '2026-12-03', week: '2026-11-30' });
    expect(fm(fake, evPath!)).not.toHaveProperty('source');
    expect(fake.store.get(evPath!)).toContain('阶段由「线索」推进到「初聊」');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('rejects a skipped stage and writes nothing', async () => {
    const { fake, eng } = await seed();
    const before = snapshot(fake);
    await expect(saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '深入' }, author: '作者甲', day: '2026-12-03' }, rng())).rejects.toThrow('不能跳级');
    expect(snapshot(fake)).toEqual(before);
  });

  it('regress needs a reason; with one it succeeds and the reason is on the event', async () => {
    const { fake, eng } = await seed();
    await saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng());
    const before = snapshot(fake);
    await expect(saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '线索' }, author: '作者甲', day: '2026-12-04' }, rng())).rejects.toThrow('回退必须填回退原因');
    expect(snapshot(fake)).toEqual(before);
    await saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '线索', reason: '创始人暂时不想融资' }, author: '作者甲', day: '2026-12-04' }, rng());
    expect(stageOf(fake, eng.path)).toEqual(['线索', null, null]);
    const regress = events(fake).map(p => fm(fake, p)).find(d => d.stage_from === '初聊')!;
    expect(regress).toMatchObject({ stage_to: '线索', reason: '创始人暂时不想融资' });
  });

  it('放弃 needs a reason; with one the engagement has no stage any more and keeps the drop reason', async () => {
    const { fake, deal, eng } = await seed();
    const before = snapshot(fake);
    await expect(saveStageDecision(fake.app as never, { engagementId: eng.id, change: { outcome: '放弃' }, author: '作者甲', day: '2026-12-03' }, rng())).rejects.toThrow('放弃必须填放弃原因');
    expect(snapshot(fake)).toEqual(before);
    await saveStageDecision(fake.app as never, { engagementId: eng.id, change: { outcome: '放弃', reason: '赛道太拥挤' }, author: '作者甲', day: '2026-12-03' }, rng());
    expect(stageOf(fake, eng.path)).toEqual([null, '放弃', '赛道太拥挤']);
    expect(fm(fake, deal.path).engagement_summary).toEqual(['主基金 · 放弃']);
    expect(listEngagements(fake.store)[0]).toMatchObject({ stage: null, outcome: '放弃' });
  });

  it('after an outcome the engagement cannot change again; the old reason stays untouched', async () => {
    const { fake, eng } = await seed();
    await saveStageDecision(fake.app as never, { engagementId: eng.id, change: { outcome: '放弃', reason: '赛道太拥挤' }, author: '作者甲', day: '2026-12-03' }, rng());
    const before = snapshot(fake);
    await expect(saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-04' }, rng())).rejects.toThrow('已经有结局');
    expect(snapshot(fake)).toEqual(before);
    expect(fm(fake, eng.path).drop_reason).toBe('赛道太拥挤');
  });

  it('keeps every other line of the engagement note, and its body', async () => {
    const { fake, eng } = await seed();
    const before = fake.store.get(eng.path)!;
    await saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng());
    // 除了阶段,只有派生属性(最近一次、超期起算日)跟着这条决策变了
    expect(fake.store.get(eng.path)).toBe(before.replace('stage: 线索', 'stage: 初聊').replace('stale_from: 2027-01-01\n', 'stale_from: 2027-01-03\nlast_activity: 2026-12-03\n'));
  });

  it('the result passes the consistency check', async () => {
    const { fake, eng } = await seed();
    await saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng());
    expect(findStageViolations(new Map(fake.store))).toEqual([]);
  });

  it('refuses an unknown engagement or an empty author before writing', async () => {
    const { fake, eng } = await seed();
    const before = snapshot(fake);
    await expect(saveStageDecision(fake.app as never, { engagementId: 'eng-nope', change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng())).rejects.toThrow('找不到这条跟进');
    await expect(saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '  ', day: '2026-12-03' }, rng())).rejects.toThrow('作者');
    await expect(saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-13-45' }, rng())).rejects.toThrow('日期无效');
    expect(snapshot(fake)).toEqual(before);
  });
});

describe('atomicity: a failure at any point leaves nothing half-done', () => {
  it('creating the event fails -> the engagement and the project are untouched', async () => {
    const { fake, eng } = await seed();
    const before = snapshot(fake);
    fake.failOn.create = p => (p.startsWith('事件/') ? new Error('磁盘已满') : undefined);
    await expect(saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng())).rejects.toThrow('磁盘已满');
    expect(snapshot(fake)).toEqual(before);
  });

  it('editing the engagement note fails -> the event is removed, nothing else changed', async () => {
    const { fake, eng } = await seed();
    const before = snapshot(fake);
    fake.failOn.process = p => (p === eng.path ? new Error('文件被锁') : undefined);
    await expect(saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng())).rejects.toThrow('文件被锁');
    expect(snapshot(fake)).toEqual(before);
  });

  it('editing the project summary fails after the engagement was changed -> the engagement is restored too', async () => {
    const { fake, deal, eng } = await seed();
    const before = snapshot(fake);
    fake.failOn.process = p => (p === deal.path ? new Error('文件被锁') : undefined);
    await expect(saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng())).rejects.toThrow('文件被锁');
    expect(snapshot(fake)).toEqual(before);
    expect(stageOf(fake, eng.path)).toEqual(['线索', null, null]);
  });

  it('the engagement changed by someone else during the save -> refused, their edit is kept, no event left', async () => {
    const { fake, eng } = await seed();
    const orig = fake.app.vault.process;
    // 在第一次写跟进之前,别处把阶段改成了「立项」
    fake.app.vault.process = async (f, fn) => {
      if (f.path === eng.path) fake.store.set(f.path, fake.store.get(f.path)!.replace('stage: 线索', 'stage: 立项'));
      return orig(f, fn);
    };
    await expect(saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng())).rejects.toThrow('被改动过');
    expect(fm(fake, eng.path).stage).toBe('立项');
    expect(events(fake)).toEqual([]);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('refuses before writing anything when the engagement changed between building and saving (guard)', async () => {
    const { fake, eng } = await seed();
    const before = snapshot(fake);
    fake.store.set(eng.path, fake.store.get(eng.path)!.replace('stage: 线索', 'stage: 深入'));
    const mid = snapshot(fake);
    // 构建时读到的是「深入」,所以推进到「立项」合法;写入前它被改回「线索」——守卫发现并取消
    const orig = fake.app.vault.read;
    let reads = 0;
    fake.app.vault.read = async f => { const v = await orig(f); if (f.path === eng.path && ++reads === 2) return v.replace('stage: 深入', 'stage: 线索'); return v; };
    await expect(saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '立项' }, author: '作者甲', day: '2026-12-03' }, rng())).rejects.toThrow('被改动过');
    expect(snapshot(fake)).toEqual(mid);
    expect(before).not.toEqual(mid);
  });
});

describe('rollback tells the user when a note cannot be restored', () => {
  it('a note changed by someone else right before the rollback is left alone and named in the error', async () => {
    const { fake, deal, eng } = await seed();
    const orig = fake.app.vault.process;
    fake.app.vault.process = async (f, fn) => {
      const r = await orig(f, fn);
      // 跟进笔记已经改好之后、项目摘要写入之前:跟进笔记被别处又改了,随后项目摘要写入失败 → 回滚
      if (f.path === eng.path) fake.store.set(f.path, fake.store.get(f.path)!.replace('stage: 初聊', 'stage: 立项'));
      return r;
    };
    fake.failOn.process = p => (p === deal.path ? new Error('文件被锁') : undefined);
    await expect(saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng()))
      .rejects.toThrow(/文件被锁.*跟进\/eng-11111111\.md.*没有自动还原/);
    expect(fm(fake, eng.path).stage).toBe('立项');
    expect(events(fake)).toEqual([]);
  });
});

describe('recoverPending restores modified notes after a crash', () => {
  const crashed = async (committed = false) => {
    const { fake, deal, eng } = await seed();
    const beforeEng = fake.store.get(eng.path)!;
    const beforeDeal = fake.store.get(deal.path)!;
    const afterEng = beforeEng.replace('stage: 线索', 'stage: 初聊');
    const afterDeal = beforeDeal.replace('engagement_summary: [主基金 · 线索]', 'engagement_summary: [主基金 · 初聊]');
    fake.store.set(eng.path, afterEng);
    fake.store.set(deal.path, afterDeal);
    fake.store.set('事件/ev-30000000.md', '---\nevent_id: ev-30000000\n---\n半成品\n');
    fake.store.set(JOURNAL_PATH, JSON.stringify({
      created: ['事件/ev-30000000.md'], ...(committed ? { committed: true } : {}),
      modified: [{ path: eng.path, before: beforeEng, after: afterEng }, { path: deal.path, before: beforeDeal, after: afterDeal }],
    }));
    return { fake, deal, eng, beforeEng, beforeDeal, afterEng };
  };

  it('puts the notes back and removes the half-written event', async () => {
    const { fake, deal, eng, beforeEng, beforeDeal } = await crashed();
    await recoverPending(fake.app as never);
    expect(fake.store.get(eng.path)).toBe(beforeEng);
    expect(fake.store.get(deal.path)).toBe(beforeDeal);
    expect(fake.store.has('事件/ev-30000000.md')).toBe(false);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('a committed journal only clears the journal: the save succeeded, nothing is undone', async () => {
    const { fake, eng, afterEng } = await crashed(true);
    await recoverPending(fake.app as never);
    expect(fake.store.get(eng.path)).toBe(afterEng);
    expect(fake.store.has('事件/ev-30000000.md')).toBe(true);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('a note edited by the user after the crash is left alone and reported; the journal is still cleared', async () => {
    const { fake, eng } = await crashed();
    const edited = fake.store.get(eng.path)!.replace('stage: 初聊', 'stage: 深入');
    fake.store.set(eng.path, edited);
    await expect(recoverPending(fake.app as never)).rejects.toThrow(/没有自动还原.*跟进\/eng-11111111\.md/);
    expect(fake.store.get(eng.path)).toBe(edited);
    expect(fake.store.has('事件/ev-30000000.md')).toBe(false);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('with a warn callback the report is delivered without throwing (start-up carries on), and the journal is cleared', async () => {
    const { fake, eng } = await crashed();
    fake.store.set(eng.path, fake.store.get(eng.path)!.replace('stage: 初聊', 'stage: 深入'));
    const warnings: string[] = [];
    await expect(recoverPending(fake.app as never, m => warnings.push(m))).resolves.toBeTypeOf('number');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('跟进/eng-11111111.md');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('a note that was never touched (crash right after the journal was written) is not counted as rolled back', async () => {
    const { fake, deal, eng } = await seed();
    fake.store.set(JOURNAL_PATH, JSON.stringify({ created: [], modified: [
      { path: eng.path, before: fake.store.get(eng.path)!, after: fake.store.get(eng.path)!.replace('stage: 线索', 'stage: 初聊') },
      { path: deal.path, before: fake.store.get(deal.path)!, after: 'x' }] }));
    expect(await recoverPending(fake.app as never)).toBe(0);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('never restores a path outside 跟进/ and 项目/, even if the journal lists it', async () => {
    const { fake } = await seed();
    fake.store.set('设置/基金.md', '原内容');
    fake.store.set(JOURNAL_PATH, JSON.stringify({ created: [], modified: [{ path: '设置/基金.md', before: 'x', after: '原内容' }] }));
    await expect(recoverPending(fake.app as never)).rejects.toThrow('没有做任何还原或删除');
    expect(fake.store.get('设置/基金.md')).toBe('原内容');
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
  });

  it('a journal whose modified entries are malformed is kept and reported', async () => {
    const { fake } = await seed();
    fake.store.set(JOURNAL_PATH, JSON.stringify({ created: [], modified: [{ path: 5 }] }));
    await expect(recoverPending(fake.app as never)).rejects.toThrow('无法读取');
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
  });
});

describe('weekly report with a stage change (WEEK-05)', () => {
  it('saves the report, the event (locked fields), and updates the engagement and summary — all or nothing', async () => {
    const { fake, deal, eng } = await seed();
    const { plan } = await saveReport(fake.app as never, report(deal.id, { toStage: '初聊' }), rng());
    expect(plan.changes).toEqual(['示例项目甲 · 主基金:线索 → 初聊']);
    expect(stageOf(fake, eng.path)).toEqual(['初聊', null, null]);
    expect(fm(fake, deal.path).engagement_summary).toEqual(['主基金 · 初聊']);
    const ev = events(fake).map(p => fm(fake, p))[0]!;
    expect(ev).toMatchObject({ type: '决策', stage_from: '线索', stage_to: '初聊', engagement_id: eng.id });
    expect(String(ev.source)).toContain('周报/2026-W49-作者甲');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
    expect(findStageViolations(new Map(fake.store))).toEqual([]);
  });

  it('the preview lists the change and writes nothing', async () => {
    const { fake, deal } = await seed();
    const before = snapshot(fake);
    const plan = await previewReport(fake.app as never, report(deal.id, { toStage: '初聊' }), rng());
    expect(plan.changes).toEqual(['示例项目甲 · 主基金:线索 → 初聊']);
    expect(snapshot(fake)).toEqual(before);
  });

  it('a skip in the report is refused naming the row, and nothing is written', async () => {
    const { fake, deal } = await seed();
    const before = snapshot(fake);
    await expect(saveReport(fake.app as never, report(deal.id, { toStage: '立项' }), rng())).rejects.toThrow(/第 1 行.*不能跳级/);
    expect(snapshot(fake)).toEqual(before);
  });

  it('a failure while updating the engagement rolls the whole report back', async () => {
    const { fake, deal, eng } = await seed();
    const before = snapshot(fake);
    fake.failOn.process = p => (p === eng.path ? new Error('文件被锁') : undefined);
    await expect(saveReport(fake.app as never, report(deal.id, { toStage: '初聊' }), rng())).rejects.toThrow('文件被锁');
    expect(snapshot(fake)).toEqual(before);
  });

  it('a plain report still writes only events and the report (no edits, no changes line)', async () => {
    const { fake, deal } = await seed();
    const before = snapshot(fake);
    const { plan } = await saveReport(fake.app as never, { author: '作者甲', week: '2026-11-30', rows: [{ dealId: deal.id, type: '进展', text: '见面', day: '2026-12-03' }] }, rng());
    expect(plan).not.toHaveProperty('changes');
    const changed = [...fake.store.keys()].filter(k => before.get(k) !== fake.store.get(k));
    // 跟进与项目笔记只多了派生属性(最近一次、超期起算日),阶段与摘要不动
    expect(changed.sort()).toEqual(['事件/ev-20000000.md', '周报/2026-W49-作者甲.md', '跟进/eng-11111111.md', '项目/示例项目甲.md']);
    const strip = (t: string) => t.split('\n').filter(l => !/^(last_activity|stale_from|stale_next):/.test(l)).join('\n');
    for (const p of ['跟进/eng-11111111.md', '项目/示例项目甲.md']) expect(strip(fake.store.get(p)!)).toBe(strip(before.get(p)!));
    expect(fm(fake, '跟进/eng-11111111.md')).toMatchObject({ last_activity: '2026-12-03', stale_from: '2027-01-03' });
  });
});
