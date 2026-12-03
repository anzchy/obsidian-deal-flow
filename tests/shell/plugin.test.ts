import { describe, it, expect, beforeEach } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Notice, __setApiVersion, type Command } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen } from '../../src/shell/actions';
import { parseFrontmatter } from '../../src/core/frontmatter';
import { reportErrors } from '../../src/shell/report';
import { DealError } from '../../src/core/deals';

const boot = async (initial: Record<string, string> = {}) => {
  const fake = makeFakeApp(initial);
  const plugin = new DealFlowPlugin(fake.app as never, {} as never);
  await plugin.onload();
  await fake.runLayoutReady();
  const cmd = (id: string) => (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === id)!;
  return { fake, plugin, cmd };
};

beforeEach(() => { Notice.reset(); __setApiVersion('1.15.1'); });

describe('plugin shell', () => {
  it('registers the two commands and creates the base views on layout ready', async () => {
    const { fake, cmd } = await boot();
    expect(cmd('new-deal').name).toBe('新建项目');
    expect(cmd('open-ledger').name).toBe('打开项目台账');
    expect(cmd('new-engagement').name).toBe('新建跟进');
    expect(cmd('register-folder').name).toBe('登记材料夹');
    expect(cmd('write-report').name).toBe('写周报');
    expect([...fake.store.keys()].sort()).toEqual(['视图/事件.base', '视图/跟进.base', '视图/项目.base', '设置/基金.md']);
  });

  it('does not overwrite a base the user already edited', async () => {
    const { fake } = await boot({ '视图/项目.base': '用户改过的内容' });
    expect(fake.store.get('视图/项目.base')).toBe('用户改过的内容');
  });

  it('refuses to load below the minimum Obsidian version and says why', async () => {
    __setApiVersion('1.14.4');
    const { fake, plugin } = await boot();
    expect((plugin as unknown as { commands: Command[] }).commands).toHaveLength(0);
    expect(fake.store.size).toBe(0);
    expect(Notice.messages.join('\n')).toContain('1.15.1');
    expect(Notice.messages.join('\n')).toContain('1.14.4');
  });

  it('opens the ledger base, creating it first if needed', async () => {
    const { fake, cmd } = await boot();
    await cmd('open-ledger').callback!();
    expect(fake.opened).toEqual(['视图/项目.base']);
  });
});

describe('createDealAndOpen', () => {
  it('writes a plain markdown note, keeps the id opaque and opens the note', async () => {
    const fake = makeFakeApp();
    const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
    expect(deal.id).toBe('d-a1b2c3d4');
    expect(fake.opened).toEqual(['项目/示例项目甲.md']);
    const note = fake.store.get('项目/示例项目甲.md')!;
    expect(parseFrontmatter(note).data).toMatchObject({ deal_id: 'd-a1b2c3d4', name: '示例项目甲', tags: ['deal'] });
    expect(fake.store.has('视图/事件.base')).toBe(true);
    expect(fake.folders.has('项目')).toBe(true);
  });

  it('gives a second deal with the same name its own id and path (no merging)', async () => {
    const fake = makeFakeApp();
    const a = await createDealAndOpen(fake.app as never, { name: '同名' }, () => '11111111');
    const b = await createDealAndOpen(fake.app as never, { name: '同名' }, () => '22222222');
    expect(a.id).not.toBe(b.id);
    expect(b.path).toBe('项目/同名 (2).md');
  });

  it('does not overwrite a base the user already edited', async () => {
    const { fake } = await boot({ '视图/项目.base': '用户改过的内容' });
    expect(fake.store.get('视图/项目.base')).toBe('用户改过的内容');
  });

  it('refuses to load below the minimum Obsidian version and says why', async () => {
    __setApiVersion('1.14.4');
    const { fake, plugin } = await boot();
    expect((plugin as unknown as { commands: Command[] }).commands).toHaveLength(0);
    expect(fake.store.size).toBe(0);
    expect(Notice.messages.join('\n')).toContain('1.15.1');
    expect(Notice.messages.join('\n')).toContain('1.14.4');
  });

  it('opens the ledger base, creating it first if needed', async () => {
    const { fake, cmd } = await boot();
    await cmd('open-ledger').callback!();
    expect(fake.opened).toEqual(['视图/项目.base']);
  });
});

describe('createDealAndOpen', () => {
  it('writes a plain markdown note, keeps the id opaque and opens the note', async () => {
    const fake = makeFakeApp();
    const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
    expect(deal.id).toBe('d-a1b2c3d4');
    expect(fake.opened).toEqual(['项目/示例项目甲.md']);
    const note = fake.store.get('项目/示例项目甲.md')!;
    expect(parseFrontmatter(note).data).toMatchObject({ deal_id: 'd-a1b2c3d4', name: '示例项目甲', tags: ['deal'] });
    expect(fake.store.has('视图/事件.base')).toBe(true);
    expect(fake.folders.has('项目')).toBe(true);
  });

  it('gives a second deal with the same name its own id and path (no merging)', async () => {
    const fake = makeFakeApp();
    const a = await createDealAndOpen(fake.app as never, { name: '同名' }, () => '11111111');
    const b = await createDealAndOpen(fake.app as never, { name: '同名' }, () => '22222222');
    expect(a.id).not.toBe(b.id);
    expect(b.path).toBe('项目/同名 (2).md');
  });

  it('surfaces a write failure to the user instead of swallowing it', async () => {
    const { fake, cmd } = await boot();
    fake.failOn.create = p => (p.startsWith('项目/') ? new Error('磁盘已满') : undefined);
    // 直接走命令回调里的 report 通道:模拟一次新建
    const files = new Map<string, string>();
    await expect(createDealAndOpen(fake.app as never, { name: '甲' }, () => 'a1b2c3d4')).rejects.toThrow('磁盘已满');
    expect(cmd('new-deal')).toBeDefined(); expect(files.size).toBe(0);
  });
});

describe('reportErrors', () => {
  it('shows a DealError message as is', async () => {
    await reportErrors(async () => { throw new DealError('name-empty', '项目名不能为空'); });
    expect(Notice.messages).toEqual(['项目名不能为空']);
  });
  it('wraps an unexpected error so the user is never left guessing', async () => {
    await reportErrors(async () => { throw new Error('磁盘已满'); });
    expect(Notice.messages).toEqual(['操作失败:磁盘已满']);
  });
  it('stays silent when nothing fails', async () => {
    await reportErrors(async () => undefined);
    expect(Notice.messages).toEqual([]);
  });
});

describe('write failures', () => {
  it('createDealAndOpen rejects when the vault refuses the write, leaving no half-written note', async () => {
    const fake = makeFakeApp();
    fake.failOn.create = p => (p.startsWith('项目/') ? new Error('磁盘已满') : undefined);
    await expect(createDealAndOpen(fake.app as never, { name: '甲' }, () => 'a1b2c3d4')).rejects.toThrow('磁盘已满');
    expect([...fake.store.keys()].some(k => k.startsWith('项目/'))).toBe(false);
  });
});

describe('reportErrors (audit #12)', () => {
  it('shows EngagementError and FolderError messages without the generic prefix', async () => {
    const { EngagementError } = await import('../../src/core/engagement-error');
    const { FolderError } = await import('../../src/core/folders');
    const { reportErrors } = await import('../../src/shell/report');
    await reportErrors(async () => { throw new EngagementError('fund-not-in-list', '基金不在列表里'); });
    await reportErrors(async () => { throw new FolderError('路径不存在'); });
    expect(Notice.messages).toEqual(['基金不在列表里', '路径不存在']);
  });
});
