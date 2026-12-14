// 真实子进程冒烟:按 scripts/build-mcp.mjs 的选项打包服务端,用 node 启动,经 stdio 收发 JSON-RPC;
// 插件那一端是同一个临时信箱上的真实桥(内存虚构库)。不碰用户目录:信箱根由 DEAL_FLOW_MCP_HOME 指向临时目录。
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { build } from 'esbuild';
// @ts-expect-error 构建脚本是 .mjs,没有类型声明
import { mcpBuildOptions } from '../../scripts/build-mcp.mjs';
import { McpBridge } from '../../src/shell/mcp/bridge';
import { Mailbox } from '../../src/shell/mcp/mailbox';
import { ProposalManager } from '../../src/shell/mcp/proposals';
import { PROJECT_PLANNERS } from '../../src/shell/mcp/project-writes';
import { REPORT_PLANNERS } from '../../src/shell/mcp/report-writes';
import { PROPOSAL_TOOLS } from '../../src/core/mcp/proposal-tools';
import { seedVault, tempDirs } from './helpers';

let bundle: string;
const outDir = tempDirs();
beforeAll(async () => {
  bundle = join(outDir.base, 'deal-flow-mcp.cjs');
  await build({ ...mcpBuildOptions(bundle), logLevel: 'silent' });
}, 30_000);
afterAll(() => outDir.cleanup());

let dirs: ReturnType<typeof tempDirs>;
const procs: ChildProcessWithoutNullStreams[] = [];
const bridges: McpBridge[] = [];
beforeEach(() => { dirs = tempDirs(); mkdirSync(dirs.vault, { recursive: true }); });
afterEach(() => { for (const p of procs.splice(0)) p.kill(); for (const b of bridges.splice(0)) b.stop(); dirs.cleanup(); });

function client(args: string[] = ['--vault', dirs.vault], env: Record<string, string> = {}) {
  const p = spawn(process.execPath, [bundle, ...args], { env: { PATH: process.env.PATH ?? '', DEAL_FLOW_MCP_HOME: dirs.root, ...env }, stdio: 'pipe' });
  procs.push(p);
  let buf = '', err = '';
  const waiting = new Map<unknown, (m: Record<string, unknown>) => void>();
  const all: Array<Record<string, unknown>> = [];
  p.stdout.on('data', d => {
    buf += d.toString();
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      const m = JSON.parse(line) as Record<string, unknown>;
      all.push(m);
      waiting.get(m.id)?.(m);
    }
  });
  p.stderr.on('data', d => { err += d.toString(); });
  let id = 0;
  const rpc = (method: string, params?: unknown, timeout = 15_000): Promise<Record<string, unknown>> => new Promise((res, rej) => {
    const my = ++id;
    const t = setTimeout(() => rej(new Error(`timeout ${method}`)), timeout);
    waiting.set(my, m => { clearTimeout(t); res(m); });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: my, method, ...(params ? { params } : {}) }) + '\n');
  });
  const call = async (name: string, args: Record<string, unknown> = {}) => (await rpc('tools/call', { name, arguments: args })).result as { content: Array<{ text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };
  const exit = new Promise<number | null>(r => p.on('exit', code => r(code)));
  return { p, rpc, call, all, stderr: () => err, exit, raw: (s: string) => p.stdin.write(s) };
}

async function openBridge(allow = { query: true, propose: false }) {
  const s = await seedVault();
  const b = new McpBridge({ app: s.app, mailbox: new Mailbox(dirs.root, dirs.vault), vaultName: '示例库', allow, today: () => '2026-12-10' });
  b.start(30);
  bridges.push(b);
  return { ...s, b };
}

