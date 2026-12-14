/**
 * 写入提议:调用端提出 → Obsidian 里弹出详情 → 用户确认后才写入 → 读回结果交给调用端。
 * - 确认只来自弹窗里的按钮;信箱里没有「确认」这种请求,调用端无法替用户确认;
 * - 同一时刻只弹一个确认框,其余排队;未决的最多 5 项;5 分钟内没有决定就作废(不写);
 * - 关闭本地 MCP、卸载插件:未决的全部作废、弹窗关闭;
 * - requestKey 相同的重试返回同一项提议,不重复提出;
 * - 写入一律走插件已有的动作(保存锁、保存日志、快照核对),确认那一刻再核对一次快照,对不上就失败、不写。
 */
import type { App } from 'obsidian';
import type { ToolDef } from '../../core/mcp/protocol';
import type { ProposalHost } from './bridge';
import { random16 } from './bridge';

export const PROPOSAL_TTL_MS = 5 * 60_000;
export const MAX_PENDING = 5;

export type ProposalStatus = 'pending' | 'writing' | 'done' | 'failed' | 'rejected' | 'expired' | 'cancelled';

/** 一项准备好的写入:标题与逐行详情给用户看;execute 在用户确认后执行写入并读回。 */
export interface Prepared { title: string; lines: string[]; execute(): Promise<unknown> }
/** 不需要写任何东西(例如已初始化):直接回答,不弹窗。 */
export interface Noop { noop: unknown }
export interface PlanContext { app: App; today: () => string }
export type Planner = (args: Record<string, unknown>, ctx: PlanContext) => Promise<Prepared | Noop>;

export interface Proposal {
  id: string; tool: string; key: string | null; argsJson: string;
  title: string; lines: string[]; status: ProposalStatus;
  createdAt: number; expiresAt: number; result?: unknown; error?: string;
  prepared: Prepared;
}

/** 弹窗的接口(外壳实现;测试里替换)。 */
export interface ConfirmUi {
  show(p: Proposal, decide: (ok: boolean) => void): { close(): void; setBusy(text: string): void };
}

export interface ManagerOptions {
  app: App; ui: ConfirmUi; planners: Record<string, Planner>; tools: readonly ToolDef[];
  now?: () => number; today: () => string; notify?: (message: string) => void;
}

export class ProposalManager implements ProposalHost {
  readonly tools: readonly ToolDef[];
  private readonly all = new Map<string, Proposal>();
  private readonly byKey = new Map<string, Proposal>();
  private readonly queue: Proposal[] = [];
  private current: { p: Proposal; handle: ReturnType<ConfirmUi['show']> } | null = null;
  private readonly now: () => number;

  constructor(private readonly o: ManagerOptions) {
    this.tools = o.tools;
    this.now = o.now ?? Date.now;
  }

  view(p: Proposal) {
    return {
      proposalId: p.id, status: p.status, title: p.title, details: p.lines, expiresAt: new Date(p.expiresAt).toISOString(),
      ...(p.status === 'pending' ? { message: '已在 Obsidian 里弹出确认,等待用户决定;调用端无法代为确认。' } : {}),
      ...(p.status === 'rejected' ? { message: '用户在 Obsidian 里否决了这项写入,没有写任何东西。' } : {}),
      ...(p.status === 'expired' ? { message: '5 分钟内没有确认,已作废,没有写任何东西。' } : {}),
      ...(p.result !== undefined ? { result: p.result } : {}),
      ...(p.error !== undefined ? { error: p.error } : {}),
    };
  }

  async propose(tool: string, args: Record<string, unknown>): Promise<unknown> {
    this.sweep();
    const { requestKey, ...rest } = args;
    const key = typeof requestKey === 'string' ? requestKey : null;
    const argsJson = JSON.stringify(rest);
    if (key !== null) {
      const seen = this.byKey.get(key);
      if (seen) {
        if (seen.tool !== tool || seen.argsJson !== argsJson) throw new Error('这个 requestKey 已用于另一项不同的写入,请换一个。');
        return this.view(seen);
      }
    }
    const planner = this.o.planners[tool];
    if (!planner) throw new Error('不认识的写入');
    if ([...this.all.values()].filter(p => p.status === 'pending').length >= MAX_PENDING) {
      throw new Error(`已有 ${MAX_PENDING} 项写入在等用户确认,请等用户处理后再提出。`);
    }
    const prepared = await planner(rest, { app: this.o.app, today: this.o.today });
    if ('noop' in prepared) return { status: 'noop', result: prepared.noop };
    const t = this.now();
    const p: Proposal = {
      id: `p-${random16()}`, tool, key, argsJson, title: prepared.title, lines: prepared.lines,
      status: 'pending', createdAt: t, expiresAt: t + PROPOSAL_TTL_MS, prepared,
    };
    this.all.set(p.id, p);
    if (key !== null) this.byKey.set(key, p);
    this.queue.push(p);
    this.trim();
    this.showNext();
    return this.view(p);
  }

  status(args: Record<string, unknown>): unknown {
    this.sweep();
    const p = this.all.get(String(args.proposalId));
    if (!p) throw new Error('找不到这项提议(可能来自之前的一次开启,或已被清理)。');
    return this.view(p);
  }

  /** 作废过期的提议;正在显示的那个也关掉。 */
  sweep(): void {
    const t = this.now();
    for (const p of this.all.values()) {
      if (p.status === 'pending' && t > p.expiresAt) this.finish(p, 'expired');
    }
  }

  cancelAll(reason: string): void {
    for (const p of this.all.values()) if (p.status === 'pending') this.finish(p, 'cancelled', reason);
  }

  /** 外壳用:当前正在弹窗里的提议(测试里也用它模拟用户点击)。 */
  get showing(): Proposal | null { return this.current?.p ?? null; }

  private finish(p: Proposal, status: ProposalStatus, error?: string): void {
    p.status = status;
    if (error !== undefined) p.error = error;
    const i = this.queue.indexOf(p);
    if (i >= 0) this.queue.splice(i, 1);
    if (this.current?.p === p) {
      const h = this.current.handle;
      this.current = null;
      h.close();
      this.showNext();
    }
  }

  private showNext(): void {
    if (this.current) return;
    const p = this.queue.find(x => x.status === 'pending');
    if (!p) return;
    let decided = false;
    const handle = this.o.ui.show(p, ok => {
      if (decided) return;
      decided = true;
      void this.decide(p, ok);
    });
    this.current = { p, handle };
  }

  private async decide(p: Proposal, ok: boolean): Promise<void> {
    if (p.status !== 'pending') return;
    if (this.now() > p.expiresAt) { this.finish(p, 'expired'); return; }
    if (!ok) { this.finish(p, 'rejected'); this.o.notify?.(`已否决:${p.title}`); return; }
    p.status = 'writing';
    this.current?.handle.setBusy('写入中…');
    try {
      p.result = await p.prepared.execute();
      this.finish(p, 'done');
      this.o.notify?.(`已写入:${p.title}`);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.finish(p, 'failed', message);
      this.o.notify?.(`没有写入:${p.title}。${message}`);
    }
  }

  /** 只留最近 50 项已结束的记录。 */
  private trim(): void {
    const done = [...this.all.values()].filter(p => p.status !== 'pending' && p.status !== 'writing');
    for (const p of done.slice(0, Math.max(0, done.length - 50))) {
      this.all.delete(p.id);
      if (p.key !== null && this.byKey.get(p.key) === p) this.byKey.delete(p.key);
    }
  }
}
