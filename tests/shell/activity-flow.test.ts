import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import DealFlowPlugin from '../../src/main';
import { Notice, type Command } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen, createEngagementAndOpen, describeRebuild, stageDecisionNotices, ensureScaffold, loadSavedReport, rebuildActivity, saveReport, saveStageDecision } from '../../src/shell/actions';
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
  fake.store.set('设置/基金.md', '---\nfunds: [主基金, 专项基金]\n---\n');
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
    expect(r).toEqual({ updated: 2, skipped: [], conflicts: [], attribution: [] });
    expect(fm(fake, eng.path)).toMatchObject({ last_activity: '2026-12-01', stale_from: '2027-01-01' });
    expect(fm(fake, deal.path).last_activity).toBe('2026-12-01');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
    expect(await rebuildActivity(fake.app as never)).toMatchObject({ updated: 0 }); // 再跑一次没有要写的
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

describe('new engagement on a project that already has events (audit F1)', () => {
  it('keeps the project 最近一次 and the first engagement clock; the new one starts at its start date', async () => {
    const { fake, deal, eng } = await seed();
    await saveReport(fake.app as never, week('作者甲', '2026-11-30', [
      row(deal.id, '进展', '2026-12-02'),
      row(deal.id, '决策', '2026-12-03', { engagementId: 'project-only' }),
    ]), rng());
    const firstBefore = fake.store.get(eng.path)!;
    const { engagement: second } = await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '专项基金' }, () => '22222222', '2026-12-05');
    expect(fm(fake, deal.path)).toMatchObject({ last_activity: '2026-12-03', stale_from: '2027-01-02', stale_next: '主基金 · 线索' });
    expect(fm(fake, deal.path).engagement_summary).toEqual(['主基金 · 线索', '专项基金 · 线索']);
    expect(fake.store.get(eng.path)).toBe(firstBefore); // 原跟进一个字节都不动
    expect(fm(fake, second.path)).toMatchObject({ deal: '[[项目/示例项目甲]]', stale_from: '2027-01-05' });
  });
});

describe('new engagement writes the project note once, all or nothing (audit F2)', () => {
  it('all project-note keys go in a single write', async () => {
    const { fake } = await seed();
    const fresh = await createDealAndOpen(fake.app as never, { name: '示例项目乙' }, () => 'b2c3d4e5');
    let writes = 0;
    fake.failOn.process = p => { if (p === fresh.path) writes++; return undefined; };
    await createEngagementAndOpen(fake.app as never, { dealId: fresh.id, fund: '专项基金' }, () => '22222222', '2026-12-05');
    // 摘要、超期起算日、最早超期的那条:三个键,一次写入
    expect(fm(fake, fresh.path)).toMatchObject({ engagement_summary: ['专项基金 · 线索'], stale_from: '2027-01-05', stale_next: '专项基金 · 线索' });
    expect(writes).toBe(1);
  });

  it('when the project-note write fails, the new engagement is removed and the project note is byte-for-byte unchanged', async () => {
    const { fake, deal } = await seed();
    const before = new Map(fake.store);
    fake.failOn.process = p => (p === deal.path ? new Error('磁盘写入失败(虚构)') : undefined);
    await expect(createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '专项基金' }, () => '22222222', '2026-12-05')).rejects.toThrow('磁盘写入失败');
    expect(new Map(fake.store)).toEqual(before);
  });
});

