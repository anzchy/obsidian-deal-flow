import { describe, it, expect, beforeEach } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Notice, type Command } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen, createEngagementAndOpen, ensureScaffold, rebuildActivity, saveReport, saveStageDecision } from '../../src/shell/actions';
import { JOURNAL_PATH } from '../../src/shell/journal';
import { parseFrontmatter } from '../../src/core/frontmatter';
import { staleEngagements } from '../../src/core/activity';
import { BOARD_BASE_PATH, STALE_BASE_PATH } from '../../src/core/bases';

// 虚构数据;日期都显式给出,不依赖系统时钟。
const rng = () => { let i = 0; return () => String(30000000 + i++); };
type Fake = ReturnType<typeof makeFakeApp>;
const fm = (fake: Fake, path: string) => parseFrontmatter(fake.store.get(path)!).data;
const seed = async () => {
  const fake = makeFakeApp();
  await ensureScaffold(fake.app as never);
  const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  const { engagement: eng } = await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '主基金' }, () => '11111111', '2026-09-01');
  return { fake, deal, eng };
};
const row = (dealId: string, type: '进展' | '决策' | '待办', day: string, extra: object = {}) => ({ dealId, type, text: '虚构记录', day, ...extra });
const week = (author: string, w: string, rows: object[]) => ({ author, week: w, rows: rows as never });

beforeEach(() => { Notice.reset(); });

describe('a new engagement starts its clock on disk (VIEW-04)', () => {
  it('writes the project link and stale_from = started + 31 days, and the project picks it up', async () => {
    const { fake, deal, eng } = await seed();
    expect(fm(fake, eng.path)).toMatchObject({ deal: '[[项目/示例项目甲]]', stale_from: '2026-10-02' });
    expect(fm(fake, deal.path)).toMatchObject({ stale_from: '2026-10-02', stale_next: '主基金 · 线索' });
  });
});

describe('「最近一次」 updates on disk when events are saved (VIEW-06)', () => {
  it('a 进展 attributed to the engagement updates both notes in the same save', async () => {
    const { fake, deal, eng } = await seed();
    await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-02')]), rng());
    expect(fm(fake, eng.path)).toMatchObject({ last_activity: '2026-12-02', stale_from: '2027-01-02' });
    expect(fm(fake, deal.path)).toMatchObject({ last_activity: '2026-12-02', stale_from: '2027-01-02' });
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('a 待办 does not move 最近一次 nor the stale clock', async () => {
    const { fake, deal, eng } = await seed();
    await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '待办', '2026-12-02')]), rng());
    expect(fm(fake, eng.path).last_activity ?? null).toBeNull();
    expect(fm(fake, eng.path).stale_from).toBe('2026-10-02');
    expect(fm(fake, deal.path).last_activity ?? null).toBeNull();
    expect(staleEngagements(new Map(fake.store), '2026-12-07').map(s => s.engagement.id)).toEqual([eng.id]);
  });

  it('a 仅项目 进展 moves the project 最近一次 but not the engagement clock', async () => {
    const { fake, deal, eng } = await seed();
    await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-02', { engagementId: 'project-only' })]), rng());
    expect(fm(fake, deal.path).last_activity).toBe('2026-12-02');
    expect(fm(fake, eng.path).last_activity ?? null).toBeNull();
    expect(fm(fake, eng.path).stale_from).toBe('2026-10-02');
  });

  it('a stage change (a 决策) resets the clock; an outcome clears stale_from', async () => {
    const { fake, deal, eng } = await seed();
    await saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng());
    expect(fm(fake, eng.path)).toMatchObject({ last_activity: '2026-12-03', stale_from: '2027-01-03' });
    await saveStageDecision(fake.app as never, { engagementId: eng.id, change: { outcome: '观察池' }, author: '作者甲', day: '2026-12-04' }, rng());
    expect(fm(fake, eng.path).stale_from ?? null).toBeNull();
    expect(fm(fake, deal.path).stale_from ?? null).toBeNull();
    expect(fm(fake, deal.path).last_activity).toBe('2026-12-04');
  });

  it('removing a record when editing a saved report recomputes 最近一次 from what is left', async () => {
    const { fake, deal, eng } = await seed();
    await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-01'), row(deal.id, '进展', '2026-12-04')]), rng());
    expect(fm(fake, eng.path).last_activity).toBe('2026-12-04');
    const { loadSavedReport } = await import('../../src/shell/actions');
    const loaded = (await loadSavedReport(fake.app as never, '作者甲', '2026-11-30'))!;
    const keep = loaded.rows.filter(r => r.day === '2026-12-01');
    const removed = loaded.rows.filter(r => r.day === '2026-12-04').map(r => r.eventId!);
    await saveReport(fake.app as never, { author: '作者甲', week: '2026-11-30', rows: keep, base: loaded.snapshot, confirmedRemovals: removed }, rng());
    expect(fm(fake, eng.path).last_activity).toBe('2026-12-01');
    expect(fm(fake, deal.path).last_activity).toBe('2026-12-01');
  });
});

