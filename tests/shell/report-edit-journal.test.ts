import { describe, it, expect, beforeEach } from 'vitest';
import { makeFakeApp } from '../fakes/fake-app';
import { ensureScaffold, createDealAndOpen, saveReport, loadSavedReport } from '../../src/shell/actions';
import { recoverPending, JOURNAL_PATH, STAGE_ROOT } from '../../src/shell/journal';
import { unblockWrites } from '../../src/shell/lock';
import { parseFrontmatter, setFrontmatterKey } from '../../src/core/frontmatter';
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
    await expect(saveReport(fake.app as never, input, rng(20000000))).rejects.toThrow('被改动过');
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
  it('a new note at the original path is not overwritten; the staged copy is kept and reported', async () => {
    const { fake, staged } = await crashed();
    fake.store.set('事件/ev-10000001.md', '别处新建的同名笔记');
    const warnings: string[] = [];
    await recoverPending(fake.app as never, m => warnings.push(m));
    expect(fake.store.get('事件/ev-10000001.md')).toBe('别处新建的同名笔记');
    expect(fake.store.has(staged)).toBe(true);
    expect(warnings.join('')).toContain(staged);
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
