import { describe, it, expect, beforeEach } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { Notice, type Command, type FakeEl } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { ROLLUP_VIEW_TYPE, RollupPanel, RollupView, type RollupSource } from '../../src/shell/RollupView';
import { meetingRollup, type MeetingRollup } from '../../src/core/rollup';

// 例会汇总的外壳(VIEW-08):只读视图、选周、刷新、跳转。数据虚构;「今天」注入。

const tick = () => new Promise(r => setTimeout(r, 0));
const W = '2026-11-30';

const VAULT: Record<string, string> = {
  '项目/甲.md': '---\ndeal_id: d-1\nname: 示例项目甲\naliases: []\ntags: [deal]\n---\n',
  '跟进/eng-a.md': '---\nengagement_id: eng-a\ndeal_id: d-1\nfund_id: 主基金\nstage: 尽调\noutcome:\nstarted: 2026-10-01\n---\n',
  '周报/2026-W49-作者甲.md': '---\nweek: 2026-11-30\nauthor: 作者甲\ntype: weekly\n---\n# 2026-W49 周报\n\n## [[项目/甲|示例项目甲]]\n- 进展:见了创始人 <!-- ev:ev-1 -->\n\n## 公司事务\n- 周会改到周三\n',
  '事件/ev-1.md': '---\nevent_id: ev-1\ndeal_id: d-1\nengagement_id: eng-a\ntype: 进展\nweek: 2026-11-30\nday: 2026-12-02\nauthor: 作者甲\nsource: "[[周报/2026-W49-作者甲]]"\n---\n见了创始人\n',
  '周报/2026-W48-作者乙.md': '---\nweek: 2026-11-23\nauthor: 作者乙\ntype: weekly\n---\n# 2026-W48 周报\n\n## 公司事务\n- 上周的事务\n',
};
const files = () => new Map(Object.entries(VAULT));

/** 用核心函数在内存数据上算,记录每次读了哪一周。 */
const source = (overrides: Partial<RollupSource> = {}) => {
  const loads: string[] = [];
  const opened: string[] = [];
  const src: RollupSource = {
    load: async week => { loads.push(week); return { rollup: meetingRollup(files(), week), weeks: ['2026-11-30', '2026-11-23'] }; },
    open: path => { opened.push(path); },
    today: () => '2026-12-03',
    ...overrides,
  };
  return { src, loads, opened };
};
const texts = (el: FakeEl, tag: string, cls: string) => el.all().filter(c => c.tag === tag && c.cls.split(' ').includes(cls)).map(c => c.text);
const one = (el: FakeEl, tag: string, cls: string) => el.all().find(c => c.tag === tag && c.cls.split(' ').includes(cls))!;

beforeEach(() => Notice.reset());

