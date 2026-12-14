// 审计 r1 M3:查询与提议预览不能读到一次多文件保存的中间状态;读排在保存锁之后,且不与保存互相等待(不死锁)。
import { afterEach, beforeEach, expect, it } from 'vitest';
import { McpBridge } from '../../src/shell/mcp/bridge';
import { Mailbox } from '../../src/shell/mcp/mailbox';
import { ProposalManager } from '../../src/shell/mcp/proposals';
import { PROJECT_PLANNERS } from '../../src/shell/mcp/project-writes';
import { REPORT_PLANNERS } from '../../src/shell/mcp/report-writes';
import { PROPOSAL_TOOLS } from '../../src/core/mcp/proposal-tools';
import { loadSavedReport, saveReport } from '../../src/shell/actions';
import type { McpRequest } from '../../src/core/mcp/protocol';
import { seedVault, tempDirs } from './helpers';

let dirs: ReturnType<typeof tempDirs>;
beforeEach(() => { dirs = tempDirs(); });
afterEach(() => dirs.cleanup());
let seq = 0;

it('a query issued while a multi-file report save is half written waits and then sees the complete new state', async () => {
  const s = await seedVault();
  const m = new ProposalManager({ app: s.app, ui: { show: () => ({ close() {}, setBusy() {} }) }, planners: { ...PROJECT_PLANNERS, ...REPORT_PLANNERS }, tools: PROPOSAL_TOOLS, today: () => '2026-12-10' });
  const b = new McpBridge({ app: s.app, mailbox: new Mailbox(dirs.root, dirs.vault), vaultName: '示例库', allow: { query: true, propose: true }, proposals: m, today: () => '2026-12-10' });
  b.start(0);
  const call = (tool: string, args: Record<string, unknown>) => b.handle({ v: 1, id: `r-${(++seq).toString(16).padStart(16, '0')}`, session: b.session.session, tool, args, createdAt: Date.now() } as McpRequest) as Promise<{ ok: boolean; result: any }>;

  // 拦住周报文件的写入:事件笔记已建、周报还没写,这时发查询
  const vault = s.fake.app.vault as { create: (p: string, c: string) => Promise<unknown> };
  const realCreate = vault.create;
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  let reachedReport!: () => void;
  const atReport = new Promise<void>(r => { reachedReport = r; });
  vault.create = async (p, c) => { if (p.startsWith('周报/')) { reachedReport(); await gate; } return realCreate(p, c); };
  const saving = saveReport(s.app, { author: '作者丙', week: '2026-12-07', rows: [{ dealId: s.b.id, type: '进展', text: '虚构交错写入', day: '2026-12-08' }] }, () => 'abab0001', { openNote: false });
  await atReport;
  expect([...s.fake.store.keys()]).toContain('事件/ev-abab0001.md'); // 中间状态确实存在

  let timelineDone = false, previewDone = false;
  const timeline = call('deal_flow_deal_timeline', { dealId: s.b.id, from: '2026-12-01', to: '2026-12-31' }).then(r => { timelineDone = true; return r; });
  const preview = call('deal_flow_propose_report', { author: '作者丙', week: '2026-12-07', affairs: ['虚构事务'] }).then(r => { previewDone = true; return r; });
  await new Promise(r => setTimeout(r, 50));
  const early = [timelineDone, previewDone];
  release(); // 先放行再断言:失败时也不能让保存锁一直被占着,拖住后面的用例
  await saving;
  vault.create = realCreate;
  expect(early).toEqual([false, false]); // 排在保存之后
  const t = await timeline, p = await preview;
  expect(t.result.events.map((e: { text: string }) => e.text)).toContain('虚构交错写入');
  // 预览读到的是完整保存后的周报(已存在 → 修改,而不是把它当成新周报)
  expect(p.ok).toBe(true);
  expect(p.result.title).toBe('修改周报:作者丙 · 2026-W50');
  expect((await loadSavedReport(s.app, '作者丙', '2026-12-07'))!.rows).toHaveLength(1);
});

it('confirming a proposal right after a query does not deadlock (reads and writes take the lock one after another)', async () => {
  const s = await seedVault();
  const decisions: Array<(ok: boolean) => void> = [];
  const m = new ProposalManager({ app: s.app, ui: { show: (_p, d) => { decisions.push(d); return { close() {}, setBusy() {} }; } }, planners: { ...PROJECT_PLANNERS, ...REPORT_PLANNERS }, tools: PROPOSAL_TOOLS, today: () => '2026-12-10' });
  const b = new McpBridge({ app: s.app, mailbox: new Mailbox(dirs.root, dirs.vault), vaultName: '示例库', allow: { query: true, propose: true }, proposals: m, today: () => '2026-12-10' });
  b.start(0);
  const call = (tool: string, args: Record<string, unknown>) => b.handle({ v: 1, id: `r-${(++seq).toString(16).padStart(16, '0')}`, session: b.session.session, tool, args, createdAt: Date.now() } as McpRequest) as Promise<{ ok: boolean; result: any }>;
  const p = await call('deal_flow_propose_report', { author: '作者乙', week: '2026-12-03', add: [{ dealId: s.b.id, type: '进展', text: '虚构并发', day: '2026-12-04' }] });
  decisions[0]!(true);
  const q = call('deal_flow_read_report', { author: '作者乙', week: '2026-12-03' });
  const done = await Promise.race([q, new Promise(r => setTimeout(() => r('timeout'), 2000))]);
  expect(done).not.toBe('timeout');
  await new Promise(r => setTimeout(r, 50));
  expect((await call('deal_flow_proposal_status', { proposalId: p.result.proposalId })).result.status).toBe('done');
});
