import { describe, it, expect, beforeEach } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Modal, Notice, type Command, type FakeEl } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { BaselineModal } from '../../src/shell/BaselineModal';
import { acceptStageBaseline, saveStageDecision } from '../../src/shell/actions';
import { JOURNAL_PATH } from '../../src/shell/journal';
import { baselineCandidates, findStageViolations, type BaselineCandidate } from '../../src/core/stages';
import { parseFrontmatter } from '../../src/core/frontmatter';

beforeEach(() => { Notice.reset(); Modal.instances.length = 0; });
const tick = () => new Promise(r => setTimeout(r, 0));
const texts = (sel: FakeEl) => sel.children.map(c => c.text);
const deal = (id: string, name: string) => [`项目/${name}.md`, `---\ndeal_id: ${id}\nname: ${name}\naliases: []\ntags: [deal]\nengagement_summary: []\n---\n# ${name}\n`] as const;
const eng = (id: string, dealId: string, stage: string) =>
  [`跟进/${id}.md`, `---\nengagement_id: ${id}\ndeal_id: ${dealId}\nfund_id: 主基金\nstage: ${stage}\noutcome:\ndrop_reason:\nstarted: 2026-11-01\n---\n跟进\n`] as const;
const legacy = () => Object.fromEntries([deal('d-1', '示例项目甲'), deal('d-2', '示例项目乙'), eng('eng-a', 'd-1', '尽调'), eng('eng-b', 'd-2', '初聊')]);
const snapshot = (f: ReturnType<typeof makeFakeApp>) => new Map(f.store);

describe('acceptStageBaseline', () => {
  it('records the current states as the starting points, writing nothing else, and the check goes quiet', async () => {
    const fake = makeFakeApp(legacy());
    const before = snapshot(fake);
    expect(await acceptStageBaseline(fake.app as never, ['eng-a', 'eng-b'])).toBe(2);
    const changed = [...fake.store.keys()].filter(k => before.get(k) !== fake.store.get(k)).sort();
    expect(changed).toEqual(['跟进/eng-a.md', '跟进/eng-b.md']);
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data).toMatchObject({ stage: '尽调', stage_baseline: '尽调' });
    expect(findStageViolations(new Map(fake.store))).toEqual([]);
    expect([...fake.store.keys()].filter(k => k.startsWith('事件/'))).toEqual([]);        // 不产生事件
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('after accepting, ordinary stage changes keep working and stay consistent', async () => {
    const fake = makeFakeApp(legacy());
    await acceptStageBaseline(fake.app as never, ['eng-a']);
    await saveStageDecision(fake.app as never, { engagementId: 'eng-a', change: { toStage: '投决' }, author: '作者甲', day: '2026-12-03' }, () => '60000000');
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data.stage).toBe('投决');
    expect(findStageViolations(new Map(fake.store)).map(v => v.engagementId)).toEqual(['eng-b']); // 只剩没确认的那条
  });

  it('refuses an engagement that is already consistent, and writes nothing', async () => {
    const fake = makeFakeApp({ ...legacy(), ...Object.fromEntries([eng('eng-c', 'd-1', '线索')]) });
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, ['eng-c'])).rejects.toThrow('不需要记作起点');
    expect(snapshot(fake)).toEqual(before);
  });

  it('refuses data that is itself invalid, so a baseline cannot hide it', async () => {
    const fake = makeFakeApp({ ...legacy(), ...Object.fromEntries([eng('eng-x', 'd-1', '终面')]) });
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, ['eng-x'])).rejects.toThrow('数据本身有问题');
    expect(snapshot(fake)).toEqual(before);
  });

  it('all or nothing: one bad id in the batch means no note is touched', async () => {
    const fake = makeFakeApp(legacy());
    const before = snapshot(fake);
    await expect(acceptStageBaseline(fake.app as never, ['eng-a', 'eng-nope'])).rejects.toThrow();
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
    await expect(acceptStageBaseline(fake.app as never, ['eng-a', 'eng-b'])).rejects.toThrow('文件被锁');
    expect(snapshot(fake)).toEqual(before);
  });

  it('refuses if the engagement was changed by someone else between reading and writing', async () => {
    const fake = makeFakeApp(legacy());
    const orig = fake.app.vault.read;
    let n = 0;
    // 候选是第一次读出来的;写入前(第二次读到这篇)它已被改成了别的阶段
    fake.app.vault.read = async f => { const v = await orig(f); return f.path === '跟进/eng-a.md' && ++n === 2 ? v.replace('stage: 尽调', 'stage: 投决') : v; };
    await expect(acceptStageBaseline(fake.app as never, ['eng-a'])).rejects.toThrow('被改动过');
    expect(parseFrontmatter(fake.store.get('跟进/eng-a.md')!).data).not.toHaveProperty('stage_baseline');
  });
});