describe('RollupPanel', () => {
  it('opens on this week (from the injected today), merged by project with authors, affairs on their own', async () => {
    const el = new (await import('../mocks/obsidian')).FakeEl('div');
    const { src, loads } = source();
    const p = new RollupPanel(el as never, src);
    await p.showToday();
    expect(loads).toEqual([W]);
    expect(one(el, 'div', 'deal-flow-rollup-title').text).toBe('例会汇总 · 2026-W49(2026-11-30 那一周)');
    expect(texts(el, 'h3', 'deal-flow-rollup-project-name')).toEqual(['示例项目甲']);
    expect(texts(el, 'li', 'deal-flow-rollup-item')).toEqual(['进展:见了创始人 — 作者甲 · 2026-12-02 · 主基金']);
    expect(texts(el, 'h3', 'deal-flow-rollup-affairs-title')).toEqual(['公司事务']);
    expect(texts(el, 'li', 'deal-flow-rollup-affair')).toEqual(['周会改到周三 — 作者甲']);
    expect(texts(el, 'a', 'deal-flow-rollup-report')).toEqual(['作者甲 · 1 条记录 · 1 条公司事务']);
    expect(one(el, 'div', 'deal-flow-rollup-scope').text).toContain('「更改跟进阶段」');
    expect(el.all().some(c => c.cls.includes('deal-flow-rollup-incomplete'))).toBe(false);
  });

  it('moves between weeks with 上一周 / 本周 / 下一周 and the week picker, re-reading each time; 刷新 re-reads the same week', async () => {
    const { FakeEl } = await import('../mocks/obsidian');
    const el = new FakeEl('div');
    const { src, loads } = source();
    const p = new RollupPanel(el as never, src);
    await p.showToday();
    one(el, 'button', 'prev').fire('click'); await tick();
    expect(texts(el, 'li', 'deal-flow-rollup-affair')).toEqual(['上周的事务 — 作者乙']);
    one(el, 'button', 'next').fire('click'); await tick();
    one(el, 'button', 'next').fire('click'); await tick();
    expect(one(el, 'div', 'deal-flow-rollup-empty').text).toBe('这一周还没有人写周报。');
    one(el, 'button', 'this-week').fire('click'); await tick();
    const picker = one(el, 'select', 'deal-flow-rollup-weeks');
    expect(picker.all().map(o => o.value)).toEqual(['2026-11-30', '2026-11-23']);
    picker.value = '2026-11-23'; picker.fire('change'); await tick();
    one(el, 'button', 'refresh').fire('click'); await tick();
    expect(loads).toEqual([W, '2026-11-23', W, '2026-12-07', W, '2026-11-23', '2026-11-23']);
  });

  it('the week picker also lists the shown week when it has no reports', async () => {
    const { FakeEl } = await import('../mocks/obsidian');
    const el = new FakeEl('div');
    const p = new RollupPanel(el as never, source({ today: () => '2026-12-09' }).src);
    await p.showToday();
    expect(one(el, 'select', 'deal-flow-rollup-weeks').all().map(o => o.value)).toEqual(['2026-12-07', '2026-11-30', '2026-11-23']);
    expect(one(el, 'select', 'deal-flow-rollup-weeks').value).toBe('2026-12-07');
  });

  it('only the latest request is shown when reads come back out of order', async () => {
    const { FakeEl } = await import('../mocks/obsidian');
    const el = new FakeEl('div');
    const pending: Array<{ week: string; resolve: (r: { rollup: MeetingRollup; weeks: string[] }) => void }> = [];
    const p = new RollupPanel(el as never, source({ load: week => new Promise(resolve => { pending.push({ week, resolve }); }) }).src);
    const first = p.show(W);
    const second = p.show('2026-11-23');
    pending[1]!.resolve({ rollup: meetingRollup(files(), '2026-11-23'), weeks: [] });
    await second;
    pending[0]!.resolve({ rollup: meetingRollup(files(), W), weeks: [] });
    await first;
    expect(one(el, 'div', 'deal-flow-rollup-title').text).toContain('2026-W48');
    expect(texts(el, 'li', 'deal-flow-rollup-affair')).toEqual(['上周的事务 — 作者乙']);
  });

  it('opens the event, source report and problem note from their own controls', async () => {
    const { FakeEl } = await import('../mocks/obsidian');
    const el = new FakeEl('div');
    const broken = { ...VAULT, '周报/2026-W49-作者甲.md': VAULT['周报/2026-W49-作者甲.md']!.replace('<!-- ev:ev-1 -->', '<!-- ev:ev-1 -->\n- 进展:丢了 <!-- ev:ev-404 -->') };
    const { src, opened } = source({ load: async week => ({ rollup: meetingRollup(new Map(Object.entries(broken)), week), weeks: [] }) });
    const p = new RollupPanel(el as never, src);
    await p.show(W);
    one(el, 'button', 'deal-flow-rollup-event-link').fire('click');
    one(el, 'li', 'deal-flow-rollup-item').find('button', 'deal-flow-rollup-source-link')!.fire('click');
    one(el, 'li', 'deal-flow-rollup-affair').find('button', 'deal-flow-rollup-source-link')!.fire('click');
    one(el, 'a', 'deal-flow-rollup-report').fire('click');
    one(el, 'li', 'deal-flow-rollup-problem').fire('click');
    expect(opened).toEqual(['事件/ev-1.md', ...Array(4).fill('周报/2026-W49-作者甲.md')]);
    const banner = one(el, 'div', 'deal-flow-rollup-incomplete');
    expect(banner.text).toBe('汇总不完整:有 1 处记录没有显示或需要检查,点一下打开对应笔记。');
    expect(texts(el, 'li', 'deal-flow-rollup-problem')[0]).toMatch(/^周报\/2026-W49-作者甲\.md:列出的记录 ev-404 找不到事件笔记/);
  });

  it('says so when the week has reports but nothing could be shown', async () => {
    const { FakeEl } = await import('../mocks/obsidian');
    const el = new FakeEl('div');
    const empty = { '周报/2026-W49-作者甲.md': '---\nweek: 2026-11-30\nauthor: 作者甲\ntype: weekly\n---\n# 2026-W49 周报\n\n' };
    const p = new RollupPanel(el as never, source({ load: async week => ({ rollup: meetingRollup(new Map(Object.entries(empty)), week), weeks: [] }) }).src);
    await p.show(W);
    expect(one(el, 'div', 'deal-flow-rollup-empty').text).toBe('这一周有周报,但没有可显示的记录。');
  });

  it('a failed read shows the reason in the view and 刷新 tries again', async () => {
    const { FakeEl } = await import('../mocks/obsidian');
    const el = new FakeEl('div');
    let fail = true;
    const p = new RollupPanel(el as never, source({ load: async week => { if (fail) throw new Error('读取被打断'); return { rollup: meetingRollup(files(), week), weeks: [] }; } }).src);
    await p.show(W);
    expect(one(el, 'div', 'deal-flow-rollup-error').text).toBe('读取失败:读取被打断。请点「刷新」重试。');
    fail = false;
    one(el, 'button', 'refresh').fire('click'); await tick();
    expect(texts(el, 'li', 'deal-flow-rollup-item')).toHaveLength(1);
  });
});

