// 审计 r1 F1:确认框里看到的必须就是写进磁盘的(全文、实际归属、日期与计划日期),确认到保存之间不能静默换归属或换日期。
// 走真实入口:插件命令开启 → 桥收到提议 → Obsidian 确认弹窗 → 点确认 → 读磁盘。
import { afterEach, beforeEach, expect, it } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Modal, Notice, type Command, type FakeEl } from '../mocks/obsidian';
import { installLocalMcp } from '../../src/shell/mcp/install';
import { createEngagementAndOpen, loadSavedReport } from '../../src/shell/actions';
import { listEngagements } from '../../src/core/engagements';
import { parseFrontmatter, setFrontmatterKey } from '../../src/core/frontmatter';
import { readTodos } from '../../src/core/todos';
import type { McpRequest } from '../../src/core/mcp/protocol';
import { seedVault, tempDirs } from './helpers';

let dirs: ReturnType<typeof tempDirs>;
beforeEach(() => { dirs = tempDirs(); Modal.instances.length = 0; Notice.reset(); });
afterEach(() => dirs.cleanup());
const flush = () => new Promise(r => setTimeout(r, 30));
let seq = 0;
type M = { contentEl: FakeEl; close(): void; opened: boolean };

async function entry() {
  const s = await seedVault();
  let today = '2026-12-10';
  const plugin = new DealFlowPlugin(s.fake.app as never, {} as never);
  const ctl = installLocalMcp(plugin as never, { root: dirs.root, vaultPath: dirs.vault, intervalMs: 0, today: () => today });
  (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'mcp-enable')!.callback!();
  (Modal.instances.at(-1) as unknown as M).contentEl.find('button', 'mcp-propose')!.fire('click');
  const b = ctl.bridge!;
  const call = async (tool: string, args: Record<string, unknown>) => {
    const req: McpRequest = { v: 1, id: `r-${(++seq).toString(16).padStart(16, '0')}`, session: b.session.session, tool, args, createdAt: Date.now() };
    return (await b.handle(req)) as { ok: boolean; result?: Record<string, any>; error?: { message: string } };
  };
  const modal = () => Modal.instances.at(-1) as unknown as M;
  /** 确认框里每一条详情的原文 */
  const shown = () => modal().contentEl.all().filter(e => e.tag === 'li').map(e => e.text);
  const confirm = async (id: string) => { modal().contentEl.find('button', 'mcp-confirm')!.fire('click'); await flush(); return (await call('deal_flow_proposal_status', { proposalId: id })).result!; };
  const eventBody = (id: string) => parseFrontmatter(s.fake.store.get(`事件/${id}.md`)!);
  return { ...s, ctl, call, shown, modal, confirm, eventBody, setToday: (d: string) => { today = d; } };
}

it('long texts sharing a prefix and long company affairs are shown in full and written exactly as shown', async () => {
  const e = await entry();
  const prefix = '虚构长文共同前缀,'.repeat(25);
  const t1 = `${prefix}尾部甲:后续安排虚构访谈。`, t2 = `${prefix}尾部乙:暂不推进虚构事项。`;
  const affair = '虚构公司事务'.repeat(45);
  expect(t1.length).toBeGreaterThan(200);
  const p = await e.call('deal_flow_propose_report', { author: '作者丙', week: '2026-12-09', add: [
    { dealId: e.b.id, type: '进展', text: t1, day: '2026-12-07' },
    { dealId: e.b.id, type: '待办', text: t2, day: '2026-12-13', plannedDay: '2026-12-14' },
  ], affairs: [affair] });
  const lines = e.shown().join('\n');
  expect(lines).toContain(t1);
  expect(lines).toContain(t2);
  expect(lines).toContain(affair);
  expect(lines).not.toContain('…');
  expect(lines).toContain('日期:2026-12-13');
  expect(lines).toContain('计划日期:2026-12-14');
  expect(lines).toContain('归属:仅项目(项目没有可归属的跟进)');
  expect(e.modal().contentEl.all().find(x => x.tag === 'ul')!.attrs.style).toMatch(/overflow-y:\s*auto/);
  const done = await e.confirm(p.result!.proposalId);
  expect(done.status).toBe('done');
  const saved = (await loadSavedReport(e.app, '作者丙', '2026-12-09'))!;
  expect(saved.rows.map(r => [r.text, r.day, r.plannedDay ?? null])).toEqual([[t1, '2026-12-07', null], [t2, '2026-12-13', '2026-12-14']]);
  expect(saved.affairs).toEqual([affair]);
  for (const r of saved.rows) expect(e.eventBody(r.eventId!).body.trim()).toBe(r.text);
});

