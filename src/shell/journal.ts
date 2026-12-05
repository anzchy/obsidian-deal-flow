import type { App, TFile } from 'obsidian';
import { FOLDERS } from '../core/paths';
import type { Write } from '../core/bases';
import { applyNoteEdit, type NoteEdit } from '../core/stages';
import { asFile, ensureFolder } from './vault-port';
import { blockWrites, serialized, unblockWrites } from './lock';

// 不用点号开头的文件名:Obsidian 的文件索引会忽略隐藏文件,恢复时可能读不到。
export const JOURNAL_PATH = '设置/保存日志.json';
const ROLLBACK_ROOTS = [`${FOLDERS.events}/`, `${FOLDERS.reports}/`];

/** 被修改的笔记:改之前与改之后的完整内容。恢复时只有当前内容仍等于「改之后」才还原成「改之前」,绝不覆盖中断之后用户又改过的内容。 */
interface Modified { path: string; before: string; after: string }
interface Journal { created: string[]; modified?: Modified[]; committed?: boolean; /** 本批的唯一标识(同一组笔记可以出现在不同批次里,光比路径证明不了是本批) */ batch?: string }

/** 这次保存的结果还没有确认(保存日志已保留,等重启后的恢复收尾)。界面应显示中性的「待确认」,而不是「没有保存成功」。 */
export class CommitPendingError extends Error {
  constructor(message: string) { super(message); this.name = 'CommitPendingError'; }
}
const RECOVERY_PAUSE = '启动时发现保存日志,但没能处理完,为避免改动同一批笔记,所有写入已暂停。请先按提示检查相关笔记和保存日志(设置/保存日志.json),处理好之后重启 Obsidian。';
const PAUSE_REASON = '上一次保存的结果还没有确认(保存日志已保留),为避免改动同一批笔记,所有写入已暂停。请重启 Obsidian,让插件按日志收尾后再继续。'

/** 只允许改跟进与项目笔记(阶段变化只会改这两类);事件/周报仍然只新建、不修改。 */
const MODIFY_ROOTS = [`${FOLDERS.engagements}/`, `${FOLDERS.deals}/`];
const safeToModify = (p: string): boolean =>
  MODIFY_ROOTS.some(r => p.startsWith(r)) && p.endsWith('.md') && !p.split('/').some(seg => seg === '..' || seg === '.' || seg === '');

/** 只允许回滚事件/周报目录下的普通路径;按路径段判断,不误伤名字里含 ".." 的文件。 */
const safeToDelete = (p: string): boolean =>
  ROLLBACK_ROOTS.some(r => p.startsWith(r)) && !p.split('/').some(seg => seg === '..' || seg === '.' || seg === '');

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
  return { journal: j, state: j.committed === true ? 'committed' : 'pending' };
}

/**
 * 保存日志的提交标记现在是什么状态:已提交 / 未提交 / 不知道。读不到、读不懂只能是「不知道」(找不到文件也证明不了标记没写)——
 * 绝不能当成「未提交」去回滚:万一标记其实已落盘,回滚到一半失败,重启时恢复会读到已提交、只清日志,半批结果就永远留下了。
 * 读两次,仍不明就是不知道。
 */
