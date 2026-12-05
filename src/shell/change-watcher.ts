import type { App } from 'obsidian';

/**
 * 在一次需要「确认的就是写进去的」的操作期间,盯着 vault 里相关路径的新增、修改、删除、移动。
 * 验证扫描是顺序读文件的:扫描过程中同步新增或改动的文件,扫描本身看不到;有了监听,一发现变化就取消。
 * `ignore` 里的路径是操作自己要写的(它们的修改事件是预期的,内容另由整篇原文比对把关)。
 * 不支持 vault 事件的环境(没有 on)下什么都不做,不影响其他校验。
 */
export class ChangeWatcher {
  readonly changed = new Set<string>();
  private refs: unknown[] = [];

  constructor(private readonly app: App, private readonly watch: (path: string) => boolean, private readonly ignore: ReadonlySet<string>) {}

  start(): void {
    const v = this.app.vault as unknown as { on?: (name: string, cb: (f: { path: string }, old?: string) => void) => unknown };
    if (typeof v.on !== 'function') return;
    const note = (p: string | undefined): void => { if (p !== undefined && this.watch(p) && !this.ignore.has(p)) this.changed.add(p); };
    for (const name of ['create', 'modify', 'delete']) this.refs.push(v.on(name, f => note(f.path)));
    this.refs.push(v.on('rename', (f, old) => { note(f.path); note(old); }));
  }

  stop(): void {
    const v = this.app.vault as unknown as { offref?: (r: unknown) => void };
    for (const r of this.refs) v.offref?.(r);
    this.refs = [];
  }

  /** 有变化就抛错(消息可直接给用户看) */
  assertQuiet(): void {
    if (this.changed.size === 0) return;
    const list = [...this.changed].slice(0, 3).join('、') + (this.changed.size > 3 ? ` 等 ${this.changed.size} 篇` : '');
    throw new Error(`确认的过程中有笔记被改动、新增或移走了(${list}),为避免确认你没看到的状态,已取消。请重新打开后再确认。`);
  }
}
