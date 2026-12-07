import { describe, it, expect } from 'vitest';
import { makeFakeApp } from '../fakes/fake-app';
import { ensureScaffold, createDealAndOpen, saveReport } from '../../src/shell/actions';
import { recoverPending, JOURNAL_PATH, writeAtomicallyUnlocked } from '../../src/shell/journal';
import { parseFrontmatter } from '../../src/core/frontmatter';
import type { Row } from '../../src/core/reports';

const rows = (dealId: string): Row[] => [
  { dealId, type: '进展', text: '与管理层电话沟通', day: '2026-12-03' },
  { dealId, type: '待办', text: '约技术交流', day: '2026-12-04' },
];
const rng = () => { let i = 0; return () => String(10000000 + i++); };
const seed = async () => {
  const fake = makeFakeApp();
  await ensureScaffold(fake.app as never);
  const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  return { fake, deal };
};
const input = (dealId: string) => ({ author: '作者甲', week: '2026-11-30', rows: rows(dealId) });
const snapshotKeys = (m: Map<string, string>) => [...m.keys()].sort();

describe('saveReport (success)', () => {
  it('writes events then the report, and leaves no journal behind', async () => {
    const { fake, deal } = await seed();
    const { plan } = await saveReport(fake.app as never, input(deal.id), rng());
    expect(plan.add).toHaveLength(2);
    expect(fake.store.has('周报/2026-W49-作者甲.md')).toBe(true);
    expect([...fake.store.keys()].filter(k => k.startsWith('事件/'))).toHaveLength(2);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
    expect(parseFrontmatter(fake.store.get('事件/ev-10000000.md')!).data.deal_id).toBe(deal.id);
  });
});

describe('saveReport: failure injected after each write', () => {
  // 总共 3 个文件(2 事件 + 1 周报)。在第 N 次写入时失败,N = 1..3。
  for (const failAt of [1, 2, 3]) {
    it(`write #${failAt} fails -> everything is rolled back, the user is told, journal is gone`, async () => {
      const { fake, deal } = await seed();
      const before = snapshotKeys(fake.store);
      let n = 0;
      fake.failOn.create = p => (p.startsWith('事件/') || p.startsWith('周报/')) ? (++n === failAt ? new Error('磁盘已满') : undefined) : undefined;
      await expect(saveReport(fake.app as never, input(deal.id), rng())).rejects.toThrow('磁盘已满');
      expect(snapshotKeys(fake.store)).toEqual(before);
    });
  }
});

describe('recoverPending (simulated crash)', () => {
  it('rolls back files listed in a leftover journal, then removes the journal', async () => {
    const { fake, deal } = await seed();
    // 模拟:写了 1 个事件后进程崩溃,日志还在
    fake.store.set('事件/ev-10000000.md', '---\nevent_id: ev-10000000\n---\n半成品\n');
    fake.store.set(JOURNAL_PATH, JSON.stringify({ created: ['事件/ev-10000000.md', '事件/ev-10000001.md', '周报/2026-W49-作者甲.md'] }));
    const n = await recoverPending(fake.app as never);
    expect(n).toBe(1);
    expect(fake.store.has('事件/ev-10000000.md')).toBe(false);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
    expect(fake.store.has(deal.path)).toBe(true);
  });
  it('does nothing when there is no journal', async () => {
    const { fake } = await seed();
    expect(await recoverPending(fake.app as never)).toBe(0);
  });
  it('keeps a corrupt journal and reports it instead of silently discarding it', async () => {
    const { fake, deal } = await seed();
    fake.store.set(JOURNAL_PATH, '不是 json');
    await expect(recoverPending(fake.app as never)).rejects.toThrow('无法读取');
    expect(fake.store.has(deal.path)).toBe(true);
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
  });
  it('never deletes a path outside 事件/ and 周报/ even if the journal lists it', async () => {
    const { fake, deal } = await seed();
    fake.store.set(JOURNAL_PATH, JSON.stringify({ created: [deal.path, '设置/基金.md'] }));
    await expect(recoverPending(fake.app as never)).rejects.toThrow('没有做任何还原或删除');
    expect(fake.store.has(deal.path)).toBe(true);
    expect(fake.store.has('设置/基金.md')).toBe(true);
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
  });
});