it('speaks MCP over stdio: initialize, tools/list, status when closed, then real queries through the plugin bridge', async () => {
  const c = client();
  const init = await c.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: '示例客户端', version: '0' } });
  expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'deal-flow-local' }, capabilities: { tools: {} } });
  c.raw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  expect((await c.rpc('ping')).result).toEqual({});
  const list = (await c.rpc('tools/list')).result as { tools: Array<{ name: string; inputSchema: unknown }> };
  expect(list.tools.map(t => t.name)).toEqual(expect.arrayContaining(['deal_flow_status', 'deal_flow_search_deals', 'deal_flow_deal_timeline', 'deal_flow_read_report', 'deal_flow_meeting_week', 'deal_flow_overdue']));

  // 插件没开:清楚地说明,不挂起
  const closed = await c.call('deal_flow_search_deals', { query: '星云' });
  expect(closed.isError).toBe(true);
  expect(closed.content[0]!.text).toContain('还没有在 Obsidian 里开启本地 MCP');
  expect((await c.call('deal_flow_status')).structuredContent).toMatchObject({ open: false });

  const s = await openBridge();
  expect((await c.call('deal_flow_status')).structuredContent).toEqual({ open: true, vaultName: '示例库', allow: { query: true, propose: false } });
  const hit = await c.call('deal_flow_search_deals', { query: '星云' });
  expect(hit.isError).toBeUndefined();
  expect(hit.structuredContent).toMatchObject({ deals: [{ dealId: s.a.id, name: '示例星云' }] });
  expect(JSON.parse(hit.content[0]!.text)).toEqual(hit.structuredContent);
  const report = await c.call('deal_flow_read_report', { author: '作者甲', week: '2026-12-01' });
  expect(report.structuredContent).toMatchObject({ found: true, rows: [{ text: '首次沟通,约定访谈' }, { text: '安排技术交流' }] });

  // 错参:服务端先拦下,插件不会收到
  const bad = await c.call('deal_flow_read_report', { author: '作者甲', week: '下周' });
  expect(bad).toMatchObject({ isError: true });
  expect(bad.content[0]!.text).toContain('参数不对');
  expect((await c.call('deal_flow_read_file', { path: '/etc/hosts' })).content[0]!.text).toContain('不认识的工具');
  // 未知方法、坏 JSON
  expect((await c.rpc('resources/list')).error).toMatchObject({ code: -32601 });
  c.raw('{oops\n');
  await new Promise(r => setTimeout(r, 100));
  expect(c.all.some(m => (m.error as { code?: number } | undefined)?.code === -32700)).toBe(true);

  // 诊断只写方法与结果类别,不含笔记内容或参数
  const log = c.stderr();
  expect(log).toContain('[deal-flow-mcp]');
  expect(log).not.toMatch(/星云|首次沟通|作者甲|etc\/hosts/);

  // 在 Obsidian 里关闭:之后的调用说明未开启,不处理
  s.b.stop();
  expect((await c.call('deal_flow_overdue')).content[0]!.text).toContain('还没有在 Obsidian 里开启本地 MCP');
  c.p.stdin.end();
  expect(await c.exit).toBe(0);
}, 30_000);

it('refuses a mailbox directory other users could read, and exits clearly without --vault', async () => {
  const c = client();
  await c.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'x', version: '0' } });
  const s = await openBridge();
  expect(s.b.running).toBe(true);
  chmodSync(new Mailbox(dirs.root, dirs.vault).dir, 0o755);
  const r = await c.call('deal_flow_overdue');
  expect(r.isError).toBe(true);
  expect(r.content[0]!.text).toContain('权限过宽');

  const none = client([]);
  expect(await none.exit).toBe(2);
  expect(none.stderr()).toContain('缺少 --vault');
}, 30_000);

it('times out clearly when Obsidian stops answering (stale heartbeat)', async () => {
  const s = await seedVault();
  let t = Date.now();
  const b = new McpBridge({ app: s.app, mailbox: new Mailbox(dirs.root, dirs.vault), vaultName: '示例库', allow: { query: true, propose: false }, now: () => t });
  b.start(0); bridges.push(b);
  t -= 60_000; b.heartbeat(); // 心跳停在一分钟前
  const c = client();
  await c.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '0' } });
  const r = await c.call('deal_flow_overdue');
  expect(r.isError).toBe(true);
  expect(r.content[0]!.text).toContain('Obsidian 没有响应');
}, 30_000);

