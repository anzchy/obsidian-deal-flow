import { TFile, type App } from 'obsidian';
import { FOLDERS } from '../core/paths';
import type { Write } from '../core/bases';
import type { Remove, Replace } from '../core/reports';
import { applyNoteEdit, type NoteEdit } from '../core/stages';
import { asFile, ensureFolder } from './vault-port';
import type { VaultWrite } from './change-watcher';
import { WritesPausedError, blockWrites, serialized, unblockWrites } from './lock';

// 不用点号开头的文件名:Obsidian 的文件索引会忽略隐藏文件,恢复时可能读不到。
export const JOURNAL_PATH = '设置/保存日志.json';
const ROLLBACK_ROOTS = [`${FOLDERS.events}/`, `${FOLDERS.reports}/`];

/** 被修改的笔记:改之前与改之后的完整内容。恢复时只有当前内容仍等于「改之后」才还原成「改之前」,绝不覆盖中断之后用户又改过的内容。 */
interface Modified { path: string; before: string; after: string }
/**
 * 被移除的事件笔记:不直接删,先移到暂存区(staged),提交之后才删暂存文件。
 * 恢复(未提交):暂存在、原处空 → 移回;暂存不在、原处在 → 无需处理;两边都在或都不在 → 不动并报告。
 */
interface Removed { path: string; staged: string; before: string }
interface Journal { created: string[]; /** 与 created 一一对应:本批写进去的内容(回滚前核对,不是我们写的就不删) */ createdText?: string[]; modified?: Modified[]; removed?: Removed[]; committed?: boolean; /** 本批的唯一标识(同一组笔记可以出现在不同批次里,光比路径证明不了是本批) */ batch?: string }

/** 移除的事件笔记先移到这里(每批一个子目录);不放在事件目录下,免得被当成事件读到。 */
export const STAGE_ROOT = '设置/保存暂存';

/** 这次保存的结果还没有确认(保存日志已保留,等重启后的恢复收尾)。界面应显示中性的「待确认」,而不是「没有保存成功」。 */
export class CommitPendingError extends Error {
  constructor(message: string) { super(message); this.name = 'CommitPendingError'; }
}
const RECOVERY_PAUSE = '启动时发现保存日志,但没能处理完,为避免改动同一批笔记,所有写入已暂停。请先按提示检查相关笔记和保存日志(设置/保存日志.json),处理好之后重启 Obsidian。';
const PAUSE_REASON = '上一次保存的结果还没有确认(保存日志已保留),为避免改动同一批笔记,所有写入已暂停。请重启 Obsidian,让插件按日志收尾后再继续。'

const cleanSegs = (p: string): boolean => typeof p === 'string' && !p.split('/').some(seg => seg === '..' || seg === '.' || seg === '');
/** 按属性修改(NoteEdit)只允许改跟进与项目笔记(阶段变化只会改这两类)。 */
const EDIT_ROOTS = [`${FOLDERS.engagements}/`, `${FOLDERS.deals}/`];
const safeToEdit = (p: string): boolean => EDIT_ROOTS.some(r => p.startsWith(r)) && p.endsWith('.md') && cleanSegs(p);
/** 整篇替换(编辑已存周报)只允许事件与周报笔记。 */
const safeToReplace = (p: string): boolean => ROLLBACK_ROOTS.some(r => p.startsWith(r)) && p.endsWith('.md') && cleanSegs(p);
/** 恢复时日志里的「修改」可以是上面两类之一。 */
const safeToModify = (p: string): boolean => safeToEdit(p) || safeToReplace(p);
/** 移除只允许事件笔记;暂存路径必须在暂存区里。 */
const safeToRemove = (p: string): boolean => p.startsWith(`${FOLDERS.events}/`) && p.endsWith('.md') && cleanSegs(p);
const safeStaged = (p: string): boolean => p.startsWith(`${STAGE_ROOT}/`) && p.endsWith('.md') && cleanSegs(p);

/** 只允许回滚事件/周报目录下的普通路径;按路径段判断,不误伤名字里含 ".." 的文件。 */
const safeToDelete = (p: string): boolean =>
  ROLLBACK_ROOTS.some(r => p.startsWith(r)) && p.endsWith('.md') && cleanSegs(p);

/** 一批里所有涉及的路径(新建、修改、移除、暂存)不区分大小写互不重叠,也不与日志自己重叠。 */
function disjoint(j: Journal): boolean {
  const all = [...j.created, ...(j.modified ?? []).map(m => m.path), ...(j.removed ?? []).flatMap(r => [r.path, r.staged]), JOURNAL_PATH].map(p => p.toLowerCase());
  return new Set(all).size === all.length;
}
/** 日志里的全部路径都在允许范围内、互不重叠(写入前与恢复前都用这一条规则)。 */
function journalPathsSafe(j: Journal): boolean {
  return j.created.every(p => typeof p === 'string' && safeToDelete(p))
    && (j.modified ?? []).every(m => safeToModify(m.path))
    && (j.removed ?? []).every(r => safeToRemove(r.path) && safeStaged(r.staged))
    && disjoint(j);
}

let saving = false;
let recoveringCount = 0;