describe('derived values are protected while writing (audit M1)', () => {
  it('an event added elsewhere during a weekly save cancels it and rolls back; nothing half-written', async () => {
    const { fake, deal, eng } = await seed();
    const before = new Map(fake.store);
    // 写到跟进笔记的那一刻,同步塞进一条新的进展(虚构):派生值依据的快照已经过时
    fake.failOn.process = p => {
      if (p === eng.path && !fake.store.has('事件/ev-sync.md')) {
        // 不发 vault 事件:监听器看不到,只能靠提交前按磁盘重算派生值发现
        fake.store.set('事件/ev-sync.md', `---\nevent_id: ev-sync\ndeal_id: ${deal.id}\nengagement_id: ${eng.id}\ntype: 进展\nweek: 2026-11-30\nday: 2026-12-05\nauthor: 作者乙\n---\n同步来的\n`);
      }
      return undefined;
    };
    await expect(saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-02')]), rng())).rejects.toThrow(/对不上.*已取消/);
    fake.store.delete('事件/ev-sync.md');
    expect(new Map(fake.store)).toEqual(before);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('any other change in the watched folders during the save (seen by the watcher) cancels it too', async () => {
    const { fake, deal, eng } = await seed();
    const before = new Map(fake.store);
    // 一条待办不改变任何派生值,重算发现不了;监听器看得到
    fake.failOn.process = p => {
      if (p === eng.path && !fake.store.has('事件/ev-todo.md')) {
        fake.store.set('事件/ev-todo.md', `---\nevent_id: ev-todo\ndeal_id: ${deal.id}\nengagement_id: ${eng.id}\ntype: 待办\nweek: 2026-11-30\nday: 2026-12-05\nauthor: 作者乙\n---\n虚构\n`);
        fake.emit('create', '事件/ev-todo.md');
      }
      return undefined;
    };
    await expect(saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-02')]), rng())).rejects.toThrow(/被别处改动、新增或移走/);
    fake.store.delete('事件/ev-todo.md');
    expect(new Map(fake.store)).toEqual(before);
  });

  it('a derived key changed by someone else between planning and writing cancels the stage change (guard)', async () => {
    const { fake, eng } = await seed();
    const real = fake.app.vault.read;
    let once = false;
    fake.app.vault.read = (async (f: { path: string }) => {
      const c = await real(f as never);
      if (!once && f.path === eng.path && new Error().stack!.includes('writeAtomicallyUnlocked')) {
        once = true;
        fake.store.set(eng.path, c.replace('stale_from: 2026-10-02', 'stale_from: 2026-10-09'));
        return fake.store.get(eng.path)!;
      }
      return c;
    }) as never;
    await expect(saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng())).rejects.toThrow(/被改动过/);
    fake.app.vault.read = real;
    expect(fm(fake, eng.path).stage).toBe('线索');
  });

  it('rebuild retries on a fresh snapshot when something changes underneath it', async () => {
    const { fake, deal, eng } = await seed();
    await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-01')]), rng());
    for (const k of [...fake.store.keys()]) if (k.startsWith('事件/')) fake.store.delete(k);
    let injected = false;
    fake.failOn.process = p => {
      if (!injected && p === eng.path) {
        injected = true;
        fake.store.set('事件/ev-late.md', `---\nevent_id: ev-late\ndeal_id: ${deal.id}\nengagement_id: ${eng.id}\ntype: 决策\nweek: 2026-11-30\nday: 2026-12-04\nauthor: 作者乙\n---\n虚构\n`);
        fake.emit('create', '事件/ev-late.md');
      }
      return undefined;
    };
    await rebuildActivity(fake.app as never);
    expect(fm(fake, eng.path).last_activity).toBe('2026-12-04');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
});

describe('weekly save tells the user about notes it could not update (audit M3)', () => {
  it('an engagement note with mixed line endings: the save goes through and the warning names it', async () => {
    const { fake, deal, eng } = await seed();
    fake.store.set(eng.path, fake.store.get(eng.path)!.replace('\nstage:', '\r\nstage:'));
    const before = fake.store.get(eng.path)!;
    const { warnings } = await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-02')]), rng());
    expect(warnings.join('\n')).toContain(eng.path);
    expect(fake.store.get(eng.path)).toBe(before);
    expect(fm(fake, deal.path).last_activity).toBe('2026-12-02');
  });
});

describe('editing a saved report recomputes from what changed (low)', () => {
  const edit = async (fake: Fake, change: (r: Record<string, unknown>) => Record<string, unknown>) => {
    const loaded = (await loadSavedReport(fake.app as never, '作者甲', '2026-11-30'))!;
    await saveReport(fake.app as never, { author: '作者甲', week: '2026-11-30', rows: loaded.rows.map(r => change(r as never)) as never, base: loaded.snapshot }, rng());
  };
  it('进展 → 待办 clears 最近一次', async () => {
    const { fake, deal, eng } = await seed();
    await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-02')]), rng());
    await edit(fake, r => ({ ...r, type: '待办' }));
    expect(fm(fake, eng.path).last_activity ?? null).toBeNull();
    expect(fm(fake, eng.path).stale_from).toBe('2026-10-02');
    expect(fm(fake, deal.path).last_activity ?? null).toBeNull();
  });
  it('a different day moves 最近一次', async () => {
    const { fake, deal, eng } = await seed();
    await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-02')]), rng());
    await edit(fake, r => ({ ...r, day: '2026-12-05' }));
    expect(fm(fake, eng.path).last_activity).toBe('2026-12-05');
  });
  it('attribution changed to 仅项目 releases the engagement clock', async () => {
    const { fake, deal, eng } = await seed();
    await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-02')]), rng());
    await edit(fake, r => ({ ...r, engagementId: 'project-only' }));
    expect(fm(fake, eng.path).last_activity ?? null).toBeNull();
    expect(fm(fake, deal.path).last_activity).toBe('2026-12-02');
  });
  it('moved to another project: both projects are recomputed', async () => {
    const { fake, deal } = await seed();
    const other = await createDealAndOpen(fake.app as never, { name: '示例项目乙' }, () => 'b2c3d4e5');
    await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-02', { engagementId: 'project-only' })]), rng());
    await edit(fake, r => ({ ...r, dealId: other.id, engagementId: 'project-only' }));
    expect(fm(fake, deal.path).last_activity ?? null).toBeNull();
    expect(fm(fake, other.path).last_activity).toBe('2026-12-02');
  });
});

describe('rebuild report text (low)', () => {
  it('lists updated count, skipped notes, skipped keys and attribution conflicts', () => {
    const msg = describeRebuild({ updated: 2, skipped: ['跟进/eng-x.md'], conflicts: [{ path: '项目/甲.md', key: 'last_activity', reason: 'x' }], attribution: [{ eventPath: '事件/ev-1.md', engagementId: 'eng-a', eventDealId: 'd-2', engagementDealIds: ['d-1'] }] })!;
    expect(msg).toContain('更新 2 篇');
    expect(msg).toContain('跟进/eng-x.md');
    expect(msg).toContain('项目/甲.md 的 last_activity');
    expect(msg).toContain('事件/ev-1.md');
    expect(describeRebuild({ updated: 0, skipped: [], conflicts: [], attribution: [] })).toBeNull();
  });
});

describe('opening a view that is not the managed template warns first (audit M2)', () => {
  it('a user board grouped by stage: a warning is shown, the file is opened unchanged', async () => {
    const userBoard = 'filters:\n  and:\n    - file.inFolder("跟进")\nviews:\n  - type: kanban\n    name: 我的看板\n    groupBy:\n      property: note.stage\n';
    const fake = makeFakeApp({ [BOARD_BASE_PATH]: userBoard });
    const plugin = new DealFlowPlugin(fake.app as never, {} as never);
    await plugin.onload();
    await fake.runLayoutReady();
    await new Promise(r => setTimeout(r, 15));
    Notice.reset();
    await (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'open-board')!.callback!();
    await new Promise(r => setTimeout(r, 15));
    expect(Notice.messages.join('\n')).toMatch(/不是插件的受管版本.*拖动卡片/);
    expect(fake.store.get(BOARD_BASE_PATH)).toBe(userBoard);
    expect(fake.opened).toContain(BOARD_BASE_PATH);
  });

  it('the managed board opens without a warning', async () => {
    const fake = makeFakeApp();
    const plugin = new DealFlowPlugin(fake.app as never, {} as never);
    await plugin.onload();
    await fake.runLayoutReady();
    await new Promise(r => setTimeout(r, 15));
    Notice.reset();
    await (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'open-board')!.callback!();
    await new Promise(r => setTimeout(r, 15));
    expect(Notice.messages.filter(m => /受管版本/.test(m))).toEqual([]);
  });

  it('after Obsidian rewrote the board and the stale view (real-device r3 samples), opening them again does not warn', async () => {
    const fake = makeFakeApp();
    const plugin = new DealFlowPlugin(fake.app as never, {} as never);
    await plugin.onload();
    await fake.runLayoutReady();
    await new Promise(r => setTimeout(r, 15));
    const sample = (name: string) => readFileSync(new URL(`../fixtures/bases-rewritten-by-obsidian/${name}`, import.meta.url), 'utf8');
    fake.store.set(BOARD_BASE_PATH, sample('board.base'));
    fake.store.set(STALE_BASE_PATH, sample('stale.base'));
    Notice.reset();
    for (const id of ['open-board', 'open-stale', 'open-board']) {
      await (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === id)!.callback!();
      await new Promise(r => setTimeout(r, 15));
    }
    expect(Notice.messages.filter(m => /受管版本/.test(m))).toEqual([]);
    expect(fake.opened.filter(p => p === BOARD_BASE_PATH || p === STALE_BASE_PATH)).toHaveLength(3);
  });
});

describe('start-up reads only what it needs (audit M7)', () => {
  it('does not read weekly reports at start-up', async () => {
    const fake = makeFakeApp({ '周报/2026-W49-作者甲.md': '---\ntype: weekly\n---\n虚构\n' });
    const read: string[] = [];
    const real = fake.app.vault.read;
    fake.app.vault.read = (async (f: { path: string }) => { read.push(f.path); return real(f as never); }) as never;
    const plugin = new DealFlowPlugin(fake.app as never, {} as never);
    await plugin.onload();
    await fake.runLayoutReady();
    await new Promise(r => setTimeout(r, 15));
    expect(read.filter(p => p.startsWith('周报/'))).toEqual([]);
  });
  it('ensureScaffold only checks that its target paths exist; it reads no note (audit r2 M3)', async () => {
    const { fake } = await seed();
    const read: string[] = [];
    const real = fake.app.vault.read;
    fake.app.vault.read = (async (f: { path: string }) => { read.push(f.path); return real(f as never); }) as never;
    fake.store.delete('视图/跟进看板.base');
    const n = await ensureScaffold(fake.app as never);
    expect(n).toBe(1);
    expect(fake.store.has('视图/跟进看板.base')).toBe(true);
    expect(read).toEqual([]);
  });
});

describe('a brand-new vault: the first save creates the 事件 folder and must not cancel itself (audit r2 H1)', () => {
  const fresh = async () => {
    const fake = makeFakeApp();
    await ensureScaffold(fake.app as never);
    const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
    const { engagement: eng } = await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '主基金' }, () => '11111111', '2026-09-01');
    expect(fake.folders.has('事件')).toBe(false); // 前提:还没有事件目录
    return { fake, deal, eng };
  };
  it('first weekly report saves', async () => {
    const { fake, deal, eng } = await fresh();
    const { warnings } = await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-02')]), rng());
    expect(warnings).toEqual([]);
    expect([...fake.store.keys()].filter(k => k.startsWith('事件/'))).toHaveLength(1);
    expect(fm(fake, eng.path).last_activity).toBe('2026-12-02');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
  it('first stage change saves', async () => {
    const { fake, eng } = await fresh();
    const msg = await saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng());
    expect(msg).toEqual({ summary: '示例项目甲 · 主基金:线索 → 初聊', warnings: [] });
    expect(fm(fake, eng.path)).toMatchObject({ stage: '初聊', last_activity: '2026-12-03' });
  });
  it('a folder created by someone else in the watched area still cancels (the exemption is only for our own folders)', async () => {
    const { fake, deal, eng } = await fresh();
    fake.failOn.process = p => { if (p === eng.path && !fake.folders.has('事件/别处')) { fake.folders.add('事件/别处'); fake.emit('create', '事件/别处'); } return undefined; };
    await expect(saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '进展', '2026-12-02')]), rng())).rejects.toThrow(/被别处改动、新增或移走/);
  });
});

