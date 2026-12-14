import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Modal, Notice, type Command } from '../mocks/obsidian';
import { McpBridge } from '../../src/shell/mcp/bridge';
import { Mailbox } from '../../src/shell/mcp/mailbox';
import { localMcpOf } from '../../src/shell/mcp/install';
import type { McpRequest } from '../../src/core/mcp/protocol';
import { seedVault, tempDirs } from './helpers';

let dirs: ReturnType<typeof tempDirs>;
beforeEach(() => { dirs = tempDirs(); Modal.instances.length = 0; Notice.reset(); });
afterEach(() => dirs.cleanup());

let seq = 0;
const T0 = 1_800_000_000_000;
function req(b: McpBridge, tool: string, args: Record<string, unknown>, over: Partial<McpRequest> = {}): McpRequest {
  return { v: 1, id: `r-${(++seq).toString(16).padStart(16, '0')}`, session: b.session.session, tool, args, createdAt: T0, ...over };
}
async function bridge(allow = { query: true, propose: false }) {
  const s = await seedVault();
  const mailbox = new Mailbox(dirs.root, dirs.vault);
  const b = new McpBridge({ app: s.app, mailbox, vaultName: '示例库', allow, now: () => T0, today: () => '2026-12-10' });
  b.start(0);
  return { ...s, b, mailbox };
}

it('answers bounded, minimal queries over the fictional vault without writing anything', async () => {
  const s = await bridge();
  const before = new Map(s.fake.store);
  let writes = 0;
  s.fake.app.vault.on('create', () => writes++); s.fake.app.vault.on('modify', () => writes++); s.fake.app.vault.on('delete', () => writes++);

  const search = await s.b.handle(req(s.b, 'deal_flow_search_deals', { query: '星云甲' }));
  expect(search).toMatchObject({ ok: true, result: { total: 1, deals: [{ dealId: s.a.id, name: '示例星云', aliases: ['星云甲'], sector: '虚构赛道', matchedBy: '别名:星云甲' }] } });
  expect(JSON.stringify(search)).not.toContain('项目/'); // 不返回文件路径

  const tl = await s.b.handle(req(s.b, 'deal_flow_deal_timeline', { dealId: s.a.id, from: '2026-11-01', to: '2026-12-31' }));
  expect(tl).toMatchObject({ ok: true, result: { deal: { name: '示例星云' }, engagements: [{ engagementId: s.engagement.id, fund: '主基金', stage: '线索' }], eventsTotal: 2 } });
  const r = (tl as { result: { events: Array<{ type: string; text: string }>; openTodos: Array<{ text: string; plannedDay: string }> } }).result;
  expect(r.events.map(e => [e.type, e.text])).toEqual([['待办', '安排技术交流'], ['进展', '首次沟通,约定访谈']]);
  expect(r.openTodos).toMatchObject([{ text: '安排技术交流', plannedDay: '2026-12-05' }]);
  const one = await s.b.handle(req(s.b, 'deal_flow_deal_timeline', { dealId: s.a.id, from: '2026-11-01', to: '2026-12-31', limit: 1 }));
  expect(one).toMatchObject({ result: { truncated: true, eventsTotal: 2 } });
  expect((one as { result: { events: unknown[] } }).result.events).toHaveLength(1);

  expect(await s.b.handle(req(s.b, 'deal_flow_read_report', { author: '作者甲', week: '2026-12-03' })))
    .toMatchObject({ ok: true, result: { found: true, author: '作者甲', week: '2026-11-30', rows: [{ type: '进展' }, { type: '待办', plannedDay: '2026-12-05' }] } });
  expect(await s.b.handle(req(s.b, 'deal_flow_read_report', { author: '作者丙', week: '2026-12-03' }))).toMatchObject({ ok: true, result: { found: false } });

  const week = await s.b.handle(req(s.b, 'deal_flow_meeting_week', { week: '2026-12-01' }));
  expect(week).toMatchObject({ ok: true, result: { week: '2026-11-30', itemsTotal: 3, reports: [{ author: '作者甲' }, { author: '作者乙' }] } });

  expect(await s.b.handle(req(s.b, 'deal_flow_overdue', {})))
    .toMatchObject({ ok: true, result: { today: '2026-12-10', overdueTotal: 1, overdueTodos: [{ dealName: '示例星云', plannedDay: '2026-12-05' }] } });
  expect(await s.b.handle(req(s.b, 'deal_flow_overdue', { author: '作者乙' }))).toMatchObject({ result: { overdueTotal: 0 } });
  expect(await s.b.handle(req(s.b, 'deal_flow_check_new_deal', { name: ' 星云甲 ' }))).toMatchObject({ result: { canCreate: false, duplicates: [{ dealId: s.a.id }] } });

  expect(writes).toBe(0);
  expect(s.fake.store).toEqual(before);
});