/**
 * 保存日志的**唯一**解析器:保存读回、写入前清理遗留日志、启动恢复都用它,所以对「什么算有效日志、什么算已提交/未提交」只有一条规则。
 * 形状不对(created 不是数组、modified 条目缺字段或类型不对、committed 不是布尔)一律返回 null——调用方按「读不懂」处理
 * (保留日志、暂停写入、不回滚),绝不当成「未提交」。缺省的 committed 视为未提交(兼容旧日志)。
 */
function parseJournalText(text: string): { journal: Journal; state: 'committed' | 'pending' } | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const j = raw as Journal;
  if (!Array.isArray(j.created)) return null;
  if (j.modified !== undefined && (!Array.isArray(j.modified) || j.modified.some(m => !m || typeof m.path !== 'string' || typeof m.before !== 'string' || typeof m.after !== 'string'))) return null;
  if (j.committed !== undefined && typeof j.committed !== 'boolean') return null;
  if (j.batch !== undefined && typeof j.batch !== 'string') return null;
  if (j.createdText !== undefined && (!Array.isArray(j.createdText) || j.createdText.length !== j.created.length || j.createdText.some(t => typeof t !== 'string'))) return null;
  if (j.removed !== undefined && (!Array.isArray(j.removed) || j.removed.some(r => !r || typeof r.path !== 'string' || typeof r.staged !== 'string' || typeof r.before !== 'string'))) return null;
  return { journal: j, state: j.committed === true ? 'committed' : 'pending' };
}

/**
 * 保存日志的提交标记现在是什么状态:已提交 / 未提交 / 不知道。读不到、读不懂只能是「不知道」(找不到文件也证明不了标记没写)——
 * 绝不能当成「未提交」去回滚:万一标记其实已落盘,回滚到一半失败,重启时恢复会读到已提交、只清日志,半批结果就永远留下了。
 * 读两次,仍不明就是不知道。
 */
async function readMarker(app: App, batch: string, created: readonly string[], modified: readonly Modified[], removed: readonly Removed[]): Promise<'committed' | 'pending' | 'unknown'> {
  for (let i = 0; i < 2; i++) {
    const j = findJournal(app);
    if (!j) continue;
    try {
      const parsed = parseJournalText(await app.vault.read(j));
      // 先过共用解析器(形状与标记类型),再确认确实是本批的日志(批次号、created 与 modified 的路径一致)
      if (parsed && parsed.journal.batch === batch && JSON.stringify(parsed.journal.created) === JSON.stringify(created)
        && JSON.stringify((parsed.journal.modified ?? []).map(m => m.path)) === JSON.stringify(modified.map(m => m.path))
        && JSON.stringify((parsed.journal.removed ?? []).map(r => [r.path, r.staged])) === JSON.stringify(removed.map(r => [r.path, r.staged]))) return parsed.state;
    } catch { /* 再试一次 */ }
  }
  return 'unknown';
}

/** 大小写不敏感地查找保存日志(macOS 默认文件系统大小写不敏感)。 */
function findJournal(app: App): TFile | null {
  const exact = asFile(app, JOURNAL_PATH);
  if (exact) return exact;
  const low = JOURNAL_PATH.toLowerCase();
  return app.vault.getFiles().find(f => f.path.toLowerCase() === low) ?? null;
}

/**
 * 回滚本批新建的文件:不在了 → 'gone';内容不是本批写进去的(例如同步在我们检查之后放了一篇同名笔记、create 因此失败)→ 'changed',不删;
 * 否则删掉 → 'removed'。
 * text 未知 = 这次升级之前的旧日志(只有首次保存会写):仍按路径删,与已真机验证的旧行为一致(WEEK-11)。为什么可以接受:
 * 写日志之前已确认每个路径都不存在,所以日志里的路径上出现的文件,要么是那一批自己写的,要么是别的写入者恰好在崩溃前后那一小段里
 * 用了同一个名字——事件文件名带随机 ID,撞名几乎不可能;周报路径是「周-作者」,只有同一个人在另一台设备上同一周同时首次保存才会撞上。
 * 这个残余风险写进账簿 WEEK-11 的已知限制;新日志一律带 createdText。
 */
async function removeCreated(app: App, path: string, text: string | undefined): Promise<'removed' | 'gone' | 'changed'> {
  const f = asFile(app, path);
  if (!f) return 'gone';
  if (text !== undefined && (await app.vault.read(f)) !== text) return 'changed';
  await app.vault.delete(f);
  return 'removed';
}

/** 各个修改自带的整体重新验证(同一个函数只调一次);失败抛错,消息可直接给用户看。 */
async function revalidateAll(edits: readonly NoteEdit[], phase: 'before-write' | 'before-commit'): Promise<void> {
  for (const fn of new Set(edits.map(e => e.revalidate).filter((f): f is NonNullable<NoteEdit['revalidate']> => f !== undefined))) await fn(phase);
}

/** 三态:当前仍等于「改之后」→ 还原成「改之前」('restored');本来就是「改之前」→ 'already-before';都不是说明之后又被改过 → 'changed',且不动它。 */
type Restore = 'restored' | 'already-before' | 'changed';
async function restoreIfUnchanged(app: App, m: Modified): Promise<Restore> {
  const f = asFile(app, m.path);
  if (!f) return 'changed';
  // 先只读:本来就是「改之前」(例如那次写入根本没生效)就不再写它
  if ((await app.vault.read(f)) === m.before) return 'already-before';
  let result: Restore = 'changed';
  await app.vault.process(f, cur => {
    if (cur === m.before) { result = 'already-before'; return cur; }   // 先判「改之前」:前后相同的笔记不算还原
    if (cur === m.after) { result = 'restored'; return m.before; }
    return cur;
  });
  return result;
}

