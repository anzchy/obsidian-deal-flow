import { describe, it, expect } from 'vitest';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen, createEngagementAndOpen, ensureScaffold } from '../../src/shell/actions';
import { parseFrontmatter } from '../../src/core/frontmatter';
import { EngagementError } from '../../src/core/engagements';

const seed = async () => {
  const fake = makeFakeApp();
  await ensureScaffold(fake.app as never);
  const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  fake.opened.length = 0;
  return { fake, deal };
};

describe('createEngagementAndOpen', () => {
  it('writes an independent flat note at 线索 and shows it on the project row', async () => {
    const { fake, deal } = await seed();
    const { engagement } = await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '主基金' }, () => '11111111', '2026-12-03');
    const note = fake.store.get(engagement.path)!;
    expect(engagement.path).toBe('跟进/eng-11111111.md');
    expect(parseFrontmatter(note).data).toMatchObject({ engagement_id: 'eng-11111111', deal_id: deal.id, fund_id: '主基金', stage: '线索', started: '2026-12-03' });
    expect(parseFrontmatter(fake.store.get(deal.path)!).data.engagement_summary).toEqual(['主基金 · 线索']);
    expect(fake.opened).toEqual([deal.path]);
  });

  it('keeps several engagements on one deal', async () => {
    const { fake, deal } = await seed();
    fake.store.set('设置/基金.md', '---\nfunds: [主基金, 专项基金A]\n---\n');
    await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '主基金' }, () => '11111111', '2026-12-03');
    await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '专项基金A' }, () => '22222222', '2026-12-03');
    expect(parseFrontmatter(fake.store.get(deal.path)!).data.engagement_summary).toEqual(['主基金 · 线索', '专项基金A · 线索']);
    expect([...fake.store.keys()].filter(k => k.startsWith('跟进/'))).toHaveLength(2);
  });

  it('rejects a fund that is not in the list and writes nothing', async () => {
    const { fake, deal } = await seed();
    const before = new Map(fake.store);
    await expect(createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '随便写的基金' }, () => '11111111', '2026-12-03'))
      .rejects.toBeInstanceOf(EngagementError);
    expect(new Map(fake.store)).toEqual(before);
  });

  it('edits only the summary line of a project note the user has hand-edited', async () => {
    const { fake, deal } = await seed();
    const handEdited = fake.store.get(deal.path)!.replace('tags: [deal]', 'tags: [deal]\n# 我的备注\nowner:\n  name: 张三\n');
    fake.store.set(deal.path, handEdited);
    await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '主基金' }, () => '11111111', '2026-12-03');
    const after = fake.store.get(deal.path)!;
    expect(after).toContain('# 我的备注\nowner:\n  name: 张三\n');
    expect(after).toContain('engagement_summary: [主基金 · 线索]');
  });
});
