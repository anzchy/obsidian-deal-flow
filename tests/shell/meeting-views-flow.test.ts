import { describe, it, expect, beforeEach } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Modal, Notice, type Command, type FakeEl } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { BASE_SPECS, ENDED_BASE_PATH, EVENT_BASE_PATH, REPORTS_BASE_PATH, parseBaseVersion } from '../../src/core/bases';

// 「打开周报列表」「打开已结束」两个命令与 事件.base 第 2 版的升级提示(#14)。数据虚构。

const tick = () => new Promise(r => setTimeout(r, 15));
const spec = (path: string) => BASE_SPECS.find(s => s.path === path)!;

const boot = async (initial: Record<string, string> = {}) => {
  const fake = makeFakeApp(initial);
  const plugin = new DealFlowPlugin(fake.app as never, {} as never);
  await plugin.onload();
  await fake.runLayoutReady();
  await tick();
  const run = async (id: string): Promise<void> => {
    await (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === id)!.callback!();
    await tick();
  };
  const name = (id: string) => (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === id)?.name;
  return { fake, plugin, run, name };
};

const USER_VIEW = 'filters:\n  and:\n    - file.inFolder("跟进")\nviews:\n  - type: table\n    name: 我自己的\n';

beforeEach(() => { Notice.reset(); Modal.instances.length = 0; });

describe('打开周报列表 / 打开已结束 (VIEW-07, VIEW-05)', () => {
  it('registers the two commands', async () => {
    const { name } = await boot();
    expect(name('open-reports')).toBe('打开周报列表');
    expect(name('open-ended')).toBe('打开已结束');
  });

  it('a fresh vault gets both view files at start-up, with no update prompt', async () => {
    const { fake } = await boot();
    expect(fake.store.get(REPORTS_BASE_PATH)).toBe(spec(REPORTS_BASE_PATH).content);
    expect(fake.store.get(ENDED_BASE_PATH)).toBe(spec(ENDED_BASE_PATH).content);
    expect(Modal.instances).toHaveLength(0);
  });

  it('each command opens its managed view without a warning', async () => {
    const { fake, run } = await boot();
    Notice.reset();
    await run('open-reports');
    await run('open-ended');
    expect(fake.opened).toEqual([REPORTS_BASE_PATH, ENDED_BASE_PATH]);
    expect(Notice.messages.filter(m => /受管版本/.test(m))).toEqual([]);
  });

  it('if the file was deleted, the command recreates it from the template before opening', async () => {
    const { fake, run } = await boot();
    fake.store.delete(ENDED_BASE_PATH);
    await run('open-ended');
    expect(fake.store.get(ENDED_BASE_PATH)).toBe(spec(ENDED_BASE_PATH).content);
    expect(fake.opened).toContain(ENDED_BASE_PATH);
  });

  it('a user file of the same name: not overwritten at start-up or on open, offered the update as 「你改过它」, warned on open', async () => {
    const { fake, run } = await boot({ [REPORTS_BASE_PATH]: USER_VIEW, [ENDED_BASE_PATH]: USER_VIEW });
    expect(fake.store.get(REPORTS_BASE_PATH)).toBe(USER_VIEW);
    expect(fake.store.get(ENDED_BASE_PATH)).toBe(USER_VIEW);
    // 启动时的版本提示列出两份,都标「你改过它」,一个字节都没动
    expect(Modal.instances).toHaveLength(1);
    const modal = Modal.instances[0] as unknown as { contentEl: FakeEl };
    const text = modal.contentEl.all().map(e => e.text).join('\n');
    expect(text).toContain('视图有新版本 (1/2)');
    expect(text).toMatch(/文件:视图\/(周报|已结束)\.base · 当前 v0/);
    expect(modal.contentEl.find('div', 'deal-flow-warn')).toBeDefined();
    Notice.reset();
    await run('open-reports');
    await run('open-ended');
    expect(Notice.messages.filter(m => /「周报\.base」不是插件的受管版本/.test(m))).toHaveLength(1);
    expect(Notice.messages.filter(m => /「已结束\.base」不是插件的受管版本/.test(m))).toHaveLength(1);
    expect(fake.store.get(REPORTS_BASE_PATH)).toBe(USER_VIEW);
    expect(fake.store.get(ENDED_BASE_PATH)).toBe(USER_VIEW);
    expect(fake.opened).toEqual([REPORTS_BASE_PATH, ENDED_BASE_PATH]);
  });

  it('after Bases rewrote the managed files (marker gone, quotes changed, note. dropped), opening again does not warn and restart does not prompt', async () => {
    const { fake, run } = await boot();
    const rewrite = (t: string) => t.replace(/^# .*\n/, '').replace(/'([^'\n]*)'/g, (_m, s: string) => (s.startsWith('!') ? `"${s}"` : s)).replace(/^( {6}- (?:property: )?)note\./gm, '$1');
    for (const p of [REPORTS_BASE_PATH, ENDED_BASE_PATH, EVENT_BASE_PATH]) fake.store.set(p, rewrite(spec(p).content));
    Notice.reset();
    await run('open-reports');
    await run('open-ended');
    await run('open-reports');
    expect(Notice.messages.filter(m => /受管版本/.test(m))).toEqual([]);
    // 重启:同一个 vault 再启动一次插件,不弹「视图有新版本」
    Modal.instances.length = 0;
    const again = new DealFlowPlugin(fake.app as never, {} as never);
    await again.onload();
    await fake.runLayoutReady();
    await tick();
    expect(Modal.instances).toHaveLength(0);
  });
});

describe('事件.base v1 → v2 (「原因」列) goes through the VIEW-12 prompt', () => {
  it('a v1 timeline is not touched until the user clicks update; then it is backed up and replaced', async () => {
    const v1 = spec(EVENT_BASE_PATH).historical[1]![0]!;
    const { fake } = await boot({ [EVENT_BASE_PATH]: v1 });
    expect(fake.store.get(EVENT_BASE_PATH)).toBe(v1);
    expect(Modal.instances).toHaveLength(1);
    const modal = Modal.instances[0] as unknown as { contentEl: FakeEl };
    expect(modal.contentEl.find('div', 'deal-flow-base-whatsnew')!.text).toContain('原因');
    expect(modal.contentEl.find('div', 'deal-flow-warn')).toBeUndefined();
    modal.contentEl.find('div', 'deal-flow-actions')!.find('button', 'update')!.fire('click');
    await tick();
    expect(fake.store.get(`${EVENT_BASE_PATH}.bak`)).toBe(v1);
    expect(parseBaseVersion(fake.store.get(EVENT_BASE_PATH)!)).toBe(2);
    expect(fake.store.get(EVENT_BASE_PATH)).toContain('- note.reason');
  });
});