/**
 * 把一篇被移到暂存区的事件笔记移回原处。'restored' 移回了;'restored-changed' 移回了,但它在移走之后被改过(移回的是改过的那份,
 * 原处本来是空的,不会覆盖任何东西;调用方要报告);'not-moved' 本来就在原处(没移或已移回);'conflict' 两边都有或都没有,不动。
 */
type Unstage = 'restored' | 'restored-changed' | 'not-moved' | 'conflict';
async function unstage(app: App, r: Removed): Promise<Unstage> {
  const staged = asFile(app, r.staged);
  const here = occupied(app, r.path);
  if (staged && !here) {
    const same = (await app.vault.read(staged)) === r.before;
    await ensureFolder(app, r.path); await app.vault.rename(staged, r.path);
    return same ? 'restored' : 'restored-changed';
  }
  if (!staged && here) return 'not-moved';
  return 'conflict';
}

/** 暂存区下**一层**的批次目录:`STAGE_ROOT/<名字>`,名字非空、不是 `.`/`..`、不含分隔符。暂存根目录本身不算。 */
function isBatchDir(d: string): boolean {
  if (!d.startsWith(`${STAGE_ROOT}/`)) return false;
  const name = d.slice(STAGE_ROOT.length + 1);
  return name !== '' && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\');
}

const warnCleanup = (path: string, error: unknown): void => { console.warn('[deal-flow] 清理暂存空目录失败', path, error); };

/** 磁盘上这个目录里什么都没有(文件、子目录、Obsidian 不索引的隐藏文件都算「有」)。只信磁盘,不信内存文件树。 */
async function emptyOnDisk(app: App, d: string): Promise<boolean> {
  const inside = await app.vault.adapter.list(d);
  return inside.files.length === 0 && inside.folders.length === 0;
}

/**
 * 删掉一个已经空了的批次目录。
 * - **为什么用递归删除**:Obsidian 1.15.1 里不递归删目录(`adapter.rmdir(p, false)`、`vault.delete(folder)`)哪怕目录是空的
 *   也会报 `ERR_FS_EISDIR`(它底层是不带 recursive 的 `rm`;真机诊断 t09-diag-d1)。所以「空不空」由我们先在磁盘层判断,
 *   确认空了才用 `rmdir(p, true)`。
 * - 安全边界:只处理 `STAGE_ROOT/<批次>` 这一层(不碰根目录);删之前**紧挨着**再列一次,仍然空才删;
 *   `noJournal` 时(清扫)每删一个目录前再确认一次没有保存日志。
 * - 剩下的窗口:最后一次列出与删除之间有毫秒级的间隔,这期间写进来的文件会随目录一起被删。批次目录名带时间与随机数、只由本插件
 *   在这次保存里建,别处不会主动往里写;能写进来的只有同步工具把这个目录先前的内容(暂存的事件笔记副本)又送回来。
 *   这种副本要么属于已经提交的移除(用户确认过要删的那篇),要么属于已经移回原处的那篇(回滚时)——丢的是副本,不是唯一的一份。
 *   这个论证依赖同步工具不会在别处凭空建同名批次目录;写进账簿 WEEK-11 的已知限制。
 * - 失败不影响保存结果,但不再静默:写一条 console.warn,真机排查时能直接看到。
 */
async function dropBatchDirIfEmpty(app: App, d: string, opts: { noJournal?: boolean } = {}): Promise<void> {
  if (!isBatchDir(d)) return;
  try {
    const disk = app.vault.adapter;
    if (!(await disk.exists(d))) return;
    if (!(await emptyOnDisk(app, d))) return;
    if (opts.noJournal && (await journalPresent(app))) return;
    if (!(await emptyOnDisk(app, d))) return; // 紧挨着删除再确认一次
    await disk.rmdir(d, true);
  } catch (e) { warnCleanup(d, e); }
}

/** 内存文件树或磁盘上有保存日志。 */
async function journalPresent(app: App): Promise<boolean> {
  return findJournal(app) !== null || (await app.vault.adapter.exists(JOURNAL_PATH));
}

/** 本批用过的批次目录:已经空了就删(见 dropBatchDirIfEmpty)。 */
async function dropEmptyBatchDirs(app: App, removed: readonly Removed[]): Promise<void> {
  const dirs = new Set(removed.filter(r => safeStaged(r.staged)).map(r => r.staged.replace(/\/[^/]*$/, '')));
  for (const d of dirs) await dropBatchDirIfEmpty(app, d);
}

/**
 * 自愈:没有保存日志时,把暂存区下已经空了的批次目录清掉(早先的版本因真机上非递归删除必败而留下的)。
 * 有日志(恢复还没做完)时完全不动暂存区,而且每删一个目录前都再确认一次没有日志。只看一层、只删磁盘上真空的目录;
 * 失败只写 console.warn,不影响启动与保存。
 */
