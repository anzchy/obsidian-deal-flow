import type { App } from 'obsidian';
import { ensureBaseFiles, PROJECT_BASE_PATH } from '../core/bases';
import { createDeal, type Deal, type NewDealInput } from '../core/deals';
import { applyWrites, asFile, readVaultFiles } from './vault-port';

/** 8 位十六进制随机串(Web Crypto),用作项目 ID 的随机部分。 */
export function randomHex(): string {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(4)), b => b.toString(16).padStart(2, '0')).join('');
}

/** 确保项目表和事件时间线这两个 .base 存在;已有的不动。返回新建的数量。 */
export async function ensureViews(app: App): Promise<number> {
  const writes = ensureBaseFiles(await readVaultFiles(app));
  await applyWrites(app, writes);
  return writes.length;
}

/** 新建项目并打开它。项目页内嵌的事件.base 也一并保证存在。 */
export async function createDealAndOpen(app: App, input: NewDealInput, random: () => string = randomHex): Promise<Deal> {
  const files = await readVaultFiles(app);
  const { deal, writes } = createDeal(files, input, random);
  const created = await applyWrites(app, [...ensureBaseFiles(files), ...writes]);
  const note = created.find(f => f.path === deal.path);
  if (note) await app.workspace.getLeaf(false).openFile(note);
  return deal;
}

export async function openLedger(app: App): Promise<void> {
  await ensureViews(app);
  const base = asFile(app, PROJECT_BASE_PATH);
  if (base) await app.workspace.getLeaf(false).openFile(base);
}
