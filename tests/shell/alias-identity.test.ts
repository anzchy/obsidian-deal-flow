import { describe, it, expect } from 'vitest';
import { makeFakeApp } from '../fakes/fake-app';
import { ReportModal } from '../../src/shell/ReportModal';
import { DealIdentityModal } from '../../src/shell/DealIdentityModal';
import { NewDealModal } from '../../src/shell/NewDealModal';
import { NewEngagementModal } from '../../src/shell/NewEngagementModal';
import { FolderModal } from '../../src/shell/FolderModal';
import { addAliasToDeal, renameDealNote } from '../../src/shell/deal-identity';
import { createDealAndOpen, ensureScaffold, saveReport } from '../../src/shell/actions';
import { parseFrontmatter } from '../../src/core/frontmatter';
import type { Deal } from '../../src/core/deals';
import { Notice, type FakeEl } from '../mocks/obsidian';

const tick = () => new Promise(r => setTimeout(r, 0));
const texts = (sel: FakeEl) => sel.children.map(c => c.text);
const deals: Deal[] = [
  { id: 'd-1', name: '示例项目甲', aliases: ['Alpha', '甲公司'], path: '项目/甲.md', sector: '固态电池' },
  { id: 'd-2', name: '示例项目乙', aliases: [], path: '项目/乙.md' },
  { id: 'd-3', name: '示例项目庚', aliases: [], path: '项目/庚.md', sector: '机器人' },
  { id: 'd-4', name: '示例项目庚', aliases: [], path: '项目/庚 (2).md', sector: '储能' },
];
const engagements = [{ id: 'eng-a', dealId: 'd-1', fund: '主基金', stage: '线索', outcome: null, started: '2025-11-20', path: '跟进/eng-a.md' }];

const openReport = (saved: unknown[][] = []) => {
  const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲',
    async () => ({ add: [], keep: [], remove: [], files: ['周报/x.md'] }), async r => { saved.push(r); }, engagements);
  m.open();
  const el = () => (m as unknown as { contentEl: FakeEl }).contentEl;
  const row = () => el().find('div', 'deal-flow-rows')!.children[0]!;
  return { el, row, filter: () => row().find('input', 'deal-filter')!, select: () => row().find('select', 'deal')! };
};
const typeFilter = (input: FakeEl, v: string) => { input.value = v; input.fire('input'); };

describe('ReportModal project suggestions (DEAL-02)', () => {
  it('lists projects as 正式名 · 赛道 · 首次接触年份', () => {
    const { select } = openReport();
    expect(texts(select())).toEqual(['选择公司…', '示例项目甲 · 固态电池 · 2025', '示例项目乙', '示例项目庚 · 机器人', '示例项目庚 · 储能']);
  });

  it('typing an alias narrows the list to that project and says which alias matched', () => {
    const { filter, select } = openReport();
    typeFilter(filter(), 'alpha');
    expect(texts(select())).toEqual(['选择公司(按输入筛选)…', '示例项目甲 · 固态电池 · 2025(别名:Alpha)']);
  });

  it('two companies with the same name can be told apart and chosen separately', () => {
    const { filter, select, row } = openReport();
    typeFilter(filter(), '庚');
    expect(texts(select()).slice(1)).toEqual(['示例项目庚 · 机器人', '示例项目庚 · 储能']);
    const s = select(); s.value = 'd-4'; s.fire('change');
    expect(row().find('select', 'deal')!.value).toBe('d-4');
  });

  it('choosing from the narrowed list sets the project and resets the filter', () => {
    const { filter, select, row } = openReport();
    typeFilter(filter(), 'alpha');
    const s = select(); s.value = 'd-1'; s.fire('change');
    expect(row().find('select', 'deal')!.value).toBe('d-1');
    expect(row().find('input', 'deal-filter')!.value).toBe('');
    expect(texts(row().find('select', 'deal')!)).toHaveLength(5);
  });

  it('Enter picks the first match only when the user typed something; an empty box picks nothing', () => {
    const { filter, row } = openReport();
    filter().fire('keydown', { key: 'Enter' });
    expect(row().find('select', 'deal')!.value).toBe('');
    typeFilter(filter(), 'Alpha');
    filter().fire('keydown', { key: 'Enter' });
    expect(row().find('select', 'deal')!.value).toBe('d-1');
  });

  it('Enter during IME composition does nothing', () => {
    const { filter, row } = openReport();
    typeFilter(filter(), 'Alpha');
    filter().fire('keydown', { key: 'Enter', isComposing: true });
    expect(row().find('select', 'deal')!.value).toBe('');
  });

  it('keeps the chosen project in the list even when the filter text no longer matches it', () => {
    const { filter, select, row } = openReport();
    const s = select(); s.value = 'd-2'; s.fire('change');
    typeFilter(row().find('input', 'deal-filter')!, 'Alpha');
    expect(texts(select())).toContain('示例项目乙');
    expect(select().value).toBe('d-2');
  });

  it('says so when nothing matches, and lists no project to pick', () => {
    const { filter, select, row } = openReport();
    typeFilter(filter(), '根本没有这家');
    expect(texts(select())).toEqual(['选择公司(按输入筛选)…']);
    expect(row().find('div', 'filter-note')!.text).toContain('没有项目叫这个名字或别名');
  });

  it('is not fuzzy: a near miss does not suggest anything', () => {
    const { filter, select } = openReport();
    typeFilter(filter(), '示例甲');
    expect(texts(select())).toEqual(['选择公司(按输入筛选)…']);
  });

  it('typing in the filter does not discard a rendered preview (it is not draft content)', async () => {
    const { el, filter, select } = openReport();
    const s = select(); s.value = 'd-1'; s.fire('change');
    el().find('input', 'text')!.value = '电话沟通'; el().find('input', 'text')!.fire('input');
    el().find('button', 'preview')!.fire('click'); await tick();
    expect(el().find('div', 'deal-flow-plan')).toBeDefined();
    typeFilter(filter(), 'x');
    expect(el().find('div', 'deal-flow-plan')).toBeDefined();
  });

  it('the filter and select are disabled while saving', async () => {
    let release!: () => void;
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲',
      async () => ({ add: [], keep: [], remove: [], files: [] }), () => new Promise<void>(r => { release = r; }), engagements);
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    const row = el.find('div', 'deal-flow-rows')!.children[0]!;
    const s = row.find('select', 'deal')!; s.value = 'd-2'; s.fire('change');
    el.find('input', 'text')!.value = '电话沟通'; el.find('input', 'text')!.fire('input');
    el.find('button', 'save')!.fire('click');
    expect(el.find('input', 'deal-filter')!.disabled).toBe(true);
    expect(el.find('select', 'deal')!.disabled).toBe(true);
    release(); await tick();
  });
});