it('a write proposal from the external client waits for the decision made in Obsidian and returns the read-back result', async () => {
  const s = await seedVault();
  const decisions: Array<(ok: boolean) => void> = [];
  const m = new ProposalManager({
    app: s.app, planners: { ...PROJECT_PLANNERS, ...REPORT_PLANNERS }, tools: PROPOSAL_TOOLS, today: () => '2026-12-10',
    ui: { show: (_p, decide) => { decisions.push(decide); return { close() {}, setBusy() {} }; } },
  });
  const b = new McpBridge({ app: s.app, mailbox: new Mailbox(dirs.root, dirs.vault), vaultName: '示例库', allow: { query: true, propose: true }, proposals: m });
  b.start(30); bridges.push(b);

  const quick = client(['--vault', dirs.vault, '--wait-seconds', '0']);
  await quick.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '0' } });
  const pending = await quick.call('deal_flow_propose_add_alias', { dealId: s.b.id, alias: '溪谷甲' });
  expect(pending.structuredContent).toMatchObject({ status: 'pending', details: expect.arrayContaining(['新增别名:溪谷甲']) });
  expect(s.fake.store.get(s.b.path)).not.toContain('溪谷甲');
  decisions[0]!(false);
  const rejected = await quick.call('deal_flow_proposal_status', { proposalId: pending.structuredContent!.proposalId });
  expect(rejected).toMatchObject({ isError: true, structuredContent: { status: 'rejected' } });

  const c = client();
  await c.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '0' } });
  setTimeout(() => decisions[1]?.(true), 400); // 用户在 Obsidian 里点确认
  const done = await c.call('deal_flow_propose_add_alias', { dealId: s.b.id, alias: '溪谷甲' });
  expect(done.isError).toBeUndefined();
  expect(done.structuredContent).toMatchObject({ status: 'done', result: { deal: { dealId: s.b.id, aliases: ['溪谷甲'] } } });
  expect(s.fake.store.get(s.b.path)).toContain('溪谷甲');

  // 周报:外部客户端提出 → 确认前不写 → Obsidian 里确认 → 读回
  const before = s.fake.store.get('周报/2026-W49-作者乙.md');
  setTimeout(() => { expect(s.fake.store.get('周报/2026-W49-作者乙.md')).toBe(before); decisions[2]?.(true); }, 400);
  const rep = await c.call('deal_flow_propose_report', { author: '作者乙', week: '2026-12-03', add: [{ dealId: s.b.id, type: '待办', text: '虚构的回访', day: '2026-12-04', plannedDay: '2026-12-11' }], requestKey: 'w49-yi-1' });
  expect(rep.structuredContent).toMatchObject({ status: 'done', result: { totalRows: 2, rows: [{ type: '待办', text: '虚构的回访', plannedDay: '2026-12-11' }] } });
  const read = await c.call('deal_flow_read_report', { author: '作者乙', week: '2026-12-03' });
  expect((read.structuredContent as { rows: Array<{ text: string }> }).rows.map(r => r.text)).toEqual(['收到虚构清单', '虚构的回访']);
  // 用同一个 requestKey 重试:返回同一项结果,不再弹窗、不重复写
  const retry = await c.call('deal_flow_propose_report', { author: '作者乙', week: '2026-12-03', add: [{ dealId: s.b.id, type: '待办', text: '虚构的回访', day: '2026-12-04', plannedDay: '2026-12-11' }], requestKey: 'w49-yi-1' });
  expect(retry.structuredContent).toMatchObject({ status: 'done', proposalId: rep.structuredContent!.proposalId });
  expect(decisions).toHaveLength(3);
}, 30_000);
