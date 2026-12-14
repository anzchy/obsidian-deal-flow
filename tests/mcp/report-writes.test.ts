import { afterEach, beforeEach, expect, it } from 'vitest';
import { McpBridge } from '../../src/shell/mcp/bridge';
import { Mailbox } from '../../src/shell/mcp/mailbox';
import { ProposalManager, type ConfirmUi, type Proposal } from '../../src/shell/mcp/proposals';
import { PROJECT_PLANNERS } from '../../src/shell/mcp/project-writes';
import { REPORT_PLANNERS } from '../../src/shell/mcp/report-writes';
import { PROPOSAL_TOOLS } from '../../src/core/mcp/proposal-tools';
import { createEngagementAndOpen, loadSavedReport, saveReport } from '../../src/shell/actions';
import { readTodos } from '../../src/core/todos';
import { JOURNAL_PATH } from '../../src/shell/journal';
import { parseFrontmatter, setFrontmatterKey } from '../../src/core/frontmatter';
import type { McpRequest } from '../../src/core/mcp/protocol';
import { seedVault, tempDirs } from './helpers';

let dirs: ReturnType<typeof tempDirs>;
beforeEach(() => { dirs = tempDirs(); });
afterEach(() => dirs.cleanup());
const flush = () => new Promise(r => setTimeout(r, 30));
let seq = 0;

async function rig() {
  const s = await seedVault();
  const shown: Array<{ p: Proposal; decide: (ok: boolean) => void }> = [];
  const ui: ConfirmUi = { show(p, decide) { shown.push({ p, decide }); return { close() {}, setBusy() {} }; } };
  const m = new ProposalManager({ app: s.app, ui, planners: { ...PROJECT_PLANNERS, ...REPORT_PLANNERS }, tools: PROPOSAL_TOOLS, today: () => '2026-12-10' });
  const br = new McpBridge({ app: s.app, mailbox: new Mailbox(dirs.root, dirs.vault), vaultName: '示例库', allow: { query: true, propose: true }, proposals: m, today: () => '2026-12-10' });
  br.start(0);
  const call = async (tool: string, args: Record<string, unknown> = {}) => {
    const req: McpRequest = { v: 1, id: `r-${(++seq).toString(16).padStart(16, '0')}`, session: br.session.session, tool, args, createdAt: Date.now() };
    return (await br.handle(req)) as { ok: boolean; result?: Record<string, any>; error?: { code: string; message: string } };
  };
  /** 按提议 ID 做决定(不靠弹出顺序),并返回最终状态 */
  const decide = async (id: string, ok: boolean) => { shown.find(x => x.p.id === id)!.decide(ok); await flush(); return (await call('deal_flow_proposal_status', { proposalId: id })).result!; };
  const events = () => [...s.fake.store.keys()].filter(k => k.startsWith('事件/')).sort();
  return { ...s, m, br, call, decide, shown, events };
}