async function sweepEmptyBatchDirs(app: App): Promise<void> {
  try {
    if (await journalPresent(app)) return;
    if (!(await app.vault.adapter.exists(STAGE_ROOT))) return;
    const { folders } = await app.vault.adapter.list(STAGE_ROOT);
    for (const d of folders) await dropBatchDirIfEmpty(app, d, { noJournal: true });
  } catch (e) { warnCleanup(STAGE_ROOT, e); }
}

/**
 * 已提交的一批的收尾(启动恢复、保存前清理遗留日志、提交之后共用):先整批校验路径,再删暂存文件——删之前核对内容仍是移走的那份,
 * 不是就保留它并返回说明(调用方保留日志并报告)。路径不合法时抛错,不删任何东西。删除本身失败也抛错。
 */
async function settleCommitted(app: App, j: Journal): Promise<string[]> {
  if (!journalPathsSafe(j)) throw new Error('unsafe');
  const kept: string[] = [];
  for (const r of j.removed ?? []) {
    const f = asFile(app, r.staged);
    if (!f) continue;
    if ((await app.vault.read(f)) !== r.before) { kept.push(r.staged); continue; }
    await app.vault.delete(f);
  }
  await dropEmptyBatchDirs(app, j.removed ?? []);
  return kept;
}
/**
 * 提交之后发现暂存的那份又被改过时给用户的话。周报已经保存、这些记录已从周报里移除,所以**不能**让用户把文件移回「事件」目录:
 * 那样它就成了指向这份周报却不在列表里的事件,这份周报在插件里再也载入不了。能走通的做法:先把要留的内容复制到别处,
 * 删掉暂存文件,重启(恢复会收尾、解除暂停),再用「写周报」把内容作为新记录加回去。
 */
const keptMessage = (kept: readonly string[]): string => `周报已经保存,被移除的记录已从周报里去掉;但暂存区里移除的那份在移除之后又被改动过,插件没有删除它:${kept.join('、')}。保存日志已保留,在你处理之前所有写入暂停。如果这些改动要留下:先把需要的内容复制到别处(例如一篇普通笔记),再删除上面这些暂存文件(或移到 vault 以外),然后重启 Obsidian;重启后再用「写周报」把它作为新记录加回去。请不要把文件移回「事件」目录:它已不在周报的记录列表里,移回后这份周报在插件里将无法再载入。`;
/** 启动恢复时,被移除的事件原处又出现同名笔记、移除的那份还在暂存区:两份都留着,等用户选。 */
const bothMessage = (both: readonly Removed[]): string => `上次保存中断后,这些被移除的事件原处又出现了同名笔记,而移除的那份还在暂存区:${both.map(r => `${r.path}(移除的那份在 ${r.staged})`).join('、')}。两份都没有动。请比较两者,保留要的那一份(删掉另一份,或移到 vault 以外),然后重启 Obsidian。保存日志已保留,在你处理之前所有写入暂停。`;

async function removeJournal(app: App): Promise<boolean> {
  const j = findJournal(app);
  if (!j) return false;
  await app.vault.delete(j);
  return true;
}

/** 大小写不敏感地判断路径是否已被占用(macOS 默认大小写不敏感)。 */
function occupied(app: App, path: string): boolean {
  const low = path.toLowerCase();
  return app.vault.getFiles().some(f => f.path.toLowerCase() === low);
}

/**
 * 周报保存的临界区锁:把「读取 → 构建 → 写入」整个过程放进共享串行锁,
 * 并在启动恢复进行中或已有保存进行中时立即拒绝并发保存。
 */
export function runReportSave<T>(run: () => Promise<T>): Promise<T> {
  if (recoveringCount > 0) return Promise.reject(new Error('正在恢复上次未完成的保存,请稍后再试。'));
  if (saving) return Promise.reject(new Error('已有保存正在进行,请稍后再试。'));
  saving = true;
  return serialized(async () => {
    if (recoveringCount > 0) throw new Error('正在恢复上次未完成的保存,请稍后再试。');
    return await run();
  }).finally(() => { saving = false; });
}

/** 编辑已存周报时额外的两类操作:整篇替换事件/周报笔记,移除事件笔记。before 都是用户确认时看到的原文。 */
export interface ExtraOps {
  replaces?: readonly Replace[]; removes?: readonly Remove[];
  /** 已经提交、但收尾没有做完时的说明(保存本身已成功) */
  warn?: (message: string) => void;
  /** 与 NoteEdit.revalidate 相同的两个时点再整体验证一次(写前、提交标记之前);抛错就整批取消并回滚 */
  revalidate?: (phase: 'before-write' | 'before-commit') => Promise<void>;
  /** 整批的最后一道检查:在写提交标记的那次写入里(同步、最后一刻)执行一次,**不论有没有 edits**;抛错就取消并回滚(审计 r2 M2) */
  lastCheck?: () => void;
  /** 周报提交:标记写入前后都复核目标字节及可重开性。 */
  reportGuard?: {
    watchStaged: (dir: string) => void;
    verifyReport: () => Promise<void>;
    write: <T>(op: VaultWrite, run: () => Promise<T>) => Promise<T>;
  };
}

