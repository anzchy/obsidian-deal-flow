/**
 * 串行化会写 vault 的操作:同一时刻只运行一个,后来的排队。
 * 避免并发的"检查再创建"互相踩(脚手架、新建项目、新建跟进、登记材料夹)。
 * 周报保存和启动时的恢复(journal.ts)也在同一把锁里执行,所以和这些操作互斥。
 *
 * 写入暂停:一次保存的结果还没有确认(保存日志被保留,等重启后的恢复收尾)时,其他写 vault 的操作不能再改动同一批笔记——
 * 否则恢复时会发现笔记已经变了、跳过还原,留下不一致。此时 blockWrites 让所有后续的 serialized 直接失败并说明原因,
 * 直到启动恢复(recoverPending)把日志处理完。
 */
let tail: Promise<unknown> = Promise.resolve();
let blocked: string | null = null;

export class WritesPausedError extends Error {
  constructor(message: string) { super(message); this.name = 'WritesPausedError'; }
}

export function blockWrites(reason: string): void { blocked = reason; }
export function unblockWrites(): void { blocked = null; }

export function serialized<T>(run: () => Promise<T>, opts: { allowWhenBlocked?: boolean } = {}): Promise<T> {
  if (blocked !== null && !opts.allowWhenBlocked) return Promise.reject(new WritesPausedError(blocked));
  // 入队时没有暂停,不等于轮到它执行时也没有:前面的操作可能刚刚进入「待确认」。执行前再查一次,已经排队的写入也不能绕过暂停。
  const guarded = (): Promise<T> => {
    if (blocked !== null && !opts.allowWhenBlocked) return Promise.reject(new WritesPausedError(blocked));
    return run();
  };
  const next = tail.then(guarded); // tail 永远是已兑现的(下面吸收了所有拒绝),不需要 onRejected
  tail = next.catch(() => undefined);
  return next;
}
