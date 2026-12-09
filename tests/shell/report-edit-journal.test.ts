import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeFakeApp } from '../fakes/fake-app';
import { ensureScaffold, createDealAndOpen, saveReport, loadSavedReport } from '../../src/shell/actions';
import { recoverPending, writeAtomicallyUnlocked, CommitPendingError, JOURNAL_PATH, STAGE_ROOT } from '../../src/shell/journal';
import { unblockWrites, WritesPausedError } from '../../src/shell/lock';
import { parseFrontmatter, setFrontmatterKey, setNoteBody } from '../../src/core/frontmatter';
import type { Row } from '../../src/core/reports';

// 全部为虚构数据。
const W = '2026-11-30';
const RP = '周报/2026-W49-作者甲.md';
const rng = (start = 10000000) => { let i = start; return () => String(i++); };
beforeEach(() => unblockWrites());

/** 已存一份周报:甲 3 条记录(ev-10000000..02)。 */
async function seed() {
  const fake = makeFakeApp();
  await ensureScaffold(fake.app as never);
  const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  const rows: Row[] = ['第一条', '第二条', '第三条'].map(text => ({ dealId: deal.id, type: '进展', text, day: '2026-12-03' }));
  await saveReport(fake.app as never, { author: '作者甲', week: W, rows }, rng());
  return { fake, deal };
}
const loaded = async (fake: ReturnType<typeof makeFakeApp>) => (await loadSavedReport(fake.app as never, '作者甲', W))!;
const vaultSnapshot = (m: Map<string, string>) => new Map([...m].filter(([k]) => !k.startsWith(`${STAGE_ROOT}/`)));
/** 编辑:改第 1 条正文、删第 2 条、在中间插入一条新记录。 */
async function editInput(fake: ReturnType<typeof makeFakeApp>, dealId: string) {
  const l = await loaded(fake);
  const [a, , c] = l.rows;
  const rows: Row[] = [{ ...a!, text: '第一条(改过)' }, { dealId, type: '待办', text: '新插入', day: '2026-12-04' }, c!];
  return { author: '作者甲', week: W, rows, base: l.snapshot, confirmedRemovals: ['ev-10000001'] };
}

describe('editing a saved report through the save journal (WEEK-09/10)', () => {
  it('replaces, removes and creates in one batch; no journal and no staged files are left behind', async () => {
    const { fake, deal } = await seed();
    const { plan } = await saveReport(fake.app as never, await editInput(fake, deal.id), rng(20000000));
    expect(plan.remove.map(r => r.id)).toEqual(['ev-10000001']);
    expect(fake.store.has('事件/ev-10000001.md')).toBe(false);
    expect(parseFrontmatter(fake.store.get('事件/ev-10000000.md')!).body).toBe('第一条(改过)\n');
    expect(fake.store.has('事件/ev-20000000.md')).toBe(true);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
    expect([...fake.store.keys()].some(k => k.startsWith(`${STAGE_ROOT}/`))).toBe(false);
    expect((await loaded(fake)).rows.map(r => r.eventId)).toEqual(['ev-10000000', 'ev-20000000', 'ev-10000002']);
  });

  it('a no-change save writes nothing and creates no journal', async () => {
    const { fake } = await seed();
    const before = new Map(fake.store);
    const l = await loaded(fake);
    let journalCreated = false;
    fake.failOn.create = p => { if (p === JOURNAL_PATH) journalCreated = true; return undefined; };
    const { plan } = await saveReport(fake.app as never, { author: '作者甲', week: W, rows: l.rows, base: l.snapshot }, rng(20000000));
    expect(plan.noop).toBe(true);
    expect(journalCreated).toBe(false);
    expect(fake.store).toEqual(before);
  });

  for (const [name, inject] of [
    ['creating the new event fails', (f: ReturnType<typeof makeFakeApp>) => { f.failOn.create = p => (p.startsWith('事件/') ? new Error('磁盘已满') : undefined); }],
    ['replacing the edited event fails', (f: ReturnType<typeof makeFakeApp>) => { f.failOn.process = p => (p === '事件/ev-10000000.md' ? new Error('磁盘已满') : undefined); }],
    ['replacing the report fails', (f: ReturnType<typeof makeFakeApp>) => { f.failOn.process = p => (p === RP ? new Error('磁盘已满') : undefined); }],
    ['moving the removed event aside fails', (f: ReturnType<typeof makeFakeApp>) => { f.failOn.rename = () => new Error('磁盘已满'); }],
  ] as const) {
    it(`${name} -> everything is exactly as before, journal gone`, async () => {
      const { fake, deal } = await seed();
      const input = await editInput(fake, deal.id);
      const before = vaultSnapshot(fake.store);
      inject(fake);
      await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow('磁盘已满');
      expect(vaultSnapshot(fake.store)).toEqual(before);
      expect(fake.store.has(JOURNAL_PATH)).toBe(false);
      expect([...fake.store.keys()].some(k => k.startsWith(`${STAGE_ROOT}/`))).toBe(false);
    });
  }

  it('a move that took effect and then reported an error is still moved back', async () => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    const before = vaultSnapshot(fake.store);
    const vault = fake.app.vault as unknown as { rename: (f: unknown, p: string) => Promise<void> };
    const real = vault.rename;
    let once = true;
    vault.rename = async (f, p) => { await real(f, p); if (once) { once = false; throw new Error('写入后报错'); } };
    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow('写入后报错');
    expect(vaultSnapshot(fake.store)).toEqual(before);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('a removed event edited elsewhere between the check and the move is not lost: the save is cancelled and the edit kept', async () => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    const vault = fake.app.vault as unknown as { rename: (f: { path: string }, p: string) => Promise<void> };
    const real = vault.rename;
    vault.rename = async (f, p) => { fake.store.set(f.path, fake.store.get(f.path)! + '同步进来的改动\n'); await real(f as never, p); };
    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow(/被改动过[\s\S]*放回的是改过的内容/);
    expect(fake.store.get('事件/ev-10000001.md')).toContain('同步进来的改动');
    expect(parseFrontmatter(fake.store.get('事件/ev-10000000.md')!).body).toBe('第一条\n');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('refuses to save when an event changed on disk after the report was loaded', async () => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    fake.store.set('事件/ev-10000002.md', setFrontmatterKey(fake.store.get('事件/ev-10000002.md')!, 'my_tag', 'x'));
    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow('载入之后被改动过');
    expect(fake.store.has('事件/ev-10000001.md')).toBe(true);
  });

  it('a conflict copy synced in during the save is caught before commit and everything is rolled back', async () => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    const before = vaultSnapshot(fake.store);
    const vault = fake.app.vault as unknown as { rename: (f: unknown, p: string) => Promise<void> };
    const real = vault.rename;
    vault.rename = async (f, p) => { await real(f, p); fake.store.set('事件/ev-10000002 (1).md', fake.store.get('事件/ev-10000002.md')!); };
    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow('别处改动过');
    fake.store.delete('事件/ev-10000002 (1).md');
    expect(vaultSnapshot(fake.store)).toEqual(before);
  });
});

