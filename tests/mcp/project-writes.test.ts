import { afterEach, beforeEach, expect, it } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Modal, Notice, type Command, type FakeEl } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { McpBridge } from '../../src/shell/mcp/bridge';
import { Mailbox } from '../../src/shell/mcp/mailbox';
import { ProposalManager, PROPOSAL_TTL_MS, type ConfirmUi, type Proposal } from '../../src/shell/mcp/proposals';
import { PROJECT_PLANNERS } from '../../src/shell/mcp/project-writes';
import { PROPOSAL_TOOLS } from '../../src/core/mcp/proposal-tools';
import { installLocalMcp, localMcpOf } from '../../src/shell/mcp/install';
import { createDealAndOpen, createEngagementAndOpen, saveStageDecision } from '../../src/shell/actions';
import { listDeals } from '../../src/core/deals';
import { listEngagements } from '../../src/core/engagements';
import { parseFrontmatter, setFrontmatterKey } from '../../src/core/frontmatter';
import type { McpRequest } from '../../src/core/mcp/protocol';
import { seedVault, tempDirs } from './helpers';

let dirs: ReturnType<typeof tempDirs>;
beforeEach(() => { dirs = tempDirs(); Modal.instances.length = 0; Notice.reset(); });
afterEach(() => dirs.cleanup());
const flush = () => new Promise(r => setTimeout(r, 20));

function fakeUi() {
  const shown: Array<{ p: Proposal; decide: (ok: boolean) => void; closed: boolean; busy?: string }> = [];
  const ui: ConfirmUi = { show(p, decide) { const e = { p, decide, closed: false } as (typeof shown)[number]; shown.push(e); return { close() { e.closed = true; }, setBusy(t) { e.busy = t; } }; } };
  return { shown, ui };
}

let seq = 0;
async function rig(app: never, fake: ReturnType<typeof makeFakeApp>, allow = { query: true, propose: true }) {
  let t = 1_800_000_000_000;
  const { shown, ui } = fakeUi();
  const notes: string[] = [];
  const m = new ProposalManager({ app, ui, planners: PROJECT_PLANNERS, tools: PROPOSAL_TOOLS, now: () => t, today: () => '2026-12-10', notify: x => notes.push(x) });
  const b = new McpBridge({ app, mailbox: new Mailbox(dirs.root, dirs.vault), vaultName: '示例库', allow, proposals: m, now: () => t, today: () => '2026-12-10' });
  b.start(0);
  const call = async (tool: string, args: Record<string, unknown> = {}) => {
    const req: McpRequest = { v: 1, id: `r-${(++seq).toString(16).padStart(16, '0')}`, session: b.session.session, tool, args, createdAt: t };
    return (await b.handle(req)) as { ok: boolean; result?: Record<string, unknown> & { status?: string; proposalId?: string }; error?: { code: string; message: string } };
  };
  const decide = async (ok: boolean) => { shown.at(-1)!.decide(ok); await flush(); };
  return { fake, app, m, b, shown, notes, call, decide, tick: (ms: number) => { t += ms; } };
}

it('initialises an empty vault only after confirmation, is idempotent and never overwrites a customised view', async () => {
  const fake = makeFakeApp();
  const r = await rig(fake.app as never, fake);
  const p = await r.call('deal_flow_propose_init');
  expect(p.result).toMatchObject({ status: 'pending', title: '初始化 Deal Flow' });
  expect(p.result!.details).toEqual(expect.arrayContaining(['新建目录:项目、跟进、周报、事件、视图、设置', '新建基金列表:设置/基金.md']));
  expect(fake.store.size).toBe(0); // 确认前不写
  await r.decide(false);
  expect((await r.call('deal_flow_proposal_status', { proposalId: p.result!.proposalId })).result).toMatchObject({ status: 'rejected' });
  expect(fake.store.size).toBe(0);
  expect(fake.folders.size).toBe(0);

  fake.store.set('视图/项目.base', '# 我自己改的视图\n');
  const again = await r.call('deal_flow_propose_init');
  expect(again.result!.details).not.toContain('新建受管视图:视图/项目.base');
  await r.decide(true);
  const done = (await r.call('deal_flow_proposal_status', { proposalId: again.result!.proposalId })).result!;
  expect(done).toMatchObject({ status: 'done', result: { missingDirs: [] } });
  expect(fake.store.get('视图/项目.base')).toBe('# 我自己改的视图\n');
  expect([...fake.store.keys()].filter(k => k.endsWith('.base')).length).toBeGreaterThan(3);
  expect(fake.store.has('设置/基金.md')).toBe(true);
  const before = new Map(fake.store);
  expect((await r.call('deal_flow_propose_init')).result).toMatchObject({ status: 'noop' });
  expect(fake.store).toEqual(before);
  expect(r.shown).toHaveLength(2);
});

