import type { App, EventRef } from 'obsidian';

/**
 * 在一次需要「确认的就是写进去的」的操作期间,盯着 vault 里相关路径的新增、修改、删除、移动。
 * 验证扫描是顺序读文件的:扫描过程中同步新增或改动的文件,扫描本身看不到;有了监听,一发现变化就取消。
 *
 * `own` 是操作自己要写的路径:它们的「修改」事件忽略(那是我们自己的写入;不依赖 Obsidian 一次写入发几个事件,真机未验证),
 * 它们的内容改由调用方在最后一步重新读取并逐字节比对;它们被新增、删除、移动则算外部变化。
 * 不支持 vault 事件的环境(没有 on)下什么都不做,不影响其他校验。
 */
export class ChangeWatcher {
  readonly changed = new Set<string>();
  private refs: EventRef[] = [];

  constructor(private readonly app: App, private readonly watch: (path: string) => boolean, private readonly own: ReadonlySet<string>) {}

  start(): void {
    const v = this.app.vault as unknown as { on?: (name: string, cb: (f: { path: string }, old?: string) => void) => EventRef };
    if (typeof v.on !== 'function') return;
    const flag = (p: string | undefined): void => { if (p !== undefined && this.watch(p)) this.changed.add(p); };
    const modify = (p: string): void => { if (this.watch(p) && !this.own.has(p)) this.changed.add(p); };
    try {
      this.refs.push(v.on('create', f => flag(f.path)));
      this.refs.push(v.on('modify', f => modify(f.path)));
      this.refs.push(v.on('delete', f => flag(f.path)));
      this.refs.push(v.on('rename', (f, old) => { flag(f.path); flag(old); }));
    } catch (e) {
      this.stop(); // 注册到一半失败:已经注册的先清掉
      throw e;
    }
  }

  stop(): void {
    const v = this.app.vault as unknown as { offref?: (r: EventRef) => void };
    const refs = this.refs;
    this.refs = [];
    for (const r of refs) { try { v.offref?.(r); } catch { /* 一个清理失败不能挡住其余的,也不能盖住原来的错误 */ } }
  }

  /** 有变化就抛错(消息可直接给用户看) */
  assertQuiet(): void {
    if (this.changed.size === 0) return;
    const list = [...this.changed].slice(0, 3).join('、') + (this.changed.size > 3 ? ` 等 ${this.changed.size} 篇` : '');
    throw new Error(`确认的过程中有笔记被改动、新增或移走了(${list}),为避免确认你没看到的状态,已取消。请重新打开后再确认。`);
  }
}
