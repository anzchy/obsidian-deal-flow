import { describe, it, expect, beforeEach, vi } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Modal, Notice, type Command, type FakeEl } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { ReportModal } from '../../src/shell/ReportModal';
import { StageChangeModal } from '../../src/shell/StageChangeModal';
import { createDealAndOpen, createEngagementAndOpen, ensureScaffold } from '../../src/shell/actions';
import { parseFrontmatter } from '../../src/core/frontmatter';
import type { Deal } from '../../src/core/deals';
import type { Engagement } from '../../src/core/engagements';
import type { Row, SavePlan } from '../../src/core/reports';

const failCheck = vi.hoisted(() => ({ on: false }));
vi.mock('../../src/core/stages', async orig => {
  const m = await orig<typeof import('../../src/core/stages')>();
  return { ...m, findStageViolations: (...a: Parameters<typeof m.findStageViolations>) => { if (failCheck.on) throw new Error('检查坏了'); return m.findStageViolations(...a); } };
});
beforeEach(() => { Notice.reset(); failCheck.on = false; Modal.instances.length = 0; });
const tick = () => new Promise(r => setTimeout(r, 0));
const texts = (sel: FakeEl) => sel.children.map(c => c.text);
const deals: Deal[] = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }, { id: 'd-2', name: '示例项目乙', aliases: [], path: '项目/乙.md' }];
const eng = (id: string, dealId: string, o: Partial<Engagement> = {}): Engagement =>
  ({ id, dealId, fund: '主基金', stage: '初聊', outcome: null, started: '2026-11-01', path: `跟进/${id}.md`, ...o });

// ───── 周报弹窗里的阶段变化 ─────
const openReport = (es: Engagement[], saved: Row[][] = [], plan: Partial<SavePlan> = {}) => {
  const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲',
    async () => ({ add: [], keep: [], remove: [], files: ['周报/x.md'], ...plan }), async r => { saved.push(r); }, es);
  m.open();
  const el = () => (m as unknown as { contentEl: FakeEl }).contentEl;
  const row = () => el().find('div', 'deal-flow-rows')!.children[0]!;
  const pickDeal = (id: string) => { const s = row().find('select', 'deal')!; s.value = id; s.fire('change'); };
  const setType = (t: string) => { const s = row().find('select', 'type')!; s.value = t; s.fire('change'); };
  const stageSel = () => row().find('select', 'stage-choice');
  const pickStage = (v: string) => { const s = stageSel()!; s.value = v; s.fire('change'); };
  const fillText = () => { const t = row().find('input', 'text')!; t.value = '例会上定了'; t.fire('input'); };
  const save = async () => { el().find('button', 'save')!.fire('click'); await tick(); };
  return { el, row, pickDeal, setType, stageSel, pickStage, fillText, save };
};

