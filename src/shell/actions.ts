import type { App } from 'obsidian';
import { ensureBaseFiles, findOutdatedBases, nextBackupPath, PROJECT_BASE_PATH, type BaseUpdate, type DismissedVersions } from '../core/bases';
import { createDeal, type Deal, type NewDealInput } from '../core/deals';
import { createEngagement, type Engagement, type NewEngagementInput } from '../core/engagements';
import { setFrontmatterKey } from '../core/frontmatter';
import { ensureFundsFile } from '../core/funds';
import { listDeals } from '../core/deals';
import { normalizeFolderPath, setDefaultFolder } from '../core/folders';
import { systemFolderPort, type FolderPort } from './folder-port';
import { buildSave, type ReportInput, type SavePlan } from '../core/reports';
import { runReportSave, writeAtomicallyUnlocked } from './journal';
import { applyWrites, asFile, modifyNote, readVaultFiles } from './vault-port';
import { serialized } from './lock';

/** 8 位十六进制随机串(Web Crypto),用作 ID 的随机部分。 */
export function randomHex(): string {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(4)), b => b.toString(16).padStart(2, '0')).join('');
}

/** 本地日期 YYYY-MM-DD。 */
export function localToday(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** 确保 .base 视图和基金列表存在;已有的(哪怕被用户改过)不动。返回新建的数量。 */
export function ensureScaffold(app: App): Promise<number> {
  return serialized(async () => {
    const files = await readVaultFiles(app);
    const writes = [...ensureBaseFiles(files), ...ensureFundsFile(files)];
    await applyWrites(app, writes);
    return writes.length;
  });
}

/** 新建项目并打开它。项目页内嵌的 .base 也一并保证存在。 */
export function createDealAndOpen(app: App, input: NewDealInput, random: () => string = randomHex): Promise<Deal> {
  return serialized(async () => {
    const files = await readVaultFiles(app);
    const { deal, writes } = createDeal(files, input, random);
    const created = await applyWrites(app, [...ensureBaseFiles(files), ...writes]);
    const note = created.find(f => f.path === deal.path);
    if (note) await app.workspace.getLeaf(false).openFile(note);
    return deal;
  });
}

/**
 * 新建跟进:写跟进笔记,并只改项目笔记上的 engagement_summary 一行;然后打开项目页。
 * 串行执行(避免并发时互相覆盖摘要),读磁盘上的最新内容;改项目笔记失败时回滚刚建的跟进笔记,不留孤儿。
 */
export function createEngagementAndOpen(
  app: App, input: NewEngagementInput, random: () => string = randomHex, today: string = localToday(),
): Promise<{ engagement: Engagement; dealPath: string }> {
  return serialized(async () => {
    const files = await readVaultFiles(app);
    const { engagement, writes, patches } = createEngagement(files, input, random, today);
    const created = await applyWrites(app, [...ensureBaseFiles(files), ...ensureFundsFile(files), ...writes]);
    try {
      for (const p of patches) await modifyNote(app, p.path, c => setFrontmatterKey(c, p.key, p.value));
    } catch (e) {
      for (const f of created) {
        if (writes.some(w => w.path === f.path)) { try { await app.vault.delete(f); } catch { /* 尽力回滚 */ } }
      }
      throw e;
    }
    const dealPath = patches[0]?.path ?? '';
    const note = asFile(app, dealPath);
    if (note) await app.workspace.getLeaf(false).openFile(note);
    return { engagement, dealPath };
  });
}

/** 登记默认材料夹:先核实它是存在的目录,再只改项目笔记上的 default_folder 一行。不接触材料夹本身。 */
export function registerFolder(app: App, dealId: string, rawPath: string, port: FolderPort = systemFolderPort): Promise<string> {
  return serialized(async () => {
    const path = normalizeFolderPath(rawPath);
    const deal = listDeals(await readVaultFiles(app)).find(d => d.id === dealId);
    if (!deal) throw new Error('找不到这个项目,请重新选择。');
    port.assertDirectory(path);
    await modifyNote(app, deal.path, c => setDefaultFolder(c, path));
    return path;
  });
}

/** 保存周报:整个 读取 → 构建 → 原子写入 都在共享保存锁内执行,完成后打开周报。返回保存预览里的计划。 */
export async function saveReport(app: App, input: ReportInput, random: () => string = randomHex): Promise<{ plan: SavePlan; path: string }> {
  const { plan, path, note } = await runReportSave(async () => {
    const files = await readVaultFiles(app, true);
    const { writes, plan } = buildSave(files, input, random);
    const created = await writeAtomicallyUnlocked(app, writes);
    const path = plan.files[0]!; // 以 buildSave 为准,不另行重算
    return { plan, path, note: created.find(f => f.path === path) };
  });
  if (note) await app.workspace.getLeaf(false).openFile(note);
  return { plan, path };
}

/** 保存前的预览:不写任何文件。 */
export async function previewReport(app: App, input: ReportInput, random: () => string = randomHex): Promise<SavePlan> {
  return buildSave(await readVaultFiles(app, true), input, random).plan;
}

export async function openLedger(app: App): Promise<void> {
  await ensureScaffold(app);
  const base = asFile(app, PROJECT_BASE_PATH);
  if (base) await app.workspace.getLeaf(false).openFile(base);
}

/** 只读检查 vault 中是否有版本低于默认模板的 `.base` 文件;绝不改动任何文件。 */
export async function checkOutdatedBases(app: App, dismissed: DismissedVersions = {}): Promise<BaseUpdate[]> {
  const files = await readVaultFiles(app);
  return findOutdatedBases(files, dismissed);
}

/** 更新 `.base` 文件:先在同目录备份旧文件(不覆盖已有备份),再写入新版模板。 */
export function updateBaseWithBackup(app: App, path: string, latestContent: string): Promise<{ backupPath: string }> {
  return serialized(async () => {
    const file = asFile(app, path);
    if (!file) throw new Error(`找不到视图文件:${path}`);
    const oldContent = await app.vault.read(file);
    const existingPaths = app.vault.getFiles().map(f => f.path);
    const backupPath = nextBackupPath(path, existingPaths);
    await app.vault.create(backupPath, oldContent);
    await app.vault.process(file, () => latestContent);
    return { backupPath };
  });
}
