// 审计 r1 M2:等不到回复时不能断言「没有被处理」(插件可能已经取走请求),要提示核对与带同一个 requestKey 重试。
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fileChannel } from '../../mcp/channel';
import { McpBridge } from '../../src/shell/mcp/bridge';
import { Mailbox } from '../../src/shell/mcp/mailbox';
import { seedVault, tempDirs } from './helpers';

let dirs: ReturnType<typeof tempDirs>;
beforeEach(() => { dirs = tempDirs(); });
afterEach(() => dirs.cleanup());

it('a call nobody picked up is withdrawn atomically and can be reported as not processed', async () => {
  const s = await seedVault();
  const b = new McpBridge({ app: s.app, mailbox: new Mailbox(dirs.root, dirs.vault), vaultName: '示例库', allow: { query: true, propose: true } });
  b.start(0); // 插件开着但这段时间没有轮询(例如 Obsidian 卡住)
  const ch = fileChannel(dirs.root, dirs.vault);
  const r = await ch.call('deal_flow_overdue', {}, 200);
  expect(r).toMatchObject({ ok: false, error: { code: 'expired', message: expect.stringContaining('已撤回,没有被处理') } });
  expect(readdirSync(join(ch.dir, 'requests'))).toEqual([]);
  expect(await b.pollOnce()).toBe(0); // 撤回之后插件不会再处理它
  b.stop();
});

it('a call the plugin already took but has not answered says the outcome is unknown and explains requestKey retries within one session', async () => {
  const s = await seedVault();
  const mailbox = new Mailbox(dirs.root, dirs.vault);
  const b = new McpBridge({ app: s.app, mailbox, vaultName: '示例库', allow: { query: true, propose: true } });
  b.start(0);
  const ch = fileChannel(dirs.root, dirs.vault);
  const pending = ch.call('deal_flow_propose_init', {}, 300);
  await new Promise(r => setTimeout(r, 120));
  expect(mailbox.takeRequests()).toHaveLength(1); // 插件取走了,但还没回复
  const r = await pending;
  const msg = (r as { error: { message: string } }).error.message;
  expect(r).toMatchObject({ ok: false, error: { code: 'expired' } });
  expect(msg).not.toContain('没有被处理');
  expect(msg).toContain('不能确定');
  expect(msg).toContain('requestKey');
  expect(msg).toContain('deal_flow_proposal_status');
  expect(msg).toContain('同一次开启');
  expect(existsSync(join(ch.dir, 'session.json'))).toBe(true);
  b.stop();
});