describe('DealIdentityModal', () => {
  const open = (mode: 'alias' | 'rename', submit: (id: string, t: string) => Promise<void>, def: string | null = null) => {
    const m = new DealIdentityModal({} as never, mode, deals, def, submit, engagements);
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    return { m, el, select: el.find('select')!, input: el.find('input')!, error: el.find('div', 'deal-flow-error')!, button: el.find('button', 'submit')! };
  };

  it('offers the right title and button for each mode, with suggestion labels in the project list', () => {
    const a = open('alias', async () => {});
    expect(a.el.find('h3')!.text).toBe('为项目添加别名');
    expect(a.button.text).toBe('添加别名');
    expect(texts(a.select)).toContain('示例项目甲 · 固态电池 · 2025');
    const r = open('rename', async () => {});
    expect(r.el.find('h3')!.text).toBe('重命名项目');
    expect(r.button.text).toBe('重命名');
  });

  it('preselects the given project and submits (project, trimmed text)', async () => {
    const got: Array<[string, string]> = [];
    const { select, input, button, m } = open('rename', async (id, t) => { got.push([id, t]); }, 'd-2');
    expect(select.value).toBe('d-2');
    input.value = '  示例项目丙 '; button.fire('click'); await tick();
    expect(got).toEqual([['d-2', '示例项目丙']]);
    expect((m as unknown as { opened: boolean }).opened).toBe(false);
  });

  it('asks for text when empty and does not submit', async () => {
    const got: string[] = [];
    const { input, button, error } = open('alias', async (_i, t) => { got.push(t); });
    input.value = '  '; button.fire('click'); await tick();
    expect(error.text).toBe('请输入别名');
    expect(got).toEqual([]);
  });

  it('keeps the dialog open, the input, and shows the reason when the action fails', async () => {
    const { input, button, error, m } = open('alias', async () => { throw new Error('「Alpha」已经是这个项目的名字或别名'); });
    input.value = 'Alpha'; button.fire('click'); await tick();
    expect(error.text).toContain('已经是');
    expect(input.value).toBe('Alpha');
    expect((m as unknown as { opened: boolean }).opened).toBe(true);
    expect(button.disabled).toBe(false);
  });

  it('Enter submits (not during IME composition)', async () => {
    const got: string[] = [];
    const { input } = open('alias', async (_i, t) => { got.push(t); });
    input.value = '甲'; input.fire('keydown', { key: 'Enter', isComposing: true }); await tick();
    expect(got).toEqual([]);
    input.fire('keydown', { key: 'Enter' }); await tick();
    expect(got).toEqual(['甲']);
  });

  it('disables its controls while working, and a failure after it was closed becomes a notice', async () => {
    let fail!: (e: Error) => void;
    const { m, input, select, button, el } = open('rename', () => new Promise<void>((_r, rej) => { fail = rej; }));
    input.value = '新名'; button.fire('click');
    expect([input.disabled, select.disabled, button.disabled]).toEqual([true, true, true]);
    expect(button.text).toBe('保存中…');
    expect(el.find('button', 'cancel')!.disabled).toBe(true);
    m.close(); fail(new Error('磁盘已满')); await tick();
    expect(Notice.messages).toEqual(['项目没有重命名成功:磁盘已满']);
  });

  it('with no projects it only offers to close', () => {
    const m = new DealIdentityModal({} as never, 'rename', [], null, async () => {});
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    expect(el.find('input')).toBeUndefined();
    expect(el.find('button', 'cancel')!.text).toBe('关闭');
  });
});