it('previews a new weekly report, writes nothing before confirmation, then appends and edits by event ID keeping other records byte-for-byte', async () => {
  const r = await rig();
  const p = await r.call('deal_flow_propose_report', { author: '作者丙', week: '2026-12-09', add: [{ dealId: r.b.id, type: '进展', text: '虚构的第二次沟通', day: '2026-12-08' }], affairs: ['虚构的行政事务'] });
  expect(p.result).toMatchObject({ status: 'pending', title: '新建周报:作者丙 · 2026-W50' });
  expect(p.result!.details).toEqual(expect.arrayContaining([`新增记录\n项目:示例溪谷(${r.b.id})\n类型:进展\n日期:2026-12-08\n归属:仅项目(项目没有可归属的跟进)\n正文:虚构的第二次沟通`, '新增公司事务:虚构的行政事务']));
  const before = new Map(r.fake.store);
  expect(await loadSavedReport(r.app, '作者丙', '2026-12-07')).toBeNull();
  const done = await r.decide(p.result!.proposalId, true);
  expect(done).toMatchObject({ status: 'done', result: { totalRows: 1, affairs: 1, rows: [{ text: '虚构的第二次沟通', type: '进展' }] } });
  for (const [k, v] of before) if (!k.startsWith('项目/') && !k.startsWith('跟进/')) expect(r.fake.store.get(k), k).toBe(v);

  // 编辑作者甲那一周:改一条记录、加一条待办;另一条记录的事件笔记逐字节不变,ID 不变
  const loaded = (await loadSavedReport(r.app, '作者甲', '2026-11-30'))!;
  const [keep, change] = loaded.rows;
  const keepText = r.fake.store.get(loaded.snapshot.events.find(e => e.id === keep!.eventId)!.path);
  const changePath = loaded.snapshot.events.find(e => e.id === change!.eventId)!.path;
  const e = await r.call('deal_flow_propose_report', { author: '作者甲', week: '2026-11-30', edit: [{ eventId: change!.eventId, plannedDay: '2026-12-06', text: '安排技术交流(改到周日)' }], add: [{ dealId: r.a.id, type: '待办', text: '准备虚构问题清单', day: '2026-12-04', plannedDay: '2026-12-12' }] });
  expect(e.result!.details).toEqual(expect.arrayContaining([`修改记录 · ${change!.eventId}\n项目:示例星云(${r.a.id})\n类型:待办\n日期:2026-12-02\n计划日期:2026-12-05 → 2026-12-06\n归属:主基金 · 线索(${r.engagement.id})\n正文:安排技术交流 → 安排技术交流(改到周日)`, '其余 1 条已存记录保持不变;不会删除任何记录']));
  expect(await r.decide(e.result!.proposalId, true)).toMatchObject({ status: 'done', result: { totalRows: 3 } });
  const after = (await loadSavedReport(r.app, '作者甲', '2026-11-30'))!;
  expect(after.rows.map(x => x.eventId).slice(0, 2)).toEqual([keep!.eventId, change!.eventId]);
  expect(r.fake.store.get(loaded.snapshot.events.find(x => x.id === keep!.eventId)!.path)).toBe(keepText);
  expect(parseFrontmatter(r.fake.store.get(changePath)!).data.planned_day).toBe('2026-12-06');
  expect(r.fake.store.get(changePath)).toContain('安排技术交流(改到周日)');
  const clear = await r.call('deal_flow_propose_report', { author: '作者甲', week: '2026-11-30', edit: [{ eventId: change!.eventId, plannedDay: null }] });
  expect(await r.decide(clear.result!.proposalId, true)).toMatchObject({ status: 'done' });
  expect(parseFrontmatter(r.fake.store.get(changePath)!).data.planned_day ?? null).toBeNull();
  // 相同内容再提:noop,不弹窗
  const n = r.shown.length;
  expect((await r.call('deal_flow_propose_report', { author: '作者甲', week: '2026-11-30', edit: [{ eventId: keep!.eventId, text: keep!.text }] })).result).toMatchObject({ status: 'noop' });
  expect(r.shown).toHaveLength(n);
});