async function verifyWrittenNotes(app: App, writes: readonly Write[], modified: readonly Modified[]): Promise<void> {
  for (const { path, content } of [...writes, ...modified.map(m => ({ path: m.path, content: m.after }))]) {
    const file = asFile(app, path);
    if (!file || (await app.vault.read(file)) !== content) throw new Error(`「${path}」在保存过程中被改动过。`);
  }
}

async function verifyRemovals(app: App, removed: readonly Removed[], checkOriginal: boolean): Promise<void> {
  for (const r of removed) {
    const file = asFile(app, r.staged);
    if (!file || (await app.vault.read(file)) !== r.before || (checkOriginal && occupied(app, r.path))) {
      throw new Error(`「${r.path}」或暂存副本「${r.staged}」在保存过程中被改动过。`);
    }
  }
}

/** 内部无锁版本,供已在 runReportSave / serialized 内的调用方使用。 */
export async function writeAtomicallyUnlocked(app: App, writes: readonly Write[], edits: readonly NoteEdit[] = [], extra: ExtraOps = {}): Promise<TFile[]> {
  const replaces = extra.replaces ?? [];
  const removes = extra.removes ?? [];
  const paths = writes.map(w => w.path);
  if (paths.some(p => !safeToDelete(p))) throw new Error('内部错误:保存目标超出事件/周报目录。');
  if (edits.some(e => !safeToEdit(e.path)) || new Set(edits.map(e => e.path)).size !== edits.length) throw new Error('内部错误:要修改的笔记超出跟进/项目目录,或同一篇被修改了两次。');
  if (replaces.some(r => !safeToReplace(r.path))) throw new Error('内部错误:要替换的笔记超出事件/周报目录。');
  if (removes.some(r => !safeToRemove(r.path))) throw new Error('内部错误:要移除的笔记超出事件目录。');
  const clash = paths.find(p => occupied(app, p));
  if (clash) throw new Error(`「${clash}」已存在,为避免覆盖已取消保存。`);
  // 遗留日志:只读一次、按这一次的结果分流。已提交 → 清掉继续(清不掉就报普通错误);未提交或读不懂 → 暂停所有写入,免得别的操作去改同一批笔记。
  // 这些都发生在本次保存开始之前,所以用「写入已暂停」的错误,不是「结果待确认」。
  const leftover = findJournal(app);
  if (leftover) {
    let parsed: ReturnType<typeof parseJournalText> = null;
    try { parsed = parseJournalText(await app.vault.read(leftover)); } catch { /* 读不了 = 读不懂 */ }
    if (parsed?.state === 'committed' && journalPathsSafe(parsed.journal)) {
      let kept: string[];
      try { kept = await settleCommitted(app, parsed.journal); } catch { throw new Error('上次保存已完成,但未能清理暂存区与保存日志,请重启 Obsidian 后再保存。'); }
      if (kept.length > 0) { blockWrites(keptMessage(kept)); throw new WritesPausedError(`本次保存没有开始:${keptMessage(kept)}`); }
      try { await app.vault.delete(leftover); } catch { throw new Error('上次保存已完成,但未能清理保存日志,请重启 Obsidian 后再保存。'); }
      await sweepEmptyBatchDirs(app);
    } else {
      const readable = parsed !== null && journalPathsSafe(parsed.journal); // 路径越界的日志与读不懂的一样处理:不动、暂停
      blockWrites(readable ? PAUSE_REASON : RECOVERY_PAUSE);
      throw new WritesPausedError(readable
        ? '本次保存没有开始:检测到上次保存未完成的记录,请重启 Obsidian 让插件先完成恢复。'
        : '本次保存没有开始:检测到保存日志,但无法读取它(可能已损坏)。为避免改动同一批笔记,所有写入已暂停。请检查「设置/保存日志.json」和相关笔记,处理好后重启 Obsidian。');
    }
  }
  if (writes.length + edits.length + replaces.length + removes.length === 0) return []; // 没有任何改动:不建日志
  await revalidateAll(edits, 'before-write'); await extra.revalidate?.('before-write'); // 写任何东西之前:弹窗里看到的前提(含被吸收的事件集合)现在仍然成立
  // 先在内存里算好每篇被修改笔记的「改之前/改之后」:守卫(阶段仍是构建时看到的)不成立就在写任何东西之前失败。
  const modified: Modified[] = [];
  for (const ed of edits) {
    const f = asFile(app, ed.path);
    if (!f) throw new Error(`找不到要更新的笔记「${ed.path}」,已取消保存。`);
    const before = await app.vault.read(f);
    let after: string;
    try { after = applyNoteEdit(before, ed); }
    catch (e) { const msg = e instanceof Error ? e.message : String(e); throw new Error(msg.includes(ed.path) ? msg : `「${ed.path}」:${msg}`); }
    modified.push({ path: ed.path, before, after });
  }
  // 整篇替换:「改之前」用确认时看到的原文,不在这里重读(重读会把期间别处的改动当成前提)
  for (const r of replaces) modified.push({ path: r.path, before: r.before, after: r.after });
  const batch = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const removed: Removed[] = removes.map((r, i) => ({ path: r.path, staged: `${STAGE_ROOT}/${batch}/${i}-${r.path.replace(/^.*\//, '')}`, before: r.before }));
  if (!journalPathsSafe({ created: paths, modified, removed })) throw new Error('内部错误:这次保存涉及的笔记有重复或超出允许的目录,已取消。');
  const guard = extra.reportGuard;
  if (removed.length > 0) guard?.watchStaged(STAGE_ROOT + '/' + batch);
  const write = <T>(op: VaultWrite, run: () => Promise<T>): Promise<T> => guard ? guard.write(op, run) : run();
  const ensureTargetFolder = (path: string): Promise<void> =>
    ensureFolder(app, path, p => write({ kind: 'create', path: p }, () => app.vault.createFolder(p)));
  const done: string[] = [];
  const created: TFile[] = [];
  const applied: Modified[] = [];
  const moved: Removed[] = [];
  let checkingCommit = false;
  let unknownCommit = false; // 写提交标记报错、读回日志也没读到:提交状态不明,不回滚、不动日志
  const meta = (committed?: boolean): string => JSON.stringify({ batch, created: paths, ...(paths.length > 0 ? { createdText: writes.map(w => w.content) } : {}), ...(modified.length > 0 ? { modified } : {}), ...(removed.length > 0 ? { removed } : {}), ...(committed ? { committed: true } : {}) } satisfies Journal);
  await ensureFolder(app, JOURNAL_PATH);
  const journal = await app.vault.create(JOURNAL_PATH, meta());
  try {
    for (const w of writes) {
      await ensureTargetFolder(w.path);
      done.push(w.path);
      created.push(await write({ kind: 'create', path: w.path }, () => app.vault.create(w.path, w.content)));
    }
    for (const [i, m] of modified.entries()) {
      const f = asFile(app, m.path);
      if (!f) throw new Error(`找不到要更新的笔记「${m.path}」,已取消保存。`);
      let drifted = false;
      applied.push(m); // 先登记再写:写入其实已生效却报错时,回滚也会按实际内容核对并还原
      edits[i]?.onWrite?.('start');
      try {
        await write({ kind: 'modify', path: m.path }, () =>
          app.vault.process(f, cur => { if (cur !== m.before) { drifted = true; return cur; } return m.after; }));
      } finally { edits[i]?.onWrite?.('end'); }
      if (drifted) throw new Error(`「${m.path}」在保存过程中被改动过,为避免覆盖,已取消保存。`);
    }
    for (const r of removed) {
      const f = asFile(app, r.path);
      if (!f) throw new Error(`要移除的「${r.path}」已经不在了(可能被别处删除或移走),为避免误判,已取消保存。`);
      if ((await app.vault.read(f)) !== r.before) throw new Error(`「${r.path}」在保存过程中被改动过,为避免丢掉改动,已取消保存。`);
      await ensureTargetFolder(r.staged);
      moved.push(r); // 先登记再移:移动其实已生效却报错时,回滚也会把它移回
      await write({ kind: 'rename', path: r.staged, oldPath: r.path }, () => app.vault.rename(f, r.staged));
      const sf = asFile(app, r.staged);
      // 读和移之间别处改了它:移到暂存区的就不是确认时的内容,取消(回滚会把它原样移回)
      if (!sf || (await app.vault.read(sf)) !== r.before) throw new Error(`「${r.path}」在保存过程中被改动过,为避免丢掉改动,已取消保存。`);
    }
    checkingCommit = true;
    await revalidateAll(edits, 'before-commit'); await extra.revalidate?.('before-commit'); // 提交之前再整体验证一次:期间被同步改过(含新增的冲突副本)就回滚,不留下「确认的是旧版本」的记录
    if (guard) {
      await guard.verifyReport();
      await verifyWrittenNotes(app, writes, modified);
    }
    await verifyRemovals(app, removed, guard !== undefined);
    // 回调最后检查通知；回调返回到标记落盘之间仍有窗口。标记成功后再确认，发现冲突只能保留已提交日志。
    const lastChecks = [...new Set([...edits.map(e => e.lastCheck), extra.lastCheck])];
    try {
      await app.vault.process(journal, () => { for (const fn of lastChecks) fn?.(); return meta(true); });
    } catch (me) {
      // 回调里的检查不通过 → 标记没有写 → 照常回滚。写入报错、但标记其实已经落盘 → 已经提交,保留结果,不能回滚。落盘结果不明就读回来看;
      // 读回也读不到(不知道) → 什么都不做:保留已写入的笔记与日志,重启后的恢复会按日志的实际状态收尾(已提交只清日志,未提交就还原)。
      const marker = await readMarker(app, batch, paths, modified, removed);
      if (marker === 'pending') throw me;
      if (marker === 'unknown') {
        unknownCommit = true;
        throw me;
      }
    }
  } catch (e) {
    if (unknownCommit) {
      blockWrites(`${PAUSE_REASON}(这一批涉及:${[...paths, ...modified.map(m => m.path), ...removed.map(r => r.path)].join('、')})`);
      throw new CommitPendingError(`${e instanceof Error ? e.message : String(e)}(提交状态无法确认:已写入的笔记和保存日志都已保留,没有回滚。请重启 Obsidian,恢复会按日志的实际状态收尾;之后请检查相关笔记是否符合预期)`);
    }
    let rolledBack = true;
    const notRestored: string[] = [];
    const putBackChanged: string[] = []; // 移回了,但移回的是在保存过程中被改过的那份
    // 倒序回滚:移回 → 还原修改 → 删除新建
    for (const r of [...moved].reverse()) {
      try {
        const u = await unstage(app, r);
        if (u === 'conflict') { notRestored.push(asFile(app, r.staged) ? `${r.path}(移除的那份留在 ${r.staged})` : r.path); rolledBack = false; }
        else if (u === 'restored-changed') putBackChanged.push(r.path);
      } catch { rolledBack = false; }
    }
    try { await dropEmptyBatchDirs(app, moved); } catch { /* 空目录留着无害 */ }
    for (const m of [...applied].reverse()) { try { if ((await restoreIfUnchanged(app, m)) === 'changed') notRestored.push(m.path); } catch { rolledBack = false; } }
    for (const [i, p] of done.entries()) { try { if ((await removeCreated(app, p, writes[i]?.content)) === 'changed') notRestored.push(`${p}(不是这次保存写的,没有删除)`); } catch { rolledBack = false; } }
    // 最后核对发现的冲突若留下了无法自动还原的外部编辑,交由启动恢复核对并提示。
    if (guard && checkingCommit && notRestored.length > 0) rolledBack = false;
    if (rolledBack) { try { await removeJournal(app); } catch { /* 日志保留,下次启动再处理 */ } }
    // 回滚前这些笔记又被别处改过,没有自动还原:不能只报原来的错,否则用户不知道它们的阶段可能已经变了
    const detail = e instanceof Error ? e.message : String(e);
    const base = guard && checkingCommit ? detail + '已取消本次保存。' : detail;
    const notes: string[] = [];
    if (putBackChanged.length > 0) notes.push(`${putBackChanged.join('、')} 已放回原处,但它在保存过程中被别处改过,放回的是改过的内容`);
    if (notRestored.length > 0) notes.push(`${notRestored.join('、')} 在回滚前又被改动过(或原处与暂存区都有/都没有),没有自动还原,请检查它们是否符合预期`);
    if (!rolledBack) notes.push(`回滚时有文件没能还原,保存日志已保留,请重启 Obsidian 让插件尝试恢复(笔记若又被改过,恢复会跳过它并提示),并检查相关笔记是否符合预期`);
    if (!rolledBack) blockWrites(`${PAUSE_REASON}(${notes.join(';')})`); // 日志保留、等重启恢复:此时其他写入不能再动同一批笔记;原因带具体路径,之后每次被拒都能再看到
    if (!rolledBack) throw new CommitPendingError(`${base}(另外:${notes.join(';')})`);
    if (notes.length > 0) throw new Error(`${base}(另外:${notes.join(';')})`);
    throw e;
  }
  if (guard) {
    try {
      extra.lastCheck?.();
      await guard.verifyReport();
      await verifyWrittenNotes(app, writes, modified);
      await verifyRemovals(app, removed, true);
      extra.lastCheck?.(); // 复核的读取也是异步的，检查期间刚收到的通知仍会使结果待确认。
    } catch (e) {
      const reason = `这批写入已标记为提交,但还没能确认周报可按本次草稿重开(${e instanceof Error ? e.message : String(e)})。保存日志已保留,相关笔记保持现状。请先复制草稿,重启 Obsidian 后检查这份周报及其事件。`;
      blockWrites(reason);
      throw new CommitPendingError(reason);
    }
  }
  // 已提交:先收尾暂存区,做完了才删日志;没做完就留着日志(下次保存或启动时再收尾),保存本身仍算成功,只把话说清楚。
  let settled = false;
  try {
    const kept = await settleCommitted(app, { batch, created: paths, modified, removed });
    if (kept.length > 0) { blockWrites(keptMessage(kept)); extra.warn?.(keptMessage(kept)); } else settled = true; // 在锁里暂停:已经排队的写入轮到时也会被拒
  } catch { extra.warn?.(`周报已保存,但暂存区(${STAGE_ROOT})没能清理干净,保存日志已保留;下次保存或重启 Obsidian 时会再清理。`); }
  if (settled) { try { await removeJournal(app); } catch { /* 留给下次启动或下次保存清理 */ } }
  return created;
}