describe('project dropdowns in 新建跟进 and 登记材料夹 use the same labels as the weekly report', () => {
  const expected = ['示例项目甲 · 固态电池 · 2025', '示例项目乙', '示例项目庚 · 机器人', '示例项目庚 · 储能'];
  it('新建跟进 shows 赛道 and 年份, and still tells same-name projects apart', () => {
    const m = new NewEngagementModal({} as never, deals, ['主基金'], null, async () => {}, engagements);
    m.open();
    const sel = (m as unknown as { contentEl: FakeEl }).contentEl.find('select')!;
    expect(texts(sel)).toEqual(expected);
  });
  it('登记材料夹 shows the same', () => {
    const m = new FolderModal({} as never, deals, null, () => null, async () => {}, engagements);
    m.open();
    const sel = (m as unknown as { contentEl: FakeEl }).contentEl.find('select')!;
    expect(texts(sel)).toEqual(expected);
  });
  it('without engagements or sectors the labels are exactly what they were before', () => {
    const plain: Deal[] = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }];
    const m = new NewEngagementModal({} as never, plain, ['主基金'], null, async () => {});
    m.open();
    expect(texts((m as unknown as { contentEl: FakeEl }).contentEl.find('select')!)).toEqual(['示例项目甲']);
  });
});

describe('NewDealModal sector field', () => {
  it('passes the optional sector to the submit handler', async () => {
    const got: Array<[string, string]> = [];
    const m = new NewDealModal({} as never, new Map(), async (n, s) => { got.push([n, s]); });
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    const inputs = el.all().filter(c => c.tag === 'input');
    inputs[0]!.value = '示例项目丙'; inputs[1]!.value = ' 固态电池 ';
    el.find('button', 'submit')!.fire('click'); await tick();
    expect(got).toEqual([['示例项目丙', '固态电池']]);
  });
});

const seed = async () => {
  const fake = makeFakeApp();
  await ensureScaffold(fake.app as never);
  const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  fake.opened.length = 0;
  return { fake, deal };
};