it('refuses ambiguous attribution, locked stage records, unknown IDs and deletions; reject and stale snapshots leave notes untouched', async () => {
  const r = await rig();
  await createEngagementAndOpen(r.app, { dealId: r.a.id, fund: '主基金' }, () => 'eeee0002', '2026-11-20', false); // 两条可归属跟进
  expect(await r.call('deal_flow_propose_report', { author: '作者丁', week: '2026-12-08', add: [{ dealId: r.a.id, type: '进展', text: '虚构', day: '2026-12-08' }] }))
    .toMatchObject({ ok: false, error: { message: expect.stringContaining('请选跟进或「仅项目」') } });
  const po = await r.call('deal_flow_propose_report', { author: '作者丁', week: '2026-12-08', add: [{ dealId: r.a.id, type: '进展', text: '虚构', day: '2026-12-08', engagementId: 'project-only' }] });
  expect(po.result!.details).toEqual(expect.arrayContaining([`新增记录\n项目:示例星云(${r.a.id})\n类型:进展\n日期:2026-12-08\n归属:仅项目(明确选择)\n正文:虚构`]));
  expect(await r.decide(po.result!.proposalId, false)).toMatchObject({ status: 'rejected' });
  expect(await r.call('deal_flow_propose_report', { author: '作者丁', week: '2026-12-08', add: [{ dealId: r.a.id, type: '进展', text: '虚构', day: '2026-12-01', engagementId: 'project-only' }] }))
    .toMatchObject({ ok: false, error: { message: expect.stringContaining('日期不在这一周') } });
  expect(await r.call('deal_flow_propose_report', { author: '作者甲', week: '2026-11-30', edit: [{ eventId: 'ev-nothere' }] })).toMatchObject({ ok: false, error: { message: expect.stringContaining('没有这条记录') } });
  expect(await r.call('deal_flow_propose_report', { author: '作者甲', week: '2026-11-30' })).toMatchObject({ ok: false, error: { message: expect.stringContaining('至少给一项') } });

  // 带阶段变化的记录被锁定
  const lockWeek = '2026-12-07';
  await saveReport(r.app, { author: '作者戊', week: lockWeek, rows: [{ dealId: r.a.id, type: '决策', text: '虚构决策', day: lockWeek, engagementId: r.engagement.id, stage: { toStage: '初聊' } }] }, () => 'cccc0001', { openNote: false });
  const locked = (await loadSavedReport(r.app, '作者戊', lockWeek))!.rows[0]!;
  expect(locked.locked).toBeTruthy();
  expect(await r.call('deal_flow_propose_report', { author: '作者戊', week: lockWeek, edit: [{ eventId: locked.eventId, text: '改掉' }] }))
    .toMatchObject({ ok: false, error: { message: expect.stringContaining('不可修改') } });

  // 否决:不写
  const snap = new Map(r.fake.store);
  const p = await r.call('deal_flow_propose_report', { author: '作者甲', week: '2026-11-30', affairs: ['虚构事务'] });
  expect(await r.decide(p.result!.proposalId, false)).toMatchObject({ status: 'rejected' });
  expect(r.fake.store).toEqual(snap);

  // 旧快照:提出后周报被别处改了,确认时拒绝,别处的改动保留
  const q = await r.call('deal_flow_propose_report', { author: '作者甲', week: '2026-11-30', affairs: ['虚构事务'] });
  const rp = (await loadSavedReport(r.app, '作者甲', '2026-11-30'))!.snapshot.path;
  const ev = (await loadSavedReport(r.app, '作者甲', '2026-11-30'))!.snapshot.events[0]!;
  r.fake.externalWrite(ev.path, ev.text.replace('首次沟通,约定访谈', '首次沟通,约定访谈(别处改过)'));
  const mid = new Map(r.fake.store);
  expect(await r.decide(q.result!.proposalId, true)).toMatchObject({ status: 'failed', error: expect.stringContaining('被改动过') });
  expect(r.fake.store).toEqual(mid);
  expect(r.fake.store.get(rp)).toBe(snap.get(rp));
});

it('two proposals built on the same snapshot never both write; a write failure rolls back through the existing journal', async () => {
  const r = await rig();
  const one = await r.call('deal_flow_propose_report', { author: '作者乙', week: '2026-12-03', add: [{ dealId: r.b.id, type: '进展', text: '虚构甲', day: '2026-12-04' }] });
  const two = await r.call('deal_flow_propose_report', { author: '作者乙', week: '2026-12-03', add: [{ dealId: r.b.id, type: '进展', text: '虚构乙', day: '2026-12-04' }] });
  expect(await r.decide(one.result!.proposalId, true)).toMatchObject({ status: 'done' });
  expect(await r.decide(two.result!.proposalId, true)).toMatchObject({ status: 'failed' });
  expect((await loadSavedReport(r.app, '作者乙', '2026-12-03'))!.rows.map(x => x.text)).toEqual(['收到虚构清单', '虚构甲']);

  const before = new Map(r.fake.store);
  const f = await r.call('deal_flow_propose_report', { author: '作者乙', week: '2026-12-03', add: [{ dealId: r.b.id, type: '进展', text: '会失败的记录', day: '2026-12-04' }] });
  r.fake.failOn.process = path => (path.startsWith('周报/') ? new Error('模拟写入失败') : undefined);
  r.fake.failOn.create = path => (path.startsWith('周报/') ? new Error('模拟写入失败') : undefined);
  const failed = await r.decide(f.result!.proposalId, true);
  r.fake.failOn.process = undefined; r.fake.failOn.create = undefined;
  expect(failed).toMatchObject({ status: 'failed' });
  expect(r.fake.store).toEqual(before);
  expect(r.fake.store.has(JOURNAL_PATH)).toBe(false);
  // 之后照常可写
  const ok = await r.call('deal_flow_propose_report', { author: '作者乙', week: '2026-12-03', add: [{ dealId: r.b.id, type: '进展', text: '重试成功', day: '2026-12-04' }] });
  expect(await r.decide(ok.result!.proposalId, true)).toMatchObject({ status: 'done' });
});

