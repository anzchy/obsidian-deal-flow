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
const V = (path: string) => BASE_SPECS.find(s => s.path === path)!.version;
/** 新 vault 启动后每个视图都按最新版记录 */
const ALL_RECORDED = Object.fromEntries(BASE_SPECS.map(s => [s.path, s.version]));
const RECORDED_EXCEPT = (path: string) => Object.fromEntries(BASE_SPECS.filter(s => s.path !== path).map(s => [s.path, s.version]));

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
    expect(parseBaseVersion(fake.store.get(PROJECT_BASE_PATH)!)).toBe(V(PROJECT_BASE_PATH));
    expect(parseBaseVersion(fake.store.get(ENGAGEMENT_BASE_PATH)!)).toBe(V(ENGAGEMENT_BASE_PATH));
    expect(parseBaseVersion(fake.store.get(EVENT_BASE_PATH)!)).toBe(V(EVENT_BASE_PATH));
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
    expect(diffEl!.all().map(l => l.text).join('\n')).toContain('+       - formula.parallel_status');
    expect(diffEl!.all().some(l => l.cls.split(' ').includes('add'))).toBe(true); // 新增行单独上色
    expect(fake.store.get(PROJECT_BASE_PATH)).toBe(OLD_V0_PROJECT_BASE);

    // 点击「更新」:先备份旧文件,再写新版
    actions().find('button', 'update')!.fire('click');
    await tick();
    expect(modal.opened).toBe(false);
    expect(fake.store.get(`${PROJECT_BASE_PATH}.bak`)).toBe(OLD_V0_PROJECT_BASE);
    expect(fake.store.get(PROJECT_BASE_PATH)).toContain('note.engagement_summary');
    expect(parseBaseVersion(fake.store.get(PROJECT_BASE_PATH)!)).toBe(V(PROJECT_BASE_PATH));
    expect(Notice.messages.join('\n')).toContain('项目.base.bak');
  });

  it('never overwrites an existing backup file when updating', async () => {
    const fake = makeFakeApp({
      [PROJECT_BASE_PATH]: OLD_V0_PROJECT_BASE,
      [`${PROJECT_BASE_PATH}.bak`]: '旧备份不要覆盖',
    });
    const { backupPath } = await updateBaseWithBackup(fake.app as never, PROJECT_BASE_PATH, latestContent(PROJECT_BASE_PATH), OLD_V0_PROJECT_BASE);
    expect(backupPath).toBe(`${PROJECT_BASE_PATH}.bak.2`);
    expect(fake.store.get(`${PROJECT_BASE_PATH}.bak`)).toBe('旧备份不要覆盖');
    expect(fake.store.get(`${PROJECT_BASE_PATH}.bak.2`)).toBe(OLD_V0_PROJECT_BASE);
    expect(parseBaseVersion(fake.store.get(PROJECT_BASE_PATH)!)).toBe(V(PROJECT_BASE_PATH));
  });

  it('leaves the original .base untouched if creating the backup fails', async () => {
    const fake = makeFakeApp({ [PROJECT_BASE_PATH]: OLD_V0_PROJECT_BASE });
    fake.failOn.create = p => (p.endsWith('.bak') ? new Error('磁盘已满') : undefined);
    await expect(updateBaseWithBackup(fake.app as never, PROJECT_BASE_PATH, latestContent(PROJECT_BASE_PATH), OLD_V0_PROJECT_BASE)).rejects.toThrow('磁盘已满');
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
    expect(parseBaseVersion(fake.store.get(PROJECT_BASE_PATH)!)).toBe(V(PROJECT_BASE_PATH));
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
    // 保留记录只含被保留的那个视图;启动时认领的 baseVersions 只含带标记的另外两个(旧的项目.base 没有标记,不能被认领成新版)
    expect(savedData).toEqual({
      author: '作者甲',
      dismissedBaseVersions: { [PROJECT_BASE_PATH]: V(PROJECT_BASE_PATH) },
      baseVersions: RECORDED_EXCEPT(PROJECT_BASE_PATH),
    });

    // 模拟重启:同一版本不再提示
    Modal.instances.length = 0;
    await boot(Object.fromEntries(fake.store.entries()), savedData);
    expect(Modal.instances).toHaveLength(0);
    expect(fake.store.get(PROJECT_BASE_PATH)).toBe(OLD_V0_PROJECT_BASE);
  });
});