/**
 * 多文件保存,全有或全无。整个过程在共享的串行锁里执行(与新建项目/跟进、登记材料夹、启动恢复互斥)。
 * 1) 先确认所有目标路径都不存在——这样日志里列出的文件一定是"本次新建"的,回滚绝不会删到用户原有的文件;
 * 2) 写恢复日志,再逐个创建文件;
 * 3) 全部创建后,先把日志标记为"已提交",再删日志。标记写不进去:回滚本次文件,并把错误抛给调用方;
 * 4) 任何一步失败:回滚本次已创建的文件;只有回滚全部成功才删日志,否则保留日志,下次启动继续回滚;
 * 5) 提交之后删日志失败不算保存失败(文件已经落盘):日志留着,下次启动或下次保存时清理,且不会删任何文件。
 */
export function writeAtomically(app: App, writes: readonly Write[]): Promise<TFile[]> {
  return serialized(() => writeAtomicallyUnlocked(app, writes));
}

/**
 * 启动时调用:若上次保存中途中断,回滚日志里列出的文件(只限事件/周报目录)。
 * 已提交的日志只清理日志。与保存共用同一把串行锁,不会和进行中的保存同时运行。
 * 只有日志能正常解析、且所有回滚都成功时才删除日志;否则保留并报错,绝不静默丢弃。
 * 返回回滚的文件数。
 */
