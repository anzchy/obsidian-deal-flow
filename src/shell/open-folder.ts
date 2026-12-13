import type { App } from 'obsidian';
import { listDeals } from '../core/deals';
import { FolderError, folderToOpen, normalizeFolderPath, openPathError, registeredFolderText } from '../core/folders';
import { systemFolderPort, type FolderPort } from './folder-port';
import { asFile, readVaultFiles } from './vault-port';
import { parseFrontmatter } from '../core/frontmatter';

/** 让系统打开一个目录;返回值与 Electron 的 `shell.openPath` 一致:空串表示成功,非空串是错误文本。 */
export type FolderOpener = (path: string) => Promise<string>;

/**
 * 用 `shell.openPath` 打开目录本身(S0 C4:Finder 进入目录;`showItemInFolder` 只会在父目录里选中它,不用)。
 * `load` 负责取得 electron 模块(可注入,便于测试);electron 或 `shell.openPath` 缺失时给一句看得懂的话,而不是 JS 异常文本(审计 r1 M8)。
 */
export function makeSystemFolderOpener(load: () => unknown): FolderOpener {
  return async path => {
    let mod: unknown;
    try { mod = load(); } catch { mod = undefined; }
    const shell = (mod as { shell?: { openPath?: unknown } } | undefined)?.shell;
    if (typeof shell?.openPath !== 'function') throw new FolderError('无法调用系统的「打开文件夹」(Electron 的 shell.openPath 不可用)。这个功能只支持桌面版 Obsidian 的 macOS。');
    return (shell.openPath as (p: string) => Promise<string>).call(shell, path);
  };
}

/** 用到时才加载 `electron`,与 folder-port 加载 `node:fs` 的理由相同。 */
export const systemFolderOpener: FolderOpener = makeSystemFolderOpener(() => require('electron'));

export type OpenFolderOutcome =
  | { status: 'opened'; path: string }
  /** `shown`:读到的最新「已登记」展示值(转入登记弹窗时显示它,审计 r1 M7)。 */
  | { status: 'unregistered'; shown: string | null }
  /** 登记的值不能打开:不是绝对路径、含 `..`、重复的键、不存在、不是目录、没有权限。可以重新选择。 */
  | { status: 'unusable'; path: string | null; shown: string | null; message: string }
  /** 弹窗里展示的值与笔记上的最新值不同(期间被改过):不打开,先让用户看到新值再确认(审计 r1 M3)。 */
  | { status: 'changed'; shown: string | null }
  /** 校验都通过了,但系统没有打开(openPath 返回了错误文本或抛了异常)。 */
  | { status: 'failed'; path: string; message: string };

/** 核实目录(端口)后打开。只读。 */
async function openVerified(path: string, port: FolderPort, opener: FolderOpener, shown: string | null): Promise<OpenFolderOutcome> {
  try { port.assertDirectory(path); }
  catch (e) {
    if (e instanceof FolderError) return { status: 'unusable', path, shown, message: e.message };
    throw e;
  }
  let result: unknown;
  try { result = await opener(path); }
  catch (e) { return { status: 'failed', path, message: e instanceof Error ? e.message : String(e) }; }
  const error = openPathError(result);
  return error === null ? { status: 'opened', path } : { status: 'failed', path, message: error };
}

/**
 * 打开项目的默认材料夹。只读:不写 vault,不改材料夹;校验顺序是 纯规则(核心)→ 目录存在且是目录(端口)→ 打开。
 * 传了 `shown`(弹窗里展示给用户的值)时,先读最新内容核对:不同就返回 'changed',不打开。
 */