it('creates a deal after a duplicate check; retries with the same requestKey never create twice; concurrent creation fails safely', async () => {
  const s = await seedVault();
  const r = await rig(s.app, s.fake);
  expect(await r.call('deal_flow_propose_new_deal', { name: '星云甲' })).toMatchObject({ ok: false, error: { message: expect.stringContaining('已有同名或同别名的项目') } });
  expect(await r.call('deal_flow_propose_new_deal', { name: '示例新港', aliases: ['示例溪谷'] })).toMatchObject({ ok: false });
  expect(r.shown).toHaveLength(0);

  const first = await r.call('deal_flow_propose_new_deal', { name: '示例新港', aliases: ['新港甲'], sector: '虚构赛道', requestKey: 'k1' });
  const retry = await r.call('deal_flow_propose_new_deal', { name: '示例新港', aliases: ['新港甲'], sector: '虚构赛道', requestKey: 'k1' });
  expect(retry.result!.proposalId).toBe(first.result!.proposalId);
  expect(await r.call('deal_flow_propose_new_deal', { name: '别的名字', requestKey: 'k1' })).toMatchObject({ ok: false, error: { message: expect.stringContaining('requestKey') } });
  expect(r.shown).toHaveLength(1);
  expect(listDeals(s.fake.store).map(d => d.name)).not.toContain('示例新港');
  await r.decide(true);
  const done = (await r.call('deal_flow_proposal_status', { proposalId: first.result!.proposalId })).result!;
  expect(done).toMatchObject({ status: 'done', result: { deal: { name: '示例新港', aliases: ['新港甲'], sector: '虚构赛道' } } });
  expect((await r.call('deal_flow_propose_new_deal', { name: '示例新港', requestKey: 'k1' })).ok).toBe(false);
  expect((await r.call('deal_flow_propose_new_deal', { name: '示例新港', aliases: ['新港甲'], sector: '虚构赛道', requestKey: 'k1' })).result).toMatchObject({ status: 'done' });
  expect(listDeals(s.fake.store).filter(d => d.name === '示例新港')).toHaveLength(1);

  // 提出之后、确认之前,别处建了同名项目:确认时失败,不重复创建
  const p = await r.call('deal_flow_propose_new_deal', { name: '示例远山' });
  await createDealAndOpen(s.app, { name: '示例远山' }, () => 'abcdef01', false);
  await r.decide(true);
  expect((await r.call('deal_flow_proposal_status', { proposalId: p.result!.proposalId })).result).toMatchObject({ status: 'failed', error: expect.stringContaining('确认之前出现了同名项目') });
  expect(listDeals(s.fake.store).filter(d => d.name === '示例远山')).toHaveLength(1);
});

it('adds an alias and renames a deal through the existing identity actions; stale snapshots are refused without writing', async () => {
  const s = await seedVault();
  const r = await rig(s.app, s.fake);
  const a = await r.call('deal_flow_propose_add_alias', { dealId: s.a.id, alias: '星云乙' });
  expect(a.result!.details).toEqual(expect.arrayContaining(['现有别名:星云甲', '新增别名:星云乙']));
  await r.decide(true);
  expect(parseFrontmatter(s.fake.store.get(s.a.path)!).data.aliases).toEqual(['星云甲', '星云乙']);
  expect(await r.call('deal_flow_propose_add_alias', { dealId: s.a.id, alias: '示例溪谷' })).toMatchObject({ ok: false });

  const rn = await r.call('deal_flow_propose_rename_deal', { dealId: s.a.id, newName: '示例星河' });
  expect(rn.result!.title).toBe('把「示例星云」改名为「示例星河」');
  const path = s.a.path, text = s.fake.store.get(path)!;
  s.fake.externalWrite(path, setFrontmatterKey(text, 'aliases', ['星云甲', '星云乙', '别处加的']));
  const edited = s.fake.store.get(path)!;
  expect(edited).not.toBe(text);
  await r.decide(true);
  expect((await r.call('deal_flow_proposal_status', { proposalId: rn.result!.proposalId })).result).toMatchObject({ status: 'failed', error: expect.stringContaining('已经被别处改动过') });
  expect(s.fake.store.get(path)).toBe(edited);

  const rn2 = await r.call('deal_flow_propose_rename_deal', { dealId: s.a.id, newName: '示例星河' });
  await r.decide(true);
  expect((await r.call('deal_flow_proposal_status', { proposalId: rn2.result!.proposalId })).result).toMatchObject({ status: 'done', result: { deal: { dealId: s.a.id, name: '示例星河' } } });
  expect(listDeals(s.fake.store).find(d => d.id === s.a.id)!.aliases).toContain('示例星云');
  expect(await r.call('deal_flow_propose_rename_deal', { dealId: s.b.id, newName: '星云甲' })).toMatchObject({ ok: false });
});