describe('updating a .base never overwrites content that was not backed up (TOCTOU, #33 H1)', () => {
  const latest = () => latestContent(PROJECT_BASE_PATH);

  it('refuses when the file changed after the prompt was shown: no backup, no write', async () => {
    const edited = OLD_V0_PROJECT_BASE + '      - note.edited_after_prompt\n';
    const fake = makeFakeApp({ [PROJECT_BASE_PATH]: edited });
    // 弹窗展示的是 OLD_V0(modified=false);点「更新」之前用户改了文件,不会再走「你改过它」的确认
    await expect(updateBaseWithBackup(fake.app as never, PROJECT_BASE_PATH, latest(), OLD_V0_PROJECT_BASE)).rejects.toThrow('被改动过');
    expect(fake.store.get(PROJECT_BASE_PATH)).toBe(edited);
    expect([...fake.store.keys()].some(k => k.includes('.bak'))).toBe(false);
  });

  it('never downgrades a file that was upgraded meanwhile (e.g. by sync)', async () => {
    const newer = '# deal-flow-base-version: 2\n' + OLD_V0_PROJECT_BASE;
    const fake = makeFakeApp({ [PROJECT_BASE_PATH]: newer });
    await expect(updateBaseWithBackup(fake.app as never, PROJECT_BASE_PATH, latest(), OLD_V0_PROJECT_BASE)).rejects.toThrow();
    expect(fake.store.get(PROJECT_BASE_PATH)).toBe(newer);
  });

  it('keeps the current content when the file changes between the backup and the write, and removes the stale backup', async () => {
    const fake = makeFakeApp({ [PROJECT_BASE_PATH]: OLD_V0_PROJECT_BASE });
    const realCreate = fake.app.vault.create.bind(fake.app.vault);
    // 备份建好的那一刻,文件被别处改了
    fake.app.vault.create = (async (path: string, content: string) => {
      const f = await realCreate(path, content);
      if (path.endsWith('.bak')) fake.store.set(PROJECT_BASE_PATH, OLD_V0_PROJECT_BASE + '      - note.changed_during_update\n');
      return f;
    }) as never;
    await expect(updateBaseWithBackup(fake.app as never, PROJECT_BASE_PATH, latest(), OLD_V0_PROJECT_BASE)).rejects.toThrow('被改动过');
    expect(fake.store.get(PROJECT_BASE_PATH)).toContain('note.changed_during_update');
    expect(fake.store.has(`${PROJECT_BASE_PATH}.bak`)).toBe(false);
  });

  it('updates normally when nothing changed in between', async () => {
    const fake = makeFakeApp({ [PROJECT_BASE_PATH]: OLD_V0_PROJECT_BASE });
    const { backupPath } = await updateBaseWithBackup(fake.app as never, PROJECT_BASE_PATH, latest(), OLD_V0_PROJECT_BASE);
    expect(fake.store.get(backupPath)).toBe(OLD_V0_PROJECT_BASE);
    expect(fake.store.get(PROJECT_BASE_PATH)).toBe(latest());
  });
});

describe('several outdated files are handled one by one (#33 M2)', () => {
  it('lists each old file in turn, and keeping one does not suppress the next or touch any file', async () => {
    const { fake, plugin } = await boot({
      [PROJECT_BASE_PATH]: OLD_V0_PROJECT_BASE,
      [ENGAGEMENT_BASE_PATH]: '# 用户自己的跟进视图\nfilters: {}\n',
      [EVENT_BASE_PATH]: latestContent(EVENT_BASE_PATH),
    });
    const modal = Modal.instances[0] as unknown as { opened: boolean; contentEl: FakeEl };
    expect(modal.opened).toBe(true);
    const titles = () => modal.contentEl.find('h3')!.text;
    expect(titles()).toContain('(1/2)');
    const first = modal.contentEl.find('div', 'deal-flow-base-meta')!.text;
    modal.contentEl.find('div', 'deal-flow-actions')!.find('button', 'keep')!.fire('click'); await tick();
    expect(titles()).toContain('(2/2)');
    expect(modal.contentEl.find('div', 'deal-flow-base-meta')!.text).not.toBe(first);
    // 只记下被保留的那一个;另一个文件的记录不受影响;没有任何文件被改
    const kept = ((await plugin.loadData()) as { dismissedBaseVersions: Record<string, number> }).dismissedBaseVersions;
    expect(Object.keys(kept)).toHaveLength(1);
    expect(fake.store.get(PROJECT_BASE_PATH)).toBe(OLD_V0_PROJECT_BASE);
    expect(fake.store.get(ENGAGEMENT_BASE_PATH)).toBe('# 用户自己的跟进视图\nfilters: {}\n');
  });
});

