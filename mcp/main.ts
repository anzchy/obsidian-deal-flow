/**
 * Deal Flow 本地 MCP 服务端入口:stdio 传输(每行一条 JSON-RPC 消息)。
 * 用法:node deal-flow-mcp.cjs --vault <库的绝对路径>
 * 只把调用转交给 Obsidian 里开启了本地 MCP 的插件;本进程不读库、不开端口、不联网。
 */
import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileChannel, mailboxRoot } from './channel';
import { createServer } from './server-core';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const log = (line: string): void => { process.stderr.write(`[deal-flow-mcp] ${line}\n`); };
const vault = arg('--vault') ?? process.env.DEAL_FLOW_VAULT;
if (!vault) {
  log('缺少 --vault <库的绝对路径>');
  process.exit(2);
}
let real: string;
try { real = realpathSync(vault); }
catch { log('--vault 指向的目录不存在'); process.exit(2); }
const waitArg = Number(arg('--wait-seconds') ?? '45');
const channel = fileChannel(mailboxRoot(), real);
const server = createServer({ channel, log, proposalWaitMs: Number.isFinite(waitArg) && waitArg >= 0 && waitArg <= 110 ? waitArg * 1000 : 45_000 });
log(`started (channel ${channel.dir.split(/[\\/]/).at(-1)})`);

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
let pending = 0;
let closing = false;
const write = (msg: unknown): void => { process.stdout.write(`${JSON.stringify(msg)}\n`); };
rl.on('line', line => {
  if (line.trim() === '') return;
  let msg: unknown;
  try { msg = JSON.parse(line); } catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
  pending++;
  void server.handle(msg).then(r => { if (r !== null) write(r); }).finally(() => { pending--; if (closing && pending === 0) process.exit(0); });
});
rl.on('close', () => { closing = true; if (pending === 0) process.exit(0); });
