import type { App } from 'obsidian';
import { BASE_SPECS, ensureBaseFiles, managedBaseWarning, nextBackupPath, PROJECT_BASE_PATH, type RecordedVersions } from '../core/bases';
import { createDeal, type Deal, type NewDealInput } from '../core/deals';
import { type Engagement, type NewEngagementInput } from '../core/engagements';
import { activityPlan, createEngagementWithActivity, describeActivityProblems, type ActivityPlan, type ActivityScope } from '../core/activity';
import { ensureFundsFile, FUNDS_PATH } from '../core/funds';
import { listDeals } from '../core/deals';
import { normalizeFolderPath, setDefaultFolder } from '../core/folders';
import { systemFolderPort, type FolderPort } from './folder-port';
import { applyNoteEdit, baselineCandidates, baselineEdit, candidateKey, findStageViolations, relatedEventsOf, type BaselineCandidate } from '../core/stages';
import { buildSave, buildStageDecision, loadReport, type BuiltSave, type LoadedReport, type ReportInput, type SavePlan, type StageDecisionInput } from '../core/reports';
import { FOLDERS } from '../core/paths';
import { runReportSave, STAGE_ROOT, writeAtomicallyUnlocked, type ExtraOps } from './journal';
import { ChangeWatcher } from './change-watcher';
import { applyWrites, asFile, existingPaths, isStagePath, modifyNote, readStageFiles, readVaultFiles } from './vault-port';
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
    // 只检查目标路径在不在(ensureBaseFiles / ensureFundsFile 只用 has),不读任何笔记内容(审计 r2 M3)
    const files = existingPaths(app, [...BASE_SPECS.map(s => s.path), FUNDS_PATH]);
    const writes = [...ensureBaseFiles(files), ...ensureFundsFile(files)];
    await applyWrites(app, writes);
    return writes.length;
  });
}

/** 新建项目并打开它。项目页内嵌的 .base 也一并保证存在。 */
export function createDealAndOpen(app: App, input: NewDealInput, random: () => string = randomHex, open = true): Promise<Deal> {
  return serialized(async () => {
    const files = await readVaultFiles(app);
    const { deal, writes } = createDeal(files, input, random);
    const created = await applyWrites(app, [...ensureBaseFiles(files), ...writes]);
    const note = created.find(f => f.path === deal.path);
    if (note && open) await app.workspace.getLeaf(false).openFile(note);
    return deal;
  });
}

/**
 * 新建跟进:写跟进笔记,并改项目笔记上的并行摘要与派生属性(「最近一次」、超期起算日);然后打开项目页。
 * 串行执行(避免并发时互相覆盖摘要),读磁盘上的最新内容——**包括事件目录**,否则项目的「最近一次」会被算成空(审计 F1)。
 * 项目笔记的几个键在**一次** vault.process 里写完(要么全写、要么不写);这一次失败时删掉刚建的跟进笔记,两篇都回到写前的样子。
 * 崩溃恢复的边界:如果恰好在「跟进笔记已建、项目笔记还没写」之间崩溃,不经保存日志;下次启动的重建会按跟进与事件补上项目的摘要与派生属性。
 */
export function createEngagementAndOpen(
  app: App, input: NewEngagementInput, random: () => string = randomHex, today: string = localToday(), open = true,
): Promise<{ engagement: Engagement; dealPath: string; warnings: string[] }> {
  return serialized(async () => {
    const files = await readVaultFiles(app, true);
    const { engagement, writes, edits, dealPath, warnings } = createEngagementWithActivity(files, input, random, today);
    const created = await applyWrites(app, [...ensureBaseFiles(files), ...ensureFundsFile(files), ...writes]);
    try {
      // 每篇一次 vault.process;applyNoteEdit 先核对守卫:读快照之后项目笔记被别处改过,就不覆盖、整个新建回滚(审计 r2 M1)
      for (const e of edits) await modifyNote(app, e.path, c => applyNoteEdit(c, e));
    } catch (e) {
      for (const f of created) {
        if (writes.some(w => w.path === f.path)) { try { await app.vault.delete(f); } catch { /* 尽力回滚 */ } }
      }
      throw e;
    }
    const note = asFile(app, dealPath);
    if (note && open) await app.workspace.getLeaf(false).openFile(note);
    return { engagement, dealPath, warnings };
  });
}

