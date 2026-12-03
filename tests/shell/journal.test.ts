import { describe, it, expect } from 'vitest';
import { makeFakeApp } from '../fakes/fake-app';
import { ensureScaffold, createDealAndOpen, saveReport } from '../../src/shell/actions';
import { recoverPending, JOURNAL_PATH } from '../../src/shell/journal';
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
  it('survives a corrupt journal without deleting anything else', async () => {
    const { fake, deal } = await seed();
    fake.store.set(JOURNAL_PATH, '不是 json');
    await recoverPending(fake.app as never);
    expect(fake.store.has(deal.path)).toBe(true);
  });
  it('never deletes a path outside 事件/ and 周报/ even if the journal lists it', async () => {
    const { fake, deal } = await seed();
    fake.store.set(JOURNAL_PATH, JSON.stringify({ created: [deal.path, '设置/基金.md'] }));
    await recoverPending(fake.app as never);
    expect(fake.store.has(deal.path)).toBe(true);
    expect(fake.store.has('设置/基金.md')).toBe(true);
  });
});