describe('addAliasToDeal / renameDealNote (DEAL-02, DEAL-03)', () => {
  it('adds an alias to the note and touches nothing else', async () => {
    const { fake, deal } = await seed();
    const before = fake.store.get(deal.path)!;
    await addAliasToDeal(fake.app as never, deal.id, ' Alpha ');
    const after = fake.store.get(deal.path)!;
    expect(parseFrontmatter(after).data.aliases).toEqual(['Alpha']);
    expect(after.replace(/aliases:.*\n/, '')).toBe(before.replace(/aliases:.*\n/, ''));
  });

  it('refuses a duplicate alias and leaves the note untouched', async () => {
    const { fake, deal } = await seed();
    await addAliasToDeal(fake.app as never, deal.id, 'Alpha');
    const before = new Map(fake.store);
    await expect(addAliasToDeal(fake.app as never, deal.id, 'alpha')).rejects.toThrow(/已经是/);
    await expect(addAliasToDeal(fake.app as never, deal.id, '示例项目甲')).rejects.toThrow(/已经是/);
    expect(new Map(fake.store)).toEqual(before);
  });

  it('renames: same deal_id, new file name, old name kept as an alias, heading follows', async () => {
    const { fake, deal } = await seed();
    const plan = await renameDealNote(fake.app as never, deal.id, '示例项目丙');
    expect(plan.toPath).toBe('项目/示例项目丙.md');
    expect(fake.renamed).toEqual([['项目/示例项目甲.md', '项目/示例项目丙.md']]);
    expect(fake.store.has('项目/示例项目甲.md')).toBe(false);
    const { data, body } = parseFrontmatter(fake.store.get('项目/示例项目丙.md')!);
    expect(data).toMatchObject({ deal_id: deal.id, name: '示例项目丙', aliases: ['示例项目甲'] });
    expect(body).toContain('# 示例项目丙');
    expect(body).not.toContain('# 示例项目甲');
  });

  it('events written before the rename still belong to the same deal_id', async () => {
    const { fake, deal } = await seed();
    await saveReport(fake.app as never, { author: '作者甲', week: '2026-11-30', rows: [{ dealId: deal.id, type: '进展', text: '改名前的记录', day: '2026-12-01' }] }, () => 'e1e1e1e1');
    const eventPath = [...fake.store.keys()].find(k => k.startsWith('事件/'))!;
    const eventBefore = fake.store.get(eventPath)!;
    await renameDealNote(fake.app as never, deal.id, '示例项目丙');
    expect(fake.store.get(eventPath)).toBe(eventBefore);                         // 事件笔记一个字节都没动
    expect(parseFrontmatter(eventBefore).data.deal_id).toBe(parseFrontmatter(fake.store.get('项目/示例项目丙.md')!).data.deal_id);
  });

  it('does not touch the old name when the target file name is taken: picks (2) instead of overwriting', async () => {
    const { fake, deal } = await seed();
    fake.store.set('项目/示例项目丙.md', '别人的笔记');
    await renameDealNote(fake.app as never, deal.id, '示例项目丙');
    expect(fake.store.get('项目/示例项目丙.md')).toBe('别人的笔记');
    expect(fake.store.has('项目/示例项目丙 (2).md')).toBe(true);
  });

  it('when only the file rename fails, name and aliases are already updated and the message says so', async () => {
    const { fake, deal } = await seed();
    fake.failOn.rename = () => new Error('磁盘只读');
    await expect(renameDealNote(fake.app as never, deal.id, '示例项目丙')).rejects.toThrow(/项目名与别名已更新.*磁盘只读.*ID 没有变化/);
    const data = parseFrontmatter(fake.store.get('项目/示例项目甲.md')!).data;
    expect(data).toMatchObject({ deal_id: deal.id, name: '示例项目丙', aliases: ['示例项目甲'] });
  });

  it('stops if the name was changed elsewhere between reading and writing (no overwrite, no file rename)', async () => {
    const { fake, deal } = await seed();
    const orig = fake.app.vault.process;
    fake.app.vault.process = async (f, fn) => {
      fake.store.set(f.path, fake.store.get(f.path)!.replace('name: 示例项目甲', 'name: 手改的名字'));
      return orig(f, fn);
    };
    await expect(renameDealNote(fake.app as never, deal.id, '示例项目丁')).rejects.toThrow(/被改动过/);
    expect(parseFrontmatter(fake.store.get('项目/示例项目甲.md')!).data.name).toBe('手改的名字');
    expect(fake.renamed).toEqual([]);
  });

  it('stops if the aliases were changed elsewhere between reading and writing (add alias and rename)', async () => {
    for (const run of [(f: ReturnType<typeof makeFakeApp>, id: string) => addAliasToDeal(f.app as never, id, '新别名'), (f: ReturnType<typeof makeFakeApp>, id: string) => renameDealNote(f.app as never, id, '示例项目丁')]) {
      const { fake, deal } = await seed();
      const orig = fake.app.vault.process;
      fake.app.vault.process = async (f, fn) => { fake.store.set(f.path, fake.store.get(f.path)!.replace('aliases: []', 'aliases: [别处加的]')); return orig(f, fn); };
      await expect(run(fake, deal.id)).rejects.toThrow(/被改动过/);
      expect(parseFrontmatter(fake.store.get('项目/示例项目甲.md')!).data.aliases).toEqual(['别处加的']);
      expect(fake.renamed).toEqual([]);
    }
  });

  it('adding an alias stops if the name was changed elsewhere meanwhile (it could now equal the alias)', async () => {
    const { fake, deal } = await seed();
    const orig = fake.app.vault.process;
    fake.app.vault.process = async (f, fn) => { fake.store.set(f.path, fake.store.get(f.path)!.replace('name: 示例项目甲', 'name: Alpha')); return orig(f, fn); };
    await expect(addAliasToDeal(fake.app as never, deal.id, 'Alpha')).rejects.toThrow(/被改动过/);
    expect(parseFrontmatter(fake.store.get('项目/示例项目甲.md')!).data.aliases).toEqual([]);
  });

  it('a hand-written note with no name can still be renamed, without keeping its path as an alias', async () => {
    const fake = makeFakeApp({ '项目/甲.md': '---\ndeal_id: d-9\naliases: []\ntags: [deal]\n---\n正文\n' });
    await renameDealNote(fake.app as never, 'd-9', '示例项目戊');
    expect(parseFrontmatter(fake.store.get('项目/甲.md')!).data).toMatchObject({ name: '示例项目戊', aliases: [] });
  });

  it('an unknown project is rejected and writes nothing', async () => {
    const { fake } = await seed();
    const before = new Map(fake.store);
    await expect(renameDealNote(fake.app as never, 'd-nope', '新名')).rejects.toThrow(/找不到/);
    expect(new Map(fake.store)).toEqual(before);
  });
});