describe('startup recovery with replaced and removed notes', () => {
  /** 模拟:一批保存已替换周报、移走一篇事件,提交标记前进程崩溃。 */
  async function crashed() {
    const { fake } = await seed();
    const report = fake.store.get(RP)!;
    const ev = fake.store.get('事件/ev-10000001.md')!;
    const staged = `${STAGE_ROOT}/b1/0-ev-10000001.md`;
    fake.store.set(RP, report.replace('第二条', '改过'));
    fake.store.delete('事件/ev-10000001.md'); fake.store.set(staged, ev);
    fake.store.set(JOURNAL_PATH, JSON.stringify({ batch: 'b1', created: [], modified: [{ path: RP, before: report, after: report.replace('第二条', '改过') }], removed: [{ path: '事件/ev-10000001.md', staged, before: ev }] }));
    return { fake, report, ev, staged };
  }
  it('an uncommitted batch: the removed event is moved back and the report restored', async () => {
    const { fake, report, ev, staged } = await crashed();
    await recoverPending(fake.app as never);
    expect(fake.store.get('事件/ev-10000001.md')).toBe(ev);
    expect(fake.store.has(staged)).toBe(false);
    expect(fake.store.get(RP)).toBe(report);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
  it('a committed batch: only the staged copies and the journal are cleared', async () => {
    const { fake, staged } = await crashed();
    fake.store.set(JOURNAL_PATH, JSON.stringify({ ...JSON.parse(fake.store.get(JOURNAL_PATH)!), committed: true }));
    await recoverPending(fake.app as never);
    expect(fake.store.has('事件/ev-10000001.md')).toBe(false);
    expect(fake.store.has(staged)).toBe(false);
    expect(fake.store.get(RP)).toContain('改过');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
  it('a new note at the original path is not overwritten; both copies, the journal and a specific pause stay until the user picks one (round 2, item 3)', async () => {
    const { fake, report, staged } = await crashed();
    fake.store.set('事件/ev-10000001.md', '别处新建的同名笔记');
    await expect(recoverPending(fake.app as never, () => undefined)).rejects.toThrow(staged);
    expect(fake.store.get('事件/ev-10000001.md')).toBe('别处新建的同名笔记');
    expect(fake.store.has(staged)).toBe(true);
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
    expect(fake.store.get(RP)).toBe(report); // 其余照常还原
    // 提示消失之后,每次被拒的写入都会再说一遍具体路径
    await expect(createDealAndOpen(fake.app as never, { name: '示例项目丙' }, () => 'c1c2c3c4')).rejects.toThrow(staged);
    fake.store.delete(staged); // 用户保留了原处那份
    await recoverPending(fake.app as never);
    expect(fake.store.get('事件/ev-10000001.md')).toBe('别处新建的同名笔记');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
  it('a journal whose removal points outside the event folder touches nothing', async () => {
    const { fake, report, staged } = await crashed();
    const j = JSON.parse(fake.store.get(JOURNAL_PATH)!);
    j.removed[0].path = '项目/示例项目甲.md';
    fake.store.set(JOURNAL_PATH, JSON.stringify(j));
    await expect(recoverPending(fake.app as never)).rejects.toThrow('没有做任何还原或删除');
    expect(fake.store.has(staged)).toBe(true);
    expect(fake.store.get(RP)).not.toBe(report);
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
  });
  it('a journal whose staged path escapes the staging area touches nothing', async () => {
    const { fake } = await crashed();
    const j = JSON.parse(fake.store.get(JOURNAL_PATH)!);
    j.removed[0].staged = '项目/示例项目甲.md';
    fake.store.set(JOURNAL_PATH, JSON.stringify(j));
    await expect(recoverPending(fake.app as never)).rejects.toThrow('没有做任何还原或删除');
    expect(fake.store.has('项目/示例项目甲.md')).toBe(true);
  });
  it('a journal listing the same note twice (case-insensitive) is refused', async () => {
    const { fake } = await crashed();
    const j = JSON.parse(fake.store.get(JOURNAL_PATH)!);
    j.created = ['事件/EV-10000001.md'];
    fake.store.set(JOURNAL_PATH, JSON.stringify(j));
    await expect(recoverPending(fake.app as never)).rejects.toThrow('没有做任何还原或删除');
  });
  it('a malformed removal entry is treated as unreadable, not as uncommitted', async () => {
    const { fake, staged } = await crashed();
    const j = JSON.parse(fake.store.get(JOURNAL_PATH)!);
    j.removed = [{ path: '事件/ev-10000001.md' }];
    fake.store.set(JOURNAL_PATH, JSON.stringify(j));
    await expect(recoverPending(fake.app as never)).rejects.toThrow('无法读取');
    expect(fake.store.has(staged)).toBe(true);
  });
});

// ───── 第 1 轮审计修复 ─────

const stagedFiles = (fake: ReturnType<typeof makeFakeApp>) => [...fake.store.keys()].filter(k => k.startsWith(`${STAGE_ROOT}/`));
type V = { rename: (f: { path: string }, p: string) => Promise<void>; process: (f: { path: string }, fn: (c: string) => string) => Promise<string>; read: (f: { path: string }) => Promise<string> };
const vaultOf = (fake: ReturnType<typeof makeFakeApp>) => fake.app.vault as unknown as V;
/** 一篇要移除的事件:直接调用写入器(与 saveReport 同一个入口),便于在指定时点注入。 */
const removeOne = (fake: ReturnType<typeof makeFakeApp>) => ({ path: '事件/ev-10000001.md', before: fake.store.get('事件/ev-10000001.md')! });

describe('round 1 audit: staged notes are never deleted unless they are exactly what was moved (item 1)', () => {
  it('a staged note changed after the move check but before commit: the save is cancelled and the note is put back with the change', async () => {
    const { fake } = await seed();
    const rm = removeOne(fake);
    const revalidate = async (phase: string) => { if (phase === 'before-commit') { const p = stagedFiles(fake)[0]!; fake.store.set(p, fake.store.get(p)! + '提交前同步进来的\n'); } };
    await expect(writeAtomicallyUnlocked(fake.app as never, [], [], { removes: [rm], revalidate })).rejects.toThrow('被改动过');
    expect(fake.store.get(rm.path)).toContain('提交前同步进来的');
    expect(stagedFiles(fake)).toEqual([]);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
  it('a staged note changed after commit is kept (not deleted), the journal is kept, the user is told, and later writes pause until it is resolved', async () => {
    const { fake } = await seed();
    const rm = removeOne(fake);
    const v = vaultOf(fake);
    const real = v.process.bind(v);
    v.process = async (f, fn) => { const out = await real(f, fn); if (f.path === JOURNAL_PATH) { const p = stagedFiles(fake)[0]!; fake.store.set(p, fake.store.get(p)! + '提交后同步进来的\n'); } return out; };
    const warnings: string[] = [];
    await writeAtomicallyUnlocked(fake.app as never, [], [], { removes: [rm], warn: m => warnings.push(m) });
    v.process = real;
    expect(fake.store.has(rm.path)).toBe(false);
    expect(stagedFiles(fake)).toHaveLength(1);
    expect(fake.store.get(stagedFiles(fake)[0]!)).toContain('提交后同步进来的');
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
    expect(warnings.join('')).toContain(stagedFiles(fake)[0]!);
    await expect(writeAtomicallyUnlocked(fake.app as never, [{ path: '事件/ev-99999999.md', content: 'x' }])).rejects.toBeInstanceOf(WritesPausedError);
    expect(stagedFiles(fake)).toHaveLength(1);
    await expect(recoverPending(fake.app as never)).rejects.toThrow('又被改动过');
    expect(stagedFiles(fake)).toHaveLength(1);
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
  });
});

describe('round 1 audit: leftover committed journals go through the same checked clean-up (items 3, 4)', () => {
  const committedWith = (fake: ReturnType<typeof makeFakeApp>, staged: string) => {
    fake.store.set(staged, 'x');
    fake.store.set(JOURNAL_PATH, JSON.stringify({ batch: 'b9', created: [], removed: [{ path: '事件/ev-10000001.md', staged, before: 'x' }], committed: true }));
  };
  it('a save refuses to start and deletes nothing when a committed journal names a staged path outside the staging area', async () => {
    const { fake } = await seed();
    committedWith(fake, '周报/2026-W49-作者甲.md');
    const before = new Map(fake.store);
    await expect(writeAtomicallyUnlocked(fake.app as never, [{ path: '事件/ev-99999999.md', content: 'y' }])).rejects.toBeInstanceOf(WritesPausedError);
    expect(fake.store).toEqual(before);
  });
  it('a committed journal is cleaned at save start through the checked path (staged file removed, staging root kept)', async () => {
    const { fake } = await seed();
    committedWith(fake, `${STAGE_ROOT}/b9/0-ev-10000001.md`);
    fake.folders.add(STAGE_ROOT); fake.folders.add(`${STAGE_ROOT}/b9`);
    await writeAtomicallyUnlocked(fake.app as never, [{ path: '事件/ev-99999999.md', content: 'y' }]);
    expect(stagedFiles(fake)).toEqual([]);
    expect(fake.folders.has(`${STAGE_ROOT}/b9`)).toBe(false);
    expect(fake.folders.has(STAGE_ROOT)).toBe(true);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
  it('if deleting the staged copy after commit fails, the journal is kept and a later recovery finishes the job', async () => {
    const { fake } = await seed();
    const rm = removeOne(fake);
    fake.failOn.delete = p => (p.startsWith(`${STAGE_ROOT}/`) ? new Error('无法删除') : undefined);
    const warnings: string[] = [];
    await writeAtomicallyUnlocked(fake.app as never, [], [], { removes: [rm], warn: m => warnings.push(m) });
    expect(fake.store.has(rm.path)).toBe(false);
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
    expect(warnings.join('')).toContain('保存日志已保留');
    fake.failOn.delete = undefined;
    await recoverPending(fake.app as never);
    expect(stagedFiles(fake)).toEqual([]);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
});

describe('round 1 audit: rollback never deletes a file this save did not write (item 5)', () => {
  it('a same-name note synced in between the check and the create is kept on rollback', async () => {
    const { fake } = await seed();
    fake.failOn.create = p => { if (p === '事件/ev-77777777.md') { fake.store.set(p, '同步来的同名笔记'); return new Error('File already exists.'); } return undefined; };
    await expect(writeAtomicallyUnlocked(fake.app as never, [{ path: '事件/ev-77777777.md', content: '我们要写的' }])).rejects.toThrow('不是这次保存写的');
    expect(fake.store.get('事件/ev-77777777.md')).toBe('同步来的同名笔记');
  });
  it('startup recovery keeps a created path whose content is not what the batch wrote', async () => {
    const { fake } = await seed();
    fake.store.set('事件/ev-77777777.md', '别人的内容');
    fake.store.set(JOURNAL_PATH, JSON.stringify({ batch: 'b2', created: ['事件/ev-77777777.md'], createdText: ['我们写的'] }));
    const warnings: string[] = [];
    await recoverPending(fake.app as never, m => warnings.push(m));
    expect(fake.store.get('事件/ev-77777777.md')).toBe('别人的内容');
    expect(warnings.join('')).toContain('事件/ev-77777777.md');
  });
  it('a createdText that does not match created is treated as unreadable', async () => {
    const { fake } = await seed();
    fake.store.set(JOURNAL_PATH, JSON.stringify({ batch: 'b2', created: ['事件/ev-77777777.md'], createdText: [] }));
    await expect(recoverPending(fake.app as never)).rejects.toThrow('无法读取');
  });
});

describe('round 1 audit: paths must be markdown notes (item 8)', () => {
  it('recovery refuses a journal that lists a non-.md path to delete', async () => {
    const { fake } = await seed();
    fake.store.set('事件/附件.png', 'img');
    fake.store.set(JOURNAL_PATH, JSON.stringify({ batch: 'b3', created: ['事件/附件.png'] }));
    await expect(recoverPending(fake.app as never)).rejects.toThrow('没有做任何还原或删除');
    expect(fake.store.has('事件/附件.png')).toBe(true);
  });
});

describe('round 1 audit: commit marker states and interrupted recovery with replacements and removals (item 10)', () => {
  it('marker written but the write reports an error → treated as committed: the edit stands', async () => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    const v = vaultOf(fake);
    const real = v.process.bind(v);
    v.process = async (f, fn) => { const out = await real(f, fn); if (f.path === JOURNAL_PATH) throw new Error('写标记后报错'); return out; };
    await saveReport(fake.app as never, input, rng(20000000));
    v.process = real;
    expect(fake.store.has('事件/ev-10000001.md')).toBe(false);
    expect(parseFrontmatter(fake.store.get('事件/ev-10000000.md')!).body).toBe('第一条(改过)\n');
    expect(stagedFiles(fake)).toEqual([]);
  });
  it('marker not written → everything rolled back', async () => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    const before = vaultSnapshot(fake.store);
    fake.failOn.process = p => (p === JOURNAL_PATH ? new Error('写不进标记') : undefined);
    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow('写不进标记');
    expect(vaultSnapshot(fake.store)).toEqual(before);
    expect(stagedFiles(fake)).toEqual([]);
  });
  it('marker state unknown → nothing rolled back, journal kept, later writes refused (the truly queued case is in round 2); restart recovery restores', async () => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    const before = vaultSnapshot(fake.store);
    const v = vaultOf(fake);
    const realRead = v.read.bind(v);
    fake.failOn.process = p => (p === JOURNAL_PATH ? new Error('标记不明') : undefined);
    v.read = async f => { if (f.path === JOURNAL_PATH) throw new Error('读不到'); return realRead(f); };
    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toBeInstanceOf(CommitPendingError);
    v.read = realRead; fake.failOn.process = undefined;
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
    expect(stagedFiles(fake)).toHaveLength(1);
    await expect(createDealAndOpen(fake.app as never, { name: '示例项目丙' }, () => 'c1c2c3c4')).rejects.toBeInstanceOf(WritesPausedError);
    await recoverPending(fake.app as never);
    expect(vaultSnapshot(fake.store)).toEqual(before);
    expect(stagedFiles(fake)).toEqual([]);
  });
  it('recovery interrupted while moving a removed note back keeps the journal and pauses writes; the next recovery completes', async () => {
    const { fake } = await seed();
    const report = fake.store.get(RP)!;
    const ev = fake.store.get('事件/ev-10000001.md')!;
    const staged = `${STAGE_ROOT}/b1/0-ev-10000001.md`;
    fake.store.delete('事件/ev-10000001.md'); fake.store.set(staged, ev);
    fake.store.set(RP, report + '改');
    fake.store.set(JOURNAL_PATH, JSON.stringify({ batch: 'b1', created: [], modified: [{ path: RP, before: report, after: report + '改' }], removed: [{ path: '事件/ev-10000001.md', staged, before: ev }] }));
    fake.failOn.rename = () => new Error('中途断电');
    await expect(recoverPending(fake.app as never)).rejects.toThrow('没能回滚');
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
    await expect(createDealAndOpen(fake.app as never, { name: '示例项目丙' }, () => 'c1c2c3c4')).rejects.toBeInstanceOf(WritesPausedError);
    fake.failOn.rename = undefined;
    await recoverPending(fake.app as never);
    expect(fake.store.get('事件/ev-10000001.md')).toBe(ev);
    expect(fake.store.get(RP)).toBe(report);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
  it('rollback finds a new note at a removed path: the moved copy stays in staging, the journal is kept, writes pause', async () => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    const v = vaultOf(fake);
    const real = v.rename.bind(v);
    v.rename = async (f, p) => { await real(f, p); if (p.startsWith(`${STAGE_ROOT}/`)) fake.store.set(f.path, '别处新建的同名笔记'); };
    fake.failOn.process = p => (p === JOURNAL_PATH ? new Error('写不进标记') : undefined);
    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toBeInstanceOf(CommitPendingError);
    v.rename = real; fake.failOn.process = undefined;
    expect(fake.store.get('事件/ev-10000001.md')).toBe('别处新建的同名笔记');
    expect(stagedFiles(fake)).toHaveLength(1);
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
    await expect(createDealAndOpen(fake.app as never, { name: '示例项目丙' }, () => 'c1c2c3c4')).rejects.toBeInstanceOf(WritesPausedError);
  });
});

describe('round 1 audit: follow-ups found by mutation testing', () => {
  it('cleaning a committed batch never deletes the staging root itself (item 3)', async () => {
    const { fake } = await seed();
    fake.store.set(`${STAGE_ROOT}/0-ev-10000001.md`, 'x');
    fake.folders.add(STAGE_ROOT);
    fake.store.set(JOURNAL_PATH, JSON.stringify({ batch: 'b9', created: [], removed: [{ path: '事件/ev-10000001.md', staged: `${STAGE_ROOT}/0-ev-10000001.md`, before: 'x' }], committed: true }));
    await recoverPending(fake.app as never);
    expect(stagedFiles(fake)).toEqual([]);
    expect(fake.folders.has(STAGE_ROOT)).toBe(true);
  });
  it('the journal records what each created file was, so recovery after a crash keeps a file someone else rewrote (item 5)', async () => {
    const { fake } = await seed();
    const v = vaultOf(fake);
    const realRead = v.read.bind(v);
    fake.failOn.process = p => (p === JOURNAL_PATH ? new Error('标记不明') : undefined);
    v.read = async f => { if (f.path === JOURNAL_PATH) throw new Error('读不到'); return realRead(f); };
    await expect(writeAtomicallyUnlocked(fake.app as never, [{ path: '事件/ev-88888888.md', content: '我们写的' }])).rejects.toBeInstanceOf(CommitPendingError);
    v.read = realRead; fake.failOn.process = undefined;
    fake.store.set('事件/ev-88888888.md', '中断后同步覆盖成别人的内容');
    await recoverPending(fake.app as never, () => undefined);
    expect(fake.store.get('事件/ev-88888888.md')).toBe('中断后同步覆盖成别人的内容');
  });
});

describe('round 2 audit', () => {
  /** 在写提交标记时(锁里)让暂存的那份被同步改掉:提交后收尾会保留它。 */
  const editStagedAtMarker = (fake: ReturnType<typeof makeFakeApp>) => {
    const v = vaultOf(fake);
    const real = v.process.bind(v);
    v.process = async (f, fn) => { const out = await real(f, fn); if (f.path === JOURNAL_PATH) { const p = stagedFiles(fake)[0]; if (p) fake.store.set(p, fake.store.get(p)! + '提交后同步进来的\n'); } return out; };
    return () => { v.process = real; };
  };

  it('a write queued behind a save whose staged note is kept is refused when its turn comes, with the staged path in the reason (item 4)', async () => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    const restore = editStagedAtMarker(fake);
    const saving = saveReport(fake.app as never, input, rng(20000000)); // 不 await:下面这次写入真正排在它后面
    const queued = createDealAndOpen(fake.app as never, { name: '示例项目丙' }, () => 'c1c2c3c4');
    const done = await saving.catch((e: unknown) => e);
    restore();
    const err = await queued.then(() => new Error("没有被拒"), (e: Error) => e);
    expect(err).toBeInstanceOf(WritesPausedError);
    const staged = stagedFiles(fake)[0]!;
    expect(err.message).toContain(staged);
    expect(err.message).toContain('保存日志已保留');
    expect(done).toBeInstanceOf(CommitPendingError);
    expect((done as Error).message).toContain(staged);
    expect(fake.store.get(staged)).toContain('提交后同步进来的');
    expect(JSON.parse(fake.store.get(JOURNAL_PATH)!).committed).toBe(true);
    expect([...fake.store.keys()].some(k => k.includes('示例项目丙'))).toBe(false);
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
  });

  it('a write queued behind a save whose commit state is unknown is refused, and the reason names the notes involved (item 4)', async () => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    const v = vaultOf(fake);
    const realRead = v.read.bind(v);
    fake.failOn.process = p => (p === JOURNAL_PATH ? new Error('标记不明') : undefined);
    v.read = async f => { if (f.path === JOURNAL_PATH) throw new Error('读不到'); return realRead(f); };
    const saving = saveReport(fake.app as never, input, rng(20000000));
    const queued = createDealAndOpen(fake.app as never, { name: '示例项目丙' }, () => 'c1c2c3c4');
    await expect(saving).rejects.toBeInstanceOf(CommitPendingError);
    v.read = realRead; fake.failOn.process = undefined;
    const err = await queued.then(() => new Error("没有被拒"), (e: Error) => e);
    expect(err).toBeInstanceOf(WritesPausedError);
    expect(err.message).toContain('事件/ev-10000001.md');
    expect(err.message).toContain(RP);
    expect([...fake.store.keys()].some(k => k.includes('示例项目丙'))).toBe(false);
  });

  it('the kept-note message gives a way out that works: copy the content elsewhere, do not move it back to 事件 (item 2)', async () => {
    const { fake } = await seed();
    const restore = editStagedAtMarker(fake);
    const warnings: string[] = [];
    await writeAtomicallyUnlocked(fake.app as never, [], [], { removes: [removeOne(fake)], warn: m => warnings.push(m) });
    restore();
    const msg = warnings.join('');
    expect(msg).toContain('复制到别处');
    expect(msg).toContain('请不要把文件移回「事件」目录');
    expect(msg).toContain('无法再载入');
    expect(msg).toContain('保存日志已保留');
  });

  it('a removed note put back with changes is reported as put back, never as "not restored" (item 2)', async () => {
    const { fake } = await seed();
    const rm = removeOne(fake);
    const revalidate = async (phase: string) => { if (phase === 'before-commit') { const p = stagedFiles(fake)[0]!; fake.store.set(p, fake.store.get(p)! + '改\n'); } };
    const err = await writeAtomicallyUnlocked(fake.app as never, [], [], { removes: [rm], revalidate }).then(() => new Error("没有报错"), (e: Error) => e);
    expect(fake.store.get(rm.path)).toContain('改\n');
    expect(err.message).toContain(`${rm.path} 已放回原处`);
    expect(err.message).not.toContain('没有自动还原');
  });

  it('startup recovery: a note put back with changes is reported as put back, not as "not restored" (item 2)', async () => {
    const { fake } = await seed();
    const ev = fake.store.get('事件/ev-10000001.md')!;
    const staged = `${STAGE_ROOT}/b1/0-ev-10000001.md`;
    fake.store.delete('事件/ev-10000001.md'); fake.store.set(staged, ev + '中断后改的\n');
    fake.store.set(JOURNAL_PATH, JSON.stringify({ batch: 'b1', created: [], removed: [{ path: '事件/ev-10000001.md', staged, before: ev }] }));
    const warnings: string[] = [];
    await recoverPending(fake.app as never, m => warnings.push(m));
    expect(fake.store.get('事件/ev-10000001.md')).toBe(ev + '中断后改的\n');
    expect(warnings.join('')).toContain('已放回原处');
    expect(warnings.join('')).not.toContain('没有自动还原');
  });

  it('the commit check compares the removed list too: same batch with a different removal is not taken as committed (item 5)', async () => {
    const { fake } = await seed();
    const rm = removeOne(fake);
    const v = vaultOf(fake);
    const real = v.process.bind(v);
    v.process = async (f, fn) => {
      const out = await real(f, fn);
      if (f.path === JOURNAL_PATH) {
        const j = JSON.parse(fake.store.get(JOURNAL_PATH)!) as { removed: Array<{ staged: string }> };
        j.removed[0]!.staged = `${STAGE_ROOT}/别的批次/0-ev-10000001.md`;
        fake.store.set(JOURNAL_PATH, JSON.stringify({ ...j, committed: true }));
        throw new Error('写标记后报错');
      }
      return out;
    };
    await expect(writeAtomicallyUnlocked(fake.app as never, [], [], { removes: [rm] })).rejects.toBeInstanceOf(CommitPendingError);
    v.process = real;
    expect(stagedFiles(fake)).toHaveLength(1); // 没有当成已提交去删暂存的那份
  });

  it('a legacy journal without createdText still rolls back its created files by path (item 8)', async () => {
    const { fake } = await seed();
    fake.store.set('事件/ev-77777777.md', '旧版本插件写的');
    fake.store.set(JOURNAL_PATH, JSON.stringify({ batch: 'b2', created: ['事件/ev-77777777.md'] }));
    await recoverPending(fake.app as never);
    expect(fake.store.has('事件/ev-77777777.md')).toBe(false);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('an emptied batch folder is removed without force; one that still holds anything (even an empty sub-folder) is kept (item 7)', async () => {
    const { fake } = await seed();
    const staged = `${STAGE_ROOT}/b9/0-ev-10000001.md`;
    fake.store.set(staged, 'x');
    fake.folders.add(STAGE_ROOT); fake.folders.add(`${STAGE_ROOT}/b9`); fake.folders.add(`${STAGE_ROOT}/b9/别人放的`);
    fake.store.set(JOURNAL_PATH, JSON.stringify({ batch: 'b9', created: [], removed: [{ path: '事件/ev-10000001.md', staged, before: 'x' }], committed: true }));
    await recoverPending(fake.app as never);
    expect(fake.store.has(staged)).toBe(false);
    expect(fake.folders.has(`${STAGE_ROOT}/b9`)).toBe(true);
    expect(fake.folders.has(`${STAGE_ROOT}/b9/别人放的`)).toBe(true);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
});

// 真机 B3 发现留下空批次目录;C 批复验仍失败,诊断出 Obsidian 1.15.1 里不递归删目录(空的也一样)报 ERR_FS_EISDIR。
// 模拟 vault 现在同样报 EISDIR,所以这里的测试只有在「磁盘层确认空 → 递归删除」时才会通过。
describe('device tests B3/C: emptied batch folders are removed although a non-recursive folder delete always fails (EISDIR)', () => {
  const batchDirs = (fake: ReturnType<typeof makeFakeApp>) => [...fake.folders].filter(d => d.startsWith(`${STAGE_ROOT}/`));

  it('after a committed save that removes a record no batch folder is left (also when the in-memory tree is stale)', async () => {
    const { fake } = await seed();
    fake.lag.tree = true; // 真机:删完暂存文件后,父目录的 children 里稍晚才去掉它
    await writeAtomicallyUnlocked(fake.app as never, [], [], { removes: [removeOne(fake)] });
    expect(fake.store.has('事件/ev-10000001.md')).toBe(false);
    expect(stagedFiles(fake)).toEqual([]);
    expect(batchDirs(fake)).toEqual([]);
    expect(fake.folders.has(STAGE_ROOT)).toBe(true);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('the same through the command path (saveReport with a confirmed removal)', async () => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    fake.lag.tree = true;
    await saveReport(fake.app as never, input, rng(20000000));
    expect(batchDirs(fake)).toEqual([]);
  });

  it('a batch folder that still holds a file only the disk can see (hidden file) is kept, never force-deleted', async () => {
    const { fake } = await seed();
    const rm = removeOne(fake);
    const v = vaultOf(fake);
    const real = v.rename.bind(v);
    v.rename = async (f, p) => { await real(f, p); if (p.startsWith(`${STAGE_ROOT}/`)) fake.hiddenFiles.add(`${p.slice(0, p.lastIndexOf('/'))}/.DS_Store`); };
    await writeAtomicallyUnlocked(fake.app as never, [], [], { removes: [rm] });
    v.rename = real;
    expect(stagedFiles(fake)).toEqual([]);
    expect(batchDirs(fake)).toHaveLength(1);
    expect([...fake.hiddenFiles]).toHaveLength(1);
  });

  it('a failing delete does not change the save result, but is logged with console.warn instead of being swallowed', async () => {
    const { fake } = await seed();
    fake.failOn.rmdir = () => new Error('EBUSY');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await writeAtomicallyUnlocked(fake.app as never, [], [], { removes: [removeOne(fake)] });
      expect(fake.store.has(JOURNAL_PATH)).toBe(false);
      expect(batchDirs(fake)).toHaveLength(1);
      expect(warn).toHaveBeenCalledWith('[deal-flow] 清理暂存空目录失败', expect.stringMatching(new RegExp(`^${STAGE_ROOT}/`)), expect.any(Error));
    } finally { warn.mockRestore(); }
  });

  it('after a rolled-back save the emptied batch folder is removed too', async () => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    const before = vaultSnapshot(fake.store);
    fake.failOn.process = p => (p === JOURNAL_PATH ? new Error('写不进标记') : undefined);
    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow('写不进标记');
    expect(vaultSnapshot(fake.store)).toEqual(before);
    expect(batchDirs(fake)).toEqual([]);
    expect(fake.folders.has(STAGE_ROOT)).toBe(true);
  });

  it('a file that appears right after the emptiness check is not deleted with the folder (checked again just before deleting)', async () => {
    const { fake } = await seed();
    const disk = (fake.app.vault as unknown as { adapter: { list: (d: string) => Promise<{ files: string[]; folders: string[] }> } }).adapter;
    const real = disk.list.bind(disk);
    let arrived = '';
    disk.list = async d => {
      const out = await real(d);
      if (!arrived && d.startsWith(`${STAGE_ROOT}/`) && out.files.length === 0) { arrived = `${d}/0-ev-10000001.md`; fake.store.set(arrived, '同步送回来的副本'); }
      return out;
    };
    await writeAtomicallyUnlocked(fake.app as never, [], [], { removes: [removeOne(fake)] });
    disk.list = real;
    expect(arrived).not.toBe('');
    expect(fake.store.get(arrived)).toBe('同步送回来的副本');
  });

  describe('self-healing sweep of leftover empty batch folders', () => {
    const leftovers = (fake: ReturnType<typeof makeFakeApp>) => {
      fake.folders.add('设置'); fake.folders.add(STAGE_ROOT);
      for (const b of ['空的旧批次', '有文件', '有隐藏文件', '有子目录']) fake.folders.add(`${STAGE_ROOT}/${b}`);
      fake.store.set(`${STAGE_ROOT}/有文件/0-ev-1.md`, '用户留着的');
      fake.hiddenFiles.add(`${STAGE_ROOT}/有隐藏文件/.DS_Store`);
      fake.folders.add(`${STAGE_ROOT}/有子目录/子`);
    };

    it('at startup with no journal: empty batch folders are removed; ones holding anything, and the staging root, stay', async () => {
      const { fake } = await seed();
      leftovers(fake);
      await recoverPending(fake.app as never);
      expect(fake.folders.has(`${STAGE_ROOT}/空的旧批次`)).toBe(false);
      expect(fake.folders.has(`${STAGE_ROOT}/有文件`)).toBe(true);
      expect(fake.store.get(`${STAGE_ROOT}/有文件/0-ev-1.md`)).toBe('用户留着的');
      expect(fake.folders.has(`${STAGE_ROOT}/有隐藏文件`)).toBe(true);
      expect(fake.folders.has(`${STAGE_ROOT}/有子目录/子`)).toBe(true);
      expect(fake.folders.has(STAGE_ROOT)).toBe(true);
    });

    it('while a journal is still there (recovery not finished), the staging area is not touched', async () => {
      const { fake } = await seed();
      leftovers(fake);
      fake.store.set(JOURNAL_PATH, '{坏掉的日志');
      await expect(recoverPending(fake.app as never)).rejects.toThrow('无法读取');
      expect(fake.folders.has(`${STAGE_ROOT}/空的旧批次`)).toBe(true);
    });

    it('after startup finishes a committed journal, the sweep runs too', async () => {
      const { fake } = await seed();
      leftovers(fake);
      fake.store.set(JOURNAL_PATH, JSON.stringify({ batch: 'b9', created: [], committed: true }));
      await recoverPending(fake.app as never);
      expect(fake.store.has(JOURNAL_PATH)).toBe(false);
      expect(fake.folders.has(`${STAGE_ROOT}/空的旧批次`)).toBe(false);
    });

    it('after a save clears a leftover committed journal, the sweep runs before the save continues', async () => {
      const { fake } = await seed();
      leftovers(fake);
      fake.store.set(JOURNAL_PATH, JSON.stringify({ batch: 'b9', created: [], committed: true }));
      await writeAtomicallyUnlocked(fake.app as never, [{ path: '事件/ev-99999999.md', content: 'y' }]);
      expect(fake.folders.has(`${STAGE_ROOT}/空的旧批次`)).toBe(false);
      expect(fake.folders.has(`${STAGE_ROOT}/有文件`)).toBe(true);
    });

    it('with no staging area at all, startup is unaffected', async () => {
      const { fake } = await seed();
      await expect(recoverPending(fake.app as never)).resolves.toBe(0);
    });

    it('a journal the file tree does not show yet but the disk has also stops the sweep', async () => {
      const { fake } = await seed();
      leftovers(fake);
      fake.hiddenFiles.add(JOURNAL_PATH); // 树里还没有,磁盘上有
      await recoverPending(fake.app as never);
      expect(fake.folders.has(`${STAGE_ROOT}/空的旧批次`)).toBe(true); // 不动
    });

    it('a journal that appears during the sweep stops it before the next delete', async () => {
      const { fake } = await seed();
      leftovers(fake);
      fake.folders.add(`${STAGE_ROOT}/另一个空批次`);
      const disk = (fake.app.vault as unknown as { adapter: { list: (d: string) => Promise<{ files: string[]; folders: string[] }> } }).adapter;
      const real = disk.list.bind(disk);
      disk.list = async d => { const out = await real(d); if (d !== STAGE_ROOT) fake.hiddenFiles.add(JOURNAL_PATH); return out; };
      await recoverPending(fake.app as never);
      disk.list = real;
      expect(fake.folders.has(`${STAGE_ROOT}/空的旧批次`)).toBe(true);
      expect(fake.folders.has(`${STAGE_ROOT}/另一个空批次`)).toBe(true);
    });

    it('a delete is only ever issued (recursively, as the device requires) for folders the disk shows as empty', async () => {
      const { fake } = await seed();
      leftovers(fake);
      const disk = (fake.app.vault as unknown as { adapter: { rmdir: (d: string, r: boolean) => Promise<void> } }).adapter;
      const real = disk.rmdir.bind(disk);
      const calls: Array<[string, boolean]> = [];
      disk.rmdir = async (d, r) => { calls.push([d, r]); return real(d, r); };
      await recoverPending(fake.app as never);
      expect(calls).toEqual([[`${STAGE_ROOT}/空的旧批次`, true]]);
    });
  });
});


describe('external edits during the final report commit checks', () => {
  const editedEvent = '事件/ev-10000000.md';
  const removedEvent = '事件/ev-10000001.md';
  const addedEvent = '事件/ev-20000000.md';
  const externalVersion = (text: string) => setFrontmatterKey(text, '同步备注', '保留我的修改');

  it('rejects when an already-read event changes during the final report scan; recovery reopens the old report', async () => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    const before = new Map(fake.store);
    const external = externalVersion(before.get(editedEvent)!);
    const vault = fake.app.vault;
    const read = vault.read;
    let injected = false;
    vault.read = async f => {
      const content = await read(f);
      if (!injected && f.path === RP && content.includes('第一条(改过)')) {
        injected = true;
        fake.externalWrite(editedEvent, external);
      }
      return content;
    };

    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow(CommitPendingError);
    expect(injected).toBe(true);
    expect(fake.store.get(editedEvent)).toBe(external);
    expect(fake.store.get(RP)).toBe(before.get(RP));
    expect(fake.store.get(removedEvent)).toBe(before.get(removedEvent));
    expect(fake.store.has(addedEvent)).toBe(false);
    expect(JSON.parse(fake.store.get(JOURNAL_PATH)!).committed).toBeUndefined();
    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow(WritesPausedError);

    const warnings = vi.fn();
    await recoverPending(fake.app as never, warnings);
    expect(warnings).toHaveBeenCalledWith(expect.stringContaining(editedEvent));
    expect(fake.store).toEqual(before.set(editedEvent, external));
    expect((await loaded(fake)).rows.map(r => r.text)).toEqual(['第一条', '第二条', '第三条']);
    await saveReport(fake.app as never, await editInput(fake, deal.id), rng(20000000));
    expect((await loaded(fake)).rows.map(r => r.text)).toEqual(['第一条(改过)', '新插入', '第三条']);
    expect(parseFrontmatter(fake.store.get(editedEvent)!).data['同步备注']).toBe('保留我的修改');
    expect(fake.listenerCount()).toBe(0);
  });

  it.each(['report', 'staged event', 'edited event'])('sees a late notification for the %s in the commit-marker callback', async target => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    const before = new Map(fake.store);
    const originalPath = { report: RP, 'staged event': removedEvent, 'edited event': editedEvent }[target]!;
    const external = externalVersion(before.get(originalPath)!);
    const vault = fake.app.vault;
    const process = vault.process;
    vault.process = (f, fn) => process(f, content => {
      if (f.path === JOURNAL_PATH) fake.externalWrite(target === 'staged event' ? stagedFiles(fake)[0]! : originalPath, external);
      return fn(content);
    });

    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow('已取消');
    expect(fake.store.get(originalPath)).toBe(external);
    expect(fake.store.get(editedEvent)).toBe(target === 'edited event' ? external : before.get(editedEvent));
    expect(fake.store.has(addedEvent)).toBe(false);
    expect(stagedFiles(fake)).toEqual([]);
    const warn = vi.fn();
    await recoverPending(fake.app as never, warn);
    expect(fake.store).toEqual(before.set(originalPath, external));
    expect((await loaded(fake)).rows.map(r => r.text)).toEqual(['第一条', '第二条', '第三条']);
    expect(fake.listenerCount()).toBe(0);
  });

  it('checks newly created event bytes even when an edit emits no notification', async () => {
    const { fake, deal } = await seed();
    const event = '事件/ev-20000000.md';
    const report = '周报/2026-W49-作者乙.md';
    const create = fake.app.vault.create;
    let external = '';
    fake.app.vault.create = async (path, content) => {
      const file = await create(path, content);
      if (path === event) {
        external = setFrontmatterKey(externalVersion(content), 'source', '[[其他来源]]');
        fake.store.set(path, external);
      }
      return file;
    };
    const input = { author: '作者乙', week: W, rows: [{ dealId: deal.id, type: '进展' as const, text: '甲的新进展', day: W }] };

    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow(CommitPendingError);
    expect(external).not.toBe('');
    expect(fake.store.get(event)).toBe(external);
    expect(fake.store.has(report)).toBe(false);
    expect(JSON.parse(fake.store.get(JOURNAL_PATH)!).committed).toBeUndefined();
    const warn = vi.fn();
    await recoverPending(fake.app as never, warn);
    expect(fake.store.get(event)).toBe(external);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(event));
    expect(await loadSavedReport(fake.app as never, '作者乙', W)).toBeNull();
    await saveReport(fake.app as never, input, rng(30000000));
    expect((await loadSavedReport(fake.app as never, '作者乙', W))?.rows.map(r => r.text)).toEqual(['甲的新进展']);
    expect(fake.store.get(event)).toBe(external);
  });
});

describe('weekly report confirmation across commit-marker persistence', () => {
  const edited = '事件/ev-10000000.md';
  const kept = '事件/ev-10000002.md';
  const removed = '事件/ev-10000001.md';
  const added = '事件/ev-20000000.md';

  it.each(['last-read-delayed-notice', 'marker-window-notice', 'marker-window-silent'])(
    'retains a committed journal and external content for %s', async timing => {
      const { fake, deal } = await seed();
      const input = await editInput(fake, deal.id);
      const external = setNoteBody(fake.store.get(edited)!, '外部改写\n');
      const vault = fake.app.vault;
      const read = vault.read;
      const process = vault.process;
      let changedReads = 0;
      let injected = false;
      const inject = () => {
        expect(JSON.parse(fake.store.get(JOURNAL_PATH)!).committed).toBeUndefined();
        injected = true;
        if (timing === 'marker-window-notice') fake.externalWrite(edited, external);
        else fake.store.set(edited, external);
      };
      vault.read = async file => {
        const text = await read(file);
        if (file.path === edited && text.includes('第一条(改过)') && ++changedReads === 3 && timing === 'last-read-delayed-notice') {
          inject(); // 第三次是逐目标复核，读到本批字节后才出现外部修改。
        }
        return text;
      };
      vault.process = async (file, fn) => {
        const next = await process(file, text => {
          const replacement = fn(text);
          if (file.path === JOURNAL_PATH && timing !== 'last-read-delayed-notice') inject();
          return replacement;
        });
        if (file.path === JOURNAL_PATH && timing === 'last-read-delayed-notice') fake.emit('modify', edited);
        return next;
      };

      await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow(CommitPendingError);
      expect(injected).toBe(true);
      expect(fake.store.get(edited)).toBe(external);
      expect(fake.store.get(RP)).toContain('第一条(改过)');
      expect(fake.store.has(added)).toBe(true);
      expect(fake.store.has(removed)).toBe(false);
      expect(stagedFiles(fake)).toHaveLength(1);
      expect(JSON.parse(fake.store.get(JOURNAL_PATH)!).committed).toBe(true);
      await expect(loaded(fake)).rejects.toThrow('内容不一致');
      await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow(WritesPausedError);

      await recoverPending(fake.app as never);
      expect(fake.store.get(edited)).toBe(external);
      expect(fake.store.get(RP)).toContain('第一条(改过)');
      expect(fake.store.has(added)).toBe(true);
      expect(fake.store.has(removed)).toBe(false);
      expect(stagedFiles(fake)).toEqual([]);
      expect(fake.store.has(JOURNAL_PATH)).toBe(false);
      await expect(loaded(fake)).rejects.toThrow('内容不一致');
      // 用户保留外部版本并协调两篇笔记后，已提交周报能重新打开。
      fake.externalWrite(RP, fake.store.get(RP)!.replace('第一条(改过)', '外部改写'));
      expect((await loaded(fake)).rows.map(r => r.text)).toEqual(['外部改写', '新插入', '第三条']);
    }
  );

  it('rejects a retained event changed without a notice even when the report can still reopen', async () => {
    const { fake, deal } = await seed();
    const input = await editInput(fake, deal.id);
    const before = new Map(fake.store);
    const external = setFrontmatterKey(before.get(kept)!, '外部备注', '保留此值');
    const process = fake.app.vault.process;
    fake.app.vault.process = (file, fn) => process(file, text => {
      const replacement = fn(text);
      if (file.path === JOURNAL_PATH) fake.store.set(kept, external);
      return replacement;
    });

    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow(CommitPendingError);
    expect(JSON.parse(fake.store.get(JOURNAL_PATH)!).committed).toBe(true);
    expect(fake.store.get(kept)).toBe(external);
    expect((await loaded(fake)).rows.map(r => r.text)).toEqual(['第一条(改过)', '新插入', '第三条']);
    await recoverPending(fake.app as never);
    expect(fake.store.get(kept)).toBe(external);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('checks an unchanged report note when only an event date is written', async () => {
    const { fake } = await seed();
    const prior = await loaded(fake);
    const rows = prior.rows.map((row, i) => i === 0 ? { ...row, day: '2026-12-04' } : row);
    const external = setFrontmatterKey(fake.store.get(RP)!, '外部备注', '保留未改写的周报');
    const process = fake.app.vault.process;
    fake.app.vault.process = (file, fn) => process(file, text => {
      const replacement = fn(text);
      if (file.path === JOURNAL_PATH) fake.store.set(RP, external);
      return replacement;
    });

    await expect(saveReport(fake.app as never, { author: '作者甲', week: W, rows, base: prior.snapshot }, rng(20000000))).rejects.toThrow(CommitPendingError);
    expect(JSON.parse(fake.store.get(JOURNAL_PATH)!).modified.map((note: { path: string }) => note.path)).not.toContain(RP);
    expect(fake.store.get(RP)).toBe(external);
    expect((await loaded(fake)).rows[0]!.day).toBe('2026-12-04');
    await recoverPending(fake.app as never);
    expect(fake.store.get(RP)).toBe(external);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('does not mark an initial report committed if an existing event already points to it', async () => {
    const { fake, deal } = await seed();
    const orphan = '事件/ev-30000000.md';
    const report = '周报/2026-W49-作者乙.md';
    const event = setFrontmatterKey(setFrontmatterKey(fake.store.get(kept)!, 'event_id', 'ev-30000000'), 'source', '[[周报/2026-W49-作者乙]]');
    fake.store.set(orphan, event);
    const before = new Map(fake.store);
    const input = { author: '作者乙', week: W, rows: [{ dealId: deal.id, type: '待办' as const, text: '下次联系', day: W }] };

    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow(/ev-30000000/);
    expect(fake.store).toEqual(before);
    expect(fake.store.get(orphan)).toBe(event);
    expect(fake.store.has(report)).toBe(false);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
});