describe('rebuild after events change outside the plugin (VIEW-06「删除事件后能重建」)', () => {
  it('an event deleted in Obsidian: rebuild writes the recomputed values to disk', async () => {
    const { fake, deal, eng } = await seed();
    await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-01'), row(deal.id, '决策', '2026-12-04')]), rng());
    const late = [...fake.store.keys()].find(k => k.startsWith('事件/') && fm(fake, k).day === '2026-12-04')!;
    fake.store.delete(late);
    const r = await rebuildActivity(fake.app as never);
    expect(r).toEqual({ updated: 2, skipped: [] });
    expect(fm(fake, eng.path)).toMatchObject({ last_activity: '2026-12-01', stale_from: '2027-01-01' });
    expect(fm(fake, deal.path).last_activity).toBe('2026-12-01');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
    expect(await rebuildActivity(fake.app as never)).toEqual({ updated: 0, skipped: [] }); // 再跑一次没有要写的
  });

  it('every event deleted: 最近一次 is cleared and the clock falls back to the start date', async () => {
    const { fake, deal, eng } = await seed();
    await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-01')]), rng());
    for (const k of [...fake.store.keys()]) if (k.startsWith('事件/')) fake.store.delete(k);
    await rebuildActivity(fake.app as never);
    expect(fm(fake, eng.path).last_activity ?? null).toBeNull();
    expect(fm(fake, eng.path).stale_from).toBe('2026-10-02');
    expect(fm(fake, deal.path).last_activity ?? null).toBeNull();
  });

  it('fills in the derived fields on notes created before this version (no deal link, no stale_from)', async () => {
    const fake = makeFakeApp({
      '项目/示例项目乙.md': '---\ndeal_id: d-2\nname: 示例项目乙\naliases: []\ntags: [deal]\nengagement_summary: [主基金 · 尽调]\n---\n# 示例项目乙\n',
      '跟进/eng-old.md': '---\nengagement_id: eng-old\ndeal_id: d-2\nfund_id: 主基金\nstage: 尽调\noutcome:\ndrop_reason:\nstarted: 2026-05-01\n---\n旧跟进\n',
    });
    await rebuildActivity(fake.app as never);
    expect(fm(fake, '跟进/eng-old.md')).toMatchObject({ deal: '[[项目/示例项目乙]]', stale_from: '2026-06-01' });
    expect(fake.store.get('跟进/eng-old.md')).toContain('\n---\n旧跟进\n');
  });
});

describe('plugin wiring', () => {
  const boot = async (initial: Record<string, string> = {}) => {
    const fake = makeFakeApp(initial);
    const plugin = new DealFlowPlugin(fake.app as never, {} as never);
    await plugin.onload();
    await fake.runLayoutReady();
    await new Promise(r => setTimeout(r, 15));
    const cmd = (id: string) => (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === id)!;
    return { fake, cmd };
  };

  it('registers the board, stale and rebuild commands', async () => {
    const { cmd } = await boot();
    expect(cmd('open-board').name).toBe('打开跟进看板');
    expect(cmd('open-stale').name).toBe('打开超期未动');
    expect(cmd('rebuild-activity').name).toBe('重建「最近一次」与超期');
  });

  it('startup rebuilds the derived fields from the events on disk', async () => {
    const { fake } = await boot({
      '项目/示例项目乙.md': '---\ndeal_id: d-2\nname: 示例项目乙\naliases: []\ntags: [deal]\nengagement_summary: [主基金 · 尽调]\nlast_activity: 2026-12-01\n---\n# 示例项目乙\n',
      '跟进/eng-old.md': '---\nengagement_id: eng-old\ndeal_id: d-2\nfund_id: 主基金\nstage: 尽调\noutcome:\ndrop_reason:\nstarted: 2026-05-01\nlast_activity: 2026-12-01\n---\n',
      '事件/ev-1.md': '---\nevent_id: ev-1\ndeal_id: d-2\nengagement_id: eng-old\ntype: 进展\nweek: 2026-10-05\nday: 2026-10-06\nauthor: 作者甲\n---\n虚构\n',
    });
    expect(fm(fake, '跟进/eng-old.md')).toMatchObject({ last_activity: '2026-10-06', stale_from: '2026-11-06' });
    expect(fm(fake, '项目/示例项目乙.md')).toMatchObject({ last_activity: '2026-10-06' });
  });

  it('the rebuild command reports how many notes it updated', async () => {
    const { fake, cmd } = await boot();
    fake.store.set('项目/示例项目丙.md', '---\ndeal_id: d-3\nname: 示例项目丙\naliases: []\ntags: [deal]\nengagement_summary: []\n---\n');
    fake.store.set('事件/ev-9.md', '---\nevent_id: ev-9\ndeal_id: d-3\nengagement_id:\ntype: 决策\nweek: 2026-11-30\nday: 2026-12-01\nauthor: 作者甲\n---\n虚构\n');
    await cmd('rebuild-activity').callback!();
    await new Promise(r => setTimeout(r, 15));
    expect(fm(fake, '项目/示例项目丙.md').last_activity).toBe('2026-12-01');
    expect(Notice.messages.some(m => /1 篇/.test(m))).toBe(true);
  });

  it('the open commands open the board and the stale view', async () => {
    const { fake, cmd } = await boot();
    await cmd('open-board').callback!();
    await cmd('open-stale').callback!();
    await new Promise(r => setTimeout(r, 15));
    expect(fake.opened).toEqual(expect.arrayContaining([BOARD_BASE_PATH, STALE_BASE_PATH]));
  });
});
