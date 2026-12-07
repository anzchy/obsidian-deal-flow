import type { App } from 'obsidian';
import { BASE_SPECS, ensureBaseFiles, nextBackupPath, PROJECT_BASE_PATH } from '../core/bases';
import { createDeal, type Deal, type NewDealInput } from '../core/deals';
import { type Engagement, type NewEngagementInput } from '../core/engagements';
import { activityPlan, createEngagementWithActivity } from '../core/activity';
import { setFrontmatterKey } from '../core/frontmatter';
import { ensureFundsFile } from '../core/funds';
import { listDeals } from '../core/deals';
import { normalizeFolderPath, setDefaultFolder } from '../core/folders';
import { systemFolderPort, type FolderPort } from './folder-port';
import { applyNoteEdit, baselineCandidates, baselineEdit, candidateKey, findStageViolations, relatedEventsOf, type BaselineCandidate } from '../core/stages';
import { buildSave, buildStageDecision, loadReport, type LoadedReport, type ReportInput, type SavePlan, type StageDecisionInput } from '../core/reports';
import { FOLDERS } from '../core/paths';
import { runReportSave, writeAtomicallyUnlocked } from './journal';
import { ChangeWatcher } from './change-watcher';
import { applyWrites, asFile, isStagePath, modifyNote, readStageFiles, readVaultFiles } from './vault-port';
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
    const { engagement, writes, patches } = createEngagementWithActivity(files, input, random, today);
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

/**
 * 保存周报:整个 读取 → 构建 → 原子写入 都在共享保存锁内执行,完成后打开周报。返回保存预览里的计划与周报路径。
 * 编辑已存周报时(input.base),改动的事件笔记与周报整篇替换,移除的事件先移到暂存区,全部与新建一起全有或全无;
 * 提交之前再读一遍盘,确认这份周报载入出来正好是写进去的样子(没有同步冲突出的副本、没有别处插进来的改动)。
 */
export async function saveReport(app: App, input: ReportInput, random: () => string = randomHex): Promise<{ plan: SavePlan; path: string; warnings: string[] }> {
  const warnings: string[] = [];
  const { plan, path } = await runReportSave(async () => {
    const files = await readVaultFiles(app, true);
    const { writes, plan, edits, replaces, removes } = buildSave(files, input, random);
    const path = plan.report!;
    const expected = new Map<string, string>([...writes.map(w => [w.path, w.content] as const), ...replaces.map(r => [r.path, r.after] as const)]);
    const revalidate = async (phase: 'before-write' | 'before-commit'): Promise<void> => {
      if (phase !== 'before-commit' || !input.base) return;
      const now = await readVaultFiles(app, true);
      for (const [p, c] of expected) if (now.get(p) !== c) throw new Error(`「${p}」在保存过程中被改动过,为避免覆盖,已取消保存。`);
      let again: LoadedReport | null;
      try { again = loadReport(now, input.author, input.week); } catch (e) { throw new Error(`保存过程中这份周报的事件被别处改动过(${e instanceof Error ? e.message : String(e)}),已取消保存。`); }
      const got = (again?.rows ?? []).map(r => r.eventId!).sort().join(',');
      const want = [...plan.keep, ...plan.add].map(i => i.id).sort().join(',');
      if (again === null || got !== want) throw new Error('保存过程中这份周报的事件被别处改动过,已取消保存。');
    };
    await writeAtomicallyUnlocked(app, writes, edits, { replaces, removes, revalidate, warn: m => warnings.push(m) }); // 阶段变化会同时修改跟进笔记与项目摘要,与事件、周报一起全有或全无
    return { plan, path };
  });
  const note = asFile(app, path);
  if (note && !plan.noop) { try { await app.workspace.getLeaf(false).openFile(note); } catch { /* 已保存;打开失败不算保存失败 */ } }
  return { plan, path, warnings };
}

/** 读出这位作者这一周已存的周报(没有返回 null;数据对不上抛出 ReportError,消息可直接给用户看)。只读。 */
export async function loadSavedReport(app: App, author: string, week: string): Promise<LoadedReport | null> {
  return loadReport(await readVaultFiles(app, true), author, week);
}

/**
 * 单独记录一次阶段变化(推进、回退或给出结局):事件、跟进笔记、项目摘要一起全有或全无,与周报保存共用同一把锁。
 * 返回一句话摘要,例如「示例项目甲 · 主基金:初聊 → 深入」。
 */
export async function saveStageDecision(app: App, input: StageDecisionInput, random: () => string = randomHex): Promise<string> {
  return runReportSave(async () => {
    const files = await readVaultFiles(app, true);
    const { writes, edits, summary } = buildStageDecision(files, input, random);
    await writeAtomicallyUnlocked(app, writes, edits);
    return summary;
  });
}