/** 登记默认材料夹:先核实它是存在的目录,再只改项目笔记上的 default_folder 一行。不接触材料夹本身。 */
export function registerFolder(app: App, dealId: string, rawPath: string, port: FolderPort = systemFolderPort): Promise<string> {
  return serialized(async () => {
    const path = normalizeFolderPath(rawPath);
    const matches = listDeals(await readVaultFiles(app)).filter(d => d.id === dealId);
    if (matches.length > 1) throw new Error('项目 ID 重复,请先检查项目数据。');
    const deal = matches[0];
    if (!deal) throw new Error('找不到这个项目,请重新选择。');
    port.assertDirectory(path);
    await modifyNote(app, deal.path, c => {
      if (listDeals(new Map([[deal.path, c]]))[0]?.id !== dealId) throw new Error('项目身份在登记期间改变,未登记材料夹,请重新选择。');
      return setDefaultFolder(c, path);
    });
    return path;
  });
}

/** 派生属性所依据的事件或笔记在写入期间被改了:这一批已取消(已回滚),基于新快照重算即可。 */
export class ActivityChangedError extends Error {
  constructor(message: string) { super(message); this.name = 'ActivityChangedError'; }
}

/**
 * 派生属性(「最近一次」、超期起算日、并行摘要)的写入保护(审计 M1):
 * - 从读快照前监听项目、跟进与事件。周报保存还监听本篇周报及本批暂存路径，只豁免单次实际写入发出的通知；
 *   其它派生重建入口沿用原来的路径豁免。
 * - 提交之前重新读这几个目录,按同一个范围重算派生值,磁盘上的必须已经全部一致(期间新增、改动、删掉的事件都会让它不一致);
 * - 写提交标记的那一刻再查一次监听。任何一步不成立就抛 ActivityChangedError,写入器整批回滚。
 */
function activityProtection(app: App, forReport = false): {
  start: () => void; stop: () => void;
  reportGuard: Pick<NonNullable<ExtraOps['reportGuard']>, 'watchStaged' | 'write'>;
  bind: (own: readonly string[], scope: ActivityScope | null | 'all', reportPath?: string) => { revalidate: (phase: 'before-write' | 'before-commit') => Promise<void>; lastCheck: () => void };
} {
  let stagedDir: string | undefined;
  const reportRoot = FOLDERS.reports;
  const watcher = new ChangeWatcher(app, path => isStagePath(path) || (forReport && (
    path === reportRoot || path.startsWith(reportRoot + '/') ||
    (stagedDir !== undefined && (path === STAGE_ROOT || path === stagedDir || path.startsWith(stagedDir + '/')))
  )));
  return {
    start: () => watcher.start(),
    stop: () => watcher.stop(),
    reportGuard: {
      watchStaged: dir => { stagedDir = dir; },
      write: (op, run) => watcher.duringOwnWrite(op, run),
    },
    bind: (own, scope, reportPath) => {
      // 自己写的路径,以及为它们建出来的上级目录(例如新 vault 第一次保存时建的「事件」目录;真实 Obsidian 建目录也派发 create 事件,审计 r2 H1)。
      // 只豁免这些目录本身;别处在监听范围里新建的其他目录或文件仍会取消。
      const mine = new Set<string>();
      for (const p of own) {
        const parts = p.toLowerCase().split('/');
        for (let i = 1; i <= parts.length; i++) mine.add(parts.slice(0, i).join('/'));
      }
      const quiet = (): void => {
        const ext = [...watcher.changed].filter(p => {
          if (!forReport) return !mine.has(p.toLowerCase());
          const inReports = p === reportRoot || p.startsWith(reportRoot + '/');
          return !inReports || p.toLowerCase() === reportPath?.toLowerCase() || reportPath?.toLowerCase().startsWith(p.toLowerCase() + '/');
        });
        if (ext.length > 0) {
          const files = ext.slice(0, 3).join('、') + (ext.length > 3 ? ' 等' : '');
          const detail = `保存过程中有相关笔记被别处改动、新增或移走(${files})`;
          throw new ActivityChangedError(forReport ? detail : detail + ',「最近一次」等派生值可能依据的是旧内容,已取消这次写入。请重试。');
        }
      };
      return {
        lastCheck: quiet,
        revalidate: async phase => {
          quiet();
          if (phase !== 'before-commit' || scope === null) return;
          const left = activityPlan(await readStageFiles(app), scope === 'all' ? undefined : scope).edits;
          quiet();
          if (left.length > 0) throw new ActivityChangedError(`保存过程中事件或笔记被别处改动过,${left.map(e => e.path).slice(0, 3).join('、')} 的「最近一次」等派生值与事件对不上,已取消这次写入。请重试。`);
        },
      };
    },
  };
}

