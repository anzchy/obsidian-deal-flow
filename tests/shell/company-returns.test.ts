import { describe, it, expect } from 'vitest';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen, createEngagementAndOpen, ensureScaffold, saveReport, saveStageDecision } from '../../src/shell/actions';
import { parseFrontmatter } from '../../src/core/frontmatter';
import { findStageViolations } from '../../src/core/stages';
import { engagementLabels, listEngagements } from '../../src/core/engagements';
import { EVENT_BASE_PATH } from '../../src/core/bases';
import { parseBaseYaml } from '../../src/core/base-yaml';
import { FUNDS_PATH } from '../../src/core/funds';

// ENG-05:同一公司再来了。全部用虚构数据;「今天」一律注入。
type Fake = ReturnType<typeof makeFakeApp>;
const rng = (start: number) => { let i = 0; return () => String(start + i++); };
const fm = (fake: Fake, path: string) => parseFrontmatter(fake.store.get(path)!).data;
const eventPaths = (fake: Fake) => [...fake.store.keys()].filter(k => k.startsWith('事件/')).sort();
const bytesOf = (fake: Fake, paths: readonly string[]) => new Map(paths.map(p => [p, fake.store.get(p)]));

const seed = async () => {
  const fake = makeFakeApp();
  await ensureScaffold(fake.app as never);
  fake.store.set(FUNDS_PATH, fake.store.get(FUNDS_PATH)!.replace(/funds:.*\n/, 'funds: [主基金, 专项基金A]\n'));
  const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  return { fake, deal };
};
const newEng = async (fake: Fake, dealId: string, fund: string, id: string, today: string) =>
  (await createEngagementAndOpen(fake.app as never, { dealId, fund }, () => id, today)).engagement;
const drop = (fake: Fake, engagementId: string, reason: string, day: string, seedN: number) =>
  saveStageDecision(fake.app as never, { engagementId, change: { outcome: '放弃', reason }, author: '作者甲', day }, rng(seedN));