export async function openDealFolder(
  app: App, dealId: string, port: FolderPort = systemFolderPort, opener: FolderOpener = systemFolderOpener, shown?: string | null,
): Promise<OpenFolderOutcome> {
  const files = await readVaultFiles(app);
  const matches = listDeals(files).filter(d => d.id === dealId);
  if (matches.length > 1) throw new FolderError('项目 ID 重复,请先检查项目数据。');
  const deal = matches[0];
  if (!deal) throw new FolderError('找不到这个项目,请重新选择。');
  // 全库扫描是顺序读的:先读到这篇、再读其他笔记的期间,它可能又被改了(Codex r2 M1)。
  // 所以按所选笔记定位后,**最后一次异步读取直接读这篇笔记**,之后不再 await,再核对项目 ID 与展示值。
  const file = asFile(app, deal.path);
  if (!file) throw new FolderError('找不到这个项目,请重新选择。');
  const content = await app.vault.read(file);
  if (parseFrontmatter(content).data.deal_id !== dealId) throw new FolderError('这个项目的笔记在这期间被改动了(项目 ID 对不上),请重新选择。');
  const latest = registeredFolderText(content);
  if (shown !== undefined && shown !== latest) return { status: 'changed', shown: latest };
  const target = folderToOpen(content);
  if (target.kind === 'unregistered') return { status: 'unregistered', shown: latest };
  if (target.kind === 'invalid') return { status: 'unusable', path: null, shown: latest, message: target.message };
  return openVerified(target.path, port, opener, latest);
}

/** 打开刚登记的路径:直接用保存的值(不再从笔记读),仍按同样的规则校验(审计 r1 M3)。 */
export async function openFolderPath(path: string, port: FolderPort = systemFolderPort, opener: FolderOpener = systemFolderOpener): Promise<OpenFolderOutcome> {
  let p: string;
  try { p = normalizeFolderPath(path); }
  catch (e) {
    if (e instanceof FolderError) return { status: 'unusable', path: null, shown: path, message: e.message };
    throw e;
  }
  return openVerified(p, port, opener, path);
}

/** 弹窗展示的值已过时:带上最新值,弹窗刷新后请用户再确认一次。 */
export class FolderChangedError extends FolderError {
  constructor(public readonly shown: string | null) {
    super(shown === null
      ? '这个项目的材料夹登记在这期间被删掉了,请确认后再点「打开」。'
      : `这个项目的材料夹登记在这期间被改成了「${shown}」,请确认后再点「打开」。`);
  }
}

export type OpenFolderAction = { kind: 'opened'; notice: string } | { kind: 'reselect'; why: string; shown: string | null };

/** 把结果变成界面动作:成功给提示;不能打开的引导重新选择(复用「登记材料夹」);期间被改过、系统打开失败都抛出,由调用方展示。 */
export function openOutcomeAction(o: OpenFolderOutcome): OpenFolderAction {
  switch (o.status) {
    case 'opened': return { kind: 'opened', notice: `已在 Finder 中打开:${o.path}` };
    case 'unregistered': return { kind: 'reselect', shown: o.shown, why: '这个项目还没有登记材料夹。登记后会直接在 Finder 中打开。' };
    case 'unusable': return { kind: 'reselect', shown: o.shown, why: `${o.message.replace(/[。.]+$/, '')}。请重新选择材料夹,登记后会直接在 Finder 中打开。` };
    case 'changed': throw new FolderChangedError(o.shown);
    case 'failed': throw new FolderError(`Finder 没有打开材料夹 ${o.path}:${o.message}`);
  }
}

/**
 * 登记成功之后自动打开刚保存的路径的结果提示。目录恰好在这期间消失、或系统没打开时,不再沿用登记前的「请重新选择」引导
 * (已经登记好了),而是说清楚:已登记,自动打开失败与原因,可以重新运行命令(Codex r2 low)。
 */
export function afterRegisterNotice(o: OpenFolderOutcome): { message: string; timeout?: number } {
  if (o.status === 'opened') return { message: `已在 Finder 中打开:${o.path}` };
  const reason = o.status === 'unusable' || o.status === 'failed' ? o.message.replace(/[。.]+$/, '') : '登记的值在这期间变了';
  return { message: `已登记,自动打开失败:${reason}。可以重新运行「在 Finder 中打开」。`, timeout: 10000 };
}