/**
 * 保存周报:整个 读取 → 构建 → 原子写入 都在共享保存锁内执行,完成后打开周报。返回保存预览里的计划与周报路径。
 * 编辑已存周报时(input.base),改动的事件笔记与周报整篇替换,移除的事件先移到暂存区,全部与新建一起全有或全无;
 * 提交之前再读一遍盘,确认这份周报载入出来正好是写进去的样子(没有同步冲突出的副本、没有别处插进来的改动)。
 */
export function saveReport(app: App, input: ReportInput, random: () => string = randomHex, options: { openNote?: boolean } = {}): Promise<{ plan: SavePlan; path: string; warnings: string[] }> {
  return savePreparedReport(app, files => ({ input, built: buildSave(files, input, random) }), options.openNote ?? true);
}

/** Todo closure and its progress reuse exactly the report transaction guard and journal. */
export async function savePreparedReport(
  app: App,
  prepare: (files: Map<string, string>) => { input: ReportInput; built: BuiltSave; verify?: (files: Map<string, string>) => void },
  openNote = true,
): Promise<{ plan: SavePlan; path: string; warnings: string[] }> {
  const warnings: string[] = [];
  const { plan, path } = await runReportSave(async () => {
    const guard = activityProtection(app, true);
    try {
      guard.start();
      const files = await readVaultFiles(app, true);
      const prepared = prepare(files);
      const { input, built } = prepared;
      const { writes, plan, edits, replaces, removes } = built;
      const path = plan.report!;
      const protect = guard.bind([], built.activityScope, path);
      const expected = new Map<string, string>();
      if (input.base) {
        expected.set(input.base.path, input.base.text);
        for (const event of input.base.events) expected.set(event.path, event.text);
      }
      for (const { path } of removes) expected.delete(path);
      for (const { path, content } of writes) expected.set(path, content);
      for (const { path, after } of replaces) expected.set(path, after);
      const want = [...plan.keep, ...plan.add].map(i => i.id).sort().join(',');
      const verifyReport = async (): Promise<void> => {
        const now = await readVaultFiles(app, true);
        for (const [path, text] of expected) {
          if (now.get(path) !== text) throw new Error(`「${path}」在保存过程中被改动过。`);
        }
        prepared.verify?.(now);
        let again: LoadedReport | null;
        try { again = loadReport(now, input.author, input.week); } catch (e) {
          throw new Error(`保存过程中这份周报的事件被别处改动过(${e instanceof Error ? e.message : String(e)})。`);
        }
        const got = (again?.rows ?? []).map(r => r.eventId!).sort().join(',');
        if (again === null || got !== want) throw new Error('保存过程中这份周报的事件被别处改动过。');
      };
      warnings.push(...built.warnings);
      await writeAtomicallyUnlocked(app, writes, edits, {
        replaces, removes, revalidate: protect.revalidate, lastCheck: protect.lastCheck,
        reportGuard: { ...guard.reportGuard, verifyReport },
        warn: m => warnings.push(m),
      });
      return { plan, path };
    } finally {
      guard.stop();
    }
  });
  const note = asFile(app, path);
  if (openNote && note && !plan.noop) { try { await app.workspace.getLeaf(false).openFile(note); } catch { /* 已保存;打开失败不算保存失败 */ } }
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
export async function saveStageDecision(app: App, input: StageDecisionInput, random: () => string = randomHex): Promise<{ summary: string; warnings: string[] }> {
  return runReportSave(async () => {
    const guard = activityProtection(app);
    try {
      guard.start();
      const files = await readVaultFiles(app, true);
      const { writes, edits, summary, warnings, activityScope } = buildStageDecision(files, input, random);
      const protect = guard.bind([...writes.map(w => w.path), ...edits.map(e => e.path)], activityScope);
      await writeAtomicallyUnlocked(app, writes, edits, { revalidate: protect.revalidate, lastCheck: protect.lastCheck });
      return { summary, warnings }; // 没能更新派生值的笔记另起一条提示告诉用户(审计 M3、r2 low),不混进成功摘要
    } finally {
      guard.stop();
    }
  });
}

/** 「更改跟进阶段」之后的提示:成功摘要一条;没能更新的派生值另起一条、停留 15 秒,不混进成功摘要(审计 r2 low)。 */
export function stageDecisionNotices(summary: string, warnings: readonly string[]): Array<{ message: string; timeout?: number }> {
  return [{ message: `已记录:${summary}` }, ...(warnings.length > 0 ? [{ message: warnings.join('\n'), timeout: 15000 }] : [])];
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
 * 按事件重建全部项目与跟进上的派生属性(并行摘要、「最近一次」、超期起算日、跟进上的项目链接):VIEW-06「删除事件后能重建」,
 * 以及插件之外改了阶段之后项目摘要过时(审计 M4)。插件自己的保存已经在同一次原子写入里更新它们;这里处理插件之外的改动。
 * 与周报保存共用同一把锁,走同一套保存日志,全有或全无;值已经对的笔记不写;只读 项目/跟进/事件 三个目录。
 * 写入期间相关笔记被别处改了就取消(审计 M1),基于新快照重算,最多试 3 次。
 * 返回改了几篇,以及跳过的笔记、跳过的键、归属对不上的事件。
 */
export async function rebuildActivity(app: App): Promise<{ updated: number } & Pick<ActivityPlan, 'skipped' | 'conflicts' | 'attribution'>> {
  return runReportSave(async () => {
    for (let attempt = 1; ; attempt++) {
      const guard = activityProtection(app);
      try {
        guard.start();
        const plan = activityPlan(await readStageFiles(app));
        const protect = guard.bind(plan.edits.map(e => e.path), 'all');
        await writeAtomicallyUnlocked(app, [], plan.edits, { revalidate: protect.revalidate, lastCheck: protect.lastCheck });
        return { updated: plan.edits.length, skipped: plan.skipped, conflicts: plan.conflicts, attribution: plan.attribution };
      } catch (e) {
        if (!(e instanceof ActivityChangedError) || attempt >= 3) throw e;
      } finally {
        guard.stop();
      }
    }
  });
}

/** 重建结果的一句话;没有改动、也没有要说明的时返回 null(启动时不打扰)。 */
export function describeRebuild(r: { updated: number } & Pick<ActivityPlan, 'skipped' | 'conflicts' | 'attribution'>): string | null {
  const parts: string[] = [];
  if (r.updated > 0) parts.push(`已按事件更新 ${r.updated} 篇笔记的并行状态、「最近一次」与超期起算日。`);
  parts.push(...describeActivityProblems(r));
  return parts.length > 0 ? parts.join('\n') : null;
}

/** 保存前的预览:不写任何文件。 */
export async function previewReport(app: App, input: ReportInput, random: () => string = randomHex): Promise<SavePlan> {
  return buildSave(await readVaultFiles(app, true), input, random, { preview: true }).plan;
}

export async function openLedger(app: App): Promise<void> {
  await openBase(app, PROJECT_BASE_PATH);
}

/**
 * 打开插件管理的某个视图文件(不存在就先按模板建出来;已有的不动)。
 * 打开前检查它是否仍是插件的受管模板(审计 M2);不是就先通过 warn 提示,再打开——不静默打开。
 */
export async function openBase(app: App, path: string, warn?: (message: string) => void, recorded: RecordedVersions = {}): Promise<void> {
  await ensureScaffold(app);
  const base = asFile(app, path);
  if (!base) return;
  const spec = BASE_SPECS.find(s => s.path === path);
  if (spec && warn) {
    const msg = managedBaseWarning(spec, await app.vault.read(base), recorded);
    if (msg !== null) warn(msg);
  }
  await app.workspace.getLeaf(false).openFile(base);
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