describe('engagement_summary goes through the same ownership checks; guards are kept (audit r2 M1)', () => {
  // 用户把项目笔记上的 engagement_summary 写成了自己的备注(不是插件写的列表)
  const own = (fake: Fake, dealPath: string): string => {
    const c = fake.store.get(dealPath)!.replace(/engagement_summary:[^\n]*(\n[ \t]+-[^\n]*)*/, 'engagement_summary: 我自己写的备注');
    fake.store.set(dealPath, c);
    return c;
  };
  const strip = (c: string): string => c.split('\n').filter(l => !/^(last_activity|stale_from|stale_next):/.test(l)).join('\n');
  const count = (c: string): number => c.split('\n').filter(l => l.startsWith('engagement_summary:')).length;

  it('new engagement: the user value stays, it is reported, no duplicate key', async () => {
    const { fake, deal } = await seed();
    const before = own(fake, deal.path);
    const { warnings } = await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '专项基金' }, () => '22222222', '2026-09-05');
    const after = fake.store.get(deal.path)!;
    expect(fm(fake, deal.path).engagement_summary).toBe('我自己写的备注');
    expect(count(after)).toBe(1);
    expect(strip(after)).toBe(strip(before));
    expect(warnings.join('\n')).toMatch(/engagement_summary/);
  });

  it('standalone stage change: the user value stays and the warning is reported separately', async () => {
    const { fake, deal, eng } = await seed();
    const before = own(fake, deal.path);
    const r = await saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng());
    expect(r.summary).toBe('示例项目甲 · 主基金:线索 → 初聊');
    expect(r.warnings.join('\n')).toMatch(/engagement_summary/);
    expect(fm(fake, eng.path).stage).toBe('初聊');
    const after = fake.store.get(deal.path)!;
    expect(count(after)).toBe(1);
    expect(strip(after)).toBe(strip(before));
  });

  it('stage change inside a weekly report: the user value stays and it is reported', async () => {
    const { fake, deal, eng } = await seed();
    const before = own(fake, deal.path);
    const { warnings } = await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '决策', '2026-12-03', { stage: { toStage: '初聊' } })]), rng());
    expect(warnings.join('\n')).toMatch(/engagement_summary/);
    expect(fm(fake, eng.path).stage).toBe('初聊');
    const after = fake.store.get(deal.path)!;
    expect(count(after)).toBe(1);
    expect(strip(after)).toBe(strip(before));
  });

  it('a plugin-shaped summary is still updated by all three entry points', async () => {
    const { fake, deal, eng } = await seed();
    await saveStageDecision(fake.app as never, { engagementId: eng.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, rng());
    expect(fm(fake, deal.path).engagement_summary).toEqual(['主基金 · 初聊']);
    await saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '决策', '2026-12-04', { stage: { toStage: '深入' } })]), rng());
    expect(fm(fake, deal.path).engagement_summary).toEqual(['主基金 · 深入']);
    await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '专项基金' }, () => '22222222', '2026-12-05');
    expect(fm(fake, deal.path).engagement_summary).toEqual(['主基金 · 深入', '专项基金 · 线索']);
  });

  it('new engagement: the project note changed between reading and writing is not overwritten; the new note is removed', async () => {
    const { fake, deal } = await seed();
    const changed = fake.store.get(deal.path)!.replaceAll('主基金 · 线索', '主基金 · 初聊'); // 别处(同步)改了摘要
    expect(changed).not.toBe(fake.store.get(deal.path));
    fake.failOn.create = p => { if (p.startsWith('跟进/')) fake.externalWrite(deal.path, changed); return undefined; };
    await expect(createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '专项基金' }, () => '22222222', '2026-09-05')).rejects.toThrow(/被改动过/);
    expect(fake.store.get(deal.path)).toBe(changed);
    expect(fake.store.has('跟进/eng-22222222.md')).toBe(false);
  });
});

