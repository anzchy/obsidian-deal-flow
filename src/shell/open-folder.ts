import type { App } from 'obsidian';
import { listDeals } from '../core/deals';
import { FolderError, folderToOpen, openPathError } from '../core/folders';
import { systemFolderPort, type FolderPort } from './folder-port';
import { readVaultFiles } from './vault-port';

/** 让系统打开一个目录;返回值与 Electron 的 `shell.openPath` 一致:空串表示成功,非空串是错误文本。 */
export type FolderOpener = (path: string) => Promise<string>;

/**
 * 用 `shell.openPath` 打开目录本身(S0 C4:Finder 进入目录;`showItemInFolder` 只会在父目录里选中它,不用)。
 * 用到时才加载 `electron`,与 folder-port 加载 `node:fs` 的理由相同。
 */
export const systemFolderOpener: FolderOpener = path => {
  const { shell } = require('electron') as { shell: { openPath(p: string): Promise<string> } };
  return shell.openPath(path);
};

export type OpenFolderOutcome =
  | { status: 'opened'; path: string }
  | { status: 'unregistered' }
  /** 登记的值不能打开:不是绝对路径、含 `..`、不存在、不是目录、没有权限。可以重新选择。 */
  | { status: 'unusable'; path: string | null; message: string }
  /** 校验都通过了,但系统没有打开(openPath 返回了错误文本或抛了异常)。 */
  | { status: 'failed'; path: string; message: string };

/**
 * 打开项目的默认材料夹。只读:不写 vault,不改材料夹;校验顺序是 纯规则(核心)→ 目录存在且是目录(端口)→ 打开。
 */
export async function openDealFolder(
  app: App, dealId: string, port: FolderPort = systemFolderPort, opener: FolderOpener = systemFolderOpener,
): Promise<OpenFolderOutcome> {
  const files = await readVaultFiles(app);
  const deal = listDeals(files).find(d => d.id === dealId);
  if (!deal) throw new FolderError('找不到这个项目,请重新选择。');
  const target = folderToOpen(files.get(deal.path) ?? '');
  if (target.kind === 'unregistered') return { status: 'unregistered' };
  if (target.kind === 'invalid') return { status: 'unusable', path: null, message: target.message };
  try { port.assertDirectory(target.path); }
  catch (e) {
    if (e instanceof FolderError) return { status: 'unusable', path: target.path, message: e.message };
    throw e;
  }
  let result: unknown;
  try { result = await opener(target.path); }
  catch (e) { return { status: 'failed', path: target.path, message: e instanceof Error ? e.message : String(e) }; }
  const error = openPathError(result);
  return error === null ? { status: 'opened', path: target.path } : { status: 'failed', path: target.path, message: error };
}

export type OpenFolderAction = { kind: 'opened'; notice: string } | { kind: 'reselect'; why: string };

/** 把结果变成界面动作:成功给提示;不能打开的引导重新选择(复用「登记材料夹」);系统打开失败抛出,由调用方展示。 */
export function openOutcomeAction(o: OpenFolderOutcome): OpenFolderAction {
  switch (o.status) {
    case 'opened': return { kind: 'opened', notice: `已在 Finder 中打开:${o.path}` };
    case 'unregistered': return { kind: 'reselect', why: '这个项目还没有登记材料夹。登记后会直接在 Finder 中打开。' };
    case 'unusable': return { kind: 'reselect', why: `${o.message.replace(/[。.]+$/, '')}。请重新选择材料夹,登记后会直接在 Finder 中打开。` };
    case 'failed': throw new FolderError(`Finder 没有打开材料夹 ${o.path}:${o.message}`);
  }
}