it('an attribution-only edit shows the attribution before and after, and the event note changes accordingly', async () => {
  const e = await entry();
  const row = (await loadSavedReport(e.app, '作者甲', '2026-11-30'))!.rows[0]!;
  expect(e.eventBody(row.eventId!).data.engagement_id).toBe(e.engagement.id);
  const p = await e.call('deal_flow_propose_report', { author: '作者甲', week: '2026-11-30', edit: [{ eventId: row.eventId, engagementId: 'project-only' }] });
  const line = e.shown().find(l => l.includes(row.eventId!))!;
  expect(line).toContain(`归属:主基金 · 线索(${e.engagement.id}) → 仅项目(明确选择)`);
  expect(line).toContain(`正文:${row.text}`);
  expect((await e.confirm(p.result!.proposalId)).status).toBe('done');
  expect(e.eventBody(row.eventId!).data.engagement_id ?? null).toBeNull();
});

it('auto and explicit attribution are shown with the engagement and frozen until saving even if engagements change meanwhile', async () => {
  const e = await entry();
  // 自动:项目只有一条可归属跟进
  const p = await e.call('deal_flow_propose_report', { author: '作者丁', week: '2026-12-08', add: [{ dealId: e.a.id, type: '进展', text: '虚构自动归属', day: '2026-12-08' }] });
  expect(e.shown().join('\n')).toContain(`归属:主基金 · 线索(${e.engagement.id})— 自动:项目唯一可归属的跟进`);
  // 提出之后又建了一条跟进:保存仍按确认框里看到的那条,不报歧义、不换
  const { engagement: second } = await createEngagementAndOpen(e.app, { dealId: e.a.id, fund: '主基金' }, () => 'eeee0009', '2026-12-09', false);
  expect((await e.confirm(p.result!.proposalId)).status).toBe('done');
  const auto = (await loadSavedReport(e.app, '作者丁', '2026-12-08'))!.rows[0]!;
  expect(e.eventBody(auto.eventId!).data.engagement_id).toBe(e.engagement.id);

  // 显式:多条跟进时按客户端给的那条,确认框写清是哪条(同名同阶段时带开始日与短 ID)
  const q = await e.call('deal_flow_propose_report', { author: '作者丁', week: '2026-12-08', add: [{ dealId: e.a.id, type: '决策', text: '虚构显式归属', day: '2026-12-09', engagementId: second.id }] });
  const labelled = e.shown().join('\n');
  expect(labelled).toContain(`(${second.id})`);
  expect(labelled).toContain('2026-12-09');
  expect((await e.confirm(q.result!.proposalId)).status).toBe('done');
  const exp = (await loadSavedReport(e.app, '作者丁', '2026-12-08'))!.rows[1]!;
  expect(e.eventBody(exp.eventId!).data.engagement_id).toBe(second.id);

  // 没有可归属跟进时显示「仅项目」,确认前新建跟进也不会让它改归属
  const r = await e.call('deal_flow_propose_report', { author: '作者丁', week: '2026-12-08', add: [{ dealId: e.b.id, type: '进展', text: '虚构仅项目', day: '2026-12-10' }] });
  expect(e.shown().join('\n')).toContain('归属:仅项目(项目没有可归属的跟进)');
  await createEngagementAndOpen(e.app, { dealId: e.b.id, fund: '主基金' }, () => 'eeee000a', '2026-12-09', false);
  expect((await e.confirm(r.result!.proposalId)).status).toBe('done');
  const po = (await loadSavedReport(e.app, '作者丁', '2026-12-08'))!.rows[2]!;
  expect(e.eventBody(po.eventId!).data.engagement_id ?? null).toBeNull();
});