it('creates or re-follows an engagement and confirms stage and outcome separately with ownership and reason checks', async () => {
  const s = await seedVault();
  const r = await rig(s.app, s.fake);
  expect(await r.call('deal_flow_propose_engagement', { dealId: s.b.id, fund: '不存在的基金' })).toMatchObject({ ok: false, error: { message: expect.stringContaining('不在基金列表里') } });
  const e = await r.call('deal_flow_propose_engagement', { dealId: s.b.id, fund: '主基金' });
  expect(e.result!.details).toContain('类型:新建跟进');
  // 别处同时建了一条:确认时按快照拒绝,不重复
  await createEngagementAndOpen(s.app, { dealId: s.b.id, fund: '主基金' }, () => 'eeee0001', '2026-12-09', false);
  await r.decide(true);
  expect((await r.call('deal_flow_proposal_status', { proposalId: e.result!.proposalId })).result).toMatchObject({ status: 'failed' });
  expect(listEngagements(s.fake.store).filter(x => x.dealId === s.b.id)).toHaveLength(1);

  // 阶段:归属与原因
  expect(await r.call('deal_flow_propose_stage_change', { dealId: s.b.id, engagementId: s.engagement.id, author: '作者甲', toStage: '初聊' })).toMatchObject({ ok: false, error: { message: '这条跟进不属于给定的项目,不会修改。' } });
  expect(await r.call('deal_flow_propose_stage_change', { dealId: s.a.id, engagementId: s.engagement.id, author: '作者甲', outcome: '放弃' })).toMatchObject({ ok: false, error: { message: '放弃必须填放弃原因' } });
  expect(await r.call('deal_flow_propose_stage_change', { dealId: s.a.id, engagementId: s.engagement.id, author: '作者甲', toStage: '深入' })).toMatchObject({ ok: false, error: { message: expect.stringContaining('不能跳级') } });
  const st = await r.call('deal_flow_propose_stage_change', { dealId: s.a.id, engagementId: s.engagement.id, author: '作者甲', toStage: '初聊' });
  expect(st.result!.title).toBe('示例星云 · 主基金:阶段由「线索」推进到「初聊」');
  const events = () => [...s.fake.store.keys()].filter(k => k.startsWith('事件/'));
  const n = events().length;
  await r.decide(true);
  expect((await r.call('deal_flow_proposal_status', { proposalId: st.result!.proposalId })).result).toMatchObject({ status: 'done', result: { engagement: { stage: '初聊' } } });
  expect(events()).toHaveLength(n + 1);

  // 结局另行确认;提出之后阶段被别处改了:不按旧状态写
  const out = await r.call('deal_flow_propose_stage_change', { dealId: s.a.id, engagementId: s.engagement.id, author: '作者甲', outcome: '放弃', reason: '虚构原因' });
  await saveStageDecision(s.app, { engagementId: s.engagement.id, change: { toStage: '深入' }, author: '作者乙', day: '2026-12-10' });
  const snapshot = new Map(s.fake.store);
  await r.decide(true);
  expect((await r.call('deal_flow_proposal_status', { proposalId: out.result!.proposalId })).result).toMatchObject({ status: 'failed' });
  expect(s.fake.store).toEqual(snapshot);
  const out2 = await r.call('deal_flow_propose_stage_change', { dealId: s.a.id, engagementId: s.engagement.id, author: '作者甲', outcome: '放弃', reason: '虚构原因' });
  await r.decide(true);
  expect((await r.call('deal_flow_proposal_status', { proposalId: out2.result!.proposalId })).result).toMatchObject({ status: 'done', result: { engagement: { outcome: '放弃', stage: null } } });

  // 都结束后再来:重新跟进
  const again = await r.call('deal_flow_propose_engagement', { dealId: s.a.id, fund: '主基金' });
  expect(again.result!.details).toContain('类型:重新跟进(之前的跟进都已结束)');
  await r.decide(true);
  expect(listEngagements(s.fake.store).filter(x => x.dealId === s.a.id && x.outcome === null)).toHaveLength(1);
});