describe('ReportModal: a decision can carry a stage change (WEEK-05)', () => {
  it('shows no stage control for 进展 or 待办, nor before a project is chosen', () => {
    const { row, pickDeal, setType, stageSel } = openReport([eng('eng-a', 'd-1')]);
    expect(stageSel()).toBeUndefined();
    pickDeal('d-1');
    expect(stageSel()).toBeUndefined();               // 默认类型是进展
    setType('决策');
    expect(stageSel()).toBeDefined();
    setType('待办');
    expect(stageSel()).toBeUndefined();
    expect(row().find('div', 'df-row-stage')).toBeUndefined();
  });

  it('offers only legal choices for the engagement the row lands on (next step, earlier stages, outcomes)', () => {
    const { pickDeal, setType, stageSel } = openReport([eng('eng-a', 'd-1', { stage: '深入' })]);
    pickDeal('d-1'); setType('决策');
    expect(texts(stageSel()!)).toEqual(['无阶段变化', '推进到「立项」', '回退到「初聊」', '回退到「线索」', '结局:已投', '结局:放弃', '结局:观察池']);
  });

  it('shows the reason box only for a regress or an outcome, and says when it is required', () => {
    const { row, pickDeal, setType, pickStage } = openReport([eng('eng-a', 'd-1', { stage: '深入' })]);
    pickDeal('d-1'); setType('决策');
    expect(row().find('input', 'stage-reason')).toBeUndefined();
    pickStage('to:立项');
    expect(row().find('input', 'stage-reason')).toBeUndefined();
    pickStage('to:初聊');
    expect(row().find('input', 'stage-reason')!.attrs.placeholder).toContain('必填');
    pickStage('out:放弃');
    expect(row().find('input', 'stage-reason')!.attrs.placeholder).toContain('必填');
    pickStage('out:已投');
    expect(row().find('input', 'stage-reason')!.attrs.placeholder).toContain('选填');
  });

  it('sends the chosen change (and reason) with the row when saving', async () => {
    const saved: Row[][] = [];
    const { pickDeal, setType, pickStage, row, fillText, save } = openReport([eng('eng-a', 'd-1', { stage: '深入' })], saved);
    pickDeal('d-1'); setType('决策'); fillText();
    pickStage('out:放弃');
    const r = row().find('input', 'stage-reason')!; r.value = '团队不稳'; r.fire('input');
    await save();
    expect(saved[0]![0]!.stage).toEqual({ outcome: '放弃', reason: '团队不稳' });
  });

  it('rows without a stage change carry no stage at all', async () => {
    const saved: Row[][] = [];
    const { pickDeal, setType, fillText, save } = openReport([eng('eng-a', 'd-1')], saved);
    pickDeal('d-1'); setType('决策'); fillText();
    await save();
    expect(saved[0]![0]).not.toHaveProperty('stage');
  });

  it('changing the type away from 决策, the project, or the engagement drops the stage change', async () => {
    const saved: Row[][] = [];
    const m = openReport([eng('eng-a', 'd-1'), eng('eng-b', 'd-1', { fund: '专项基金A', stage: '深入' }), eng('eng-c', 'd-2')], saved);
    m.pickDeal('d-1'); m.setType('决策'); m.fillText();
    const eSel = () => m.row().find('select', 'engagement')!;
    eSel().value = 'eng-b'; eSel().fire('change');
    m.pickStage('to:立项');
    expect(m.stageSel()!.value).toBe('to:立项');
    eSel().value = 'eng-a'; eSel().fire('change');            // 换跟进:选项依赖当前阶段,清掉
    expect(m.stageSel()!.value).toBe('');
    m.pickStage('to:深入');
    m.setType('进展');                                          // 换类型:清掉
    m.setType('决策'); m.fillText();
    expect(m.stageSel()!.value).toBe('');
    m.pickStage('to:深入');
    m.pickDeal('d-2');                                          // 换项目:清掉
    expect(m.stageSel()!.value).toBe('');
    await m.save();
    expect(saved[0]![0]).not.toHaveProperty('stage');
  });

  it('with several engagements and none chosen, asks to choose first; 仅项目 offers no stage change', () => {
    const { row, pickDeal, setType, stageSel } = openReport([eng('eng-a', 'd-1'), eng('eng-b', 'd-1', { fund: '专项基金A' })]);
    pickDeal('d-1'); setType('决策');
    expect(stageSel()).toBeUndefined();
    expect(row().find('div', 'stage-note')!.text).toContain('先选跟进');
    const e = row().find('select', 'engagement')!; e.value = 'project-only'; e.fire('change');
    expect(stageSel()).toBeUndefined();
    expect(row().find('div', 'stage-note')).toBeUndefined();
  });

  it('a project with no engagement, or whose only engagement already ended (已投), offers no stage change and says why', () => {
    const none = openReport([]);
    none.pickDeal('d-1'); none.setType('决策');
    expect(none.stageSel()).toBeUndefined();
    const won = openReport([eng('eng-a', 'd-1', { stage: null, outcome: '已投' })]);
    won.pickDeal('d-1'); won.setType('决策');
    expect(won.stageSel()).toBeUndefined();
    expect(won.row().find('div', 'stage-note')!.text).toContain('已有结局');
  });

  it('disables the new controls while saving', async () => {
    let release!: () => void;
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲', async () => ({ add: [], keep: [], remove: [], files: [] }), () => new Promise<void>(r => { release = r; }), [eng('eng-a', 'd-1')]);
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    const d = el.find('select', 'deal')!; d.value = 'd-1'; d.fire('change');
    const t = el.find('select', 'type')!; t.value = '决策'; t.fire('change');
    const s = el.find('select', 'stage-choice')!; s.value = 'out:放弃'; s.fire('change');
    const reason = el.find('input', 'stage-reason')!; reason.value = '方向变化'; reason.fire('input');
    const text = el.find('input', 'text')!; text.value = '记录放弃'; text.fire('input');
    el.find('button', 'save')!.fire('click');
    expect(el.find('select', 'stage-choice')!.disabled).toBe(true);
    expect(el.find('input', 'stage-reason')!.disabled).toBe(true);
    release(); await tick();
  });

  it('the preview names the engagements that will change and warns the events cannot be deleted', async () => {
    const { el, pickDeal, setType, fillText, pickStage } = openReport([eng('eng-a', 'd-1')], [], { changes: ['示例项目甲 · 主基金:初聊 → 深入'] });
    pickDeal('d-1'); setType('决策'); fillText(); pickStage('to:深入');
    el().find('button', 'preview')!.fire('click'); await tick();
    const line = el().find('div', 'plan-changes')!;
    expect(line.text).toContain('示例项目甲 · 主基金:初聊 → 深入');
    expect(line.text).toContain('不可删除');
  });
});