/**
 * 把这些跟进的当前状态记作起点(只给被一致性检查报出、且只是缺事件记录的跟进)。一次写入全有或全无,与周报保存共用同一把锁。
 * 返回记了几条。数据本身有问题的(互斥、未知取值、项目不存在…)或现在已经一致的,会被拒绝并说明。
 *
 * 保证「确认的就是写进去的」:
 * - `shown` 是弹窗里看到的候选快照(含整篇原文与关联事件原文);
 * - 写任何东西之前,整体重新验证一次(与快照逐项相同);标记提交之前再整体验证一次(笔记就是写出来的样子、事件集合没变、没有新问题);
 * - 从监听开始到提交,盯着项目/跟进/事件目录的新增、修改、删除、移动——验证扫描是顺序读的,扫描期间同步改动的文件它自己看不到;
 *   我们自己写这几篇笔记的那一小段(process 的前后)里,它们的修改事件算自己的,其余时间收到的都算外部变化;内容在提交前验证的**最后一步**才重新读取并逐字节比对;写提交标记的那一刻再查一次(这是最后一个可以取消的点;标记写完之后到达的外部编辑,属于操作完成之后的正常编辑);
 * - 任何一步不成立就取消,已写入的还原。
 */
export async function acceptStageBaseline(app: App, shown: readonly BaselineCandidate[]): Promise<number> {
  return runReportSave(async () => {
    if (shown.length === 0) throw new Error('没有选中任何跟进。');
    if (new Set(shown.map(s => s.engagement.path.toLowerCase())).size !== shown.length) throw new Error('选中的跟进里有重复,已取消。');
    const watcher = new ChangeWatcher(app, isStagePath);
    try {
      watcher.start();
      const revalidate = async (phase: 'before-write' | 'before-commit'): Promise<void> => {
        if (phase === 'before-write') await verifyShown(app, shown);
        else await verifyWritten(app, shown);
        watcher.assertQuiet();
      };
      // 修改直接由弹窗里看到的快照生成;写前整体验证保证它与此刻的状态逐项相同(只扫描一遍,不再先验证一遍再验证一遍)
      const lastCheck = (): void => watcher.assertQuiet();
      const edits = shown.map(s => ({
        ...baselineEdit(s), revalidate, lastCheck,
        onWrite: (phase: 'start' | 'end') => (phase === 'start' ? watcher.beginOwnWrite(s.engagement.path) : watcher.endOwnWrite(s.engagement.path)),
      }));
      await writeAtomicallyUnlocked(app, [], edits);
      return shown.length;
    } finally {
      watcher.stop();
    }
  });
}

/** 写前:重新读 项目/跟进/事件,重新算候选,按 candidateKey 与弹窗快照逐项核对;不一致就抛错。 */
async function verifyShown(app: App, shown: readonly BaselineCandidate[]): Promise<void> {
  const now = new Map(baselineCandidates(await readStageFiles(app)).map(c => [c.engagement.path, c]));
  for (const s of shown) {
    const c = now.get(s.engagement.path);
    if (!c) throw new Error('有跟进现在不需要记作起点,或它的数据本身有问题(请先用「检查跟进数据」看原因),已取消。');
    if (candidateKey(c) !== candidateKey(s)) {
      throw new Error(`「${s.engagement.path}」在你打开弹窗之后变了(现在是「${c.engagement.outcome ?? c.engagement.stage}」,你看到的是「${s.engagement.outcome ?? s.engagement.stage}」),为避免确认你没看到的状态,已取消。请重新打开后再确认。`);
    }
  }
}

/**
 * 提交前:笔记已经写成新样子(此时它不再是候选,不能再按候选核对),所以核对:每条跟进没有新问题(ID 仍唯一、项目仍存在、数据合法)、
 * 关联事件的 [路径, 原文] 与快照相同且没有重复的事件 ID。
 * **我们自己写的那几篇放在最后一步才重新读取**并逐字节比对「快照原文 + 我们的修改」:这样它们被读到之后、到提交之间只剩很短的一段,
 * 顺序扫描前面那么长的时间里发生的外部改动不会躲过去(监听器只在我们自己写入的那一小段里忽略这几篇的修改事件,括号内的外部写入要靠这一步和写入器的比较发现)。
 */