describe('plugin data writes are serialized (#33 L3)', () => {
  it('two concurrent read-modify-writes keep both fields instead of the last one overwriting the first', async () => {
    const { plugin } = await boot();
    const p = plugin as unknown as { patchData: (fn: (b: Record<string, unknown>) => Record<string, unknown>) => Promise<void> };
    await Promise.all([
      p.patchData(b => ({ ...b, author: '作者甲' })),
      p.patchData(b => ({ ...b, dismissedBaseVersions: { '视图/项目.base': 1 } })),
    ]);
    expect(await plugin.loadData()).toMatchObject({ author: '作者甲', dismissedBaseVersions: { '视图/项目.base': 1 } });
  });
  it('a failing write does not block the next one', async () => {
    const { plugin } = await boot();
    const p = plugin as unknown as { patchData: (fn: (b: Record<string, unknown>) => Record<string, unknown>) => Promise<void> };
    await expect(p.patchData(() => { throw new Error('boom'); })).rejects.toThrow('boom');
    await p.patchData(b => ({ ...b, author: '作者乙' }));
    expect(await plugin.loadData()).toMatchObject({ author: '作者乙' });
  });
});

describe('plugin records each view version so Obsidian rewriting the file cannot cause a false prompt (real-device B9)', () => {
  const REWRITTEN_BY_OBSIDIAN = `filters:\n  and:\n    - file.hasTag("deal")\nviews:\n  - type: table\n    name: 项目\n    order:\n      - file.name\n      - deal_id\n      - engagement_summary\n`;

  it('records the version of every freshly generated view at startup', async () => {
    const { plugin } = await boot();
    expect(await plugin.loadData()).toMatchObject({
      baseVersions: ALL_RECORDED,
    });
  });

  it('does not prompt after the Bases editor rewrote a view and dropped the first-line marker', async () => {
    const { fake, plugin } = await boot();
    const data = await plugin.loadData();
    // 模拟 Bases 编辑器保存:首行注释没了,属性写法被规范化
    fake.store.set(PROJECT_BASE_PATH, REWRITTEN_BY_OBSIDIAN);
    Modal.instances.length = 0;
    await boot(Object.fromEntries(fake.store.entries()), data);
    expect(Modal.instances).toHaveLength(0);
    expect(fake.store.get(PROJECT_BASE_PATH)).toBe(REWRITTEN_BY_OBSIDIAN); // 一个字节都没动
  });

  it('records the new version after a successful update, so a later rewrite is not mistaken for an old version', async () => {
    const { fake, plugin } = await boot({
      [PROJECT_BASE_PATH]: OLD_V0_PROJECT_BASE,
      [ENGAGEMENT_BASE_PATH]: latestContent(ENGAGEMENT_BASE_PATH),
      [EVENT_BASE_PATH]: latestContent(EVENT_BASE_PATH),
    });
    const modal = Modal.instances[0] as unknown as { contentEl: FakeEl };
    modal.contentEl.find('div', 'deal-flow-actions')!.find('button', 'update')!.fire('click'); await tick();
    expect(parseBaseVersion(fake.store.get(PROJECT_BASE_PATH)!)).toBe(V(PROJECT_BASE_PATH));
    const data = await plugin.loadData();
    expect(data).toMatchObject({ baseVersions: { [PROJECT_BASE_PATH]: V(PROJECT_BASE_PATH) } });
    fake.store.set(PROJECT_BASE_PATH, REWRITTEN_BY_OBSIDIAN);
    Modal.instances.length = 0;
    await boot(Object.fromEntries(fake.store.entries()), data);
    expect(Modal.instances).toHaveLength(0);
  });

  it('still prompts for a genuinely old file that has no record (nothing recorded for it)', async () => {
    const { plugin } = await boot({ [PROJECT_BASE_PATH]: OLD_V0_PROJECT_BASE });
    expect(Modal.instances).toHaveLength(1);
    const recorded = ((await plugin.loadData()) as { baseVersions?: Record<string, number> }).baseVersions ?? {};
    expect(recorded[PROJECT_BASE_PATH]).toBeUndefined(); // 旧文件没有标记,不能被认领成新版
  });

  it('keeps the remembered author and the dismissed choices when it adds the records', async () => {
    const { plugin } = await boot({}, { author: '作者甲', dismissedBaseVersions: { '视图/别的.base': 1 } });
    expect(await plugin.loadData()).toEqual({
      author: '作者甲',
      dismissedBaseVersions: { '视图/别的.base': 1 },
      baseVersions: ALL_RECORDED,
    });
  });

  it('restoring an old backup clears the stale record, so the next Bases edit does not hide the update prompt (audit M2)', async () => {
    const { fake, plugin } = await boot();               // 新建 vault:三个视图 v1 并已记录
    expect(await plugin.loadData()).toMatchObject({ baseVersions: { [PROJECT_BASE_PATH]: V(PROJECT_BASE_PATH) } });
    // 用户把 项目.base 换回原样旧版,然后重启:提示 0 → 1,点「稍后」(什么都不记)
    fake.store.set(PROJECT_BASE_PATH, OLD_V0_PROJECT_BASE);
    Modal.instances.length = 0;
    const data = await plugin.loadData();
    const second = await boot(Object.fromEntries(fake.store.entries()), data);
    expect(Modal.instances).toHaveLength(1);
    const recorded = ((await second.plugin.loadData()) as { baseVersions: Record<string, number> }).baseVersions;
    expect(recorded[PROJECT_BASE_PATH]).toBeUndefined();   // 残留的 1 已被清除
    // 之后用户在 Bases 界面改了这份旧文件(标记与原样都没了),再重启:仍然要提示,不能被当成新版
    fake.store.set(PROJECT_BASE_PATH, 'filters:\n  and:\n    - file.hasTag("deal")\nviews:\n  - type: table\n    name: 项目\n    order:\n      - file.name\n      - deal_id\n');
    Modal.instances.length = 0;
    await boot(Object.fromEntries(fake.store.entries()), await second.plugin.loadData());
    expect(Modal.instances).toHaveLength(1);
  });
});