// ───── 更改跟进阶段弹窗 ─────
const openStage = (es: Engagement[], submit: (id: string, c: unknown, a: string) => Promise<void> = async () => {}, def: string | null = null, author = '作者甲') => {
  const m = new StageChangeModal({} as never, deals, es, def, author, submit);
  m.open();
  const el = (m as unknown as { contentEl: FakeEl }).contentEl;
  return {
    m, el, engSel: el.find('select', 'stage-engagement')!, choice: el.find('select', 'stage-choice')!, reason: el.find('input', 'stage-reason')!,
    author: el.find('input', 'author')!, error: el.find('div', 'deal-flow-error')!, button: el.find('button', 'submit')!,
  };
};
const choose = (c: FakeEl, v: string) => { c.value = v; c.fire('change'); };
const hidden = (reason: FakeEl) => reason.parentElement!.parentElement!.cls.split(/\s+/).includes('df-hidden');

describe('StageChangeModal (ENG-02, ENG-03, ENG-04)', () => {
  it('lists only engagements still in progress, labelled 项目 · 基金 · 阶段', () => {
    const { engSel } = openStage([eng('eng-a', 'd-1', { stage: '线索' }), eng('eng-b', 'd-2', { stage: '深入' }), eng('eng-c', 'd-1', { stage: null, outcome: '放弃' })]);
    expect([...texts(engSel)].sort()).toEqual(['示例项目乙 · 2026 · 主基金 · 深入', '示例项目甲 · 2026 · 主基金 · 线索']);
  });

  it('tells two identical-looking engagements apart', () => {
    const { engSel: sel } = openStage([eng('eng-aaaa1111', 'd-1', { started: '2026-10-01' }), eng('eng-bbbb2222', 'd-1', { started: '2026-11-01' })]);
    const t = texts(sel);
    expect(new Set(t).size).toBe(2);
    expect(t[0]).toContain('aaaa1111');
  });

  it('offers only legal changes for the selected engagement and refreshes them when it changes', () => {
    const { engSel: sel, choice } = openStage([eng('eng-a', 'd-1', { stage: '线索' }), eng('eng-b', 'd-2', { stage: '深入' })], async () => {}, 'eng-a');
    expect(texts(choice)).toEqual(['选择阶段变化…', '推进到「初聊」', '结局:已投', '结局:放弃', '结局:观察池']);
    sel.value = 'eng-b'; sel.fire('change');
    expect(texts(choice)).toEqual(['选择阶段变化…', '推进到「立项」', '回退到「初聊」', '回退到「线索」', '结局:已投', '结局:放弃', '结局:观察池']);
    expect(choice.value).toBe('');
  });

  it('preselects the given engagement', () => {
    const { engSel: sel } = openStage([eng('eng-a', 'd-1'), eng('eng-b', 'd-2')], async () => {}, 'eng-b');
    expect(sel.value).toBe('eng-b');
  });

  it('asks for a choice when none was made, and submits nothing', async () => {
    const calls: unknown[] = [];
    const { button, error } = openStage([eng('eng-a', 'd-1')], async (...a) => { calls.push(a); });
    button.fire('click'); await tick();
    expect(error.text).toBe('请选阶段变化');
    expect(calls).toEqual([]);
  });

  it('asks for the author, and submits (engagement, change, author) otherwise', async () => {
    const calls: unknown[][] = [];
    const { choice, author, button, error, m } = openStage([eng('eng-a', 'd-1', { stage: '线索' })], async (...a) => { calls.push(a); });
    choose(choice, 'to:初聊');
    author.value = '  '; button.fire('click'); await tick();
    expect(error.text).toBe('请填写作者');
    author.value = '作者乙'; button.fire('click'); await tick();
    expect(calls).toEqual([['eng-a', { toStage: '初聊', reason: '' }, '作者乙']]);
    expect((m as unknown as { opened: boolean }).opened).toBe(false);
  });

  it('shows the reason box only when needed; the reason travels with a regress or outcome', async () => {
    const calls: unknown[][] = [];
    const { choice, reason, button } = openStage([eng('eng-a', 'd-1', { stage: '深入' })], async (...a) => { calls.push(a); });
    expect(hidden(reason)).toBe(true);
    choose(choice, 'to:立项');
    expect(hidden(reason)).toBe(true);
    choose(choice, 'out:放弃');
    expect(hidden(reason)).toBe(false);
    expect(reason.attrs.placeholder).toContain('必填');
    reason.value = '估值太高'; button.fire('click'); await tick();
    expect(calls[0]![1]).toEqual({ outcome: '放弃', reason: '估值太高' });
  });

  it('never carries a reason the user can no longer see: switching to 推进 or to another engagement clears it', async () => {
    const calls: unknown[][] = [];
    const { engSel, choice, reason, button } = openStage([eng('eng-a', 'd-1', { stage: '深入' }), eng('eng-b', 'd-2', { stage: '深入' })], async (...a) => { calls.push(a); }, 'eng-a');
    choose(choice, 'out:放弃'); reason.value = '团队内讧';
    choose(choice, 'to:立项');                       // 改选推进:原因框藏起来,里面的旧文字必须清掉
    expect(reason.value).toBe('');
    choose(choice, 'out:放弃'); reason.value = '团队内讧';
    engSel.value = 'eng-b'; engSel.fire('change');   // 换了公司:上一家的原因不能留下
    expect(reason.value).toBe('');
    choose(choice, 'to:立项'); button.fire('click'); await tick();
    expect(calls[0]![1]).toEqual({ toStage: '立项', reason: '' });
  });

  it('even if the box still holds text, a choice that does not take a reason sends none', async () => {
    const calls: unknown[][] = [];
    const { choice, reason, button } = openStage([eng('eng-a', 'd-1', { stage: '深入' })], async (...a) => { calls.push(a); });
    choose(choice, 'to:立项');
    reason.value = '残留';
    button.fire('click'); await tick();
    expect(calls[0]![1]).toEqual({ toStage: '立项', reason: '' });
  });

  it('Enter in the reason or author box submits, but not during IME composition', async () => {
    const calls: unknown[][] = [];
    const { choice, reason, author } = openStage([eng('eng-a', 'd-1', { stage: '深入' })], async (...a) => { calls.push(a); });
    choose(choice, 'out:放弃'); reason.value = '估值太高';
    reason.fire('keydown', { key: 'Enter', isComposing: true }); author.fire('keydown', { key: 'Enter', isComposing: true }); await tick();
    expect(calls).toEqual([]);
    reason.fire('keydown', { key: 'Enter' }); await tick();
    expect(calls).toHaveLength(1);
  });

  it('keeps the dialog open with the reason shown when the save is refused (e.g. 放弃 without a reason)', async () => {
    const { choice, button, error, m } = openStage([eng('eng-a', 'd-1', { stage: '深入' })], async () => { throw new Error('放弃必须填放弃原因'); });
    choose(choice, 'out:放弃'); button.fire('click'); await tick();
    expect(error.text).toBe('放弃必须填放弃原因');
    expect(choice.value).toBe('out:放弃');
    expect((m as unknown as { opened: boolean }).opened).toBe(true);
    expect(button.disabled).toBe(false);
  });

  it('disables everything while saving and turns a failure after closing into a notice', async () => {
    let fail!: (e: Error) => void;
    const { m, choice, engSel: sel, reason, author, button, el } = openStage([eng('eng-a', 'd-1', { stage: '深入' })], () => new Promise<void>((_r, rej) => { fail = rej; }));
    choose(choice, 'out:放弃'); reason.value = '原因'; button.fire('click');
    expect([sel.disabled, choice.disabled, reason.disabled, author.disabled, button.disabled, el.find('button', 'cancel')!.disabled]).toEqual([true, true, true, true, true, true]);
    expect(button.text).toBe('保存中…');
    m.close(); fail(new Error('磁盘已满')); await tick();
    expect(Notice.messages).toEqual(['阶段没有更改成功:磁盘已满']);
  });

  it('with nothing in progress it only offers to close and explains why', () => {
    const { el } = openStage([eng('eng-a', 'd-1', { stage: null, outcome: '观察池' })]);
    expect(el.find('select')).toBeUndefined();
    expect(el.all().some(c => c.text.includes('没有进行中的跟进'))).toBe(true);
    expect(el.find('button', 'cancel')!.text).toBe('关闭');
  });
});

