import type { App, TFile } from 'obsidian';
import { FOLDERS } from '../core/paths';
import type { Write } from '../core/bases';
import { asFile } from './vault-port';

export const JOURNAL_PATH = '设置/.保存日志.json';
const ROLLBACK_ROOTS = [`${FOLDERS.events}/`, `${FOLDERS.reports}/`];

interface Journal { created: string[] }

const safeToDelete = (p: string): boolean => ROLLBACK_ROOTS.some(r => p.startsWith(r)) && !p.includes('..');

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

/**
 * 多文件保存:先写恢复日志(列出将创建的文件),逐个创建,全部成功后删日志。
 * 任何一步失败:删掉本次已创建的文件和日志,再把原始错误抛给调用方。
 * 如果进程在中途崩溃,日志会留下,下次启动时由 recoverPending 回滚。
 */
export async function writeAtomically(app: App, writes: readonly Write[]): Promise<TFile[]> {
  const paths = writes.map(w => w.path);
  if (paths.some(p => !safeToDelete(p))) throw new Error('内部错误:保存目标超出事件/周报目录。');
  const done: string[] = [];
  const created: TFile[] = [];
  await ensureFolder(app, JOURNAL_PATH);
  await app.vault.create(JOURNAL_PATH, JSON.stringify({ created: paths } satisfies Journal));
  try {
    for (const w of writes) {
      await ensureFolder(app, w.path);
      created.push(await app.vault.create(w.path, w.content));
      done.push(w.path);
    }
  } catch (e) {
    for (const p of done) { try { await removeIfExists(app, p); } catch { /* 尽力回滚;日志保留给下次启动 */ } }
    try { await removeIfExists(app, JOURNAL_PATH); } catch { /* 同上 */ }
    throw e;
  }
  await removeIfExists(app, JOURNAL_PATH);
  return created;
}

/** 启动时调用:如果上次保存中途崩溃,回滚日志里列出的文件(只限事件/周报目录)。返回回滚的文件数。 */
export async function recoverPending(app: App): Promise<number> {
  const j = asFile(app, JOURNAL_PATH);
  if (!j) return 0;
  let parsed: Journal | null = null;
  try {
    const raw: unknown = JSON.parse(await app.vault.cachedRead(j));
    if (raw && typeof raw === 'object' && Array.isArray((raw as Journal).created)) parsed = raw as Journal;
  } catch { parsed = null; }
  let removed = 0;
  for (const p of parsed?.created ?? []) {
    if (typeof p === 'string' && safeToDelete(p) && await removeIfExists(app, p)) removed++;
  }
  await removeIfExists(app, JOURNAL_PATH);
  return removed;
}