it('the caller cannot approve: no confirm tool exists, status is read-only, proposals expire, queue is bounded and closing cancels', async () => {
  const s = await seedVault();
  const r = await rig(s.app, s.fake);
  expect(PROPOSAL_TOOLS.map(t => t.name).some(n => /confirm|approve|accept/.test(n))).toBe(false);
  const p = await r.call('deal_flow_propose_add_alias', { dealId: s.a.id, alias: '星云丙' });
  expect(await r.call('deal_flow_confirm', { proposalId: p.result!.proposalId })).toMatchObject({ ok: false, error: { code: 'unknown-tool' } });
  for (let i = 0; i < 3; i++) expect((await r.call('deal_flow_proposal_status', { proposalId: p.result!.proposalId })).result).toMatchObject({ status: 'pending' });
  const before = new Map(s.fake.store);
  r.tick(PROPOSAL_TTL_MS + 1);
  await r.b.pollOnce();
  expect(r.shown[0]!.closed).toBe(true);
  r.shown[0]!.decide(true); await flush(); // 过期后再点确认也不写
  expect((await r.call('deal_flow_proposal_status', { proposalId: p.result!.proposalId })).result).toMatchObject({ status: 'expired' });
  expect(s.fake.store).toEqual(before);

  for (let i = 0; i < 5; i++) expect((await r.call('deal_flow_propose_add_alias', { dealId: s.a.id, alias: `排队${i}` })).ok).toBe(true);
  expect(await r.call('deal_flow_propose_add_alias', { dealId: s.a.id, alias: '第六个' })).toMatchObject({ ok: false, error: { message: expect.stringContaining('已有 5 项写入在等用户确认') } });
  expect(r.shown.filter(x => !x.closed)).toHaveLength(1); // 一次只弹一个
  r.b.stop();
  expect(r.shown.every(x => x.closed)).toBe(true);
  expect(r.m.status({ proposalId: r.shown.at(-1)!.p.id })).toMatchObject({ status: 'cancelled', error: '本地 MCP 已在 Obsidian 里关闭' });
  expect(s.fake.store).toEqual(before);

  const ro = await rig(s.app, s.fake, { query: true, propose: false });
  expect(await ro.call('deal_flow_propose_init')).toMatchObject({ ok: false, error: { code: 'not-allowed' } });
});

it('in the real plugin the Obsidian modal shows the details; confirm writes, closing the modal rejects', async () => {
  const s = await seedVault();
  const plugin = new DealFlowPlugin(s.fake.app as never, {} as never);
  const ctl = installLocalMcp(plugin as never, { root: dirs.root, vaultPath: dirs.vault, intervalMs: 0 });
  (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'mcp-enable')!.callback!();
  const enable = Modal.instances.at(-1) as unknown as { contentEl: FakeEl };
  expect(enable.contentEl.all().map(e => e.text).join('\n')).toContain('可能离开本机');
  enable.contentEl.find('button', 'mcp-propose')!.fire('click');
  expect(localMcpOf(plugin)).toBe(ctl);
  const b = ctl.bridge!;
  expect(b.session.allow).toEqual({ query: true, propose: true });
  const req = (tool: string, args: Record<string, unknown>): McpRequest => ({ v: 1, id: `r-${(++seq).toString(16).padStart(16, '0')}`, session: b.session.session, tool, args, createdAt: Date.now() });
  await b.handle(req('deal_flow_propose_add_alias', { dealId: s.b.id, alias: '溪谷甲' }));
  const modal = Modal.instances.at(-1) as unknown as { contentEl: FakeEl; close(): void; opened: boolean };
  expect(modal.contentEl.all().map(e => e.text)).toEqual(expect.arrayContaining(['新增别名:溪谷甲', '确认写入', '否决']));
  modal.contentEl.find('button', 'mcp-confirm')!.fire('click'); await flush();
  expect(parseFrontmatter(s.fake.store.get(s.b.path)!).data.aliases).toEqual(['溪谷甲']);
  expect(Notice.messages.at(-1)).toContain('已写入');

  await b.handle(req('deal_flow_propose_add_alias', { dealId: s.b.id, alias: '溪谷乙' }));
  const m2 = Modal.instances.at(-1) as unknown as { close(): void };
  m2.close(); await flush();
  expect(parseFrontmatter(s.fake.store.get(s.b.path)!).data.aliases).toEqual(['溪谷甲']);
  expect(Notice.messages.at(-1)).toContain('已否决');
  ctl.disable();
  expect(ctl.bridge).toBeNull();
});