async function readMarker(app: App, batch: string, created: readonly string[], modified: readonly Modified[]): Promise<'committed' | 'pending' | 'unknown'> {
  for (let i = 0; i < 2; i++) {
    const j = findJournal(app);
    if (!j) continue;
    try {
      const parsed = parseJournalText(await app.vault.read(j));
      // 先过共用解析器(形状与标记类型),再确认确实是本批的日志(批次号、created 与 modified 的路径一致)
      if (parsed && parsed.journal.batch === batch && JSON.stringify(parsed.journal.created) === JSON.stringify(created)
        && JSON.stringify((parsed.journal.modified ?? []).map(m => m.path)) === JSON.stringify(modified.map(m => m.path))) return parsed.state;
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

async function removeIfExists(app: App, path: string): Promise<boolean> {
  const f = asFile(app, path);
  if (!f) return false;
  await app.vault.delete(f);
  return true;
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
  let result: Restore = 'changed';
  await app.vault.process(f, cur => {
    if (cur === m.before) { result = 'already-before'; return cur; }   // 先判「改之前」:前后相同的笔记不算还原
    if (cur === m.after) { result = 'restored'; return m.before; }
    return cur;
  });
  return result;
}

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

/** 内部无锁版本,供已在 runReportSave / serialized 内的调用方使用。 */
export async function writeAtomicallyUnlocked(app: App, writes: readonly Write[], edits: readonly NoteEdit[] = []): Promise<TFile[]> {
  const paths = writes.map(w => w.path);
  if (paths.some(p => !safeToDelete(p))) throw new Error('内部错误:保存目标超出事件/周报目录。');
  if (edits.some(e => !safeToModify(e.path)) || new Set(edits.map(e => e.path)).size !== edits.length) throw new Error('内部错误:要修改的笔记超出跟进/项目目录,或同一篇被修改了两次。');
  const clash = paths.find(p => occupied(app, p));
  if (clash) throw new Error(`「${clash}」已存在,为避免覆盖已取消保存。`);
  const committedLeftover = await clearCommittedJournal(app);
  const leftover = findJournal(app);
  if (leftover) {
    if (committedLeftover) throw new Error('上次保存已完成,但未能清理保存日志,请重启 Obsidian 后再保存。');
    // 遗留的日志既不是已提交、也没被清掉:读不懂(损坏)或确实是上次没做完的。两种都要暂停所有写入,免得别的操作去改同一批笔记
    let readable = false;
    try { readable = parseJournalText(await app.vault.read(leftover)) !== null; } catch { /* 读不了 = 读不懂 */ }
    blockWrites(readable ? PAUSE_REASON : RECOVERY_PAUSE);
    throw new CommitPendingError(readable
      ? '检测到上次保存未完成的记录,请重启 Obsidian 让插件先完成恢复。'
      : '检测到保存日志,但无法读取它(可能已损坏)。为避免改动同一批笔记,所有写入已暂停。请检查「设置/保存日志.json」和相关笔记,处理好后重启 Obsidian。');
  }
  await revalidateAll(edits, 'before-write'); // 写任何东西之前:弹窗里看到的前提(含被吸收的事件集合)现在仍然成立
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
  const done: string[] = [];
  const created: TFile[] = [];
  const applied: Modified[] = [];
  let unknownCommit = false; // 写提交标记报错、读回日志也没读到:提交状态不明,不回滚、不动日志
  const batch = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const meta = (committed?: boolean): string => JSON.stringify({ batch, created: paths, ...(modified.length > 0 ? { modified } : {}), ...(committed ? { committed: true } : {}) } satisfies Journal);
  await ensureFolder(app, JOURNAL_PATH);
  const journal = await app.vault.create(JOURNAL_PATH, meta());
  try {
    for (const w of writes) {
      await ensureFolder(app, w.path);
      done.push(w.path);
      created.push(await app.vault.create(w.path, w.content));
    }
    for (const [i, m] of modified.entries()) {
      const f = asFile(app, m.path);
      if (!f) throw new Error(`找不到要更新的笔记「${m.path}」,已取消保存。`);
      let drifted = false;
      edits[i]?.onWrite?.('start');
      try { await app.vault.process(f, cur => { if (cur !== m.before) { drifted = true; return cur; } return m.after; }); }
      finally { edits[i]?.onWrite?.('end'); }
      if (drifted) throw new Error(`「${m.path}」在保存过程中被改动过,为避免覆盖,已取消保存。`);
      applied.push(m);
    }
    await revalidateAll(edits, 'before-commit'); // 提交之前再整体验证一次:期间被同步改过(含新增的冲突副本)就回滚,不留下「确认的是旧版本」的记录
    // 写「已提交」标记。这次写入的回调里的检查是**最后一个可以取消的点**:标记一旦落盘就是提交,之后不再有取消(否则取消过程中一次崩溃,
    // 重启时会把半截回滚当成功)。标记写完之后到达的外部编辑,就是操作完成之后的正常编辑,与任何实现都无法区分。
    const lastChecks = [...new Set(edits.map(e => e.lastCheck))];
    try {
      await app.vault.process(journal, () => { for (const fn of lastChecks) fn?.(); return meta(true); });
    } catch (me) {
      // 回调里的检查不通过 → 标记没有写 → 照常回滚。写入报错、但标记其实已经落盘 → 已经提交,保留结果,不能回滚。落盘结果不明就读回来看;
      // 读回也读不到(不知道) → 什么都不做:保留已写入的笔记与日志,重启后的恢复会按日志的实际状态收尾(已提交只清日志,未提交就还原)。
      const marker = await readMarker(app, batch, paths, modified);
      if (marker === 'pending') throw me;
      if (marker === 'unknown') {
        unknownCommit = true;
        throw me;
      }
    }
  } catch (e) {
    if (unknownCommit) {
      blockWrites(PAUSE_REASON);
      throw new CommitPendingError(`${e instanceof Error ? e.message : String(e)}(提交状态无法确认:已写入的笔记和保存日志都已保留,没有回滚。请重启 Obsidian,恢复会按日志的实际状态收尾;之后请检查相关笔记是否符合预期)`);
    }
    let rolledBack = true;
    const notRestored: string[] = [];
    for (const m of applied) { try { if ((await restoreIfUnchanged(app, m)) === 'changed') notRestored.push(m.path); } catch { rolledBack = false; } }
    for (const p of done) { try { await removeIfExists(app, p); } catch { rolledBack = false; } }
    if (rolledBack) { try { await removeJournal(app); } catch { /* 日志保留,下次启动再处理 */ } }
    // 回滚前这些笔记又被别处改过,没有自动还原:不能只报原来的错,否则用户不知道它们的阶段可能已经变了
    const base = e instanceof Error ? e.message : String(e);
    const notes: string[] = [];
    if (notRestored.length > 0) notes.push(`${notRestored.join('、')} 在回滚前又被改动过,没有自动还原,请检查它们是否符合预期`);
    if (!rolledBack) notes.push(`回滚时有文件没能还原,保存日志已保留,请重启 Obsidian 让插件尝试恢复(笔记若又被改过,恢复会跳过它并提示),并检查相关笔记是否符合预期`);
    if (!rolledBack) blockWrites(PAUSE_REASON); // 日志保留、等重启恢复:此时其他写入不能再动同一批笔记
    if (!rolledBack) throw new CommitPendingError(`${base}(另外:${notes.join(';')})`);
    if (notes.length > 0) throw new Error(`${base}(另外:${notes.join(';')})`);
    throw e;
  }
  // 已提交:删日志失败不影响结果。
  try { await removeJournal(app); } catch { /* 留给下次启动或下次保存清理 */ }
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

/** 若日志已标记为已提交(上次保存成功、只是没删掉日志),只清理日志,不删任何文件。返回该日志是否确实已提交。 */
async function clearCommittedJournal(app: App): Promise<boolean> {
  const j = findJournal(app);
  if (!j) return false;
  try {
    const parsed = parseJournalText(await app.vault.read(j));
    if (parsed?.state === 'committed') {
      try { await app.vault.delete(j); } catch { /* 留给外层提示 */ }
      return true;
    }
  } catch { /* 读不了就保持原样,由后面的检查报告 */ }
  return false;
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
    const unresolved = (msg: string): Error => { blockWrites(RECOVERY_PAUSE); return new Error(msg); };
    const j = findJournal(app);
    if (!j) { unblockWrites(); return 0; }
    let parsed: ReturnType<typeof parseJournalText> = null;
    try { parsed = parseJournalText(await app.vault.read(j)); } catch { /* 读不了 = 读不懂 */ }
    if (!parsed) throw unresolved(`保存日志「${j.path}」无法读取。我没有删除它,请检查周报/事件目录是否有未完成的文件。`);
    const journal = parsed.journal;
    if (parsed.state === 'committed') {
      try { await app.vault.delete(j); } catch { throw unresolved(`保存日志「${j.path}」已标记为已提交,但没能删除。请手动删除它后重启 Obsidian。`); }
      unblockWrites();
      return 0;
    }
    // 动手之前先校验日志里的**全部**路径:有任何一条不在允许范围内,就一条也不还原、不删除(不能先改了合法的、再对非法的报错)
    if ((journal.modified ?? []).some(m => !safeToModify(m.path)) || journal.created.some(p => typeof p !== 'string' || !safeToDelete(p))) {
      throw unresolved('保存日志里列出了不允许还原或删除的路径,为安全起见没有做任何还原或删除,保存日志已保留。请检查周报/事件目录。');
    }
    let removed = 0;
    let allOk = true;
    // 先还原被改过的笔记(阶段变化),再删本次新建的文件;内容在中断之后又被改过的笔记不动,单独报告
    const changedSince: string[] = [];
    for (const m of journal.modified ?? []) {
      try { const r = await restoreIfUnchanged(app, m); if (r === 'restored') removed++; else if (r === 'changed') changedSince.push(m.path); } catch { allOk = false; }
    }
    for (const p of journal.created) {
      try { if (await removeIfExists(app, p)) removed++; } catch { allOk = false; }
    }
    if (!allOk) throw unresolved('部分未完成的文件没能回滚,保存日志已保留。请检查周报/事件目录。');
    try { await app.vault.delete(j); } catch { throw unresolved(`未完成的文件已回滚,但保存日志「${j.path}」没能删除。请手动删除它后重启 Obsidian。`); }
    unblockWrites(); // 日志已经按实际状态处理完:可以继续写入了(先于下面的提示,免得提示抛错时留下暂停)
    if (changedSince.length > 0) {
      const msg = `上次保存中断后,这些笔记又被改动过,没有自动还原:${changedSince.join('、')}。事件已回滚,请检查它们是否符合预期。`;
      if (!warn) throw new Error(msg);
      warn(msg); // 日志已清,启动的其余步骤照常进行,只把话说清楚
    }
    return removed;
  }, { allowWhenBlocked: true }).finally(() => { recoveringCount--; });
}
