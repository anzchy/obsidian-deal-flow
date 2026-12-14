/**
 * 本地 MCP 在插件这一端的桥:轮询信箱,校验每条请求(会话、时效、重放、参数、开放范围),
 * 只读查询直接按 vault 快照回答;写入只能「提出」,由 Obsidian 里的确认弹窗决定(见 proposals.ts)。
 * 调用端没有任何办法替用户确认:信箱里只有请求和回复两种文件,确认只来自弹窗里的按钮。
 */
import type { App } from 'obsidian';
import {
  allTools, MCP_PROTOCOL, parseRequest, requestExpired, validateArgs,
  type McpErrorCode, type McpRequest, type McpResponse, type McpSession, type ToolDef,
} from '../../core/mcp/protocol';
import { McpQueryError, runQuery } from '../../core/mcp/queries';
import { readVaultFiles } from '../vault-port';
import { localToday } from '../actions';
import type { Mailbox } from './mailbox';

export interface ProposalHost {
  /** 这端开放的写入提议工具 */ tools: readonly ToolDef[];
  /** 提出一项写入(返回给调用端的「待确认」说明);参数已校验 */ propose(tool: string, args: Record<string, unknown>): Promise<unknown>;
  /** 查一项提议的状态 */ status(args: Record<string, unknown>): unknown;
  /** 关闭时:所有未决的提议作废,关掉弹窗 */ cancelAll(reason: string): void;
  /** 每轮轮询时调用:作废过期的提议 */ sweep?(): void;
}

export interface BridgeOptions {
  app: App; mailbox: Mailbox; vaultName: string;
  allow: { query: boolean; propose: boolean };
  proposals?: ProposalHost;
  now?: () => number; today?: () => string; random16?: () => string;
}

export function random16(): string {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
}

class BridgeError extends Error {
  constructor(public readonly code: McpErrorCode, message: string) { super(message); }
}

export class McpBridge {
  readonly session: McpSession;
  private readonly seen = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private beat: ReturnType<typeof setInterval> | null = null;
  private polling: Promise<number> | null = null;
  private stopped = false;
  private readonly now: () => number;
  private readonly today: () => string;

  constructor(private readonly o: BridgeOptions) {
    this.now = o.now ?? Date.now;
    this.today = o.today ?? (() => localToday());
    const t = this.now();
    this.session = {
      v: MCP_PROTOCOL, session: `s-${(o.random16 ?? random16)()}`, vaultName: o.vaultName,
      pid: typeof process !== 'undefined' ? process.pid : 0, startedAt: t, heartbeatAt: t,
      allow: { query: o.allow.query, propose: o.allow.propose && !!o.proposals },
    };
  }

  get tools(): ToolDef[] { return allTools(this.o.proposals?.tools ?? []); }

  /** 开启:写会话说明,开始轮询与心跳。intervalMs 为 0 时不启动定时器(测试里手动 pollOnce)。 */
  start(intervalMs = 300): void {
    this.o.mailbox.open(this.session);
    if (intervalMs > 0) {
      this.timer = setInterval(() => { void this.pollOnce(); }, intervalMs);
      this.beat = setInterval(() => this.heartbeat(), 2_000);
    }
  }

  heartbeat(): void {
    if (this.stopped) return;
    this.session.heartbeatAt = this.now();
    try { this.o.mailbox.heartbeat(this.session); } catch { /* 下次再写 */ }
  }

  /** 关闭:停止轮询,作废未决提议,删掉会话说明与未处理的请求。可重复调用。 */
  stop(reason = '本地 MCP 已在 Obsidian 里关闭'): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.beat) clearInterval(this.beat);
    this.timer = this.beat = null;
    this.o.proposals?.cancelAll(reason);
    try { this.o.mailbox.close(); } catch { /* 尽力 */ }
  }

  get running(): boolean { return !this.stopped; }

  /** 处理一轮信箱;同一时刻只有一轮。返回处理的请求数。 */
  pollOnce(): Promise<number> {
    if (this.stopped) return Promise.resolve(0);
    if (this.polling) return this.polling;
    const run = async (): Promise<number> => {
      this.o.proposals?.sweep?.();
      const texts = this.o.mailbox.takeRequests();
      let n = 0;
      for (const text of texts) {
        if (this.stopped) break;
        const req = parseRequest(text);
        if (!req) continue; // 形状不对:没有可信的 ID 可回复,丢弃
        const resp = await this.handle(req);
        if (resp && !this.stopped) { try { this.o.mailbox.respond(resp); } catch { /* 调用端会超时 */ } }
        n++;
      }
      return n;
    };
    this.polling = run().finally(() => { this.polling = null; });
    return this.polling;
  }

  /** 处理一条请求。重放的请求(同一 ID 已处理过)不回复,调用端用第一次的回复。 */
  async handle(req: McpRequest): Promise<McpResponse | null> {
    const t = this.now();
    for (const [id, at] of this.seen) if (t - at > 120_000) this.seen.delete(id);
    if (this.seen.has(req.id)) return null;
    this.seen.set(req.id, t);
    try {
      if (req.session !== this.session.session) throw new BridgeError('session', '请求来自之前的一次开启(Obsidian 里关闭或重新开启过本地 MCP),已拒绝;请重试。');
      if (requestExpired(req.createdAt, t)) throw new BridgeError('expired', '请求已过期,未处理;请重试。');
      const def = this.tools.find(d => d.name === req.tool);
      if (!def || def.kind === 'status') throw new BridgeError('unknown-tool', '不认识的工具');
      const problem = validateArgs(def.inputSchema, req.args);
      if (problem) throw new BridgeError('invalid-args', problem);
      if (def.kind === 'query') {
        if (!this.session.allow.query) throw new BridgeError('not-allowed', 'Obsidian 里没有开放查询。');
        const files = await readVaultFiles(this.o.app, true);
        return { v: MCP_PROTOCOL, id: req.id, ok: true, result: runQuery(req.tool, files, req.args, this.today()) };
      }
      if (!this.session.allow.propose || !this.o.proposals) throw new BridgeError('not-allowed', 'Obsidian 里没有开放写入提议;请在 Obsidian 里用「开启本地 MCP」选择「查询并允许提出写入」。');
      const result = req.tool === 'deal_flow_proposal_status' ? this.o.proposals.status(req.args) : await this.o.proposals.propose(req.tool, req.args);
      return { v: MCP_PROTOCOL, id: req.id, ok: true, result };
    } catch (e) {
      const code: McpErrorCode = e instanceof BridgeError ? e.code : e instanceof McpQueryError ? 'invalid-args' : 'failed';
      return { v: MCP_PROTOCOL, id: req.id, ok: false, error: { code, message: e instanceof Error ? e.message : String(e) } };
    }
  }
}