it('rejects wrong session, expired, replayed, malformed and out-of-scope requests with clear errors', async () => {
  const s = await bridge();
  expect(await s.b.handle(req(s.b, 'deal_flow_overdue', {}, { session: 's-ffffffffffffffff' }))).toMatchObject({ ok: false, error: { code: 'session' } });
  expect(await s.b.handle(req(s.b, 'deal_flow_overdue', {}, { createdAt: T0 - 60_000 }))).toMatchObject({ ok: false, error: { code: 'expired' } });
  const once = req(s.b, 'deal_flow_overdue', {});
  expect(await s.b.handle(once)).toMatchObject({ ok: true });
  expect(await s.b.handle(once)).toBeNull(); // 重放:不再处理
  expect(await s.b.handle(req(s.b, 'deal_flow_read_note', { path: '项目/示例星云.md' }))).toMatchObject({ ok: false, error: { code: 'unknown-tool' } });
  expect(await s.b.handle(req(s.b, 'deal_flow_search_deals', { query: 'x', path: '/' }))).toMatchObject({ ok: false, error: { code: 'invalid-args' } });
  expect(await s.b.handle(req(s.b, 'deal_flow_deal_timeline', { dealId: 'd-nope' }))).toMatchObject({ ok: false, error: { code: 'invalid-args', message: expect.stringContaining('找不到这个项目') } });
  expect(await s.b.handle(req(s.b, 'deal_flow_deal_timeline', { dealId: s.a.id, from: '2024-01-01', to: '2026-01-01' }))).toMatchObject({ ok: false, error: { message: expect.stringContaining('最长 366 天') } });
  expect(await s.b.handle(req(s.b, 'deal_flow_status', {}))).toMatchObject({ ok: false, error: { code: 'unknown-tool' } });

  const closed = new McpBridge({ app: s.app, mailbox: s.mailbox, vaultName: '示例库', allow: { query: false, propose: false }, now: () => T0 });
  expect(await closed.handle(req(closed, 'deal_flow_overdue', {}))).toMatchObject({ ok: false, error: { code: 'not-allowed' } });
});

it('mailbox is private, processes each request file once, and stop() removes the session and pending requests', async () => {
  const s = await bridge();
  const dir = s.mailbox.dir;
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  expect(statSync(join(dir, 'session.json')).mode & 0o777).toBe(0o600);
  const session = JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'));
  expect(session).toMatchObject({ v: 1, vaultName: '示例库', allow: { query: true, propose: false } });
  expect(JSON.stringify(session)).not.toContain('示例星云');
  const r = req(s.b, 'deal_flow_search_deals', { query: '溪谷' });
  writeFileSync(join(dir, 'requests', `${r.id}.json`), JSON.stringify(r));
  writeFileSync(join(dir, 'requests', 'r-zzz.json'), '{}'); // 名字不合规的文件不处理
  expect(await s.b.pollOnce()).toBe(1);
  expect(readdirSync(join(dir, 'requests'))).toEqual(['r-zzz.json']);
  const resp = JSON.parse(readFileSync(join(dir, 'responses', `${r.id}.json`), 'utf8'));
  expect(resp).toMatchObject({ id: r.id, ok: true, result: { deals: [{ name: '示例溪谷' }] } });
  const late = req(s.b, 'deal_flow_overdue', {});
  writeFileSync(join(dir, 'requests', `${late.id}.json`), JSON.stringify(late));
  s.b.stop();
  expect(existsSync(join(dir, 'session.json'))).toBe(false);
  expect(readdirSync(join(dir, 'requests'))).toEqual([]);
  expect(readdirSync(join(dir, 'responses'))).toEqual([]);
  expect(await s.b.pollOnce()).toBe(0);
});

it('is off by default; the Obsidian commands enable it for the current vault only and disable it', async () => {
  const s = await seedVault();
  const plugin = new DealFlowPlugin(s.fake.app as never, {} as never);
  await plugin.onload();
  const ctl = localMcpOf(plugin)!;
  expect(ctl.bridge).toBeNull();
  const cmds = (plugin as unknown as { commands: Command[] }).commands;
  expect(cmds.map(c => c.id)).toEqual(expect.arrayContaining(['mcp-enable', 'mcp-disable', 'mcp-status']));
  // 测试替身没有库目录:不能开启,并说清楚
  cmds.find(c => c.id === 'mcp-enable')!.callback!();
  expect(Notice.messages.at(-1)).toContain('只支持桌面版的本地库');
  expect(ctl.bridge).toBeNull();
  cmds.find(c => c.id === 'mcp-disable')!.callback!();
  expect(Notice.messages.at(-1)).toBe('本地 MCP 本来就是关闭的。');
});
