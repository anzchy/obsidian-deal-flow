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
    const handEdited = fake.store.get(deal.path)!.replace('tags: [deal]', 'tags: [deal]\n# 我的备注\nowner: 张三');
    fake.store.set(deal.path, handEdited);
    await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '主基金' }, () => '11111111', '2026-12-03');
    const after = fake.store.get(deal.path)!;
    expect(after).toContain('# 我的备注\nowner: 张三\n');
    expect(after).toContain('engagement_summary: [主基金 · 线索]');
  });
  it('a project note whose property area is not simple (nested property) is not touched; the engagement is still created (r3)', async () => {
    const { fake, deal } = await seed();
    const handEdited = fake.store.get(deal.path)!.replace('tags: [deal]', 'tags: [deal]\nowner:\n  name: 张三');
    fake.store.set(deal.path, handEdited);
    await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '主基金' }, () => '11111111', '2026-12-03');
    expect(fake.store.get(deal.path)).toBe(handEdited);
    expect([...fake.store.keys()].some(k => k.startsWith('跟进/'))).toBe(true);
  });
});

describe('createEngagementAndOpen: audit #4', () => {
  it('rolls back the new engagement note when patching the project note fails (no orphan)', async () => {
    const { fake, deal } = await seed();
    const before = [...fake.store.keys()].sort();
    const orig = fake.app.vault.process;
    fake.app.vault.process = async () => { throw new Error('项目笔记已被删除'); };
    await expect(createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '主基金' }, () => '11111111', '2026-12-03')).rejects.toThrow('项目笔记已被删除');
    fake.app.vault.process = orig;
    expect([...fake.store.keys()].sort()).toEqual(before);
  });

  it('two engagements created at the same time both end up in the summary', async () => {
    const { fake, deal } = await seed();
    fake.store.set('设置/基金.md', '---\nfunds: [主基金, 专项基金A]\n---\n');
    let n = 0; const rnd = () => String(20000000 + n++);
    await Promise.all([
      createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '主基金' }, rnd, '2026-12-03'),
      createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '专项基金A' }, rnd, '2026-12-03'),
    ]);
    expect(parseFrontmatter(fake.store.get(deal.path)!).data.engagement_summary).toHaveLength(2);
    expect([...fake.store.keys()].filter(k => k.startsWith('跟进/'))).toHaveLength(2);
  });

  it('reads live file contents, not a stale cache, when computing the summary', async () => {
    const { fake, deal } = await seed();
    fake.store.set('跟进/eng-99999999.md', '---\nengagement_id: eng-99999999\ndeal_id: ' + deal.id + '\nfund_id: 主基金\nstage: 初聊\noutcome:\nstarted: 2026-01-01\n---\n');
    fake.app.vault.cachedRead = async () => '过期的缓存内容';
    await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '主基金' }, () => '11111111', '2026-12-03');
    expect(parseFrontmatter(fake.store.get(deal.path)!).data.engagement_summary).toEqual(['主基金 · 初聊', '主基金 · 线索']);
  });
});

describe('scaffold races (audit #8)', () => {
  it('two ensureScaffold calls at once neither fail nor duplicate', async () => {
    const fake = makeFakeApp();
    await Promise.all([ensureScaffold(fake.app as never), ensureScaffold(fake.app as never), ensureScaffold(fake.app as never)]);
    expect([...fake.store.keys()].sort()).toEqual(['视图/事件.base', '视图/周报.base', '视图/已结束.base', '视图/超期未动.base', '视图/跟进.base', '视图/跟进看板.base', '视图/项目.base', '设置/基金.md'].sort());
  });
});
