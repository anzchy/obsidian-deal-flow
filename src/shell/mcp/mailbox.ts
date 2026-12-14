/**
 * 本地 MCP 的信箱:插件与本机 stdio 进程之间只通过用户私有目录里的文件交换请求与回复。
 * 不开任何端口、不用 socket、不联网。目录与文件只对当前用户可读写(0700 / 0600)。
 * 目录:<根>/<通道名>/{session.json, requests/, responses/};通道名由库的真实绝对路径算出(protocol.channelName)。
 *
 * Node 模块在用到时才加载(与 folder-port 相同的理由:插件加载阶段不能 require Node 模块)。
 */
import { channelName, type McpResponse, type McpSession } from '../../core/mcp/protocol';

type Fs = typeof import('node:fs');
type PathMod = typeof import('node:path');
const fs = (): Fs => require('node:fs') as Fs;
const pathMod = (): PathMod => require('node:path') as PathMod;

/** 默认根目录:`DEAL_FLOW_MCP_HOME`,没有则 `~/.deal-flow/mcp`。 */
export function defaultMailboxRoot(): string {
  const env = typeof process !== 'undefined' ? process.env.DEAL_FLOW_MCP_HOME : undefined;
  if (env && env.trim() !== '') return env;
  const os = require('node:os') as typeof import('node:os');
  return pathMod().join(os.homedir(), '.deal-flow', 'mcp');
}

/** 库的真实绝对路径(解开符号链接);读不到就用原路径。 */
export function realVaultPath(path: string): string {
  try { return fs().realpathSync(path); } catch { return path; }
}

export class Mailbox {
  readonly dir: string;
  constructor(root: string, vaultPath: string) {
    this.dir = pathMod().join(root, channelName(vaultPath));
  }
  private get requests(): string { return pathMod().join(this.dir, 'requests'); }
  private get responses(): string { return pathMod().join(this.dir, 'responses'); }
  private get sessionFile(): string { return pathMod().join(this.dir, 'session.json'); }

  private ensureDir(p: string): void {
    fs().mkdirSync(p, { recursive: true, mode: 0o700 });
    fs().chmodSync(p, 0o700);
  }

  /** 原子写:先写同目录的临时文件再改名,读的一方不会读到半截。 */
  private writeAtomic(target: string, text: string): void {
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs().writeFileSync(tmp, text, { mode: 0o600 });
    fs().renameSync(tmp, target);
  }

  /** 开启:建目录、清掉上一轮遗留的请求与回复,写会话说明。 */
  open(session: McpSession): void {
    this.ensureDir(pathMod().dirname(this.dir));
    this.ensureDir(this.dir);
    this.ensureDir(this.requests);
    this.ensureDir(this.responses);
    this.purge();
    this.writeAtomic(this.sessionFile, JSON.stringify(session));
  }

  heartbeat(session: McpSession): void {
    this.writeAtomic(this.sessionFile, JSON.stringify(session));
  }

  /** 取走待处理的请求:读出后立即删除(同一条请求只会被处理一次)。读不了的跳过并删除。 */
  takeRequests(max = 20): string[] {
    let names: string[];
    try { names = fs().readdirSync(this.requests).filter(n => /^r-[0-9a-f]{16}\.json$/.test(n)).sort().slice(0, max); }
    catch { return []; }
    const out: string[] = [];
    for (const n of names) {
      const p = pathMod().join(this.requests, n);
      // 先原子地改名认领:服务端超时撤回用的也是改名,两边只有一方能成功,所以「已撤回」的请求绝不会再被处理
      const claimed = `${p}.claimed`;
      try { fs().renameSync(p, claimed); } catch { continue; }
      try { out.push(fs().readFileSync(claimed, 'utf8')); } catch { /* 读不了:丢弃 */ }
      try { fs().unlinkSync(claimed); } catch { /* 已被清理 */ }
    }
    return out;
  }

  respond(resp: McpResponse): void {
    this.writeAtomic(pathMod().join(this.responses, `${resp.id}.json`), JSON.stringify(resp));
  }

  /** 关闭:删掉会话说明与所有未处理的请求、未取走的回复。 */
  close(): void {
    try { fs().unlinkSync(this.sessionFile); } catch { /* 已不在 */ }
    this.purge();
  }

  private purge(): void {
    for (const d of [this.requests, this.responses]) {
      let names: string[] = [];
      try { names = fs().readdirSync(d); } catch { continue; }
      for (const n of names) { try { fs().unlinkSync(pathMod().join(d, n)); } catch { /* 尽力 */ } }
    }
  }
}
