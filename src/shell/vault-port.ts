import { type App, TFile } from 'obsidian';
import type { Write } from '../core/bases';
import { FOLDERS } from '../core/paths';

const WATCHED = [`${FOLDERS.deals}/`, `${FOLDERS.engagements}/`, `${FOLDERS.settings}/`, `${FOLDERS.views}/`];
const WATCHED_FOR_REPORTS = [...WATCHED, `${FOLDERS.events}/`, `${FOLDERS.reports}/`];

/** 读出核心需要的文件:项目与视图目录下的 md/base 内容,其余只占位。 */
export async function readVaultFiles(app: App, withReports = false): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const roots = withReports ? WATCHED_FOR_REPORTS : WATCHED;
  for (const f of app.vault.getFiles()) {
    if (!roots.some(p => f.path.startsWith(p))) continue;
    // 用 read 而不是 cachedRead:这些内容会被用来计算并写回,必须是磁盘上的最新内容。
    out.set(f.path, f.extension === 'md' || f.extension === 'base' ? await app.vault.read(f) : '');
  }
  return out;
}

const STAGE_ROOTS = [`${FOLDERS.deals}/`, `${FOLDERS.engagements}/`, `${FOLDERS.events}/`];

/** 阶段检查关心的路径:项目、跟进、事件目录下的 md,以及这三个目录本身和它们下面的子文件夹(目录被移走或删除时子笔记不一定逐个有事件)。 */
export function isStagePath(path: string): boolean {
  if (STAGE_ROOTS.some(r => path === r.slice(0, -1))) return true;                       // 目录本身
  if (!STAGE_ROOTS.some(r => path.startsWith(r))) return false;
  const last = path.slice(path.lastIndexOf('/') + 1);
  return path.endsWith('.md') || !last.includes('.');                                      // 笔记,或没有扩展名的子文件夹
}

/**
 * 只读阶段检查用得着的文件:项目、跟进、事件目录里的 md。比 readVaultFiles(app, true) 小得多(不读视图、设置、周报),
 * 范围越小,扫描越快、同步改动撞上扫描的窗口越窄。
 */
export async function readStageFiles(app: App): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const f of app.vault.getFiles()) {
    if (f.extension !== 'md' || !STAGE_ROOTS.some(p => f.path.startsWith(p))) continue;
    out.set(f.path, await app.vault.read(f));
  }
  return out;
}

export async function ensureFolder(app: App, path: string): Promise<void> {
  const parts = path.split('/').slice(0, -1);
  let cur = '';
  for (const p of parts) {
    cur = cur ? `${cur}/${p}` : p;
    if (!app.vault.getAbstractFileByPath(cur)) {
      try { await app.vault.createFolder(cur); }
      catch (e) { if (!app.vault.getAbstractFileByPath(cur)) throw e; /* 别处刚建好了,视为成功 */ }
    }
  }
}

/** 依次创建文件;目标已存在时由 Obsidian 抛错,绝不覆盖。 */
export async function applyWrites(app: App, writes: readonly Write[]): Promise<TFile[]> {
  const created: TFile[] = [];
  for (const w of writes) {
    await ensureFolder(app, w.path);
    created.push(await app.vault.create(w.path, w.content));
  }
  return created;
}

/** 原子地读-改-写一篇已有笔记(Obsidian 的 process)。 */
export async function modifyNote(app: App, path: string, fn: (content: string) => string): Promise<void> {
  const f = asFile(app, path);
  if (!f) throw new Error(`找不到笔记:${path}`);
  await app.vault.process(f, fn);
}

export function asFile(app: App, path: string): TFile | null {
  const f = app.vault.getAbstractFileByPath(path);
  return f instanceof TFile ? f : null;
}