/** 有一条已放弃跟进的项目(先推进到初聊,再放弃),返回旧跟进与当时的决策事件。 */
const droppedOnce = async () => {
  const { fake, deal } = await seed();
  const old = await newEng(fake, deal.id, '主基金', '11111111', '2026-10-01');
  await saveStageDecision(fake.app as never, { engagementId: old.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-10-08' }, rng(30000000));
  await drop(fake, old.id, '估值过高,团队尚未验证', '2026-10-20', 31000000);
  return { fake, deal, old, oldEvents: eventPaths(fake) };
};

describe('ENG-05: a dropped company comes back', () => {
  it('a new engagement leaves the dropped one byte-for-byte unchanged and starts at 线索', async () => {
    const { fake, deal, old, oldEvents } = await droppedOnce();
    expect(fm(fake, old.path)).toMatchObject({ outcome: '放弃', drop_reason: '估值过高,团队尚未验证', stage: null, last_activity: '2026-10-20' });
    // 旧跟进笔记的派生值已经过期(手改或同步留下的),且用 CRLF:新建跟进只算新跟进与项目,旧笔记一个字节都不能被重写(Codex r1 M)
    fake.store.set(old.path, fake.store.get(old.path)!.replace('last_activity: 2026-10-20', 'last_activity: 2026-01-01').replace(/\n/g, '\r\n'));
    expect(fm(fake, old.path).last_activity).toBe('2026-01-01');
    const before = bytesOf(fake, [old.path, ...oldEvents]);

    const again = await newEng(fake, deal.id, '主基金', '22222222', '2026-12-01');

    expect(bytesOf(fake, [old.path, ...oldEvents])).toEqual(before);
    expect(again.stage).toBe('线索');
    expect(fm(fake, again.path)).toMatchObject({ deal_id: deal.id, fund_id: '主基金', stage: '线索', outcome: null, drop_reason: null, started: '2026-12-01' });
    expect(fm(fake, deal.path).engagement_summary).toEqual(['主基金 · 放弃', '主基金 · 线索']);
    expect(findStageViolations(fake.store)).toEqual([]);
  });

  it('the project timeline keeps the earlier decision events (it filters by project, not by engagement)', async () => {
    const { fake, deal, old, oldEvents } = await droppedOnce();
    await newEng(fake, deal.id, '主基金', '22222222', '2026-12-01');
    const decisions = oldEvents.map(p => fm(fake, p));
    expect(decisions.map(d => [d.type, d.engagement_id, d.deal_id])).toEqual([
      ['决策', old.id, deal.id], ['决策', old.id, deal.id],
    ]);
    expect(decisions.map(d => [d.stage_from, d.stage_to, d.outcome, d.reason])).toEqual([
      ['线索', '初聊', null, null], ['初聊', null, '放弃', '估值过高,团队尚未验证'],
    ]);
    // 解析视图文件:全局过滤只有「事件目录」与「这个项目」两条,视图自己没有任何过滤(Codex r1 M:比如追加 note.outcome.isEmpty() 会藏起放弃的决策)
    const timeline = parseBaseYaml(fake.store.get(EVENT_BASE_PATH)!) as { filters: unknown; views: Array<Record<string, unknown>> };
    expect(timeline.filters).toEqual({ and: ['file.inFolder("事件")', 'deal_id == this.deal_id'] });
    expect(timeline.views.length).toBeGreaterThan(0);
    for (const v of timeline.views) expect(v).not.toHaveProperty('filters');
    // 项目笔记确实内嵌了这个视图(`this` 就是项目笔记)
    expect(fake.store.get(deal.path)).toContain('![[事件.base]]');
  });

  it('a weekly-report row for the project goes to the new engagement automatically; the dropped one is untouched', async () => {
    const { fake, deal, old, oldEvents } = await droppedOnce();
    const again = await newEng(fake, deal.id, '主基金', '22222222', '2026-12-01');
    const before = bytesOf(fake, [old.path, ...oldEvents]);
    await saveReport(fake.app as never, { author: '作者甲', week: '2026-11-30', rows: [{ dealId: deal.id, type: '进展', text: '创始人回来重新沟通', day: '2026-12-02' }] }, rng(40000000));
    const added = eventPaths(fake).filter(p => !oldEvents.includes(p));
    expect(added).toHaveLength(1);
    expect(fm(fake, added[0]!)).toMatchObject({ deal_id: deal.id, engagement_id: again.id });
    expect(bytesOf(fake, [old.path, ...oldEvents])).toEqual(before);
  });

  it('dropped twice and back a third time: both old outcomes and reasons stay, the newest is the only attributable one', async () => {
    const { fake, deal, old, oldEvents } = await droppedOnce();
    const second = await newEng(fake, deal.id, '主基金', '22222222', '2026-10-01'); // 与第一条同一天开始:只能靠短 ID 区分
    await drop(fake, second.id, '赛道竞争加剧', '2026-11-15', 32000000);
    const snapshot = bytesOf(fake, [old.path, second.path, ...eventPaths(fake)]);
    const third = await newEng(fake, deal.id, '主基金', '33333333', '2026-12-01');
    expect(bytesOf(fake, [...snapshot.keys()])).toEqual(snapshot);
    expect(fm(fake, old.path).drop_reason).toBe('估值过高,团队尚未验证');
    expect(fm(fake, second.path).drop_reason).toBe('赛道竞争加剧');
    expect(fm(fake, third.path)).toMatchObject({ stage: '线索', outcome: null });
    expect(oldEvents.every(p => fake.store.has(p))).toBe(true);
    // 两条同基金、同一天开始的「放弃」:按现有规则追加开始日期与完整短 ID,两条才分得开(Codex r1 M / Gemini high)
    const labels = engagementLabels(listEngagements(fake.store).filter(e => e.dealId === deal.id));
    expect(labels).toEqual({
      [old.id]: '主基金 · 放弃 · 2026-10-01 · 11111111',
      [second.id]: '主基金 · 放弃 · 2026-10-01 · 22222222',
      [third.id]: '主基金 · 线索',
    });
    await saveReport(fake.app as never, { author: '作者甲', week: '2026-11-30', rows: [{ dealId: deal.id, type: '进展', text: '第三次接触', day: '2026-12-02' }] }, rng(41000000));
    const latest = eventPaths(fake).filter(p => !snapshot.has(p));
    expect(latest.map(p => fm(fake, p).engagement_id)).toEqual([third.id]);
    expect(findStageViolations(fake.store)).toEqual([]);
  });

  it('an invested company returning for another fund: the 已投 engagement is untouched and a report row must choose', async () => {
    const { fake, deal } = await seed();
    const invested = await newEng(fake, deal.id, '主基金', '11111111', '2026-09-01');
    await saveStageDecision(fake.app as never, { engagementId: invested.id, change: { outcome: '已投' }, author: '作者甲', day: '2026-09-30' }, rng(30000000));
    const before = bytesOf(fake, [invested.path, ...eventPaths(fake)]);
    const other = await newEng(fake, deal.id, '专项基金A', '22222222', '2026-12-01');
    expect(bytesOf(fake, [...before.keys()])).toEqual(before);
    expect(fm(fake, other.path)).toMatchObject({ fund_id: '专项基金A', stage: '线索', outcome: null });
    // 已投(投后)仍可归属,所以有两条可归属跟进:不自动归,必须选(WEEK-04 现有规则)
    const row = { dealId: deal.id, type: '进展' as const, text: '新一轮沟通', day: '2026-12-02' };
    await expect(saveReport(fake.app as never, { author: '作者甲', week: '2026-11-30', rows: [row] }, rng(40000000))).rejects.toThrow(/请选跟进或「仅项目」/);
    await saveReport(fake.app as never, { author: '作者甲', week: '2026-11-30', rows: [{ ...row, engagementId: other.id }] }, rng(40000000));
    const added = eventPaths(fake).filter(p => !before.has(p));
    expect(added.map(p => fm(fake, p).engagement_id)).toEqual([other.id]);
    expect(bytesOf(fake, [invested.path])).toEqual(new Map([[invested.path, before.get(invested.path)]]));
  });

  it('the new engagement may only use a fund from the controlled list (ENG-06), and a refusal changes nothing', async () => {
    const { fake, deal } = await droppedOnce();
    const before = new Map(fake.store);
    await expect(newEng(fake, deal.id, '不在列表里的基金', '22222222', '2026-12-01')).rejects.toThrow();
    expect(fake.store).toEqual(before);
  });
});