it('dates shown are the dates written even across midnight (engagement start, stage decision, todo completion)', async () => {
  const e = await entry();
  const p = await e.call('deal_flow_propose_engagement', { dealId: e.b.id, fund: '主基金' });
  expect(e.shown()).toContain('阶段从「线索」开始,起始日 2026-12-10');
  e.setToday('2026-12-11'); // 用户在午夜之后才点确认
  expect((await e.confirm(p.result!.proposalId)).status).toBe('done');
  const eng = listEngagements(e.fake.store).find(x => x.dealId === e.b.id)!;
  expect(eng.started).toBe('2026-12-10');

  e.setToday('2026-12-10');
  const st = await e.call('deal_flow_propose_stage_change', { dealId: e.a.id, engagementId: e.engagement.id, author: '作者甲', toStage: '初聊' });
  expect(e.shown()).toContain('日期:2026-12-10');
  e.setToday('2026-12-11');
  const done = await e.confirm(st.result!.proposalId);
  expect(done.status).toBe('done');
  const decision = [...e.fake.store].map(([k, v]) => [k, parseFrontmatter(v).data] as const).find(([k, d]) => k.startsWith('事件/') && d.stage_to === '初聊')!;
  expect(decision[1].day).toBe('2026-12-10');

  // 待办完成:确认框里的进展正文、归属、周报就是写进去的
  const todo = readTodos(e.fake.store).todos[0]!;
  const c = await e.call('deal_flow_propose_todo_complete', { todoId: todo.id, completedDay: '2026-12-13' });
  const shownText = e.shown().join('\n');
  expect(shownText).toContain(`正文:完成待办：${todo.text}`);
  expect(shownText).toContain(`归属:主基金 · 初聊(${e.engagement.id})`);
  expect(shownText).toContain('2026-W50');
  expect((await e.confirm(c.result!.proposalId)).status).toBe('done');
  const progress = readTodos(e.fake.store).todos.find(t => t.id === todo.id)!.completionEventId!;
  expect(e.eventBody(progress).body.trim()).toBe(`完成待办：${todo.text}`);
  expect(e.eventBody(progress).data.day).toBe('2026-12-13');
});

it('a snapshot change between showing and confirming fails without writing; cancelling writes nothing', async () => {
  const e = await entry();
  const loaded = (await loadSavedReport(e.app, '作者甲', '2026-11-30'))!;
  const p = await e.call('deal_flow_propose_report', { author: '作者甲', week: '2026-11-30', edit: [{ eventId: loaded.rows[0]!.eventId, text: '虚构改写后的正文' }] });
  expect(e.shown().join('\n')).toContain('正文:首次沟通,约定访谈 → 虚构改写后的正文');
  const ev = loaded.snapshot.events[0]!;
  e.fake.externalWrite(ev.path, setFrontmatterKey(ev.text, 'my_note', '别处改过'));
  const mid = new Map(e.fake.store);
  expect(await e.confirm(p.result!.proposalId)).toMatchObject({ status: 'failed' });
  expect(e.fake.store).toEqual(mid);

  const q = await e.call('deal_flow_propose_report', { author: '作者甲', week: '2026-11-30', affairs: ['虚构事务'] });
  e.modal().close(); await flush();
  expect((await e.call('deal_flow_proposal_status', { proposalId: q.result!.proposalId })).result).toMatchObject({ status: 'rejected' });
  expect(e.fake.store).toEqual(mid);
});

it('a long edit that only changes the tail shows both full texts and writes the full new text', async () => {
  const e = await entry();
  const row = (await loadSavedReport(e.app, '作者甲', '2026-11-30'))!.rows[0]!;
  const head = '虚构编辑共同前缀,'.repeat(20);
  const first = await e.call('deal_flow_propose_report', { author: '作者甲', week: '2026-11-30', edit: [{ eventId: row.eventId, text: `${head}旧尾` }] });
  expect((await e.confirm(first.result!.proposalId)).status).toBe('done');
  const p = await e.call('deal_flow_propose_report', { author: '作者甲', week: '2026-11-30', edit: [{ eventId: row.eventId, text: `${head}新尾,补充虚构细节` }] });
  const line = e.shown().find(l => l.startsWith(`修改记录 · ${row.eventId}`))!;
  expect(line).toContain(`正文:${head}旧尾 → ${head}新尾,补充虚构细节`);
  expect((await e.confirm(p.result!.proposalId)).status).toBe('done');
  expect(e.eventBody(row.eventId!).body.trim()).toBe(`${head}新尾,补充虚构细节`);
});
