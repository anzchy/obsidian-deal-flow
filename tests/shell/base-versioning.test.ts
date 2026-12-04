import { describe, it, expect, beforeEach } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Modal, Notice, type FakeEl } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { BASE_SPECS, ENGAGEMENT_BASE_PATH, EVENT_BASE_PATH, PROJECT_BASE_PATH, parseBaseVersion } from '../../src/core/bases';
import { updateBaseWithBackup } from '../../src/shell/actions';

const OLD_V0_PROJECT_BASE = `filters:
  and:
    - file.hasTag("deal")
views:
  - type: table
    name: 项目
    order:
      - file.name
      - note.deal_id
      - note.aliases
`;

const tick = () => new Promise(r => setTimeout(r, 15));

const latestContent = (path: string) => BASE_SPECS.find(s => s.path === path)!.content;

const boot = async (initial: Record<string, string> = {}, initialData: unknown = null) => {
  const fake = makeFakeApp(initial);
  const plugin = new DealFlowPlugin(fake.app as never, {} as never);
  if (initialData !== null) await plugin.saveData(initialData);
  await plugin.onload();
  await fake.runLayoutReady();
  await tick();
  return { fake, plugin };
};

beforeEach(() => { Notice.reset(); Modal.instances.length = 0; });

describe('base template versioning on startup (#33)', () => {
  it('does not prompt on a fresh vault where scaffold creates latest versions', async () => {
    const { fake } = await boot();
    expect(Modal.instances).toHaveLength(0);
    expect(parseBaseVersion(fake.store.get(PROJECT_BASE_PATH)!)).toBe(1);
    expect(parseBaseVersion(fake.store.get(ENGAGEMENT_BASE_PATH)!)).toBe(1);
    expect(parseBaseVersion(fake.store.get(EVENT_BASE_PATH)!)).toBe(1);
  });

  it('prompts without modifying a single byte when an old version 0 项目.base exists, supports diff and backup-then-update', async () => {
    const { fake } = await boot({
      [PROJECT_BASE_PATH]: OLD_V0_PROJECT_BASE,
      [ENGAGEMENT_BASE_PATH]: latestContent(ENGAGEMENT_BASE_PATH),
      [EVENT_BASE_PATH]: latestContent(EVENT_BASE_PATH),
    });

    // 没有用户确认时一个字节都不变
    expect(fake.store.get(PROJECT_BASE_PATH)).toBe(OLD_V0_PROJECT_BASE);
    expect(Modal.instances).toHaveLength(1);

    const modal = Modal.instances[0] as unknown as { opened: boolean; contentEl: FakeEl };
    expect(modal.opened).toBe(true);
    expect(modal.contentEl.find('div', 'deal-flow-base-whatsnew')!.text).toContain('engagement_summary');
    expect(modal.contentEl.find('div', 'deal-flow-warn')).toBeUndefined();

    // 查看差异
    const actions = () => modal.contentEl.find('div', 'deal-flow-actions')!;
    actions().find('button', 'diff')!.fire('click');
    const diffEl = modal.contentEl.find('pre', 'deal-flow-diff');
    expect(diffEl).toBeDefined();
    expect(diffEl!.all().map(l => l.text).join('\n')).toContain('+       - note.engagement_summary');
    expect(diffEl!.all().some(l => l.cls.split(' ').includes('add'))).toBe(true); // 新增行单独上色
    expect(fake.store.get(PROJECT_BASE_PATH)).toBe(OLD_V0_PROJECT_BASE);

    // 点击「更新」:先备份旧文件,再写新版
    actions().find('button', 'update')!.fire('click');
    await tick();
    expect(modal.opened).toBe(false);
    expect(fake.store.get(`${PROJECT_BASE_PATH}.bak`)).toBe(OLD_V0_PROJECT_BASE);
    expect(fake.store.get(PROJECT_BASE_PATH)).toContain('note.engagement_summary');
    expect(parseBaseVersion(fake.store.get(PROJECT_BASE_PATH)!)).toBe(1);
    expect(Notice.messages.join('\n')).toContain('项目.base.bak');
  });

  it('never overwrites an existing backup file when updating', async () => {
    const fake = makeFakeApp({
      [PROJECT_BASE_PATH]: OLD_V0_PROJECT_BASE,
      [`${PROJECT_BASE_PATH}.bak`]: '旧备份不要覆盖',
    });
    const { backupPath } = await updateBaseWithBackup(fake.app as never, PROJECT_BASE_PATH, latestContent(PROJECT_BASE_PATH));
    expect(backupPath).toBe(`${PROJECT_BASE_PATH}.bak.2`);
    expect(fake.store.get(`${PROJECT_BASE_PATH}.bak`)).toBe('旧备份不要覆盖');
    expect(fake.store.get(`${PROJECT_BASE_PATH}.bak.2`)).toBe(OLD_V0_PROJECT_BASE);
    expect(parseBaseVersion(fake.store.get(PROJECT_BASE_PATH)!)).toBe(1);
  });

  it('leaves the original .base untouched if creating the backup fails', async () => {
    const fake = makeFakeApp({ [PROJECT_BASE_PATH]: OLD_V0_PROJECT_BASE });
    fake.failOn.create = p => (p.endsWith('.bak') ? new Error('磁盘已满') : undefined);
    await expect(updateBaseWithBackup(fake.app as never, PROJECT_BASE_PATH, latestContent(PROJECT_BASE_PATH))).rejects.toThrow('磁盘已满');
    expect(fake.store.get(PROJECT_BASE_PATH)).toBe(OLD_V0_PROJECT_BASE);
  });

  it('warns "你改过它" and requires a second confirmation before updating a user-edited .base', async () => {
    const customBase = OLD_V0_PROJECT_BASE + '      - note.my_custom_col\n';
    const { fake } = await boot({
      [PROJECT_BASE_PATH]: customBase,
      [ENGAGEMENT_BASE_PATH]: latestContent(ENGAGEMENT_BASE_PATH),
      [EVENT_BASE_PATH]: latestContent(EVENT_BASE_PATH),
    });

    expect(Modal.instances).toHaveLength(1);
    const modal = Modal.instances[0] as unknown as { opened: boolean; contentEl: FakeEl };
    expect(modal.contentEl.find('div', 'deal-flow-warn')!.text).toContain('你改过它');

    // 第一次点「更新」:只进入二次确认,绝不修改原文件也不创建备份
    modal.contentEl.find('div', 'deal-flow-actions')!.find('button', 'update')!.fire('click');
    await tick();
    expect(modal.opened).toBe(true);
    expect(fake.store.get(PROJECT_BASE_PATH)).toBe(customBase);
    expect(fake.store.has(`${PROJECT_BASE_PATH}.bak`)).toBe(false);
    expect(modal.contentEl.find('div', 'deal-flow-confirm')!.text).toContain('你改过它');
    expect(modal.contentEl.find('div', 'deal-flow-actions')!.find('button', 'update')!.text).toBe('确认更新');

    // 第二次点「确认更新」:备份用户改过的版本再写新版
    modal.contentEl.find('div', 'deal-flow-actions')!.find('button', 'update')!.fire('click');
    await tick();
    expect(modal.opened).toBe(false);
    expect(fake.store.get(`${PROJECT_BASE_PATH}.bak`)).toBe(customBase);
    expect(parseBaseVersion(fake.store.get(PROJECT_BASE_PATH)!)).toBe(1);
  });

  it('remembers "保留我的版本" without overwriting other plugin data and stops prompting for the same version', async () => {
    const initialFiles = {
      [PROJECT_BASE_PATH]: OLD_V0_PROJECT_BASE,
      [ENGAGEMENT_BASE_PATH]: latestContent(ENGAGEMENT_BASE_PATH),
      [EVENT_BASE_PATH]: latestContent(EVENT_BASE_PATH),
    };
    const { fake, plugin } = await boot(initialFiles, { author: '作者甲' });
    expect(Modal.instances).toHaveLength(1);
    const modal = Modal.instances[0] as unknown as { opened: boolean; contentEl: FakeEl };
    modal.contentEl.find('div', 'deal-flow-actions')!.find('button', 'keep')!.fire('click');
    await tick();

    expect(modal.opened).toBe(false);
    expect(fake.store.get(PROJECT_BASE_PATH)).toBe(OLD_V0_PROJECT_BASE);
    const savedData = await plugin.loadData();
    expect(savedData).toEqual({ author: '作者甲', dismissedBaseVersions: { [PROJECT_BASE_PATH]: 1 } });

    // 模拟重启:同一版本不再提示
    Modal.instances.length = 0;
    await boot(Object.fromEntries(fake.store.entries()), savedData);
    expect(Modal.instances).toHaveLength(0);
    expect(fake.store.get(PROJECT_BASE_PATH)).toBe(OLD_V0_PROJECT_BASE);
  });
});