describe('BaselineModal', () => {
  const items = (): BaselineCandidate[] => baselineCandidates(new Map(Object.entries(legacy())));
  const open = (list: BaselineCandidate[], submit: (ids: string[]) => Promise<void> = async () => {}) => {
    const m = new BaselineModal({} as never, list, submit);
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    return { m, el, sel: el.find('select', 'baseline-choice')!, why: el.find('div', 'baseline-why')!, error: el.find('div', 'deal-flow-error')!, button: el.find('button', 'submit')! };
  };

  it('offers 全部 N 条 first, then each candidate with its state', () => {
    const { sel } = open(items());
    const t = texts(sel);
    expect(t[0]).toBe('全部 2 条');
    expect(t.slice(1).join('|')).toContain('当前「尽调」');
    expect(t.slice(1).join('|')).toContain('当前「初聊」');
  });

  it('explains the reason for the chosen one, and states what the action does and does not do', () => {
    const { sel, why, el } = open(items());
    expect(why.text).toContain('没有决策事件记录');
    sel.value = 'eng-a'; sel.fire('change');
    expect(why.text).toContain('当前是「尽调」');
    expect(el.all().some(c => c.text.includes('不产生决策事件'))).toBe(true);
  });

  it('submits every candidate for 全部, or just the chosen one', async () => {
    const calls: string[][] = [];
    const a = open(items(), async ids => { calls.push(ids); });
    a.button.fire('click'); await tick();
    expect(calls[0]!.slice().sort()).toEqual(['eng-a', 'eng-b']);
    const b = open(items(), async ids => { calls.push(ids); });
    b.sel.value = 'eng-b'; b.sel.fire('change'); b.button.fire('click'); await tick();
    expect(calls[1]).toEqual(['eng-b']);
    expect((b.m as unknown as { opened: boolean }).opened).toBe(false);
  });

  it('keeps the dialog open and shows the reason when it fails; disables everything while working', async () => {
    let fail!: (e: Error) => void;
    const { m, sel, button, error, el } = open(items(), () => new Promise<void>((_r, rej) => { fail = rej; }));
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
    const { m, button } = open(items(), () => new Promise<void>((_r, rej) => { fail = rej; }));
    button.fire('click'); m.close(); fail(new Error('磁盘已满')); await tick();
    expect(Notice.messages).toEqual(['没有记作起点:磁盘已满']);
  });

  it('with nothing to accept it only offers to close and says why', () => {
    const { el } = open([]);
    expect(el.find('select')).toBeUndefined();
    expect(el.all().some(c => c.text.includes('每条跟进的阶段都能由决策事件解释'))).toBe(true);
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
    expect(texts(root.find('select', 'baseline-choice')!)[0]).toBe('全部 2 条');
    root.find('button', 'submit')!.fire('click'); await tick(); await tick();
    expect(Notice.messages.some(m => m.startsWith('已把 2 条跟进的当前状态记作起点'))).toBe(true);
    Notice.reset();
    const again = await boot(Object.fromEntries(fake.store));
    expect(Notice.messages.filter(m => m.includes('对不上'))).toEqual([]);
    expect(again.cmd('accept-baseline')).toBeDefined();
  });

  it('with nothing to accept the dialog says so instead of listing anything', async () => {
    const { cmd } = await boot(Object.fromEntries([deal('d-1', '示例项目甲')]));
    await cmd('accept-baseline').callback!();
    const root = (Modal.instances.at(-1) as unknown as { contentEl: FakeEl }).contentEl;
    expect(root.find('select')).toBeUndefined();
  });
});