it('schedules, reschedules and completes a todo keeping its ID; completion adds exactly one linked progress and is never repeated', async () => {
  const r = await rig();
  const todo = readTodos(r.fake.store).todos[0]!;
  const n = r.events().length;
  const re = await r.call('deal_flow_propose_todo_reschedule', { todoId: todo.id, plannedDay: '2026-12-11' });
  expect(re.result!.details).toContain('计划日期:2026-12-05 → 2026-12-11');
  expect(readTodos(r.fake.store).todos[0]!.plannedDay).toBe('2026-12-05');
  expect(await r.decide(re.result!.proposalId, true)).toMatchObject({ status: 'done', result: { todo: { todoId: todo.id, plannedDay: '2026-12-11' } } });
  expect(r.events()).toHaveLength(n);
  expect((await r.call('deal_flow_propose_todo_reschedule', { todoId: todo.id, plannedDay: '2026-12-11' })).result).toMatchObject({ status: 'noop' });

  // 旧快照:提出后待办被别处改过
  const stale = await r.call('deal_flow_propose_todo_reschedule', { todoId: todo.id, plannedDay: null });
  r.fake.externalWrite(todo.path, setFrontmatterKey(r.fake.store.get(todo.path)!, 'my_note', '别处加的'));
  const mid = new Map(r.fake.store);
  expect(await r.decide(stale.result!.proposalId, true)).toMatchObject({ status: 'failed' });
  expect(r.fake.store).toEqual(mid);

  // 两个完成提议:只有一个写入,关联进展恰好一条
  const c1 = await r.call('deal_flow_propose_todo_complete', { todoId: todo.id, completedDay: '2026-12-10' });
  const c2 = await r.call('deal_flow_propose_todo_complete', { todoId: todo.id, completedDay: '2026-12-10', requestKey: 'again' });
  expect(c1.result!.details).toEqual(expect.arrayContaining([expect.stringContaining('新增关联进展')]));
  expect(await r.decide(c1.result!.proposalId, true)).toMatchObject({ status: 'done', result: { todo: { completedDay: '2026-12-10' } } });
  expect(await r.decide(c2.result!.proposalId, true)).toMatchObject({ status: 'failed' });
  const linked = [...r.fake.store].filter(([k, v]) => k.startsWith('事件/') && parseFrontmatter(v).data.completed_todo_id === todo.id);
  expect(linked).toHaveLength(1);
  expect(readTodos(r.fake.store).problems).toEqual([]);
  expect((await r.call('deal_flow_propose_todo_complete', { todoId: todo.id, completedDay: '2026-12-11' })).result).toMatchObject({ status: 'noop' });
  expect(await r.call('deal_flow_propose_todo_reschedule', { todoId: todo.id, plannedDay: '2026-12-20' })).toMatchObject({ ok: false, error: { message: expect.stringContaining('已经完成') } });
  // 已完成的待办在周报里不能再被改
  const wk = (await loadSavedReport(r.app, '作者甲', '2026-11-30'))!;
  expect(await r.call('deal_flow_propose_report', { author: '作者甲', week: '2026-11-30', edit: [{ eventId: todo.id, text: '改掉已完成的' }] })).toMatchObject({ ok: false });
  expect(wk.rows.find(x => x.eventId === todo.id)).toBeTruthy();
  expect(await r.call('deal_flow_propose_todo_complete', { todoId: 'ev-nothere', completedDay: '2026-12-10' })).toMatchObject({ ok: false, error: { message: expect.stringContaining('找不到这条待办') } });
});