describe('stage-change warnings get their own notice (audit r2 low)', () => {
  it('the success notice is only the summary; the warning is a separate 15-second notice', () => {
    expect(stageDecisionNotices('示例项目甲 · 主基金:线索 → 初聊', [])).toEqual([{ message: '已记录:示例项目甲 · 主基金:线索 → 初聊' }]);
    expect(stageDecisionNotices('示例项目甲 · 主基金:线索 → 初聊', ['有 1 个属性已被你自己使用', '另一条'])).toEqual([
      { message: '已记录:示例项目甲 · 主基金:线索 → 初聊' },
      { message: '有 1 个属性已被你自己使用\n另一条', timeout: 15000 },
    ]);
  });
  it('the change-stage command uses it', async () => {
    const src = await import('node:fs').then(fs => fs.readFileSync('src/main.ts', 'utf8'));
    expect(src).toMatch(/for \(const n of stageDecisionNotices\(summary, warnings\)\) new Notice\(n\.message, n\.timeout\)/);
  });
});

describe('the last check before the commit marker runs even when there are no derived edits (audit r2 M2)', () => {
  it('a weekly save with only a 待办 (no derived patches): a change elsewhere at the very last moment cancels and rolls back', async () => {
    const { fake, deal, eng } = await seed();
    const before = new Map(fake.store);
    fake.failOn.process = p => { if (p === JOURNAL_PATH) fake.externalWrite(`${eng.path}`, fake.store.get(eng.path)! + '\n别处追加的一行\n'); return undefined; };
    await expect(saveReport(fake.app as never, week('作者甲', '2026-11-30', [row(deal.id, '待办', '2026-12-02')]), rng())).rejects.toThrow(/被别处改动、新增或移走/);
    expect([...fake.store.keys()].filter(k => k.startsWith('事件/') || k.startsWith('周报/'))).toEqual([...before.keys()].filter(k => k.startsWith('事件/') || k.startsWith('周报/')));
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
});