describe('paired: the same Bases-rewritten v1 项目.base, untouched vs changed in meaning (r4)', () => {
  // 第 1 版的项目表被 Obsidian 的 Bases 重写过:首行版本注释没了,列里的 note.xxx 写成 xxx
  const spec = BASE_SPECS.find(s => s.path === PROJECT_BASE_PATH)!;
  const REWRITTEN_V1 = spec.historical[1]![0]!.replace(/^#.*\n/, '').replace(/ {6}- note\./g, '      - ');
  const CHANGED = REWRITTEN_V1.replace('      - aliases\n', '      - sector\n'); // 换了一列
  const files = (project: string) => ({ [PROJECT_BASE_PATH]: project, [ENGAGEMENT_BASE_PATH]: latestContent(ENGAGEMENT_BASE_PATH), [EVENT_BASE_PATH]: latestContent(EVENT_BASE_PATH) });
  const data = { baseVersions: { ...ALL_RECORDED, [PROJECT_BASE_PATH]: 1 } };
  const updateButton = (m: { contentEl: FakeEl }) => m.contentEl.find('div', 'deal-flow-actions')!.find('button', 'update')!;

  it('the fixture really is a rewrite (no marker, bytes differ from the v1 template)', () => {
    expect(parseBaseVersion(REWRITTEN_V1)).toBe(0);
    expect(REWRITTEN_V1).not.toBe(spec.historical[1]![0]);
    expect(CHANGED).not.toBe(REWRITTEN_V1);
  });

  it('untouched: one click on 「更新」 backs it up and updates, no 「你改过它」', async () => {
    const { fake } = await boot(files(REWRITTEN_V1), data);
    expect(Modal.instances).toHaveLength(1);
    const modal = Modal.instances[0] as unknown as { opened: boolean; contentEl: FakeEl };
    expect(modal.contentEl.find('div', 'deal-flow-warn')).toBeUndefined();
    updateButton(modal).fire('click');
    await tick();
    expect(modal.opened).toBe(false);
    expect(fake.store.get(`${PROJECT_BASE_PATH}.bak`)).toBe(REWRITTEN_V1);
    expect(parseBaseVersion(fake.store.get(PROJECT_BASE_PATH)!)).toBe(V(PROJECT_BASE_PATH));
  });

  it('changed in meaning: 「你改过它」, the first click only asks again — file untouched, no .bak yet', async () => {
    const { fake } = await boot(files(CHANGED), data);
    expect(Modal.instances).toHaveLength(1);
    const modal = Modal.instances[0] as unknown as { opened: boolean; contentEl: FakeEl };
    expect(modal.contentEl.find('div', 'deal-flow-warn')!.text).toContain('你改过它');
    updateButton(modal).fire('click');
    await tick();
    expect(modal.opened).toBe(true);
    expect(fake.store.get(PROJECT_BASE_PATH)).toBe(CHANGED);
    expect([...fake.store.keys()].some(k => k.includes('.bak'))).toBe(false);
    expect(updateButton(modal).text).toBe('确认更新');
  });
});
