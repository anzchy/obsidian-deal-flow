import { describe, it, expect, beforeEach } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Modal, Notice, TFile, type Command, type FakeEl } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { BaselineModal } from '../../src/shell/BaselineModal';
import { acceptStageBaseline, createDealAndOpen, registerFolder, saveStageDecision } from '../../src/shell/actions';
import { CommitPendingError, JOURNAL_PATH, recoverPending } from '../../src/shell/journal';
import { WritesPausedError, blockWrites, unblockWrites } from '../../src/shell/lock';
import { isStagePath } from '../../src/shell/vault-port';
import { baselineCandidates, candidateKey, findStageViolations, type BaselineCandidate } from '../../src/core/stages';
import { parseFrontmatter } from '../../src/core/frontmatter';

beforeEach(() => { Notice.reset(); Modal.instances.length = 0; });
const tick = () => new Promise(r => setTimeout(r, 0));
const texts = (sel: FakeEl) => sel.children.map(c => c.text);
const deal = (id: string, name: string) => [`项目/${name}.md`, `---\ndeal_id: ${id}\nname: ${name}\naliases: []\ntags: [deal]\nengagement_summary: []\n---\n# ${name}\n`] as const;
const eng = (id: string, dealId: string, stage: string) =>
  [`跟进/${id}.md`, `---\nengagement_id: ${id}\ndeal_id: ${dealId}\nfund_id: 主基金\nstage: ${stage}\noutcome:\ndrop_reason:\nstarted: 2026-11-01\n---\n跟进\n`] as const;
const legacy = () => Object.fromEntries([deal('d-1', '示例项目甲'), deal('d-2', '示例项目乙'), eng('eng-a', 'd-1', '尽调'), eng('eng-b', 'd-2', '初聊')]);
const snapshot = (f: ReturnType<typeof makeFakeApp>) => new Map(f.store);
/** 与界面一样:弹窗里看到的候选(此刻的快照),再按 ID 取出用户选的 */
const shown = (f: ReturnType<typeof makeFakeApp>, ...ids: string[]): BaselineCandidate[] => {
  const all = baselineCandidates(new Map(f.store));
  return ids.map(id => all.find(c => c.engagement.id === id) ?? ({ engagement: { id, dealId: 'd-?', fund: '', stage: null, outcome: null, started: '', path: `跟进/${id}.md` }, label: '', problem: '', absorbedEventIds: [], dealId: '', dropReason: null, baseline: null, baselineEvents: null, noteText: '', eventTexts: [] }));
};

describe('acceptStageBaseline', () => {
  it('records the current states as the starting points, writing nothing else, and the check goes quiet', async () => {
    const fake = makeFakeApp(legacy());
    const before = snapshot(fake);
    expect(await acceptStageBaseline(fake.app as never, shown(fake, 'eng-a', 'eng-b'))).toBe(2);
    const changed = [...fake.store.keys()].filter(k => before.get(k) !== fake.store.get(k)).sort();
    expect(changed).toEqual(['跟进/eng-a.md', '跟进/eng-b.md']);
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data).toMatchObject({ stage: '尽调', stage_baseline: '尽调' });
    expect(findStageViolations(new Map(fake.store))).toEqual([]);
    expect([...fake.store.keys()].filter(k => k.startsWith('事件/'))).toEqual([]);        // 不产生事件
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('after accepting, ordinary stage changes keep working and stay consistent', async () => {
    const fake = makeFakeApp(legacy());
    await acceptStageBaseline(fake.app as never, shown(fake, 'eng-a'));
    await saveStageDecision(fake.app as never, { engagementId: 'eng-a', change: { toStage: '投决' }, author: '作者甲', day: '2026-12-03' }, () => '60000000');
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data.stage).toBe('投决');
    expect(findStageViolations(new Map(fake.store)).map(v => v.engagementId)).toEqual(['eng-b']); // 只剩没确认的那条
  });

  it('refuses an engagement that is already consistent, and writes nothing', async () => {
    const fake = makeFakeApp({ ...legacy(), ...Object.fromEntries([eng('eng-c', 'd-1', '线索')]) });
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, shown(fake, 'eng-c'))).rejects.toThrow('不需要记作起点');
    expect(snapshot(fake)).toEqual(before);
  });

  it('refuses data that is itself invalid, so a baseline cannot hide it', async () => {
    const fake = makeFakeApp({ ...legacy(), ...Object.fromEntries([eng('eng-x', 'd-1', '终面')]) });
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, shown(fake, 'eng-x'))).rejects.toThrow('数据本身有问题');
    expect(snapshot(fake)).toEqual(before);
  });

  it('all or nothing: one bad id in the batch means no note is touched', async () => {
    const fake = makeFakeApp(legacy());
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, shown(fake, 'eng-a', 'eng-nope'))).rejects.toThrow();
    expect(snapshot(fake)).toEqual(before);
  });

  it('rejects an empty selection', async () => {
    const fake = makeFakeApp(legacy());
    await expect(acceptStageBaseline(fake.app as never, [])).rejects.toThrow('没有选中');
  });

  it('a failure while writing the second note puts the first one back', async () => {
    const fake = makeFakeApp(legacy());
    const before = snapshot(fake);
    fake.failOn.process = p => (p === '跟进/eng-b.md' ? new Error('文件被锁') : undefined);
    await expect(acceptStageBaseline(fake.app as never, shown(fake, 'eng-a', 'eng-b'))).rejects.toThrow('文件被锁');
    expect(snapshot(fake)).toEqual(before);
  });

  it('refuses if the engagement was changed by someone else between reading and writing', async () => {
    const fake = makeFakeApp(legacy());
    const orig = fake.app.vault.read;
    let n = 0;
    // 候选是第一次读出来的;写入前(第二次读到这篇)它已被改成了别的阶段
    fake.app.vault.read = async f => { const v = await orig(f); return f.path === '跟进/eng-a.md' && ++n === 2 ? v.replace('stage: 尽调', 'stage: 投决') : v; };
    await expect(acceptStageBaseline(fake.app as never, shown(fake, 'eng-a'))).rejects.toThrow('被改动过');
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data).not.toHaveProperty('stage_baseline');
  });
});

describe('isStagePath (what the watcher and the scan care about)', () => {
  it('covers the three folders themselves and EVERYTHING under them (notes, sub-folders — also dotted ones — and attachments), and nothing else', () => {
    for (const p of ['项目/甲.md', '跟进/eng-a.md', '事件/ev-1.md', '事件/子目录/ev-2.md', '项目', '跟进', '事件', '事件/旧批次', '跟进/某个子文件夹', '事件/批次.1', '事件/批次.2/ev.md', '事件/图片.png', '项目/附件.pdf']) expect(isStagePath(p), p).toBe(true);
    for (const p of ['周报/x.md', '设置/基金.md', '视图/项目.base', '周报', '跟进记录/x.md', '事件记录/x.md']) expect(isStagePath(p), p).toBe(false);
  });
});

describe('what was shown is what gets confirmed (audit high #1)', () => {
  it('if the engagement changed after the dialog was opened, the whole batch is cancelled and nothing is written', async () => {
    const fake = makeFakeApp(legacy());
    const seen = shown(fake, 'eng-a', 'eng-b');                      // 弹窗里看到的:尽调 / 初聊
    fake.store.set('跟进/eng-a.md', fake.store.get('跟进/eng-a.md')!.replace('stage: 尽调', 'stage: 投决')); // 打开之后别处改了
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow(/打开弹窗之后变了.*投决.*尽调/);
    expect(snapshot(fake)).toEqual(before);
  });
  it('a new decision event appearing after the dialog was opened also cancels it', async () => {
    const fake = makeFakeApp({ ...legacy(), ...Object.fromEntries([['事件/ev-1.md', '---\nevent_id: ev-1\ndeal_id: d-1\nengagement_id: eng-a\ntype: 决策\nweek: 2026-11-30\nday: 2026-12-03\nauthor: 作者甲\nstage_from: 线索\nstage_to: 初聊\n---\n决策\n']]) });
    const seen = shown(fake, 'eng-a');
    fake.store.set('事件/ev-2.md', fake.store.get('事件/ev-1.md')!.replace('ev-1', 'ev-2'));
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('打开弹窗之后变了');
  });
});