// ───── 命令、启动提示 ─────
const boot = async (initial: Record<string, string> = {}) => {
  const fake = makeFakeApp(initial);
  const plugin = new DealFlowPlugin(fake.app as never, {} as never);
  await plugin.onload();
  await fake.runLayoutReady();
  const cmd = (id: string) => (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === id)!;
  return { fake, plugin, cmd };
};
const seedVault = async () => {
  const fake = makeFakeApp();
  await ensureScaffold(fake.app as never);
  const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  const { engagement } = await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '主基金' }, () => '11111111', '2026-12-01');
  return { files: Object.fromEntries(fake.store), deal, engagement };
};

describe('commands and the start-up check', () => {
  it('registers 更改跟进阶段 and 检查跟进数据', async () => {
    const { cmd } = await boot();
    expect(cmd('change-stage').name).toBe('更改跟进阶段');
    expect(cmd('check-stages').name).toBe('检查跟进数据');
  });

  it('says nothing at start-up when every engagement is explained by its history', async () => {
    const { files } = await seedVault();
    Notice.reset();
    await boot(files);
    expect(Notice.messages.filter(m => m.includes('对不上'))).toEqual([]);
  });

  it('at start-up warns when a property was edited by hand to bypass the rules, and names the note', async () => {
    const { files, engagement } = await seedVault();
    files[engagement.path] = files[engagement.path]!.replace('stage: 线索', 'stage: 投决'); // 手改:跳了五级,没有事件
    Notice.reset();
    await boot(files);
    const msg = Notice.messages.find(m => m.includes('对不上'))!;
    expect(msg).toContain(engagement.path);
    expect(msg).toContain('投决');
    expect(msg).toContain('更改跟进阶段');
  });

  it('the 检查跟进数据 command reports consistency, or lists the offenders', async () => {
    const { files, engagement } = await seedVault();
    const ok = await boot(files);
    Notice.reset();
    await ok.cmd('check-stages').callback!();
    expect(Notice.messages[0]).toContain('跟进数据一致');
    ok.fake.store.set(engagement.path, files[engagement.path]!.replace('stage: 线索', 'stage: 尽调'));
    Notice.reset();
    await ok.cmd('check-stages').callback!();
    expect(Notice.messages[0]).toContain('有 1 条跟进');
    expect(Notice.messages[0]).toContain(engagement.path);
  });

  it('a failing check never blocks start-up: no error notice, and the steps after it still run (view versions get recorded)', async () => {
    failCheck.on = true;
    const { plugin } = await boot();
    expect(Notice.messages.filter(m => m.includes('操作失败') || m.includes('检查坏了'))).toEqual([]);
    const data = (await plugin.loadData()) as { baseVersions?: Record<string, number> } | null;
    expect(Object.keys(data?.baseVersions ?? {}).length).toBeGreaterThan(0); // 检查之后的启动步骤确实执行了
  });

  it('start-up still reports a recovery that could not restore a note, without stopping the other start-up steps', async () => {
    const { files, engagement, deal } = await seedVault();
    const before = files[engagement.path]!;
    const after = before.replace('stage: 线索', 'stage: 初聊');
    files[engagement.path] = after.replace('stage: 初聊', 'stage: 深入'); // 中断之后又被改过
    files['设置/保存日志.json'] = JSON.stringify({ created: [], modified: [{ path: engagement.path, before, after }] });
    expect(deal.id).toBeDefined();
    const { plugin } = await boot(files);
    expect(Notice.messages.some(m => m.includes('没有自动还原') && m.includes(engagement.path))).toBe(true);
    expect(Notice.messages.some(m => m.startsWith('操作失败'))).toBe(false);
    const data = (await plugin.loadData()) as { baseVersions?: object } | null;
    expect(Object.keys(data?.baseVersions ?? {}).length).toBeGreaterThan(0);
  });

  it('the change-stage command preselects the engagement of the open note and remembers the author afterwards', async () => {
    const { files, engagement } = await seedVault();
    const b = await boot(files);
    b.fake.state.active = engagement.path;
    await b.plugin.saveData({ author: '作者乙' });
    await b.cmd('change-stage').callback!();
    const modal = Modal.instances.at(-1) as unknown as { contentEl: FakeEl };
    const root = modal.contentEl;
    expect(root.find('select', 'stage-engagement')!.value).toBe(engagement.id);
    expect(root.find('input', 'author')!.value).toBe('作者乙');
    const choice = root.find('select', 'stage-choice')!; choice.value = 'to:初聊'; choice.fire('change');
    root.find('input', 'author')!.value = '作者丙';
    root.find('button', 'submit')!.fire('click'); await tick(); await tick();
    expect(parseFrontmatter(b.fake.store.get(engagement.path)!).data.stage).toBe('初聊');
    expect(Notice.messages.some(m => m.startsWith('已记录:'))).toBe(true);
    expect(((await b.plugin.loadData()) as { author?: string }).author).toBe('作者丙');
  });

  it('on a project page with exactly one engagement in progress, the command preselects that engagement', async () => {
    const { files, deal, engagement } = await seedVault();
    const b = await boot(files);
    b.fake.state.active = deal.path;
    await b.cmd('change-stage').callback!();
    const modal = Modal.instances.at(-1) as unknown as { contentEl: FakeEl };
    expect(modal.contentEl.find('select', 'stage-engagement')!.value).toBe(engagement.id);
  });

  it('the event written by a stage change is not tampered with by the hand-edit check: a decision from the plugin passes', async () => {
    const { files, engagement } = await seedVault();
    const fake = makeFakeApp(files);
    const { saveStageDecision } = await import('../../src/shell/actions');
    await saveStageDecision(fake.app as never, { engagementId: engagement.id, change: { toStage: '初聊' }, author: '作者甲', day: '2026-12-03' }, () => '40000000');
    const { findStageViolations } = await import('../../src/core/stages');
    expect(findStageViolations(new Map(fake.store))).toEqual([]);
    expect(parseFrontmatter(fake.store.get(engagement.path)!).data.stage).toBe('初聊');
  });
});
