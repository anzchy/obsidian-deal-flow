import { type App, TFile } from 'obsidian';
import type { Write, VaultFiles } from '../core/bases';
import { FOLDERS } from '../core/paths';

const WATCHED = [`${FOLDERS.deals}/`, `${FOLDERS.engagements}/`, `${FOLDERS.settings}/`, `${FOLDERS.views}/`];
const WATCHED_FOR_REPORTS = [...WATCHED, `${FOLDERS.events}/`, `${FOLDERS.reports}/`];

/** 读出核心需要的文件:项目与视图目录下的 md/base 内容,其余只占位。 */
export async function readVaultFiles(app: App, withReports = false): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const roots = withReports ? WATCHED_FOR_REPORTS : WATCHED;
  for (const f of app.vault.getFiles()) {
    if (!roots.some(p => f.path.startsWith(p))) continue;
    out.set(f.path, f.extension === 'md' || f.extension === 'base' ? await app.vault.cachedRead(f) : '');
  }
  return out;
}

async function ensureFolder(app: App, path: string): Promise<void> {
  const parts = path.split('/').slice(0, -1);
  let cur = '';
  for (const p of parts) {
    cur = cur ? `${cur}/${p}` : p;
    if (!app.vault.getAbstractFileByPath(cur)) await app.vault.createFolder(cur);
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
