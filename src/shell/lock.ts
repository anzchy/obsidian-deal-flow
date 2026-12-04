/**
 * 串行化会写 vault 的操作:同一时刻只运行一个,后来的排队。
 * 避免并发的"检查再创建"互相踩(脚手架、新建项目、新建跟进、登记材料夹)。
 * 周报保存和启动时的恢复(journal.ts)也在同一把锁里执行,所以和这些操作互斥。
 */
let tail: Promise<unknown> = Promise.resolve();

export function serialized<T>(run: () => Promise<T>): Promise<T> {
  const next = tail.then(run, run);
  tail = next.catch(() => undefined);
  return next;
}
