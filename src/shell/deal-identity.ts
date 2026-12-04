import type { App } from 'obsidian';
import { addAlias, applyRenameToContent, renameDeal, type Deal, type RenamePlan } from '../core/deals';
import { parseFrontmatter, setFrontmatterKey } from '../core/frontmatter';
import { asFile, modifyNote, readVaultFiles } from './vault-port';
import { serialized } from './lock';

/** 给项目加一个别名:只改项目笔记的 aliases 一行(其余字节不动);重复、空别名在核心里拒绝。 */
export function addAliasToDeal(app: App, dealId: string, alias: string): Promise<{ deal: Deal; aliases: string[] }> {
  return serialized(async () => {
    const r = addAlias(await readVaultFiles(app), dealId, alias);
    await modifyNote(app, r.deal.path, c => setFrontmatterKey(c, 'aliases', r.aliases));
    return r;
  });
}

/**
 * 重命名项目:`deal_id` 不变,旧名自动成为别名,笔记按新名改文件名。
 * 先改笔记里的 name/aliases/标题(读-改-写,发现名字在这期间被别处改过就停下),再用 Obsidian 的文件管理器改文件名——
 * 这样别处指向该笔记的链接由 Obsidian 自动更新(取决于用户开着「自动更新内部链接」,Obsidian 默认开)。
 * 第二步失败时,名字与别名已经改好、文件名没变,身份(deal_id)始终没变,错误里会说明。
 */
export function renameDealNote(app: App, dealId: string, newName: string): Promise<RenamePlan> {
  return serialized(async () => {
    const plan = renameDeal(await readVaultFiles(app), dealId, newName);
    const file = asFile(app, plan.deal.path);
    if (!file) throw new Error(`找不到项目笔记:${plan.deal.path}`);
    let drifted = false;
    await app.vault.process(file, current => {
      if (parseFrontmatter(current).data.name !== plan.oldName) { drifted = true; return current; }
      return applyRenameToContent(current, plan);
    });
    if (drifted) throw new Error('这个项目的名字在你操作期间被改动过,为避免覆盖,已停止。请重新打开「重命名项目」。');
    if (plan.toPath !== plan.deal.path) {
      try {
        await app.fileManager.renameFile(file, plan.toPath);
      } catch (e) {
        throw new Error(`项目名与别名已更新,但笔记文件没能改名(${e instanceof Error ? e.message : String(e)});项目 ID 没有变化。`);
      }
    }
    return plan;
  });
}