describe('命令「打开例会汇总」与视图(open-rollup)', () => {
  const boot = async () => {
    const fake = makeFakeApp(VAULT);
    const plugin = new DealFlowPlugin(fake.app as never, {} as never);
    await plugin.onload();
    await fake.runLayoutReady();
    await new Promise(r => setTimeout(r, 15));
    const run = async () => { await (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'open-rollup')!.callback!(); };
    return { fake, plugin, run };
  };

  it('opens one rollup tab; running it again focuses the same tab instead of opening another', async () => {
    const { fake, plugin, run } = await boot();
    expect((plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'open-rollup')!.name).toBe('打开例会汇总');
    expect((plugin as unknown as { views: Map<string, unknown> }).views.has(ROLLUP_VIEW_TYPE)).toBe(true);
    await run();
    await run();
    expect(fake.viewStates).toEqual([{ type: ROLLUP_VIEW_TYPE, active: true }]);
    expect(fake.revealed).toHaveLength(2);
  });

  it('the view reads the vault, renders this week, writes nothing, and opens notes in a new tab', async () => {
    const { fake, plugin } = await boot();
    const before = new Map(fake.store);
    const factory = (plugin as unknown as { views: Map<string, (leaf: unknown) => RollupView> }).views.get(ROLLUP_VIEW_TYPE)!;
    const view = factory({ app: fake.app });
    expect(view.getViewType()).toBe(ROLLUP_VIEW_TYPE);
    expect(view.getDisplayText()).toBe('例会汇总');
    await view.showWeek(W);
    const el = (view as unknown as { contentEl: FakeEl }).contentEl;
    expect(texts(el, 'li', 'deal-flow-rollup-item')).toEqual(['进展:见了创始人 — 作者甲 · 2026-12-02 · 主基金']);
    one(el, 'button', 'deal-flow-rollup-event-link').fire('click'); await tick();
    one(el, 'li', 'deal-flow-rollup-item').find('button', 'deal-flow-rollup-source-link')!.fire('click'); await tick();
    expect(fake.openedIn).toEqual([['事件/ev-1.md', 'tab'], ['周报/2026-W49-作者甲.md', 'tab']]);
    expect(fake.store).toEqual(before);
  });
});