async function verifyWritten(app: App, shown: readonly BaselineCandidate[]): Promise<void> {
  const files = await readStageFiles(app);
  const stillBad = new Set(findStageViolations(files).map(v => v.path));
  for (const s of shown) {
    if (stillBad.has(s.engagement.path)) {
      throw new Error(`「${s.engagement.path}」在你确认之后出现了新的问题(例如出现了同 ID 的跟进副本、或它指向的项目不见了),为避免确认你没看到的状态,已取消。请先用「检查跟进数据」看原因。`);
    }
    const related = relatedEventsOf(files, s.engagement.id);
    if (JSON.stringify(related.texts) !== JSON.stringify(s.eventTexts) || related.duplicated) {
      throw new Error(`「${s.engagement.path}」记录的阶段变化在你确认之后被改动过(或出现了冲突的副本),为避免确认你没看到的内容,已取消。请重新打开后再确认。`);
    }
  }
  for (const s of shown) { // 最后一步:此刻磁盘上的内容必须就是我们写出来的
    const f = asFile(app, s.engagement.path);
    if (!f || (await app.vault.read(f)) !== applyNoteEdit(s.noteText, baselineEdit(s))) {
      throw new Error(`「${s.engagement.path}」在你确认之后被改动过,为避免覆盖,已取消。请重新打开后再确认。`);
    }
  }
}

/**
 * 按事件重建全部项目与跟进上的派生属性(「最近一次」、超期起算日、跟进上的项目链接):VIEW-06「删除事件后能重建」。
 * 插件自己的保存已经在同一次原子写入里更新它们;这里处理插件之外的改动(在 Obsidian 里删了事件笔记、同步带来的事件等)。
 * 与周报保存共用同一把锁,走同一套保存日志,全有或全无;值已经对的笔记不写。返回改了几篇、跳过了哪些(无法安全修改的笔记)。
 */
export async function rebuildActivity(app: App): Promise<{ updated: number; skipped: string[] }> {
  return runReportSave(async () => {
    const { edits, skipped } = activityPlan(await readVaultFiles(app, true));
    await writeAtomicallyUnlocked(app, [], edits);
    return { updated: edits.length, skipped };
  });
}

/** 保存前的预览:不写任何文件。 */
export async function previewReport(app: App, input: ReportInput, random: () => string = randomHex): Promise<SavePlan> {
  return buildSave(await readVaultFiles(app, true), input, random, { preview: true }).plan;
}

export async function openLedger(app: App): Promise<void> {
  await openBase(app, PROJECT_BASE_PATH);
}

/** 打开插件管理的某个视图文件(不存在就先按模板建出来;已有的不动)。 */
export async function openBase(app: App, path: string): Promise<void> {
  await ensureScaffold(app);
  const base = asFile(app, path);
  if (base) await app.workspace.getLeaf(false).openFile(base);
}

/** 只读检查 vault 中是否有版本低于默认模板的 `.base` 文件;绝不改动任何文件。 */
export async function readManagedBases(app: App): Promise<Map<string, string>> {
  // 只读插件管理的那几个视图文件(ensureScaffold 刚读过整个 vault,这里不再读第二遍)
  const files = new Map<string, string>();
  for (const spec of BASE_SPECS) {
    const f = asFile(app, spec.path);
    if (f) files.set(spec.path, await app.vault.read(f));
  }
  return files;
}

const CHANGED_MSG = (path: string): string => `「${path}」在提示弹出之后被改动过(同步、别的编辑器或视图保存都可能),为避免覆盖你的改动,已停止更新。请重启 Obsidian 重新检查。`;

/**
 * 更新 `.base` 文件:先在同目录备份旧文件(不覆盖已有备份),再写入新版模板。
 * `expectedContent` 是弹窗展示时看到的内容:磁盘上现在的内容不一样,说明文件在这期间被改过
 * (可能已被用户改动而没走「你改过它」的二次确认,也可能已被同步升级到更新的版本),这时直接拒绝,
 * 不建备份、不写文件。写入回调里再确认一次:只要备份之后文件又变了,就原样保留当前内容,绝不覆盖没备份到的东西。
 */
export function updateBaseWithBackup(app: App, path: string, latestContent: string, expectedContent: string): Promise<{ backupPath: string }> {
  return serialized(async () => {
    const file = asFile(app, path);
    if (!file) throw new Error(`找不到视图文件:${path}`);
    const oldContent = await app.vault.read(file);
    if (oldContent !== expectedContent) throw new Error(CHANGED_MSG(path));
    const existingPaths = app.vault.getFiles().map(f => f.path);
    const backupPath = nextBackupPath(path, existingPaths);
    await app.vault.create(backupPath, oldContent);
    let changed = false;
    await app.vault.process(file, current => {
      if (current !== oldContent) { changed = true; return current; } // 备份之后又被改了:不动它
      return latestContent;
    });
    if (changed) {
      const stale = asFile(app, backupPath);
      if (stale) { try { await app.vault.delete(stale); } catch { /* 过期备份留着也无害 */ } }
      throw new Error(CHANGED_MSG(path));
    }
    return { backupPath };
  });
}
