import type { App, TFile } from 'obsidian';
import { FOLDERS } from '../core/paths';
import type { Write } from '../core/bases';
import { asFile } from './vault-port';

// 不用点号开头的文件名:Obsidian 的文件索引会忽略隐藏文件,恢复时可能读不到。
export const JOURNAL_PATH = '设置/保存日志.json';
const ROLLBACK_ROOTS = [`${FOLDERS.events}/`, `${FOLDERS.reports}/`];

interface Journal { created: string[] }

/** 只允许回滚事件/周报目录下的普通路径;按路径段判断,不误伤名字里含 ".." 的文件。 */
const safeToDelete = (p: string): boolean =>
  ROLLBACK_ROOTS.some(r => p.startsWith(r)) && !p.split('/').some(seg => seg === '..' || seg === '.' || seg === '');

let saving = false;

async function ensureFolder(app: App, path: string): Promise<void> {
  let cur = '';
  for (const p of path.split('/').slice(0, -1)) {
    cur = cur ? `${cur}/${p}` : p;
    if (!app.vault.getAbstractFileByPath(cur)) await app.vault.createFolder(cur);
  }
}

async function removeIfExists(app: App, path: string): Promise<boolean> {
  const f = asFile(app, path);
  if (!f) return false;
  await app.vault.delete(f);
  return true;
}

/** 大小写不敏感地判断路径是否已被占用(macOS 默认大小写不敏感)。 */
function occupied(app: App, path: string): boolean {
  const low = path.toLowerCase();
  return app.vault.getFiles().some(f => f.path.toLowerCase() === low);
}

/**
 * 多文件保存,全有或全无。
 * 1) 先确认所有目标路径都不存在——这样日志里列出的文件一定是"本次新建"的,回滚绝不会删到用户原有的文件;
 * 2) 写恢复日志,再逐个创建;全部成功后删日志;
 * 3) 任何一步失败:回滚本次已创建的文件。只有回滚全部成功才删日志,否则保留日志,下次启动继续回滚;
 * 4) 同一时刻只允许一次保存,重复触发直接拒绝。
 */
export async function writeAtomically(app: App, writes: readonly Write[]): Promise<TFile[]> {
  if (saving) throw new Error('上一次保存还在进行,请稍候。');
  const paths = writes.map(w => w.path);
  if (paths.some(p => !safeToDelete(p))) throw new Error('内部错误:保存目标超出事件/周报目录。');
  const clash = paths.find(p => occupied(app, p));
  if (clash) throw new Error(`「${clash}」已存在,为避免覆盖已取消保存。`);
  if (asFile(app, JOURNAL_PATH)) throw new Error('检测到上次保存未完成的记录,请重启 Obsidian 让插件先完成恢复。');
  saving = true;
  const done: string[] = [];
  const created: TFile[] = [];
  try {
    await ensureFolder(app, JOURNAL_PATH);
    await app.vault.create(JOURNAL_PATH, JSON.stringify({ created: paths } satisfies Journal));
    try {
      for (const w of writes) {
        await ensureFolder(app, w.path);
        created.push(await app.vault.create(w.path, w.content));
        done.push(w.path);
      }
    } catch (e) {
      let rolledBack = true;
      for (const p of done) { try { await removeIfExists(app, p); } catch { rolledBack = false; } }
      if (rolledBack) { try { await removeIfExists(app, JOURNAL_PATH); } catch { /* 日志保留,下次启动再处理 */ } }
      throw e;
    }
    await removeIfExists(app, JOURNAL_PATH);
    return created;
  } finally {
    saving = false;
  }
}

/**
 * 启动时调用:若上次保存中途中断,回滚日志里列出的文件(只限事件/周报目录)。
 * 只有日志能正常解析、且所有回滚都成功时才删除日志;否则保留并报错,绝不静默丢弃。
 * 返回回滚的文件数。
 */
export async function recoverPending(app: App): Promise<number> {
  const j = asFile(app, JOURNAL_PATH);
  if (!j) return 0;
  let journal: Journal;
  try {
    const raw: unknown = JSON.parse(await app.vault.read(j));
    if (!raw || typeof raw !== 'object' || !Array.isArray((raw as Journal).created)) throw new Error('bad shape');
    journal = raw as Journal;
  } catch {
    throw new Error(`保存日志「${JOURNAL_PATH}」无法读取。我没有删除它,请检查周报/事件目录是否有未完成的文件。`);
  }
  let removed = 0;
  let allOk = true;
  for (const p of journal.created) {
    if (typeof p !== 'string' || !safeToDelete(p)) { allOk = false; continue; }
    try { if (await removeIfExists(app, p)) removed++; } catch { allOk = false; }
  }
  if (allOk) await removeIfExists(app, JOURNAL_PATH);
  else throw new Error('部分未完成的文件没能回滚,保存日志已保留。请检查周报/事件目录。');
  return removed;
}