describe('saveReport never touches files that already exist', () => {
  it('picks other event ids around an existing file (even with different letter case) and leaves it intact', async () => {
    const { fake, deal } = await seed();
    fake.store.set('事件/EV-10000000.md', '用户自己的文件');
    const { plan } = await saveReport(fake.app as never, input(deal.id), rng());
    expect(plan.add.map(a => a.id)).not.toContain('ev-10000000');
    expect(fake.store.get('事件/EV-10000000.md')).toBe('用户自己的文件');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
  it('writeAtomically itself refuses a target that already exists, so a rollback can never remove user files', async () => {
    const { writeAtomically } = await import('../../src/shell/journal');
    const { fake } = await seed();
    fake.store.set('事件/ev-1.md', '用户自己的文件');
    await expect(writeAtomically(fake.app as never, [{ path: '事件/EV-1.md', content: 'x' }])).rejects.toThrow('已存在');
    expect(fake.store.get('事件/ev-1.md')).toBe('用户自己的文件');
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
  it('a rollback that cannot finish keeps the journal for the next start', async () => {
    const { fake, deal } = await seed();
    let n = 0;
    fake.failOn.create = p => (p.startsWith('事件/') && ++n === 2 ? new Error('磁盘已满') : undefined);
    fake.failOn.delete = () => new Error('无法删除');
    await expect(saveReport(fake.app as never, input(deal.id), rng())).rejects.toThrow('磁盘已满');
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
  });
  it('refuses to start while an unrecovered journal exists', async () => {
    const { fake, deal } = await seed();
    fake.store.set(JOURNAL_PATH, JSON.stringify({ created: [] }));
    await expect(saveReport(fake.app as never, input(deal.id), rng())).rejects.toThrow('未完成');
  });
});

describe('integration audit: recovery vs in-flight save (high #1)', () => {
  it('recoverPending never runs while a save is in progress and does not delete its files', async () => {
    const { fake, deal } = await seed();
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const realCreate = fake.app.vault.create;
    let n = 0;
    fake.app.vault.create = async (p: string, c: string) => {
      const f = await realCreate(p, c);
      if (p.startsWith('事件/') && ++n === 1) await gate; // 第一个事件已创建、第二个还没写时挂起:此时日志里列着的文件已有一部分存在
      return f;
    };
    const save = saveReport(fake.app as never, input(deal.id), rng());
    await new Promise(r => setTimeout(r, 10));
    expect(fake.store.has(JOURNAL_PATH)).toBe(true); // 保存进行中,日志在
    const rec = recoverPending(fake.app as never);   // 此时启动恢复才跑
    await new Promise(r => setTimeout(r, 10));
    expect(fake.store.has('事件/ev-10000000.md')).toBe(true); // 恢复不得删掉保存正在创建的文件
    release();
    await save; await rec;
    expect(fake.store.has('周报/2026-W49-作者甲.md')).toBe(true);
    expect([...fake.store.keys()].filter(k => k.startsWith('事件/'))).toHaveLength(2);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
  it('rejects a concurrent save during a slow write, and allows saving again after failure', async () => {
    const { fake, deal } = await seed();
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const realCreate = fake.app.vault.create;
    let firstWrite = true;
    fake.app.vault.create = async (p: string, c: string) => {
      if (p.startsWith('事件/') && firstWrite) {
        firstWrite = false;
        await gate;
        throw new Error('磁盘已满');
      }
      return realCreate(p, c);
    };
    const first = saveReport(fake.app as never, input(deal.id), rng());
    await new Promise(r => setTimeout(r, 10));
    await expect(saveReport(fake.app as never, { ...input(deal.id), author: '作者乙' }, (() => { let i = 50000000; return () => String(i++); })())).rejects.toThrow('已有保存正在进行');
    release();
    await expect(first).rejects.toThrow('磁盘已满');
    fake.app.vault.create = realCreate;
    const retry = await saveReport(fake.app as never, input(deal.id), rng());
    expect(retry.plan.add).toHaveLength(2);
    expect(fake.store.has('周报/2026-W49-作者甲.md')).toBe(true);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
  it('rejects saveReport while recoverPending is still running, then allows saving once recovery finishes', async () => {
    const { fake, deal } = await seed();
    fake.store.set('事件/ev-90000000.md', '半成品');
    fake.store.set(JOURNAL_PATH, JSON.stringify({ created: ['事件/ev-90000000.md'] }));
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const realDelete = fake.app.vault.delete;
    fake.app.vault.delete = async (f: { path: string }) => {
      if (f.path === '事件/ev-90000000.md') await gate;
      return realDelete(f as never);
    };
    const rec = recoverPending(fake.app as never);
    await new Promise(r => setTimeout(r, 10));
    await expect(saveReport(fake.app as never, input(deal.id), rng())).rejects.toThrow('正在恢复');
    release();
    expect(await rec).toBe(1);
    const saved = await saveReport(fake.app as never, input(deal.id), rng());
    expect(saved.plan.add).toHaveLength(2);
  });
});

describe('integration audit: failure after the files were committed (high #2)', () => {
  it('if deleting the journal fails, the save still succeeds and a restart keeps the saved files', async () => {
    const { fake, deal } = await seed();
    fake.failOn.delete = p => (p === JOURNAL_PATH ? new Error('无法删除日志') : undefined);
    const { plan } = await saveReport(fake.app as never, input(deal.id), rng());
    expect(plan.add).toHaveLength(2);
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
    fake.failOn.delete = undefined;
    const removed = await recoverPending(fake.app as never); // 模拟重启
    expect(removed).toBe(0);
    expect(fake.store.has('周报/2026-W49-作者甲.md')).toBe(true);
    expect([...fake.store.keys()].filter(k => k.startsWith('事件/'))).toHaveLength(2);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
  it('a leftover committed journal does not block the next save', async () => {
    const { fake, deal } = await seed();
    fake.failOn.delete = p => (p === JOURNAL_PATH ? new Error('无法删除日志') : undefined);
    await saveReport(fake.app as never, input(deal.id), rng());
    fake.failOn.delete = undefined;
    await saveReport(fake.app as never, { ...input(deal.id), author: '作者乙' }, (() => { let i = 60000000; return () => String(i++); })());
    expect([...fake.store.keys()].filter(k => k.startsWith('周报/'))).toHaveLength(2);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
  it('if the commit marker cannot be written, everything is rolled back and the user is told', async () => {
    const { fake, deal } = await seed();
    const before = snapshotKeys(fake.store);
    const realProcess = fake.app.vault.process;
    fake.app.vault.process = async (f: { path: string }, fn: (c: string) => string) => {
      if (f.path === JOURNAL_PATH) throw new Error('无法写入提交标记');
      return realProcess(f as never, fn);
    };
    await expect(saveReport(fake.app as never, input(deal.id), rng())).rejects.toThrow('无法写入提交标记');
    expect(snapshotKeys(fake.store)).toEqual(before);
  });
  it('an interrupted save (journal not committed) is still rolled back on restart', async () => {
    const { fake } = await seed();
    fake.store.set('事件/ev-70000000.md', '半成品');
    fake.store.set(JOURNAL_PATH, JSON.stringify({ created: ['事件/ev-70000000.md'] }));
    expect(await recoverPending(fake.app as never)).toBe(1);
    expect(fake.store.has('事件/ev-70000000.md')).toBe(false);
  });
  it('after journal delete fails, user edits to the saved report are preserved across restart recovery', async () => {
    const { fake, deal } = await seed();
    fake.failOn.delete = p => (p === JOURNAL_PATH ? new Error('无法删除日志') : undefined);
    await saveReport(fake.app as never, input(deal.id), rng());
    expect(fake.store.has(JOURNAL_PATH)).toBe(true);
    const edited = fake.store.get('周报/2026-W49-作者甲.md')! + '\n用户手工补充的一段备注\n';
    fake.store.set('周报/2026-W49-作者甲.md', edited);
    fake.failOn.delete = undefined;
    expect(await recoverPending(fake.app as never)).toBe(0);
    expect(fake.store.get('周报/2026-W49-作者甲.md')).toBe(edited);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });
  it('detects and recovers a leftover journal regardless of filename letter case', async () => {
    const { fake, deal } = await seed();
    const upperJournal = '设置/保存日志.JSON';
    fake.store.set('事件/ev-80000000.md', '半成品');
    fake.store.set(upperJournal, JSON.stringify({ created: ['事件/ev-80000000.md'] }));
    await expect(saveReport(fake.app as never, input(deal.id), rng())).rejects.toThrow('未完成');
    expect(await recoverPending(fake.app as never)).toBe(1);
    expect(fake.store.has(upperJournal)).toBe(false);
    expect(fake.store.has('事件/ev-80000000.md')).toBe(false);
  });
});

describe('batch-level last check (audit r2 M2)', () => {
  it('runs right before the commit marker even with no note edits; throwing rolls everything back', async () => {
    const { fake } = await seed();
    const before = snapshotKeys(fake.store);
    let ran = 0;
    const writes = [{ path: '事件/ev-x1.md', content: '---\nevent_id: ev-x1\n---\n虚构\n' }];
    await expect(writeAtomicallyUnlocked(fake.app as never, writes, [], { lastCheck: () => { ran++; throw new Error('最后一刻有变化'); } })).rejects.toThrow(/最后一刻有变化/);
    expect(ran).toBe(1);
    expect(snapshotKeys(fake.store)).toEqual(before);
  });
  it('runs once when it passes', async () => {
    const { fake } = await seed();
    let ran = 0;
    await writeAtomicallyUnlocked(fake.app as never, [{ path: '事件/ev-x2.md', content: '---\nevent_id: ev-x2\n---\n虚构\n' }], [], { lastCheck: () => { ran++; } });
    expect(ran).toBe(1);
    expect(fake.store.has('事件/ev-x2.md')).toBe(true);
  });
});