export function recoverPending(app: App, warn?: (message: string) => void): Promise<number> {
  recoveringCount++;
  return serialized(async () => {
    // 没处理完就保持(建立)写入暂停,直到日志被处理好:启动恢复失败时,其他入口不能去改同一批笔记
    // 暂停的原因带上具体说明(路径),提示消失之后,之后每一次被拒的写入都会再显示一遍
    const unresolved = (msg: string): Error => { blockWrites(`${msg} ${RECOVERY_PAUSE}`); return new Error(msg); };
    const j = findJournal(app);
    if (!j) { unblockWrites(); await sweepEmptyBatchDirs(app); return 0; }
    let parsed: ReturnType<typeof parseJournalText> = null;
    try { parsed = parseJournalText(await app.vault.read(j)); } catch { /* 读不了 = 读不懂 */ }
    if (!parsed) throw unresolved(`保存日志「${j.path}」无法读取。我没有删除它,请检查周报/事件目录是否有未完成的文件。`);
    const journal = parsed.journal;
    if (parsed.state === 'committed') {
      if (!journalPathsSafe(journal)) throw unresolved('保存日志里列出了不允许处理的路径,为安全起见没有做任何删除,保存日志已保留。请检查周报/事件目录。');
      let kept: string[];
      try { kept = await settleCommitted(app, journal); } catch { throw unresolved(`上次保存已完成,但暂存区(${STAGE_ROOT})里移除的事件没能清理,保存日志已保留。请重启 Obsidian 再试。`); }
      if (kept.length > 0) throw unresolved(keptMessage(kept));
      try { await app.vault.delete(j); } catch { throw unresolved(`保存日志「${j.path}」已标记为已提交,但没能删除。请手动删除它后重启 Obsidian。`); }
      unblockWrites();
      await sweepEmptyBatchDirs(app);
      return 0;
    }
    // 动手之前先校验日志里的**全部**路径:有任何一条不在允许范围内,就一条也不还原、不删除(不能先改了合法的、再对非法的报错)
    if (!journalPathsSafe(journal)) {
      throw unresolved('保存日志里列出了不允许还原或删除的路径,为安全起见没有做任何还原或删除,保存日志已保留。请检查周报/事件目录。');
    }
    let removed = 0;
    let allOk = true;
    // 倒序:先把移到暂存区的事件移回,再还原被改过的笔记,最后删本次新建的文件;内容在中断之后又被改过的笔记不动,单独报告
    const changedSince: string[] = [];
    const putBackChanged: string[] = [];
    const both: Removed[] = []; // 原处与暂存区都有:不能删日志,否则暂存的那份从此没有记录
    for (const r of journal.removed ?? []) {
      try {
        const u = await unstage(app, r);
        if (u === 'restored') removed++;
        else if (u === 'restored-changed') { removed++; putBackChanged.push(r.path); }
        else if (u === 'conflict') { if (asFile(app, r.staged)) both.push(r); else changedSince.push(`${r.path}(原处和暂存区都找不到)`); }
      } catch { allOk = false; }
    }
    try { await dropEmptyBatchDirs(app, journal.removed ?? []); } catch { /* 空目录留着无害 */ }
    for (const m of journal.modified ?? []) {
      try { const r = await restoreIfUnchanged(app, m); if (r === 'restored') removed++; else if (r === 'changed') changedSince.push(m.path); } catch { allOk = false; }
    }
    for (const [i, p] of journal.created.entries()) {
      try { const r = await removeCreated(app, p, journal.createdText?.[i]); if (r === 'removed') removed++; else if (r === 'changed') changedSince.push(`${p}(不是那次保存写的,没有删除)`); } catch { allOk = false; }
    }
    if (!allOk) throw unresolved('部分未完成的文件没能回滚,保存日志已保留。请检查周报/事件目录。');
    if (both.length > 0) throw unresolved(bothMessage(both)); // 与保存时的回滚一致:这种冲突都保留日志、暂停写入
    try { await app.vault.delete(j); } catch { throw unresolved(`未完成的文件已回滚,但保存日志「${j.path}」没能删除。请手动删除它后重启 Obsidian。`); }
    unblockWrites(); // 日志已经按实际状态处理完:可以继续写入了(先于下面的提示,免得提示抛错时留下暂停)
    await sweepEmptyBatchDirs(app);
    if (changedSince.length > 0 || putBackChanged.length > 0) {
      const parts: string[] = [];
      if (changedSince.length > 0) parts.push(`这些笔记又被改动过,没有自动还原:${changedSince.join('、')}`);
      if (putBackChanged.length > 0) parts.push(`这些被移除的事件已放回原处,但它们在中断前后被别处改过,放回的是改过的内容:${putBackChanged.join('、')}`);
      const msg = `上次保存中断后,${parts.join(';')}。其余已回滚,请检查它们是否符合预期。`;
      if (!warn) throw new Error(msg);
      warn(msg); // 日志已清,启动的其余步骤照常进行,只把话说清楚
    }
    return removed;
  }, { allowWhenBlocked: true }).finally(() => { recoveringCount--; });
}