describe('the snapshot covers everything that decides what gets written (audit round 2)', () => {
  const evNote = (id: string, engId = 'eng-a', extra = 'stage_from: 线索\nstage_to: 初聊\n') => [`事件/${id}.md`, `---\nevent_id: ${id}\ndeal_id: d-1\nengagement_id: ${engId}\ntype: 决策\nweek: 2026-11-30\nday: 2026-12-03\nauthor: 作者甲\n${extra}---\n决策\n`] as const;
  it('re-binding the engagement to another (valid) project after the dialog opened cancels the batch', async () => {
    const fake = makeFakeApp(legacy());
    const seen = shown(fake, 'eng-a');
    fake.store.set('跟进/eng-a.md', fake.store.get('跟进/eng-a.md')!.replace('deal_id: d-1', 'deal_id: d-2'));
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('打开弹窗之后变了');
    expect(snapshot(fake)).toEqual(before);
  });
  it('the key does not collide when fields contain separators: ["ev-a,ev-b"] vs ["ev-a","ev-b"], and "|" across fields', () => {
    const base = baselineCandidates(new Map(Object.entries(legacy())))[0]!;
    const k = (o: Partial<BaselineCandidate>) => candidateKey({ ...base, ...o });
    expect(k({ absorbedEventIds: ['ev-a,ev-b'] })).not.toBe(k({ absorbedEventIds: ['ev-a', 'ev-b'] }));
    expect(k({ absorbedEventIds: ['投决|ev-x'], engagement: { ...base.engagement, id: 'eng-a', stage: '尽调' } }))
      .not.toBe(k({ absorbedEventIds: ['ev-x'], engagement: { ...base.engagement, id: 'eng-a|尽调', stage: '投决' } }));
  });
  it('two decision events sharing one id make the engagement unacceptable (the "absorbed" list would be ambiguous)', () => {
    const v = new Map(Object.entries(Object.fromEntries([deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', '尽调'), evNote('ev-1'), ['事件/ev-1-copy.md', evNote('ev-1')[1]]])));
    const r = findStageViolations(v);
    expect(r.find(x => x.engagementId === 'eng-a')!.baselinable).toBe(false);
    expect(baselineCandidates(v)).toEqual([]);
  });
  it('a second event appearing after the dialog opened (even with a duplicate id) cancels instead of being silently absorbed', async () => {
    const fake = makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', '尽调'), evNote('ev-1')]));
    const seen = shown(fake, 'eng-a');
    fake.store.set('事件/ev-1-copy.md', evNote('ev-1')[1]);
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow();
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data).not.toHaveProperty('stage_baseline');
  });
  it('the write-time guard also pins the engagement id, the project, the drop reason and the old baseline', async () => {
    // 锁内重算与真正写入之间(重读那一刻)被换成「同阶段、同结局但另一条跟进」:写前守卫仍然拦住
    const fake = makeFakeApp(legacy());
    const seen = shown(fake, 'eng-a');
    const orig = fake.app.vault.read;
    let n = 0;
    fake.app.vault.read = async f => {
      const v = await orig(f);
      return f.path === '跟进/eng-a.md' && ++n === 2 ? v.replace('engagement_id: eng-a', 'engagement_id: eng-zzz') : v;
    };
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('被改动过');
  });
  // 写入前最后一次重读时,任何字段(不管有没有逐个守卫)变了都必须取消:整篇原文逐字节比对兜底
  const rewriteAtWriteTime: Array<[string, (c: string) => string]> = [
    ['fund_id', c => c.replace('fund_id: 主基金', 'fund_id: 专项基金A')],
    ['started', c => c.replace('started: 2026-11-01', 'started: 2026-01-01')],
    ['deal_id', c => c.replace('deal_id: d-1', 'deal_id: d-2')],
    ['an old absorbed-events list', c => c.replace('stage_baseline_events: [ev-old]', 'stage_baseline_events: [ev-other]')],
    ['the body text', c => `${c}顺手加了一行\n`],
  ];
  for (const [name, mutate] of rewriteAtWriteTime) {
    it(`a change to ${name} between the in-lock check and the write cancels it`, async () => {
      const note = '---\nengagement_id: eng-a\ndeal_id: d-1\nfund_id: 主基金\nstage: 尽调\noutcome:\nstarted: 2026-11-01\nstage_baseline: 初聊\nstage_baseline_events: [ev-old]\n---\n跟进\n';
      const fake = makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), deal('d-2', '示例项目乙'), ['跟进/eng-a.md', note]]));
      const seen = shown(fake, 'eng-a');
      const orig = fake.app.vault.read;
      let n = 0;
      // 真的落盘:写入前最后一次重读时,磁盘上的内容已经是改过的了(之后日志的逐字节比对也以它为准,只有「整篇原文」兜底能发现)
      fake.app.vault.read = async f => {
        const v = await orig(f);
        if (f.path !== '跟进/eng-a.md' || ++n !== 2) return v;
        const m = mutate(v); fake.store.set(f.path, m); return m;
      };
      const before = snapshot(fake);
      await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('在你确认之后被改动过');
      expect(fake.store.get('跟进/eng-a.md')).toBe(mutate(before.get('跟进/eng-a.md')!)); // 笔记就是别处改成的样子,我们没有在它上面写任何东西(没有新起点、旧的吸收列表也没被替换)
      expect(fake.store.has(JOURNAL_PATH)).toBe(false);
    });
  }
  it('an existing baseline that changed after the dialog opened (it is about to be overwritten) cancels', async () => {
    const fake = makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), ['跟进/eng-a.md', '---\nengagement_id: eng-a\ndeal_id: d-1\nfund_id: 主基金\nstage: 尽调\noutcome:\nstage_baseline: 初聊\n---\n']]));
    const seen = shown(fake, 'eng-a');
    fake.store.set('跟进/eng-a.md', fake.store.get('跟进/eng-a.md')!.replace('stage_baseline: 初聊', 'stage_baseline: 深入'));
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('打开弹窗之后变了');
  });
  it('a 放弃 whose drop reason changed after the dialog opened cancels', async () => {
    const fake = makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), ['跟进/eng-a.md', '---\nengagement_id: eng-a\ndeal_id: d-1\nfund_id: 主基金\nstage:\noutcome: 放弃\ndrop_reason: 原来的原因\n---\n']]));
    const seen = shown(fake, 'eng-a');
    fake.store.set('跟进/eng-a.md', fake.store.get('跟进/eng-a.md')!.replace('原来的原因', '换了的原因'));
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('打开弹窗之后变了');
  });
  it('two notes whose paths differ only by letter case are refused together (one file on a case-insensitive disk)', async () => {
    const mk = (path: string, id: string) => [path, `---\nengagement_id: ${id}\ndeal_id: d-1\nfund_id: 主基金\nstage: 尽调\noutcome:\nstarted: 2026-11-01\n---\n`] as const;
    const fake = makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), mk('跟进/x.md', 'eng-x'), mk('跟进/X.md', 'eng-y')]));
    const seen = shown(fake, 'eng-x', 'eng-y');                    // 两个都是有效的候选,路径只差大小写
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('重复');
    expect(snapshot(fake)).toEqual(before);
  });
  it('a decision event edited after the dialog opened (same id, different stages) cancels instead of being absorbed', async () => {
    const e1 = `---\nevent_id: ev-1\ndeal_id: d-1\nengagement_id: eng-a\ntype: 决策\nweek: 2026-11-30\nday: 2026-12-03\nauthor: 作者甲\nstage_from: 线索\nstage_to: 初聊\n---\n决策\n`;
    const fake = makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', '尽调'), ['事件/ev-1.md', e1]]));
    const seen = shown(fake, 'eng-a');
    fake.store.set('事件/ev-1.md', e1.replace('stage_to: 初聊', 'stage_to: 深入'));
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('打开弹窗之后变了');
  });
  it('an event id shared with an event of ANOTHER engagement also makes the engagement unacceptable', () => {
    const ev = (path: string, eng_: string) => [path, `---\nevent_id: ev-1\ndeal_id: d-1\nengagement_id: ${eng_}\ntype: 决策\nweek: 2026-11-30\nday: 2026-12-03\nauthor: 作者甲\nstage_from: 线索\nstage_to: 初聊\n---\n决策\n`] as const;
    const v = new Map(Object.entries(Object.fromEntries([deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', '尽调'), eng('eng-b', 'd-1', '初聊'), ev('事件/ev-1.md', 'eng-a'), ev('事件/ev-1-dup.md', 'eng-b')])));
    const r = findStageViolations(v);
    expect(r.find(x => x.engagementId === 'eng-a')!.baselinable).toBe(false);
    expect(baselineCandidates(v)).toEqual([]);
  });
});

describe('the decision events being absorbed are re-checked at write time (audit round 4)', () => {
  const E1 = '---\nevent_id: ev-1\ndeal_id: d-1\nengagement_id: eng-a\ntype: 决策\nweek: 2026-11-30\nday: 2026-12-03\nauthor: 作者甲\nstage_from: 线索\nstage_to: 初聊\n---\n决策\n';
  const E2 = E1.replace(/ev-1/g, 'ev-2').replace('eng-a', 'eng-b');
  const setup = () => makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', '尽调'), eng('eng-b', 'd-1', '深入'), ['事件/ev-1.md', E1], ['事件/ev-2.md', E2]]));

  it('an event edited (same id, new stages) after the in-lock check but before the write cancels, and nothing is written', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    const orig = fake.app.vault.read;
    let n = 0;
    // 锁内重算读事件之后、写入前重读跟进的那一刻,事件被同步改了(落盘)
    fake.app.vault.read = async f => {
      const v = await orig(f);
      if (f.path === '跟进/eng-a.md' && ++n === 2) fake.store.set('事件/ev-1.md', E1.replace('stage_to: 初聊', 'stage_to: 深入'));
      return v;
    };
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('在你确认之后被改动过');
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data).not.toHaveProperty('stage_baseline');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('batch: the first note is written, then the second one\'s event changes before commit → everything is rolled back', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a', 'eng-b');
    const orig = fake.app.vault.process;
    fake.app.vault.process = async (f, fn) => {
      const r = await orig(f, fn);
      if (f.path === '跟进/eng-a.md') fake.store.set('事件/ev-2.md', E2.replace('stage_to: 初聊', 'stage_to: 深入')); // 第一条写完之后,第二条的事件被改
      return r;
    };
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('在你确认之后被改动过');
    expect(fake.store.get('跟进/eng-a.md')).toBe(before.get('跟进/eng-a.md'));   // 第一条被还原
    expect(parseFrontmatter(fake.store.get('跟进/eng-b.md')!).data).not.toHaveProperty('stage_baseline');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('a conflicting copy (same event_id) that sync adds after the checks cancels and rolls the note back (audit round 5)', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    const orig = fake.app.vault.read;
    let n = 0;
    // 读到的顺序:1 写前整体验证 / 2 日志读「改之前」 / 3 提交前扫描 / 4 提交前最后重读。在第 2 次读之后同步新增一篇同 ID 的冲突副本
    fake.app.vault.read = async f => {
      const v = await orig(f);
      if (f.path === '跟进/eng-a.md' && ++n === 2) fake.store.set('事件/ev-1 (conflicted copy).md', E1.replace('决策\n', '同步产生的冲突副本\n'));
      return v;
    };
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('在你确认之后');
    expect(fake.store.get('跟进/eng-a.md')).toBe(before.get('跟进/eng-a.md'));          // 已写入的起点被还原
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('a copy of the engagement (same engagement_id) that sync adds after the first note was written rolls the whole batch back (audit round 6)', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a', 'eng-b');
    const orig = fake.app.vault.process;
    fake.app.vault.process = async (f, fn) => {
      const r = await orig(f, fn);
      if (f.path === '跟进/eng-a.md') fake.store.set('跟进/eng-a (conflicted copy).md', fake.store.get('跟进/eng-a.md')!); // 第一篇写完后,同步新增同 ID 的副本
      return r;
    };
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('出现了新的问题');
    expect(fake.store.get('跟进/eng-a.md')).toBe(before.get('跟进/eng-a.md'));
    expect(parseFrontmatter(fake.store.get('跟进/eng-b.md')!).data).not.toHaveProperty('stage_baseline');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('the project being moved away between the checks is caught before commit too', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    const orig = fake.app.vault.process;
    fake.app.vault.process = async (f, fn) => { const r = await orig(f, fn); if (f.path === '跟进/eng-a.md') fake.store.delete('项目/示例项目甲.md'); return r; };
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('出现了新的问题');
    expect(fake.store.get('跟进/eng-a.md')).toBe(before.get('跟进/eng-a.md'));
  });

  it('a change that the before-write verification sees is refused before any journal is created or note is processed', async () => {
    const fake = setup();                                    // 文件顺序:项目、跟进(eng-a, eng-b)、事件——写前验证先读跟进、后读事件
    const seen = shown(fake, 'eng-a');
    const created: string[] = [];
    const origCreate = fake.app.vault.create;
    fake.app.vault.create = async (p: string, c: string) => { created.push(p); return origCreate(p, c); };
    const processed: string[] = [];
    const origProcess = fake.app.vault.process;
    fake.app.vault.process = async (f, fn) => { processed.push(f.path); return origProcess(f, fn); };
    const origRead = fake.app.vault.read;
    let n = 0;
    fake.app.vault.read = async f => {
      const v = await origRead(f);
      if (f.path === '跟进/eng-a.md' && ++n === 1) fake.store.set('事件/ev-1.md', E1.replace('stage_to: 初聊', 'stage_to: 深入')); // 第 1 次读 = 写前验证;随后它读到被改的事件
      return v;
    };
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('打开弹窗之后变了');
    expect(created).toEqual([]);                             // 连保存日志都没创建
    expect(processed).toEqual([]);                           // 没有对任何笔记调用过 process
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data).not.toHaveProperty('stage_baseline');
  });

  it('an absorbed event that was moved away before the write also cancels', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    const orig = fake.app.vault.read;
    let n = 0;
    fake.app.vault.read = async f => { const v = await orig(f); if (f.path === '跟进/eng-a.md' && ++n === 2) fake.store.delete('事件/ev-1.md'); return v; };
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('被改动过');
  });
});

describe('the confirmation watches the vault while it runs (audit round 6)', () => {
  const E1 = '---\nevent_id: ev-1\ndeal_id: d-1\nengagement_id: eng-a\ntype: 决策\nweek: 2026-11-30\nday: 2026-12-03\nauthor: 作者甲\nstage_from: 线索\nstage_to: 初聊\n---\n决策\n';
  const setup = () => makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', '尽调'), ['事件/ev-1.md', E1]]));
  /** 在第 n 次读 eng-a 时执行 act(1 = 写前整体验证;2 = 日志读「改之前」;3 = 提交前扫描;4 = 提交前最后一步重读) */
  const onRead = (fake: ReturnType<typeof makeFakeApp>, n: number, act: () => void) => {
    const orig = fake.app.vault.read;
    let k = 0;
    fake.app.vault.read = async f => { const v = await orig(f); if (f.path === '跟进/eng-a.md' && ++k === n) act(); return v; };
  };
  const unrelatedEvent = '---\nevent_id: ev-77\ndeal_id: d-9\nengagement_id: eng-other\ntype: 进展\nweek: 2026-11-30\nday: 2026-12-03\nauthor: 作者乙\n---\n别家的进展\n';

  it('an unrelated note that appears during the confirmation cancels it — the content checks alone cannot see this', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    onRead(fake, 2, () => fake.externalWrite('事件/ev-77.md', unrelatedEvent));
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow(/确认的过程中相关目录里有内容被改动.*事件\/ev-77\.md/);
    expect(fake.store.get('跟进/eng-a.md')).toBe(before.get('跟进/eng-a.md'));      // 已写入的起点被还原
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  for (const [name, n] of [['the before-write verification', 1], ['the journal read', 2], ['the before-commit scan', 3], ['the final re-read of the written notes', 4]] as const) {
    it(`a change landing during ${name} is caught`, async () => {
      const fake = setup();
      const seen = shown(fake, 'eng-a');
      onRead(fake, n, () => fake.externalWrite('项目/新来的.md', '---\ndeal_id: d-new\nname: 新来的\n---\n'));
      await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('确认的过程中相关目录里有内容被改动');
      expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data).not.toHaveProperty('stage_baseline');
    });
  }

  it('a delete of a watched note is caught', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    onRead(fake, 2, () => fake.externalDelete('事件/ev-1.md'));
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow();
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data).not.toHaveProperty('stage_baseline');
  });

  it('a rename of a watched note (moving it out of, or into, a watched folder) is caught', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    onRead(fake, 2, () => { void fake.app.fileManager.renameFile(new TFile('事件/ev-1.md') as never, '周报/被移走的事件.md'); }); // 旧路径在被监听的目录里
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow();
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data).not.toHaveProperty('stage_baseline');
  });

  it('an external edit to a selected note AFTER the long scan has read it is caught by the last-step re-read (audit round 7)', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    // 3 = 提交前扫描读到这篇(之后还要读事件等其余文件);随后同步把它的阶段改成「投决」(保留我们刚写的起点)。
    // 此刻我们自己的写入已经结束:这是括号之外的外部修改,监听器与最后一步重读都会发现
    onRead(fake, 3, () => fake.externalWrite('跟进/eng-a.md', fake.store.get('跟进/eng-a.md')!.replace('stage: 尽调', 'stage: 投决')));
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('被改动过');
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data.stage).toBe('投决');  // 外部的编辑被保留,没有被我们的回滚覆盖
  });

  it('a change that lands while the commit marker is being written is caught at that last moment', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    const orig = fake.app.vault.process;
    fake.app.vault.process = async (f, fn) => {
      if (f.path === JOURNAL_PATH) fake.externalWrite('事件/ev-77.md', unrelatedEvent); // 写提交标记之前的一瞬间,同步新增了一篇笔记
      return orig(f, fn);
    };
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('确认的过程中相关目录里有内容被改动');
    expect(fake.store.get('跟进/eng-a.md')).toBe(before.get('跟进/eng-a.md'));
  });

  it('a delete of an unrelated watched note is reported by the watcher (not just by the content checks)', async () => {
    const fake = makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', '尽调'), ['事件/ev-1.md', E1], ['事件/ev-77.md', unrelatedEvent]]));
    const seen = shown(fake, 'eng-a');
    onRead(fake, 2, () => fake.externalDelete('事件/ev-77.md'));
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('确认的过程中相关目录里有内容被改动');
  });

  it('a rename into a watched folder, or of a whole watched sub-folder, is caught', async () => {
    const into = setup();
    const seenA = shown(into, 'eng-a');
    into.externalWrite('周报/临时.md', unrelatedEvent);
    onRead(into, 2, () => { void into.app.fileManager.renameFile(new TFile('周报/临时.md') as never, '事件/临时.md'); });
    await expect(acceptStageBaseline(into.app as never, seenA)).rejects.toThrow('确认的过程中相关目录里有内容被改动');
    const folder = setup();
    const seenB = shown(folder, 'eng-a');
    onRead(folder, 2, () => folder.emit('rename', '事件/旧批次改名后', '事件/旧批次'));   // 只收到文件夹事件,没有逐篇事件
    await expect(acceptStageBaseline(folder.app as never, seenB)).rejects.toThrow('确认的过程中相关目录里有内容被改动');
  });

  it('if registering the listeners fails half-way, the ones already registered are removed and the error is not hidden', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    const origOn = fake.app.vault.on;
    let k = 0;
    fake.app.vault.on = ((name: string, cb: Parameters<typeof origOn>[1]) => { if (++k === 3) throw new Error("注册失败"); return origOn(name, cb); }) as typeof origOn;
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('注册失败');
    expect(fake.listenerCount()).toBe(0);
  });

  it('when the rollback itself fails after a cancel, the error says the journal was kept and what to check', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    onRead(fake, 3, () => fake.externalWrite('事件/ev-77.md', unrelatedEvent));        // 提交前扫描时发现变化 → 取消 → 回滚
    let calls = 0;
    fake.failOn.process = p => (p === '跟进/eng-a.md' && ++calls === 2 ? new Error('磁盘错误') : undefined); // 第 1 次是写入,第 2 次是回滚
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow(/回滚时有文件没能还原.*保存日志已保留.*重启 Obsidian/);
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
  });

  it('a folder with a dot in its name moved into a watched folder (only the folder event arrives) is caught (audit round 8)', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    onRead(fake, 2, () => fake.emit('rename', '事件/批次.1', '周报/批次.1'));
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('确认的过程中相关目录里有内容被改动');
  });

  it('an overwrite of the written note AFTER our own write finished is an outside change — single note, before the commit marker (audit round 8)', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    const orig = fake.app.vault.process;
    fake.app.vault.process = async (f, fn) => {
      if (f.path === JOURNAL_PATH) fake.externalWrite('跟进/eng-a.md', fake.store.get('跟进/eng-a.md')!.replace(/stage_baseline.*\n/g, '')); // 提交标记之前:同步把它覆写成不带起点的旧版本
      return orig(f, fn);
    };
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow();
    expect(fake.store.get('跟进/eng-a.md')).not.toContain('stage_baseline');   // 外部的版本被保留,没有被「成功」覆盖
  });

  it('batch: A is overwritten back to its pre-confirmation bytes AFTER its own final re-read, while B\'s final re-read is still pending (audit round 9)', async () => {
    const two = makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', '尽调'), eng('eng-b', 'd-1', '深入')]));
    const seen = shown(two, 'eng-a', 'eng-b');
    const original = two.store.get('跟进/eng-a.md')!;
    const orig = two.app.vault.read;
    let nb = 0;
    // B 的读取顺序:1 写前验证 / 2 日志读「改之前」 / 3 提交前扫描 / 4 最后一步重读。A 的最后一步重读在 B 之前已经完成
    two.app.vault.read = async f => { const v = await orig(f); if (f.path === '跟进/eng-b.md' && ++nb === 4) two.externalWrite('跟进/eng-a.md', original); return v; };
    await expect(acceptStageBaseline(two.app as never, seen)).rejects.toThrow('确认的过程中相关目录里有内容被改动');
    expect(two.store.get('跟进/eng-a.md')).toBe(original);                                   // 外部版本被保留
    expect(parseFrontmatter(two.store.get('跟进/eng-b.md')!).data).not.toHaveProperty('stage_baseline'); // B 被还原
  });

  it('batch: note A is overwritten while note B is being written (A\'s own write is already over) → everything is cancelled', async () => {
    const two = makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', '尽调'), eng('eng-b', 'd-1', '深入')]));
    const seen = shown(two, 'eng-a', 'eng-b');
    const orig = two.app.vault.process;
    two.app.vault.process = async (f, fn) => {
      if (f.path === '跟进/eng-b.md') two.externalWrite('跟进/eng-a.md', '---\nengagement_id: eng-a\ndeal_id: d-1\nfund_id: 主基金\nstage: 投决\noutcome:\nstarted: 2026-11-01\n---\n外部覆写\n');
      return orig(f, fn);
    };
    const r = acceptStageBaseline(two.app as never, seen);
    await expect(r).rejects.toThrow();
    expect(two.store.get('跟进/eng-a.md')).toContain('外部覆写');               // 外部的覆写被保留
    expect(parseFrontmatter(two.store.get('跟进/eng-b.md')!).data).not.toHaveProperty('stage_baseline'); // B 被还原
  });

  it('our own writes are recognised only while they happen: any number of modify events inside the write is fine', async () => {
    const fake = setup();
    const orig = fake.app.vault.process;
    fake.app.vault.process = async (f, fn) => { const r = await orig(f, fn); if (f.path === '跟进/eng-a.md') { fake.emit('modify', f.path); fake.emit('modify', f.path); } return r; }; // 事件在 process 返回之前多发几次
    await expect(acceptStageBaseline(fake.app as never, shown(fake, 'eng-a'))).resolves.toBe(1);
  });

  it('the commit marker is the last cancel point: the check inside its write cancels, and until it is written the journal can never look committed (audit round 11)', async () => {
    const two = makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', '尽调'), eng('eng-b', 'd-1', '深入')]));
    const seen = shown(two, 'eng-a', 'eng-b');
    const bBefore = two.store.get('跟进/eng-b.md')!;
    const orig = two.app.vault.process;
    let bCalls = 0;
    two.app.vault.process = async (f, fn) => {
      if (f.path === JOURNAL_PATH) two.externalWrite('事件/ev-77.md', unrelatedEvent);     // 标记写入的这一刻:同步新增了一篇笔记 → 回调里的检查不通过
      if (f.path === '跟进/eng-b.md' && ++bCalls === 2) throw new Error('磁盘暂时不可写');  // B 的回滚(第 2 次 process)失败
      return orig(f, fn);
    };
    await expect(acceptStageBaseline(two.app as never, seen)).rejects.toThrow(/回滚时有文件没能还原.*保存日志已保留/);
    const journal = JSON.parse(two.store.get(JOURNAL_PATH)!);
    expect(journal.committed).toBeUndefined();                                            // 标记从未写下:此刻崩溃,重启也会继续还原
    expect(parseFrontmatter(two.store.get('跟进/eng-b.md')!).data).toHaveProperty('stage_baseline');
    two.app.vault.process = orig;                                                         // 「重启」:磁盘恢复正常
    await recoverPending(two.app as never, () => undefined);
    expect(two.store.get('跟进/eng-b.md')).toBe(bBefore);                                  // B 被还原
    expect(two.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('an external edit that arrives after the marker was written is an ordinary edit after the operation: it succeeds and the edit is kept (audit round 11)', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    const orig = fake.app.vault.process;
    fake.app.vault.process = async (f, fn) => {
      const r = await orig(f, fn);
      if (f.path === JOURNAL_PATH) fake.externalWrite('跟进/eng-a.md', fake.store.get('跟进/eng-a.md')!.replace(/stage_baseline.*\n/g, '')); // 标记已写完
      return r;
    };
    await expect(acceptStageBaseline(fake.app as never, seen)).resolves.toBe(1);
    expect(fake.store.get('跟进/eng-a.md')).not.toContain('stage_baseline');             // 外部的编辑生效,没有被我们回滚覆盖
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('if writing the marker throws but the marker did land, the operation counts as committed (nothing is rolled back)', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    const orig = fake.app.vault.process;
    fake.app.vault.process = async (f, fn) => { const r = await orig(f, fn); if (f.path === JOURNAL_PATH) throw new Error('写入返回前出错'); return r; };
    await expect(acceptStageBaseline(fake.app as never, seen)).resolves.toBe(1);
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data.stage_baseline).toBe('尽调');
  });

  /** 日志读不到(模拟读盘故障):只影响对日志文件的 read */
  const breakJournalReads = (fake: ReturnType<typeof makeFakeApp>): void => {
    const orig = fake.app.vault.read;
    fake.app.vault.read = async f => { if (f.path === JOURNAL_PATH) throw new Error('读盘故障'); return orig(f); };
  };
  const twoNotes = () => makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', '尽调'), eng('eng-b', 'd-1', '深入')]));

  it('marker LANDED, the write threw, and the journal cannot be read back: the commit state is unknown — nothing is rolled back, and a restart finishes it correctly (audit round 12)', async () => {
    const two = twoNotes();
    const seen = shown(two, 'eng-a', 'eng-b');
    const orig = two.app.vault.process;
    two.app.vault.process = async (f, fn) => { const r = await orig(f, fn); if (f.path === JOURNAL_PATH) { breakJournalReads(two); throw new Error('写入返回前出错'); } return r; };
    await expect(acceptStageBaseline(two.app as never, seen)).rejects.toThrow(/提交状态无法确认.*没有回滚/);
    expect(parseFrontmatter(two.store.get('跟进/eng-a.md')!).data).toHaveProperty('stage_baseline');   // 两篇都还在
    expect(parseFrontmatter(two.store.get('跟进/eng-b.md')!).data).toHaveProperty('stage_baseline');
    expect(JSON.parse(two.store.get(JOURNAL_PATH)!).committed).toBe(true);                             // 日志保留,标记是已提交
    // 「重启」:读盘恢复正常。已提交 → 只清日志,两篇结果都保留(不会像以前那样回滚一半)
    two.app.vault.process = orig;
    two.app.vault.read = (async (f: { path: string }) => two.store.get(f.path) ?? '') as typeof two.app.vault.read;
    await recoverPending(two.app as never, () => undefined);
    expect(parseFrontmatter(two.store.get('跟进/eng-a.md')!).data).toHaveProperty('stage_baseline');
    expect(parseFrontmatter(two.store.get('跟进/eng-b.md')!).data).toHaveProperty('stage_baseline');
    expect(two.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('while the outcome is unconfirmed (journal kept), every other plugin write is paused — so it cannot touch the same notes — until the restart recovery has finished (audit round 13)', async () => {
    const two = twoNotes();
    const seen = shown(two, 'eng-a', 'eng-b');
    const aBefore = two.store.get('跟进/eng-a.md')!, bBefore = two.store.get('跟进/eng-b.md')!;
    const orig = two.app.vault.process;
    two.app.vault.process = async (f, fn) => { if (f.path === JOURNAL_PATH) { breakJournalReads(two); throw new Error('日志写不了'); } return orig(f, fn); };
    await expect(acceptStageBaseline(two.app as never, seen)).rejects.toBeInstanceOf(CommitPendingError);
    expect(two.listenerCount()).toBe(0);                                                         // 监听器已解绑,锁也已释放
    const files = Object.fromEntries(two.store);
    const port = { assertDirectory: () => undefined };
    await expect(registerFolder(two.app as never, 'd-1', '/tmp/材料', port as never)).rejects.toBeInstanceOf(WritesPausedError);
    await expect(createDealAndOpen(two.app as never, { name: '新项目' }, () => '12345678')).rejects.toThrow('所有写入已暂停');
    await expect(saveStageDecision(two.app as never, { engagementId: 'eng-a', change: { toStage: '投决' }, author: '作者甲', day: '2026-12-03' }, () => '1')).rejects.toThrow('所有写入已暂停');
    expect(Object.fromEntries(two.store)).toEqual(files);                                         // 暂停期间没有任何写入
    two.app.vault.process = orig;
    two.app.vault.read = (async (f: { path: string }) => two.store.get(f.path) ?? '') as typeof two.app.vault.read;
    await recoverPending(two.app as never, () => undefined);                                      // 「重启」:恢复收尾
    expect(two.store.get('跟进/eng-a.md')).toBe(aBefore);
    expect(two.store.get('跟进/eng-b.md')).toBe(bBefore);
    await expect(registerFolder(two.app as never, 'd-1', '/tmp/材料', port as never)).resolves.toBe('/tmp/材料');  // 恢复之后可以继续写
  });

  it('a write that was ALREADY QUEUED when the outcome became unconfirmed is refused too — the pause is checked again when its turn comes (audit round 14)', async () => {
    const two = twoNotes();
    const seen = shown(two, 'eng-a', 'eng-b');
    const port = { assertDirectory: () => undefined };
    const projectBefore = two.store.get('项目/示例项目甲.md')!;
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    let atMarker!: () => void;
    const reachedMarker = new Promise<void>(r => { atMarker = r; });
    const orig = two.app.vault.process;
    two.app.vault.process = async (f, fn) => {
      if (f.path === JOURNAL_PATH) { atMarker(); await gate; breakJournalReads(two); throw new Error('日志写不了'); }  // 卡在写提交标记;随后写失败且读不回
      return orig(f, fn);
    };
    const saving = acceptStageBaseline(two.app as never, seen);
    await reachedMarker;
    const queued = registerFolder(two.app as never, 'd-1', '/tmp/材料', port as never);  // 此刻还没有暂停:它被接受并排在保存后面
    release();
    await expect(saving).rejects.toBeInstanceOf(CommitPendingError);
    await expect(queued).rejects.toBeInstanceOf(WritesPausedError);                        // 轮到它时,已经暂停了
    expect(two.store.get('项目/示例项目甲.md')).toBe(projectBefore);                       // 项目笔记没被动过
  });

  it('startup recovery that cannot finish keeps the writes paused; one that finishes (or finds nothing) lifts the pause (audit round 14)', async () => {
    const bad = twoNotes();
    bad.store.set(JOURNAL_PATH, '不是 json');
    await expect(recoverPending(bad.app as never)).rejects.toThrow('无法读取');
    await expect(createDealAndOpen(bad.app as never, { name: '新项目' }, () => '12345678')).rejects.toBeInstanceOf(WritesPausedError);
    const none = twoNotes();
    blockWrites('测试用');
    await recoverPending(none.app as never);                                               // 没有日志
    await expect(createDealAndOpen(none.app as never, { name: '新项目' }, () => '12345678')).resolves.toBeDefined();
    const committed = twoNotes();
    committed.store.set(JOURNAL_PATH, JSON.stringify({ created: [], committed: true }));
    blockWrites('测试用');
    await recoverPending(committed.app as never);                                          // 只清已提交的日志
    expect(committed.store.has(JOURNAL_PATH)).toBe(false);
    await expect(createDealAndOpen(committed.app as never, { name: '新项目' }, () => '12345678')).resolves.toBeDefined();
  });

  it('save read-back and startup recovery use the SAME rule: a non-boolean committed flag is never "not committed" — the restart keeps the notes and the journal and pauses writes (audit round 15)', async () => {
    const two = twoNotes();
    const seen = shown(two, 'eng-a', 'eng-b');
    const orig = two.app.vault.process;
    two.app.vault.process = async (f, fn) => {
      const r = await orig(f, fn);
      if (f.path === JOURNAL_PATH) { const j = JSON.parse(two.store.get(JOURNAL_PATH)!) as Record<string, unknown>; j.committed = 'true'; two.store.set(JOURNAL_PATH, JSON.stringify(j)); throw new Error('写入返回前出错'); }
      return r;
    };
    await expect(acceptStageBaseline(two.app as never, seen)).rejects.toBeInstanceOf(CommitPendingError);
    const journalBefore = two.store.get(JOURNAL_PATH)!;
    const notes = Object.fromEntries(two.store);
    // 「重启」:模块级的暂停状态清空,恢复读到这份日志
    two.app.vault.process = orig;
    unblockWrites();
    await expect(recoverPending(two.app as never, () => undefined)).rejects.toThrow('无法读取');
    expect(Object.fromEntries(two.store)).toEqual(notes);                                  // 笔记一个字节都没动(没有被回滚)
    expect(two.store.get(JOURNAL_PATH)).toBe(journalBefore);                               // 日志原样保留
    await expect(createDealAndOpen(two.app as never, { name: '新项目' }, () => '12345678')).rejects.toBeInstanceOf(WritesPausedError); // 仍然暂停
  });

  it('one parser decides what a journal is: a body that is malformed in any way is never "pending" (audit round 16)', async () => {
    const two = twoNotes();
    const seen = shown(two, 'eng-a', 'eng-b');
    const orig = two.app.vault.process;
    two.app.vault.process = async (f, fn) => {
      const r = await orig(f, fn);
      if (f.path === JOURNAL_PATH) { const j = JSON.parse(two.store.get(JOURNAL_PATH)!) as { modified: Array<Record<string, unknown>> }; j.modified[0]!.before = 5; two.store.set(JOURNAL_PATH, JSON.stringify(j)); throw new Error('写入返回前出错'); } // 批次与路径都对,但某条 before 是数字
      return r;
    };
    await expect(acceptStageBaseline(two.app as never, seen)).rejects.toBeInstanceOf(CommitPendingError);   // 不是 pending,所以没有回滚
    expect(parseFrontmatter(two.store.get('跟进/eng-a.md')!).data).toHaveProperty('stage_baseline');
  });

  it('a leftover journal found before a save: a committed one is cleared; a malformed one (even {"committed":true}) is NOT cleared — writes are paused and the message says it cannot be read (audit round 16)', async () => {
    const ok = twoNotes();
    ok.store.set(JOURNAL_PATH, JSON.stringify({ created: [], committed: true }));
    await expect(saveStageDecision(ok.app as never, { engagementId: 'eng-a', change: { toStage: '投决' }, author: '作者甲', day: '2026-12-03' }, () => '1')).resolves.toBeDefined();   // 合法的已提交日志:清掉后继续保存
    const bad = twoNotes();
    bad.store.set(JOURNAL_PATH, '{"committed":true}');                                              // 缺 created:不是合法日志
    await expect(saveStageDecision(bad.app as never, { engagementId: 'eng-a', change: { toStage: '投决' }, author: '作者甲', day: '2026-12-03' }, () => '1')).rejects.toThrow('无法读取');
    expect(bad.store.get(JOURNAL_PATH)).toBe('{"committed":true}');                                  // 原样保留
    await expect(createDealAndOpen(bad.app as never, { name: '新项目' }, () => '12345678')).rejects.toBeInstanceOf(WritesPausedError);
  });

  it('a readable but unfinished leftover journal also pauses every other write; a restart (recovery) lifts it (audit round 17)', async () => {
    const two = twoNotes();
    const bBefore = two.store.get('跟进/eng-b.md')!;
    const bAfter = bBefore.replace('stage: 深入', 'stage: 立项');
    two.store.set('跟进/eng-b.md', bAfter);
    two.store.set(JOURNAL_PATH, JSON.stringify({ created: [], modified: [{ path: '跟进/eng-b.md', before: bBefore, after: bAfter }] })); // 上次没做完的、读得懂的日志
    const port = { assertDirectory: () => undefined };
    const err = await saveStageDecision(two.app as never, { engagementId: 'eng-a', change: { toStage: '投决' }, author: '作者甲', day: '2026-12-03' }, () => '1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WritesPausedError);                                           // 本次保存没有开始:不是「结果待确认」
    expect((err as Error).message).toContain('本次保存没有开始');
    await expect(registerFolder(two.app as never, 'd-1', '/tmp/材料', port as never)).rejects.toBeInstanceOf(WritesPausedError);
    await recoverPending(two.app as never, () => undefined);                                  // 「重启」:恢复收尾
    expect(two.store.get('跟进/eng-b.md')).toBe(bBefore);
    await expect(registerFolder(two.app as never, 'd-1', '/tmp/材料', port as never)).resolves.toBe('/tmp/材料');
  });

  it('the leftover journal is read only once and sorted by that one result: a committed one is cleared (never a pause)', async () => {
    const two = twoNotes();
    two.store.set(JOURNAL_PATH, JSON.stringify({ created: [], committed: true }));
    const orig = two.app.vault.read;
    let journalReads = 0;
    two.app.vault.read = async f => { if (f.path === JOURNAL_PATH) journalReads++; return orig(f); };
    await expect(saveStageDecision(two.app as never, { engagementId: 'eng-a', change: { toStage: '投决' }, author: '作者甲', day: '2026-12-03' }, () => '1')).resolves.toBeDefined();
    expect(journalReads).toBe(1);
  });

  it('recovery checks EVERY path in the journal before touching anything (audit round 15)', async () => {
    const two = twoNotes();
    const aText = two.store.get('跟进/eng-a.md')!;
    const aAfter = aText.replace('stage: 尽调', 'stage: 投决');
    two.store.set('跟进/eng-a.md', aAfter);                                                 // 合法条目:本来可以还原
    two.store.set(JOURNAL_PATH, JSON.stringify({ created: [], modified: [
      { path: '跟进/eng-a.md', before: aText, after: aAfter },
      { path: '设置/基金.md', before: 'x', after: 'y' },                                      // 非法路径排在后面
    ] }));
    const before = Object.fromEntries(two.store);
    await expect(recoverPending(two.app as never)).rejects.toThrow('没有做任何还原或删除');
    expect(Object.fromEntries(two.store)).toEqual(before);                                  // 合法的那条也没有被还原
  });

  it('a journal with the same paths but another batch id, or a non-boolean committed flag, is not "this batch": the state stays unknown (audit round 14)', async () => {
    for (const mutate of [(j: Record<string, unknown>) => { j.batch = 'another-batch'; }, (j: Record<string, unknown>) => { j.committed = 'true'; }]) {
      unblockWrites(); // 上一轮的暂停状态不带到这一轮
      const two = twoNotes();
      const seen = shown(two, 'eng-a', 'eng-b');
      const orig = two.app.vault.process;
      two.app.vault.process = async (f, fn) => {
        const r = await orig(f, fn);
        if (f.path === JOURNAL_PATH) { const j = JSON.parse(two.store.get(JOURNAL_PATH)!) as Record<string, unknown>; mutate(j); two.store.set(JOURNAL_PATH, JSON.stringify(j)); throw new Error('写入返回前出错'); }
        return r;
      };
      await expect(acceptStageBaseline(two.app as never, seen)).rejects.toBeInstanceOf(CommitPendingError);
      expect(parseFrontmatter(two.store.get('跟进/eng-a.md')!).data).toHaveProperty('stage_baseline');   // 没有回滚
    }
  });

  it('a failed rollback that keeps the journal also pauses writes, and its error is the neutral "pending" kind', async () => {
    const two = twoNotes();
    const seen = shown(two, 'eng-a', 'eng-b');
    const orig = two.app.vault.process;
    let bCalls = 0;
    two.app.vault.process = async (f, fn) => {
      if (f.path === JOURNAL_PATH) two.externalWrite('事件/ev-77.md', unrelatedEvent);
      if (f.path === '跟进/eng-b.md' && ++bCalls === 2) throw new Error('磁盘暂时不可写');
      return orig(f, fn);
    };
    await expect(acceptStageBaseline(two.app as never, seen)).rejects.toBeInstanceOf(CommitPendingError);
    await expect(createDealAndOpen(two.app as never, { name: '新项目' }, () => '12345678')).rejects.toBeInstanceOf(WritesPausedError);
  });

  it('a readable journal that is NOT this batch\'s (e.g. "{}") does not count as "pending": the state stays unknown and nothing is rolled back (audit round 13)', async () => {
    const two = twoNotes();
    const seen = shown(two, 'eng-a', 'eng-b');
    const orig = two.app.vault.process;
    two.app.vault.process = async (f, fn) => { const r = await orig(f, fn); if (f.path === JOURNAL_PATH) { two.store.set(JOURNAL_PATH, '{}'); throw new Error('写入返回前出错'); } return r; };
    await expect(acceptStageBaseline(two.app as never, seen)).rejects.toBeInstanceOf(CommitPendingError);
    expect(parseFrontmatter(two.store.get('跟进/eng-a.md')!).data).toHaveProperty('stage_baseline');   // 没有回滚
    expect(parseFrontmatter(two.store.get('跟进/eng-b.md')!).data).toHaveProperty('stage_baseline');
  });

  it('a closed dialog reports an unconfirmed outcome neutrally, not as "did not succeed" (audit round 13)', async () => {
    let fail!: (e: Error) => void;
    const modal = new BaselineModal({} as never, baselineCandidates(new Map(Object.entries(legacy()))), () => new Promise<void>((_r, rej) => { fail = rej; }));
    modal.open();
    const el = (modal as unknown as { contentEl: FakeEl }).contentEl;
    const sel = el.find('select', 'baseline-choice')!; sel.value = '*'; sel.fire('change');
    el.find('button', 'submit')!.fire('click');
    modal.close();
    fail(new CommitPendingError('提交状态无法确认:已保留'));
    await tick();
    expect(Notice.messages).toEqual(['记作起点的结果待确认:提交状态无法确认:已保留']);
  });

  it('marker did NOT land, the write threw, and the journal cannot be read back: also unknown — and the restart then restores both notes (audit round 12)', async () => {
    const two = twoNotes();
    const seen = shown(two, 'eng-a', 'eng-b');
    const aBefore = two.store.get('跟进/eng-a.md')!, bBefore = two.store.get('跟进/eng-b.md')!;
    const orig = two.app.vault.process;
    two.app.vault.process = async (f, fn) => { if (f.path === JOURNAL_PATH) { breakJournalReads(two); throw new Error('日志写不了'); } return orig(f, fn); };
    await expect(acceptStageBaseline(two.app as never, seen)).rejects.toThrow(/提交状态无法确认.*没有回滚/);
    expect(JSON.parse(two.store.get(JOURNAL_PATH)!).committed).toBeUndefined();                        // 日志保留,标记是未提交
    two.app.vault.process = orig;
    two.app.vault.read = (async (f: { path: string }) => two.store.get(f.path) ?? '') as typeof two.app.vault.read;
    await recoverPending(two.app as never, () => undefined);
    expect(two.store.get('跟进/eng-a.md')).toBe(aBefore);                                               // 重启后两篇都被还原
    expect(two.store.get('跟进/eng-b.md')).toBe(bBefore);
    expect(two.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('a single failed read-back is retried once before giving up', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    const orig = fake.app.vault.process;
    const origRead = fake.app.vault.read;
    let journalReads = 0;
    fake.app.vault.read = async f => { if (f.path === JOURNAL_PATH && ++journalReads === 1) throw new Error('偶发读盘故障'); return origRead(f); };
    fake.app.vault.process = async (f, fn) => { const r = await orig(f, fn); if (f.path === JOURNAL_PATH) throw new Error('写入返回前出错'); return r; };
    await expect(acceptStageBaseline(fake.app as never, seen)).resolves.toBe(1);                       // 第二次读到了「已提交」
  });

  it('if writing the marker throws and it did NOT land, everything is rolled back', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    const before = snapshot(fake);
    const orig = fake.app.vault.process;
    fake.app.vault.process = async (f, fn) => { if (f.path === JOURNAL_PATH) throw new Error('日志写不了'); return orig(f, fn); };
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow('日志写不了');
    expect(fake.store.get('跟进/eng-a.md')).toBe(before.get('跟进/eng-a.md'));
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('changes outside the watched folders (a weekly report, settings) do not matter', async () => {
    const fake = setup();
    const seen = shown(fake, 'eng-a');
    onRead(fake, 2, () => { fake.externalWrite('周报/2026-W49-某人.md', '周报'); fake.externalWrite('设置/基金.md', '---\nfunds: [主基金]\n---\n'); });
    await expect(acceptStageBaseline(fake.app as never, seen)).resolves.toBe(1);
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data.stage_baseline).toBe('尽调');
  });

  it("the plugin's own writes to the selected notes are not mistaken for outside changes", async () => {
    const fake = setup();
    await expect(acceptStageBaseline(fake.app as never, shown(fake, 'eng-a'))).resolves.toBe(1);
  });

  it('the listeners are always removed — after success and after a failure', async () => {
    const ok = setup();
    await acceptStageBaseline(ok.app as never, shown(ok, 'eng-a'));
    expect(ok.listenerCount()).toBe(0);
    const bad = setup();
    const seen = shown(bad, 'eng-a');
    onRead(bad, 2, () => bad.externalWrite('项目/新来的.md', 'x'));
    await expect(acceptStageBaseline(bad.app as never, seen)).rejects.toThrow();
    expect(bad.listenerCount()).toBe(0);
  });

  it('where vault events are not available the other checks still work', async () => {
    const fake = setup();
    delete (fake.app.vault as unknown as { on?: unknown }).on;
    await expect(acceptStageBaseline(fake.app as never, shown(fake, 'eng-a'))).resolves.toBe(1);
  });
});

describe('duplicate engagement ids cannot lend their eligibility to another note (audit high #2)', () => {
  it('both notes are reported as unacceptable, and nothing can be baselined', async () => {
    const dup = Object.fromEntries([deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', '尽调'), ['跟进/另一篇.md', eng('eng-a', 'd-1', '尽调')[1]]]);
    const v = new Map(Object.entries(dup));
    const r = findStageViolations(v);
    expect(r).toHaveLength(2);
    expect(r.every(x => !x.baselinable)).toBe(true);
    expect(r[0]!.problems.join()).toContain('重复');
    expect(baselineCandidates(v)).toEqual([]);
  });
  it('a duplicate that appears after the dialog opened cancels the confirmation (nothing is written to either note)', async () => {
    const fake = makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', '尽调')]));
    const seen = shown(fake, 'eng-a');
    fake.store.set('跟进/另一篇.md', fake.store.get('跟进/eng-a.md')!.replace('stage: 尽调', 'stage: 线索')); // 同 ID、本来一致的另一篇
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, seen)).rejects.toThrow();
    expect(snapshot(fake)).toEqual(before);
  });
});

describe('the baseline fields themselves are validated (audit medium #2, #3)', () => {
  it('a boolean or list stage_baseline is invalid, not "absent" — it cannot be silently overwritten', () => {
    for (const raw of ['true', '[初聊]']) {
      const v = new Map(Object.entries(Object.fromEntries([deal('d-1', '示例项目甲'), ['跟进/eng-a.md', `---\nengagement_id: eng-a\ndeal_id: d-1\nfund_id: 主基金\nstage: 初聊\noutcome:\nstage_baseline: ${raw}\n---\n`]])));
      const r = findStageViolations(v);
      expect(r, raw).toHaveLength(1);
      expect(r[0]!.baselinable, raw).toBe(false);
      expect(baselineCandidates(v), raw).toEqual([]);
    }
  });
  it('a missing deal_id is a non-acceptable problem', () => {
    const v = new Map(Object.entries({ '跟进/eng-a.md': '---\nengagement_id: eng-a\nstage: 初聊\noutcome:\n---\n' }));
    const r = findStageViolations(v);
    expect(r[0]!.problems.join()).toContain('缺少项目 ID');
    expect(r[0]!.baselinable).toBe(false);
  });
  it('a leftover absorbed-events list does not hide new events when there is no valid baseline', () => {
    const base = '---\nengagement_id: eng-a\ndeal_id: d-1\nfund_id: 主基金\nstage: 线索\noutcome:\nstage_baseline_events: [ev-9]\n---\n';
    const v = new Map(Object.entries(Object.fromEntries([deal('d-1', '示例项目甲'), ['跟进/eng-a.md', base], ['事件/ev-9.md', '---\nevent_id: ev-9\ndeal_id: d-1\nengagement_id: eng-a\ntype: 决策\nday: 2026-12-03\nstage_from: 线索\nstage_to: 初聊\n---\n']])));
    // 现状是「线索」。若 ev-9 被错误地当成「已吸收」而忽略,就没有任何事件,现状=起点,会误放行;正确做法是它仍参与核对:线索→初聊 之后走不回「线索」
    expect(findStageViolations(v)).toHaveLength(1);
  });
  it('every confirmation writes the complete absorbed list, including an empty one (stale entries cannot survive)', async () => {
    const stale = '---\nengagement_id: eng-a\ndeal_id: d-1\nfund_id: 主基金\nstage: 尽调\noutcome:\nstage_baseline: 初聊\nstage_baseline_events: [ev-old]\n---\n';
    const fake = makeFakeApp(Object.fromEntries([deal('d-1', '示例项目甲'), ['跟进/eng-a.md', stale]]));
    await acceptStageBaseline(fake.app as never, shown(fake, 'eng-a'));
    const d = parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data;
    expect(d.stage_baseline).toBe('尽调');
    expect(d.stage_baseline_events).toEqual([]);
  });
});

describe('BaselineModal', () => {
  const items = (): BaselineCandidate[] => baselineCandidates(new Map(Object.entries(legacy())));
  const open = (list: BaselineCandidate[], submit: (s: BaselineCandidate[]) => Promise<void> = async () => {}) => {
    const m = new BaselineModal({} as never, list, submit);
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    return { m, el, sel: el.find('select', 'baseline-choice')!, why: el.find('div', 'baseline-why')!, error: el.find('div', 'deal-flow-error')!, button: el.find('button', 'submit')! };
  };

  it('offers 请选择… first (nothing is chosen by default), then 全部 N 条, then each candidate with its state', () => {
    const { sel } = open(items());
    const t = texts(sel);
    expect(sel.value).toBe('');
    expect(t[0]).toBe('请选择…');
    expect(t[1]).toBe('全部 2 条');
    expect(t.slice(1).join('|')).toContain('当前「尽调」');
    expect(t.slice(1).join('|')).toContain('当前「初聊」');
  });

  it('explains the reason for the chosen one, and states what the action does and does not do', () => {
    const { sel, why, el } = open(items());
    expect(why.text).toContain('选一条');
    sel.value = '*'; sel.fire('change');
    expect(why.text).toContain('将确认 2 条跟进');
    sel.value = 'eng-a|跟进/eng-a.md'; sel.fire('change');
    expect(why.text).toContain('当前是「尽调」');
    expect(why.text).toContain('已有的 0 条决策事件');
    expect(el.all().some(c => c.text.includes('不产生决策事件'))).toBe(true);
  });

  it('does nothing until something is chosen (no accidental batch confirmation)', async () => {
    const calls: unknown[] = [];
    const { button, error } = open(items(), async s => { calls.push(s); });
    button.fire('click'); await tick();
    expect(error.text).toContain('请先选');
    expect(calls).toEqual([]);
  });

  it('submits every candidate for 全部, or just the chosen one', async () => {
    const calls: string[][] = [];
    const a = open(items(), async s => { calls.push(s.map(x => x.engagement.id)); });
    a.sel.value = '*'; a.sel.fire('change'); a.button.fire('click'); await tick();
    expect(calls[0]!.slice().sort()).toEqual(['eng-a', 'eng-b']);
    const b = open(items(), async s => { calls.push(s.map(x => x.engagement.id)); });
    b.sel.value = 'eng-b|跟进/eng-b.md'; b.sel.fire('change'); b.button.fire('click'); await tick();
    expect(calls[1]).toEqual(['eng-b']);
    expect((b.m as unknown as { opened: boolean }).opened).toBe(false);
  });

  it('keeps the dialog open and shows the reason when it fails; disables everything while working', async () => {
    let fail!: (e: Error) => void;
    const { m, sel, button, error, el } = open(items(), () => new Promise<void>((_r, rej) => { fail = rej; }));
    sel.value = '*'; sel.fire('change');
    button.fire('click');
    expect([sel.disabled, button.disabled, el.find('button', 'cancel')!.disabled]).toEqual([true, true, true]);
    expect(button.text).toBe('保存中…');
    fail(new Error('文件被锁')); await tick();
    expect(error.text).toBe('文件被锁');
    expect((m as unknown as { opened: boolean }).opened).toBe(true);
    expect(button.disabled).toBe(false);
  });

  it('a failure after closing becomes a notice', async () => {
    let fail!: (e: Error) => void;
    const { m, button, sel } = open(items(), () => new Promise<void>((_r, rej) => { fail = rej; }));
    sel.value = '*'; sel.fire('change');
    button.fire('click'); m.close(); fail(new Error('磁盘已满')); await tick();
    expect(Notice.messages).toEqual(['没有记作起点:磁盘已满']);
  });

  it('with nothing to accept it only offers to close and says why', () => {
    const { el } = open([]);
    expect(el.find('select')).toBeUndefined();
    expect(el.all().some(c => c.text.includes('没有可以记作起点的跟进'))).toBe(true);
    expect(el.find('button', 'cancel')!.text).toBe('关闭');
  });
});

describe('the command and the notices', () => {
  const boot = async (initial: Record<string, string>) => {
    const fake = makeFakeApp(initial);
    const plugin = new DealFlowPlugin(fake.app as never, {} as never);
    await plugin.onload();
    await fake.runLayoutReady();
    const cmd = (id: string) => (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === id)!;
    return { fake, cmd };
  };

  it('registers the command, and the start-up notice points to it when the problem can be accepted', async () => {
    const { cmd } = await boot(legacy());
    expect(cmd('accept-baseline').name).toBe('把跟进的当前状态记作起点');
    const msg = Notice.messages.find(m => m.includes('对不上'))!;
    expect(msg).toContain('把跟进的当前状态记作起点');
  });

  it('the notice does NOT suggest it when the problems are not acceptable (invalid data)', async () => {
    Notice.reset();
    await boot(Object.fromEntries([deal('d-1', '示例项目甲'), eng('eng-x', 'd-1', '终面')]));
    const msg = Notice.messages.find(m => m.includes('对不上'))!;
    expect(msg).toBeDefined();
    expect(msg).not.toContain('记作起点');
  });

  it('the command opens the dialog with the candidates; accepting clears the start-up warning on the next start', async () => {
    const { fake, cmd } = await boot(legacy());
    await cmd('accept-baseline').callback!();
    const root = (Modal.instances.at(-1) as unknown as { contentEl: FakeEl }).contentEl;
    expect(texts(root.find('select', 'baseline-choice')!).slice(0, 2)).toEqual(['请选择…', '全部 2 条']);
    const pick = root.find('select', 'baseline-choice')!; pick.value = '*'; pick.fire('change');
    root.find('button', 'submit')!.fire('click'); await tick(); await tick();
    expect(Notice.messages.some(m => m.startsWith('已把 2 条跟进的当前状态记作起点'))).toBe(true);
    Notice.reset();
    const again = await boot(Object.fromEntries(fake.store));
    expect(Notice.messages.filter(m => m.includes('对不上'))).toEqual([]);
    expect(again.cmd('accept-baseline')).toBeDefined();
  });

  it('accepting syncs the project summary to the accepted state, without resetting any clock (audit M4)', async () => {
    const { fake, cmd } = await boot(legacy());
    // 启动之后又有人在 Obsidian 里把阶段改了:项目摘要过时
    fake.store.set('跟进/eng-a.md', fake.store.get('跟进/eng-a.md')!.replace('stage: 尽调', 'stage: 投决'));
    const clockBefore = parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data.stale_from;
    await cmd('accept-baseline').callback!();
    const root = (Modal.instances.at(-1) as unknown as { contentEl: FakeEl }).contentEl;
    const pick = root.find('select', 'baseline-choice')!; pick.value = 'eng-a|跟进/eng-a.md'; pick.fire('change');
    root.find('button', 'submit')!.fire('click'); await tick(); await tick(); await tick();
    expect(parseFrontmatter(fake.store.get('项目/示例项目甲.md')!).data.engagement_summary).toEqual(['主基金 · 投决']);
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data.stale_from).toBe(clockBefore);
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data.last_activity ?? null).toBeNull();
  });

  it('with nothing to accept the dialog says so instead of listing anything', async () => {
    const { cmd } = await boot(Object.fromEntries([deal('d-1', '示例项目甲')]));
    await cmd('accept-baseline').callback!();
    const root = (Modal.instances.at(-1) as unknown as { contentEl: FakeEl }).contentEl;
    expect(root.find('select')).toBeUndefined();
  });
});
