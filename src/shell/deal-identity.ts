import type { App } from 'obsidian';
import { addAlias, applyRenameToContent, dealAliasesOf, dealNameOf, renameDeal, type Deal, type RenamePlan } from '../core/deals';
import { frontmatterKeyState, parseFrontmatter, setFrontmatterKey } from '../core/frontmatter';
import { asFile, readVaultFiles } from './vault-port';
import { serialized } from './lock';

// 与 listDeals 同一份口径(审计 r1 G1):否则手改过的笔记(name 写成一项列表、aliases 写成一段文字)每次都会被误判成「期间被改动过」
const aliasesOf = (content: string): string[] => dealAliasesOf(parseFrontmatter(content).data);
const nameOf = (content: string): string | null => dealNameOf(parseFrontmatter(content).data);
/**
 * name、aliases 的写法替换器能不能安全改(多行流式列表、重复的键、冒号前有空格等不能):不能就停下说明,绝不写出半截的 YAML。
 * 读取已经容忍这些写法(审计 r1 G3),写入不能跟着放宽。
 */
function assertEditable(content: string, keys: readonly string[], path: string): void {
  const bad = keys.filter(k => frontmatterKeyState(content, k) === 'unsafe');
  if (bad.length > 0) throw new Error(`「${path}」里属性 ${bad.join('、')} 的写法插件无法安全修改(例如写成了多行的 [ … ]、重复出现、或冒号前有空格),为避免改坏这篇笔记,已停止。请在 Obsidian 里把它改成一行(如 aliases: [甲, 乙])或块列表后再试。`);
}
const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** 给项目加一个别名:只改项目笔记的 aliases 一行(其余字节不动);重复、空别名在核心里拒绝。 */
export function addAliasToDeal(app: App, dealId: string, alias: string): Promise<{ deal: Deal; aliases: string[] }> {
  return serialized(async () => {
    const r = addAlias(await readVaultFiles(app), dealId, alias);
    const file = asFile(app, r.deal.path);
    if (!file) throw new Error(`找不到项目笔记:${r.deal.path}`);
    let drifted = false;
    await app.vault.process(file, current => {
      // 读到写之间别处改过别名(同步、别的编辑器):停下,不拿旧快照覆盖
      if (nameOf(current) !== (r.deal.nameless ? null : r.deal.name) || !sameList(aliasesOf(current), r.deal.aliases)) { drifted = true; return current; }
      assertEditable(current, ['aliases'], r.deal.path);
      return setFrontmatterKey(current, 'aliases', r.aliases);
    });
    if (drifted) throw new Error('这个项目的别名在你操作期间被改动过,为避免覆盖,已停止。请重新打开「为项目添加别名」。');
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
      if (nameOf(current) !== (plan.deal.nameless ? null : plan.oldName) || !sameList(aliasesOf(current), plan.deal.aliases)) { drifted = true; return current; }
      assertEditable(current, ['name', 'aliases'], plan.deal.path);
      return applyRenameToContent(current, plan);
    });
    if (drifted) throw new Error('这个项目的名字或别名在你操作期间被改动过,为避免覆盖,已停止。请重新打开「重命名项目」。');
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
