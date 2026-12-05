import type { App, EventRef } from 'obsidian';

/**
 * 在一次需要「确认的就是写进去的」的操作期间,盯着 vault 里相关路径的新增、修改、删除、移动。
 * 验证扫描是顺序读文件的:扫描过程中同步新增或改动的文件,扫描本身看不到;有了监听,一发现变化就取消。
 *
 * 我们自己的写入:写入器在调用 vault.process 前后通知 beginOwnWrite / endOwnWrite,**只在这一小段时间里**忽略该路径的「修改」事件
 * (不依赖 Obsidian 一次写入发几个事件);括号之外——写入之前、写入之后——收到的任何修改都算外部变化,所以写完之后被同步覆写也能发现。
 * 前提是 Obsidian 在 vault.process 返回之前就已经派发了自己的 modify 事件;这一点没有真机验证,若实际有延迟,
 * 表现是确认被误取消(失败即关闭,不会写错),需要真机确认。
 * 不支持 vault 事件的环境(没有 on)下什么都不做,不影响其他校验。
 */
export class ChangeWatcher {
  readonly changed = new Set<string>();
  private refs: EventRef[] = [];

  private readonly writing = new Set<string>();

  constructor(private readonly app: App, private readonly watch: (path: string) => boolean) {}

  beginOwnWrite(path: string): void { this.writing.add(path); }
  endOwnWrite(path: string): void { this.writing.delete(path); }

  start(): void {
    const v = this.app.vault as unknown as { on?: (name: string, cb: (f: { path: string }, old?: string) => void) => EventRef };
    if (typeof v.on !== 'function') return;
    const flag = (p: string | undefined): void => { if (p !== undefined && this.watch(p)) this.changed.add(p); };
    const modify = (p: string): void => { if (this.watch(p) && !this.writing.has(p)) this.changed.add(p); };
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
    throw new Error(`确认的过程中相关目录里有内容被改动、新增或移走了(${list}),为避免确认你没看到的状态,已取消。请重新打开后再确认。`);
  }
}
