import { describe, it, expect, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import DealFlowPlugin from '../../src/main';
import { Modal, Notice, type Command, type FakeEl } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { BASE_SPECS, EVENT_BASE_PATH, findOutdatedBases, parseBaseVersion } from '../../src/core/bases';

// v0.0.6 真机 r3(PR #92 的 #14/#15):Obsidian 1.15.1 里停用再启用两轮,都没看到「事件.base」的更新提示,
// 项目页内嵌时间线缺「原因」列。下面的视图原文逐字取自那次冻结的虚构真机视图(sha256 固定,见第一条用例)。
// 「检查视图更新」命令给用户一个可靠的重试入口;启动时的自动提示保留。数据虚构。

const FROZEN = 'filters:\n  and:\n    - file.inFolder("事件")\n    - deal_id == this.deal_id\nviews:\n  - type: table\n    name: 时间线\n    order:\n      - file.name\n      - day\n      - type\n      - author\n      - source\n';
const FROZEN_SHA256 = '6f4e2132790e862ab6a76587f3d0482f047db077b7db6757ca3cfa637364b8f7';
const USER_EDIT = `${FROZEN}    sort:\n      - property: day\n        direction: DESC\n`;

const tick = () => new Promise(r => setTimeout(r, 15));
const CMD = 'check-base-updates';

/** 其余受管视图都是当前版;事件.base 是冻结的真机视图;插件数据里已登记版本 1(与真机一致)。 */
const boot = async (eventBase: string = FROZEN, data: Record<string, unknown> = { baseVersions: { [EVENT_BASE_PATH]: 1 } }, before?: (fake: ReturnType<typeof makeFakeApp>) => void) => {
  const initial: Record<string, string> = { '设置/基金.md': '---\nfunds: []\n---\n' };
  for (const s of BASE_SPECS) initial[s.path] = s.content;
  initial[EVENT_BASE_PATH] = eventBase;
  const fake = makeFakeApp(initial);
  before?.(fake);
  const plugin = new DealFlowPlugin(fake.app as never, {} as never);
  await plugin.saveData(data);
  await plugin.onload();
  await fake.runLayoutReady();
  await tick();
  const command = () => (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === CMD);
  const run = async (): Promise<void> => { await command()!.callback!(); await tick(); };
  return { fake, plugin, command, run };
};

type ModalLike = { contentEl: FakeEl; opened: boolean; close(): void };
const openModals = () => (Modal.instances as unknown as ModalLike[]).filter(m => m.opened);
const text = (m: ModalLike) => m.contentEl.all().map(e => e.text).join('\n');
const button = (m: ModalLike, cls: string) =>
  (cls === 'later' ? m.contentEl.find('div', 'df-foot')! : m.contentEl.find('div', 'deal-flow-actions')!).find('button', cls)!;
const click = async (m: ModalLike, cls: string) => { button(m, cls).fire('click'); await tick(); };
const snapshot = (fake: ReturnType<typeof makeFakeApp>) => new Map(fake.store);

beforeEach(() => { Notice.reset(); Modal.instances.length = 0; });

describe('the frozen r3 事件.base (VIEW-12)', () => {
  it('is the frozen device view byte for byte, and the pure check sees v1 → v2, not modified', () => {
    expect(createHash('sha256').update(FROZEN, 'utf8').digest('hex')).toBe(FROZEN_SHA256);
    for (const recorded of [{ [EVENT_BASE_PATH]: 1 }, {}]) {
      const [u, ...rest] = findOutdatedBases(new Map([[EVENT_BASE_PATH, FROZEN]]), {}, BASE_SPECS, recorded);
      expect(rest).toEqual([]);
      expect(u).toMatchObject({ path: EVENT_BASE_PATH, currentVersion: 1, latestVersion: 2, modified: false });
    }
  });

  it('start-up still prompts by itself, and nothing is written before a choice', async () => {
    const { fake } = await boot();
    expect(fake.store.get(EVENT_BASE_PATH)).toBe(FROZEN);
    expect(openModals()).toHaveLength(1);
    expect(text(openModals()[0]!)).toContain('版本 1 → 2');
    expect(text(openModals()[0]!)).toContain('原因');
    expect(text(openModals()[0]!)).not.toContain('你改过它');
  });
});

describe('「检查视图更新」command', () => {
  it('is registered under that name', async () => {
    const { command } = await boot();
    expect(command()?.name).toBe('检查视图更新');
  });

  it('after 「稍后」 the command reliably shows the same prompt again; cancelling writes nothing', async () => {
    const { fake, plugin, run } = await boot();
    const before = snapshot(fake);
    const dataBefore = JSON.stringify(await plugin.loadData());
    await click(openModals()[0]!, 'later');
    expect(openModals()).toHaveLength(0);
    for (let i = 0; i < 2; i++) {
      await run();
      expect(openModals()).toHaveLength(1);
      const m = openModals()[0]!;
      expect(text(m)).toContain('文件:视图/事件.base · 当前 v1 → 最新 v2');
      await click(m, 'diff');
      expect(m.contentEl.find('pre', 'deal-flow-diff')!.all().some(e => e.text === '+       - note.reason')).toBe(true);
      await click(m, 'later');
    }
    expect(snapshot(fake)).toEqual(before);
    expect([...fake.store.keys()].some(k => k.endsWith('.bak'))).toBe(false);
    expect(JSON.stringify(await plugin.loadData())).toBe(dataBefore);
  });

  it('closing the dialog by Esc / the close button also lets the command reopen it', async () => {
    const { run } = await boot();
    openModals()[0]!.close();
    await run();
    expect(openModals()).toHaveLength(1);
  });

  it('while the prompt is open, the command does not stack a second one and says so', async () => {
    const { run } = await boot();
    Notice.reset();
    await run();
    expect(openModals()).toHaveLength(1);
    expect(Modal.instances).toHaveLength(1);
    expect(Notice.messages.join('\n')).toMatch(/已经打开/);
  });

  it('two quick runs of the command open exactly one prompt', async () => {
    const { command } = await boot();
    openModals()[0]!.close();
    Notice.reset();
    await Promise.all([command()!.callback!(), command()!.callback!()]);
    await tick();
    expect(openModals()).toHaveLength(1);
  });

  it('update from the command: same-folder backup keeps the old bytes exactly, v2 has the 原因 column, and a re-check says up to date', async () => {
    const { fake, plugin, run } = await boot();
    await click(openModals()[0]!, 'later');
    await run();
    await click(openModals()[0]!, 'update');
    const bak = fake.store.get(`${EVENT_BASE_PATH}.bak`)!;
    expect(createHash('sha256').update(bak, 'utf8').digest('hex')).toBe(FROZEN_SHA256);
    const now = fake.store.get(EVENT_BASE_PATH)!;
    expect(parseBaseVersion(now)).toBe(2);
    expect(now).toContain('- note.reason');
    expect(now).toBe(BASE_SPECS.find(s => s.path === EVENT_BASE_PATH)!.content);
    expect(openModals()).toHaveLength(0);
    expect(((await plugin.loadData()) as { baseVersions: Record<string, number> }).baseVersions[EVENT_BASE_PATH]).toBe(2);
    // 重入:再查一次与再启动一次都不再提示,也不再写
    const after = snapshot(fake);
    Notice.reset();
    await run();
    expect(openModals()).toHaveLength(0);
    expect(Notice.messages.join('\n')).toMatch(/都是最新版/);
    const again = new DealFlowPlugin(fake.app as never, {} as never);
    await again.saveData(await plugin.loadData());
    await again.onload();
    await fake.runLayoutReady();
    await tick();
    expect(openModals()).toHaveLength(0);
    expect(snapshot(fake)).toEqual(after);
  });

  it('respects 「保留我的版本」: the command does not offer that version again and says why', async () => {
    const { fake, run } = await boot();
    await click(openModals()[0]!, 'keep');
    Notice.reset();
    await run();
    expect(openModals()).toHaveLength(0);
    const msg = Notice.messages.join('\n');
    expect(msg).toContain('事件.base');
    expect(msg).toMatch(/保留/);
    expect(fake.store.get(EVENT_BASE_PATH)).toBe(FROZEN);
  });

  it('a hand-edited copy still needs the second confirmation; cancelling between the two writes nothing', async () => {
    const { fake, run } = await boot(USER_EDIT, {});
    const m0 = openModals()[0]!;
    expect(text(m0)).toContain('你改过它');
    await click(m0, 'later');
    await run();
    const m = openModals()[0]!;
    await click(m, 'update');
    expect(m.contentEl.find('div', 'deal-flow-confirm')).toBeDefined();
    expect(fake.store.get(EVENT_BASE_PATH)).toBe(USER_EDIT);
    await click(m, 'later');
    expect(fake.store.get(EVENT_BASE_PATH)).toBe(USER_EDIT);
    expect(fake.store.has(`${EVENT_BASE_PATH}.bak`)).toBe(false);
    await run();
    const m2 = openModals()[0]!;
    await click(m2, 'update');
    await click(m2, 'update');
    expect(fake.store.get(`${EVENT_BASE_PATH}.bak`)).toBe(USER_EDIT);
    expect(parseBaseVersion(fake.store.get(EVENT_BASE_PATH)!)).toBe(2);
  });

  it('if reading the views fails, the command says so and can be retried', async () => {
    const { fake, run } = await boot();
    openModals()[0]!.close();
    const read = fake.app.vault.read;
    fake.app.vault.read = async () => { throw new Error('磁盘暂时读不了'); };
    Notice.reset();
    await run();
    expect(openModals()).toHaveLength(0);
    expect(Notice.messages.join('\n')).toMatch(/检查视图更新失败.*磁盘暂时读不了/);
    fake.app.vault.read = read;
    await run();
    expect(openModals()).toHaveLength(1);
  });

  it('nothing outdated: the command says all views are current, while start-up stays silent', async () => {
    const current = BASE_SPECS.find(s => s.path === EVENT_BASE_PATH)!.content;
    const { run } = await boot(current, {});
    expect(openModals()).toHaveLength(0);
    expect(Notice.messages.filter(m => /视图/.test(m))).toEqual([]);
    await run();
    expect(openModals()).toHaveLength(0);
    expect(Notice.messages.join('\n')).toMatch(/都是最新版/);
  });
});

describe('start-up prompt does not depend on the steps before it', () => {
  it('an earlier start-up step failing (scaffold) still lets the view prompt appear', async () => {
    const { fake } = await boot(FROZEN, { baseVersions: { [EVENT_BASE_PATH]: 1 } }, f => {
      f.store.delete('设置/基金.md');
      f.failOn.create = path => (path === '设置/基金.md' ? new Error('创建被拒') : undefined);
    });
    expect(Notice.messages.join('\n')).toContain('创建被拒');
    expect(openModals()).toHaveLength(1);
    expect(fake.store.get(EVENT_BASE_PATH)).toBe(FROZEN);
  });
});
