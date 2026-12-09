import { describe, it, expect, beforeEach, vi } from 'vitest';
import { load as loadYaml } from 'js-yaml';
import DealFlowPlugin from '../../src/main';
import { Notice, __setApiVersion, type Command } from '../mocks/obsidian';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen, createEngagementAndOpen, ensureScaffold, loadSavedReport, saveReport } from '../../src/shell/actions';
import { JOURNAL_PATH } from '../../src/shell/journal';
import { unblockWrites } from '../../src/shell/lock';
import { ReportError, type Row } from '../../src/core/reports';
import { ReportModal } from '../../src/shell/ReportModal';
import { CommitPendingError } from '../../src/shell/journal';
import type { FakeEl } from '../mocks/obsidian';

const failNotes = vi.hoisted(() => ({ on: false, calls: 0 }));
vi.mock('../../src/core/deal-notes', async orig => {
  const m = await orig<typeof import('../../src/core/deal-notes')>();
  return { ...m, findDealNoteProblems: (...a: Parameters<typeof m.findDealNoteProblems>) => { if (failNotes.on) { failNotes.calls++; throw new Error('读项目笔记失败(模拟)'); } return m.findDealNoteProblems(...a); } };
});

/** issue #11 / DATA-03 / DATA-04 在外壳里的样子:启动提示、「检查跟进数据」、保存被拒时磁盘不变、弹窗里的失败说明。全部为虚构数据。 */
const W = '2026-11-30';
const RP = '周报/2026-W49-作者甲.md';
const rng = (start: number) => { let i = start; return () => String(i++); };
beforeEach(() => { Notice.reset(); __setApiVersion('1.15.1'); unblockWrites(); });

const boot = async (initial: Record<string, string> = {}) => {
  const fake = makeFakeApp(initial);
  const plugin = new DealFlowPlugin(fake.app as never, {} as never);
  await plugin.onload();
  await fake.runLayoutReady();
  const cmd = (id: string) => (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === id)!;
  return { fake, plugin, cmd };
};
/** 项目甲(带一条跟进)、项目乙,作者甲本周已存一份周报。 */
const seed = async () => {
  const fake = makeFakeApp();
  await ensureScaffold(fake.app as never);
  const a = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  await createDealAndOpen(fake.app as never, { name: '示例项目乙' }, () => 'b2c3d4e5');
  await createEngagementAndOpen(fake.app as never, { dealId: a.id, fund: '主基金' }, () => '11111111', '2026-12-01');
  await saveReport(fake.app as never, { author: '作者甲', week: W, rows: [{ dealId: a.id, type: '进展', text: '第一条', day: '2026-12-03' }] }, rng(10000000));
  return { fake, files: Object.fromEntries(fake.store), dealId: a.id };
};

describe('hand-edited deal notes at start-up and in 检查跟进数据 (DATA-03)', () => {
  it('a clean vault: no deal-note notice at start-up, and the check says all is well', async () => {
    const { files } = await seed();
    const { cmd } = await boot(files);
    expect(Notice.messages.filter(m => m.includes('项目笔记'))).toEqual([]);
    Notice.reset();
    await cmd('check-stages').callback!();
    expect(Notice.messages).toHaveLength(1);
    expect(Notice.messages[0]).toContain('跟进数据一致');
    expect(Notice.messages[0]).toContain('项目笔记的属性都能读懂');
  });

  it('broken YAML in a deal note: start-up names the note and line, nothing throws, the other deal still works', async () => {
    const { files } = await seed();
    files['项目/示例项目乙.md'] = files['项目/示例项目乙.md']!.replace('name: 示例项目乙', 'name:示例项目乙');
    const { fake, cmd } = await boot(files);
    const msg = Notice.messages.find(m => m.includes('项目笔记'))!;
    expect(msg).toContain('项目/示例项目乙.md 第 3 行:属性 name 的冒号后面要有一个空格');
    expect(Notice.messages.filter(m => m.includes('操作失败'))).toEqual([]);
    Notice.reset();
    await cmd('check-stages').callback!();
    expect(Notice.messages.join('\n')).toContain('项目/示例项目乙.md 第 3 行');
    // 甲的周报照常能载入
    expect((await loadSavedReport(fake.app as never, '作者甲', W))!.rows).toHaveLength(1);
  });

  it('derived properties deleted and names/aliases changed by hand: start-up rebuilds them from events on disk, no warning', async () => {
    const { files } = await seed();
    const p = '项目/示例项目甲.md';
    files[p] = files[p]!.replace(/last_activity: .*\n/, '').replace(/stale_from: .*\n/, '').replace(/engagement_summary: .*\n/, '')
      .replace('name: 示例项目甲', "name: '示例项目甲(新名)'").replace('aliases: []', 'aliases: 甲');
    expect(files[p]).not.toContain('last_activity');
    const { fake } = await boot(files);
    expect(fake.store.get(p)).toContain('last_activity: 2026-12-03'); // 读盘:按事件重建并写回
    expect(fake.store.get(p)).toContain('engagement_summary: [主基金 · 线索]');
    expect(fake.store.get(p)).toContain("name: '示例项目甲(新名)'"); // 用户的写法原样保留
    expect(fake.store.get(p)).toContain('aliases: 甲');
    expect(Notice.messages.filter(m => m.includes('项目笔记的属性'))).toEqual([]);
  });

  it('the deal-note check throwing never blocks start-up; the steps around it still run (r1 L1)', async () => {
    const { files } = await seed();
    const p = '项目/示例项目甲.md';
    files[p] = files[p]!.replace(/last_activity: .*\n/, ''); // 启动重建要把它写回:证明检查之后的步骤照常运行
    files['跟进/eng-11111111.md'] = files['跟进/eng-11111111.md']!.replace('stage: 线索', 'stage: 投决'); // 检查之前的阶段检查也照常提示
    failNotes.on = true;
    try {
      const { fake } = await boot(files);
      expect(failNotes.calls).toBeGreaterThan(0); // 确实注入了
      expect(Notice.messages.filter(m => m.includes('操作失败') || m.includes('读项目笔记失败'))).toEqual([]);
      expect(Notice.messages.some(m => m.includes('对不上') && m.includes('跟进/eng-11111111.md'))).toBe(true);
      expect(fake.store.get(p)).toContain('last_activity: 2026-12-03');
    } finally { failNotes.on = false; }
  });
});

describe('saving next to a hand-broken saved report (DATA-04)', () => {
  it('a fresh save is refused with file + line, and the disk is not touched at all', async () => {
    const { fake, dealId } = await seed();
    fake.store.set(RP, fake.store.get(RP)!.replace('week: 2026-11-30', 'week: 2026-12-07'));
    const before = new Map(fake.store);
    const err = await saveReport(fake.app as never, { author: '作者甲', week: W, rows: [{ dealId, type: '进展', text: '新草稿', day: '2026-12-04' }] }, rng(20000000)).catch(e => e);
    expect(err).toBeInstanceOf(ReportError);
    expect((err as Error).message).toMatch(/「周报\/2026-W49-作者甲\.md」第 2 行:属性 week 是 2026-12-07/);
    expect(fake.store).toEqual(before);
    expect(fake.store.has(JOURNAL_PATH)).toBe(false);
  });

  it('loading it in the dialog flow gives the same location', async () => {
    const { fake } = await seed();
    fake.store.set(RP, fake.store.get(RP)!.replace(/(- 进展:第一条 <!-- ev:ev-10000000 -->)/, '$1\n$1'));
    await expect(loadSavedReport(fake.app as never, '作者甲', W)).rejects.toThrow(/第 \d+ 行和第 \d+ 行是同一条记录\(ev-10000000\)/);
  });
});

describe('ReportModal failure text (issue #11: what happened, data state, what to do; draft kept)', () => {
  const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }];
  const mk = (fail: () => Error) => {
    const m = new ReportModal({} as never, deals, W, '2026-12-03', '作者甲',
      async () => ({ add: [], keep: [], remove: [], files: [] }), async () => { throw fail(); });
    m.open();
    const el = () => (m as unknown as { contentEl: FakeEl }).contentEl;
    const row = () => el().find('div', 'deal-flow-rows')!.children[0]!;
    row().find('select', 'deal')!.value = 'd-1'; row().find('select', 'deal')!.fire('change');
    row().find('input', 'text')!.value = '电话沟通'; row().find('input', 'text')!.fire('input');
    return { m, el, row };
  };
  const shown = (el: () => FakeEl) => el().all().filter(c => (c.cls ?? '').includes('df-error')).map(c => c.text).join('\n');

  it('an ordinary failure: not saved, the reason, draft still here; the row is still filled in', async () => {
    const { el, row } = mk(() => new Error('磁盘已满'));
    el().find('button', 'save')!.fire('click'); await new Promise(r => setTimeout(r, 0));
    const t = shown(el);
    expect(t).toContain('周报没有保存:磁盘已满');
    expect(t).toContain('草稿还在');
    expect(row().find('input', 'text')!.value).toBe('电话沟通');
  });

  it('a validation problem is shown exactly as the core wrote it', async () => {
    const { el } = mk(() => new ReportError('report-exists', '这位作者本周已经有一篇周报,但插件载入不了它'));
    el().find('button', 'save')!.fire('click'); await new Promise(r => setTimeout(r, 0));
    expect(shown(el)).toBe('这位作者本周已经有一篇周报,但插件载入不了它');
  });

  it('a pending commit says the result is to be confirmed, keeps the dialog open and offers the whole draft as text (r1 H2)', async () => {
    const writes: string[] = [];
    vi.stubGlobal('navigator', { clipboard: { writeText: async (t: string) => { writes.push(t); } } });
    try {
      const { m, el, row } = mk(() => new CommitPendingError('提交状态无法确认'));
      el().find('button', 'add')!.fire('click');
      const row2 = () => el().find('div', 'deal-flow-rows')!.children[1]!;
      row2().find('select', 'deal')!.value = 'd-1'; row2().find('select', 'deal')!.fire('change');
      row2().find('select', 'type')!.value = '待办'; row2().find('select', 'type')!.fire('change');
      row2().find('input', 'text')!.value = '下周约见管理层'; row2().find('input', 'text')!.fire('input');
      const af = el().find('textarea', 'affairs')!; af.value = '行政:续签办公室租约'; af.fire('input');
      el().find('button', 'save')!.fire('click'); await new Promise(r => setTimeout(r, 0));
      expect(shown(el)).toContain('周报保存的结果待确认:提交状态无法确认');
      expect(shown(el)).toContain('复制完整草稿');
      expect((m as unknown as { opened: boolean }).opened).toBe(true); // 弹窗不关
      expect(row().find('input', 'text')!.value).toBe('电话沟通'); // 行保留
      const text = el().find('textarea', 'draft-text')!.value;
      for (const part of ['作者甲', '2026-W49', '示例项目甲 · 进展 · 2026-12-03', '电话沟通', '示例项目甲 · 待办', '下周约见管理层', '公司事务', '行政:续签办公室租约']) expect(text, part).toContain(part);
      el().find('button', 'copy-draft')!.fire('click'); await new Promise(r => setTimeout(r, 0));
      expect(writes).toEqual([text]);
      expect(el().find('div', 'copy-note')!.text).toContain('已复制');
    } finally { vi.unstubAllGlobals(); }
  });

  it('edits made after the pending state are in the copy and in the text box (r2 H4)', async () => {
    const writes: string[] = [];
    vi.stubGlobal('navigator', { clipboard: { writeText: async (t: string) => { writes.push(t); } } });
    try {
      const { el, row } = mk(() => new CommitPendingError('提交状态无法确认'));
      el().find('button', 'save')!.fire('click'); await new Promise(r => setTimeout(r, 0));
      expect(el().find('textarea', 'draft-text')!.value).toContain('电话沟通');
      row().find('input', 'text')!.value = '改过之后的内容'; row().find('input', 'text')!.fire('input');
      const af = el().find('textarea', 'affairs')!; af.value = '行政:出错之后补的一条'; af.fire('input');
      expect(el().find('textarea', 'draft-text')!.value).toContain('改过之后的内容');
      el().find('button', 'copy-draft')!.fire('click'); await new Promise(r => setTimeout(r, 0));
      expect(writes).toHaveLength(1);
      expect(writes[0]).toContain('改过之后的内容');
      expect(writes[0]).toContain('行政:出错之后补的一条');
      expect(writes[0]).not.toContain('电话沟通');
    } finally { vi.unstubAllGlobals(); }
  });

  it('the copy is generated from the dialog\'s state at click time, not from the text drawn earlier (r2 H4)', async () => {
    const writes: string[] = [];
    vi.stubGlobal('navigator', { clipboard: { writeText: async (t: string) => { writes.push(t); } } });
    try {
      const { m, el } = mk(() => new CommitPendingError('提交状态无法确认'));
      el().find('button', 'save')!.fire('click'); await new Promise(r => setTimeout(r, 0));
      (m as unknown as { rows: Row[] }).rows[0]!.text = '不经过编辑框改的内容';
      el().find('button', 'copy-draft')!.fire('click'); await new Promise(r => setTimeout(r, 0));
      expect(writes[0]).toContain('不经过编辑框改的内容');
      expect(el().find('textarea', 'draft-text')!.value).toBe(writes[0]);
    } finally { vi.unstubAllGlobals(); }
  });

  it('when the clipboard is unavailable, says to copy by hand from the text box', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => { throw new Error('没有权限'); } } });
    try {
      const { el } = mk(() => new CommitPendingError('提交状态无法确认'));
      el().find('button', 'save')!.fire('click'); await new Promise(r => setTimeout(r, 0));
      el().find('button', 'copy-draft')!.fire('click'); await new Promise(r => setTimeout(r, 0));
      expect(el().find('div', 'copy-note')!.text).toContain('手动复制');
      expect(el().find('textarea', 'draft-text')!.value).toContain('电话沟通');
    } finally { vi.unstubAllGlobals(); }
  });

  it('paused writes through the dialog: nothing started, draft kept, copy box offered (r1 G7)', async () => {
    const { WritesPausedError } = await import('../../src/shell/lock');
    const { m, el, row } = mk(() => new WritesPausedError('本次保存没有开始:检测到保存日志,但无法读取它。'));
    el().find('button', 'save')!.fire('click'); await new Promise(r => setTimeout(r, 0));
    const t = shown(el);
    expect(t).toMatch(/^本次保存没有开始:检测到保存日志,但无法读取它。草稿还在这里;如果要重启,请先点下面的「复制完整草稿」留底。/);
    expect((m as unknown as { opened: boolean }).opened).toBe(true);
    expect(row().find('input', 'text')!.value).toBe('电话沟通');
    expect(el().find('textarea', 'draft-text')!.value).toContain('电话沟通');
  });

  it('an ordinary failure does not show the copy box (the draft is safe in the open dialog)', async () => {
    const { el } = mk(() => new Error('磁盘已满'));
    el().find('button', 'save')!.fire('click'); await new Promise(r => setTimeout(r, 0));
    expect(el().find('textarea', 'draft-text')).toBeUndefined();
  });
});

// ───── 审计 r1 G1:改名与加别名对手改过的项目笔记照常可用 ─────
import { addAliasToDeal, renameDealNote } from '../../src/shell/deal-identity';
import { parseFrontmatter } from '../../src/core/frontmatter';

describe('rename and add alias on hand-edited deal notes (r1 G1)', () => {
  const P = '项目/示例项目甲.md';
  const shapes: Array<[string, (t: string) => string, string[]]> = [
    ['name as a one-item list', t => t.replace('name: 示例项目甲', 'name: [示例项目甲]'), []],
    ['aliases as a single string', t => t.replace('aliases: []', 'aliases: 甲'), ['甲']],
    ['aliases list with a blank item', t => t.replace('aliases: []', 'aliases:\n  - 甲\n  - ""'), ['甲', '']],
  ];
  for (const [label, edit, aliases] of shapes) {
    it(`${label}: 为项目添加别名 succeeds and keeps the user's own property`, async () => {
      const { fake, dealId } = await seed();
      fake.store.set(P, edit(fake.store.get(P)!).replace('tags: [deal]', 'tags: [deal]\n用户属性: 保留我'));
      await addAliasToDeal(fake.app as never, dealId, '甲公司');
      const after = fake.store.get(P)!;
      expect(parseFrontmatter(after).data.aliases).toEqual([...aliases, '甲公司']);
      expect(after).toContain('用户属性: 保留我');
    });
    it(`${label}: 重命名项目 succeeds, old name kept as an alias, user property kept`, async () => {
      const { fake, dealId } = await seed();
      fake.store.set(P, edit(fake.store.get(P)!).replace('tags: [deal]', 'tags: [deal]\n用户属性: 保留我'));
      const plan = await renameDealNote(fake.app as never, dealId, '示例项目丙');
      const after = fake.store.get(plan.toPath)!;
      expect(parseFrontmatter(after).data.name).toBe('示例项目丙');
      expect(parseFrontmatter(after).data.aliases).toEqual([...aliases, '示例项目甲']);
      expect(after).toContain('用户属性: 保留我');
    });
  }
});

describe('identity edits refuse a multi-line aliases list instead of half-writing it', () => {
  it('为项目添加别名 and 重命名项目 stop with a reason and leave the note byte-for-byte', async () => {
    const { fake, dealId } = await seed();
    const P = '项目/示例项目甲.md';
    fake.store.set(P, fake.store.get(P)!.replace('aliases: []', 'aliases: [\n  甲,\n  乙\n]'));
    const before = fake.store.get(P);
    await expect(addAliasToDeal(fake.app as never, dealId, '丙')).rejects.toThrow(/属性区写法插件不能安全修改.*aliases/);
    await expect(renameDealNote(fake.app as never, dealId, '示例项目丙')).rejects.toThrow(/不能安全修改/);
    expect(fake.store.get(P)).toBe(before);
  });
});

// ───── 审计 r2 H1:顶格的 ]、键后注释的块列表 ─────
describe('identity edits share the writer\'s value span (r2 H1)', () => {
  const P = '项目/示例项目甲.md';
  it('a closer alone at column 0: 为项目添加别名 and 重命名项目 refuse, note byte-for-byte, no orphan ]', async () => {
    const { fake, dealId } = await seed();
    fake.store.set(P, fake.store.get(P)!.replace('aliases: []', 'aliases: [甲别名,\n]'));
    const before = fake.store.get(P);
    await expect(addAliasToDeal(fake.app as never, dealId, '丙')).rejects.toThrow(/属性区写法插件不能安全修改.*aliases/);
    await expect(renameDealNote(fake.app as never, dealId, '示例项目丙')).rejects.toThrow(/不能安全修改/);
    expect(fake.store.get(P)).toBe(before);
    expect(fake.store.has('项目/示例项目丙.md')).toBe(false);
  });
  it('`aliases: # 旧称` with a block list (and a comment between items): both commands refuse, note byte-for-byte (r3 H4)', async () => {
    for (const form of ['aliases: # 旧称\n  - 甲\n  - 乙', 'aliases:\n  - 甲\n  # 说明\n  - 乙']) {
      const { fake, dealId } = await seed();
      fake.store.set(P, fake.store.get(P)!.replace('aliases: []', form));
      const before = fake.store.get(P);
      await expect(addAliasToDeal(fake.app as never, dealId, '丙')).rejects.toThrow(/第 \d+ 行:.*属性区写法插件不能安全修改.*请在 Obsidian 里直接改 aliases/);
      await expect(renameDealNote(fake.app as never, dealId, '示例项目丙')).rejects.toThrow(/不能安全修改.*name、aliases/);
      expect(fake.store.get(P), form).toBe(before);
      expect(fake.store.has('项目/示例项目丙.md')).toBe(false);
    }
  });
});

describe('identity edits preserve old alias values', () => {
  const path = '项目/示例项目甲.md';

  it.each([
    ['aliases: ["旧\\x20名"]', 4],
    ['aliases: {"x":"甲 # 乙"}', 4],
    ['aliases: [[甲, 乙], 丙]', 4],
    ['aliases: [甲: 乙]', 4],
    ['aliases: [甲, true, null, 12]', 4],
    ['aliases: 2026', 4],
    ['aliases:\n  - 甲\n  - {乙: 丙}', 6],
    ['aliases:\n  - "旧\\x20名"', 5],
  ])('refuses %s before changing either the note or its path', async (aliases, line) => {
    const { fake, dealId } = await seed();
    const before = fake.store.get(path)!.replace('aliases: []', aliases);
    fake.store.set(path, before);

    for (const edit of [addAliasToDeal, renameDealNote]) {
      await expect(edit(fake.app as never, dealId, '示例新名')).rejects.toThrow('「' + path + '」第 ' + line + ' 行');
      expect(fake.store.get(path)).toBe(before);
      expect(fake.renamed).toEqual([]);
    }
  });

  it('rejects an unsupported alias introduced while the command is open', async () => {
    const { fake, dealId } = await seed();
    const external = fake.store.get(path)!.replace('aliases: []', 'aliases: ["旧\\x20名"]');
    const vault = fake.app.vault;
    const process = vault.process;
    vault.process = (file, edit) => {
      if (file.path === path) fake.externalWrite(path, external);
      return process(file, edit);
    };

    await expect(renameDealNote(fake.app as never, dealId, '新项目')).rejects.toThrow('「' + path + '」第 4 行');
    expect(fake.store.get(path)).toBe(external);
    expect(fake.renamed).toEqual([]);
  });

  it('keeps quoted punctuation, escapes, duplicate and blank text through both writes', async () => {
    const { fake, dealId } = await seed();
    const aliases = ['甲,乙', '乙 # 丙', "旧'名", '旧\t名', '旧\\名', '   ', '甲,乙', '{原称}', '12', '甲:\u00a0乙'];
    fake.store.set(path, fake.store.get(path)!.replace('aliases: []', 'aliases: ["甲,乙", "乙 # 丙", \'旧\'\'名\', "旧\\t名", "旧\\\\名", "   ", "甲,乙", "{原称}", "12", "甲:\u00a0乙",]'));
    await addAliasToDeal(fake.app as never, dealId, '另一个名字');
    expect(parseFrontmatter(fake.store.get(path)!).data.aliases).toEqual([...aliases, '另一个名字']);
    const plan = await renameDealNote(fake.app as never, dealId, '示例新名');
    expect(parseFrontmatter(fake.store.get(plan.toPath)!).data.aliases).toEqual([...aliases, '另一个名字', '示例项目甲']);
  });
});

describe('identity rewrites checked by an independent YAML parser', () => {
  const path = '项目/示例项目甲.md';
  const yaml = (text: string) => loadYaml(text.split(/^---[ \t]*$/m)[1]!) as { name: unknown; aliases: unknown };

  it('keeps numeric strings, order, duplicates and the old numeric project name through both commands', async () => {
    const { fake, dealId } = await seed();
    const old = fake.store.get(path)!.replace('name: 示例项目甲', 'name: "0b101"')
      .replace('aliases: []', 'aliases: ["1_000", "0b11", "1.2e3", "0xCA_FE", "甲别称", "甲别称"]');
    fake.store.set(path, old);
    const prior = ['1_000', '0b11', '1.2e3', '0xCA_FE', '甲别称', '甲别称'];
    expect(yaml(old)).toMatchObject({ name: '0b101', aliases: prior });
    await addAliasToDeal(fake.app as never, dealId, '新别称');
    const appended = fake.store.get(path)!;
    expect(yaml(appended)).toMatchObject({ name: '0b101', aliases: [...prior, '新别称'] });
    expect(appended).toContain('aliases: ["1_000", "0b11"');
    const plan = await renameDealNote(fake.app as never, dealId, '示例新名');
    expect(yaml(fake.store.get(plan.toPath)!)).toMatchObject({ name: '示例新名', aliases: [...prior, '新别称', '0b101'] });
  });

  it.each(['1_000', '0b11'])('refuses the unquoted numeric value %s with its location', async scalar => {
    const { fake, dealId } = await seed();
    const prior = fake.store.get(path)!.replace('aliases: []', 'aliases: [' + scalar + ']');
    if (scalar === '0b11') expect(yaml(prior).aliases).toEqual([3]);
    fake.store.set(path, prior);
    for (const edit of [addAliasToDeal, renameDealNote]) {
      await expect(edit(fake.app as never, dealId, '示例新名')).rejects.toThrow('「' + path + '」第 4 行');
      expect(fake.store.get(path)).toBe(prior);
      expect(fake.renamed).toEqual([]);
    }
  });

  it('re-escapes decoded noncharacters when appending and renaming, including old name promotion', async () => {
    const { fake, dealId } = await seed();
    const prior = fake.store.get(path)!.replace('name: 示例项目甲', 'name: "旧\\uFFFE正式名"')
      .replace('aliases: []', 'aliases: ["甲\\uFFFF旧称", "甲\\uFFFE旧称"]');
    fake.store.set(path, prior);
    const aliases = ['甲\uFFFF旧称', '甲\uFFFE旧称'];
    expect(yaml(prior)).toMatchObject({ name: '旧\uFFFE正式名', aliases });
    await addAliasToDeal(fake.app as never, dealId, '新别称');
    const appended = fake.store.get(path)!;
    expect(yaml(appended)).toMatchObject({ aliases: [...aliases, '新别称'] });
    expect(appended).not.toMatch(/[\uFFFE\uFFFF]/);
    const plan = await renameDealNote(fake.app as never, dealId, '示例新名');
    const renamed = fake.store.get(plan.toPath)!;
    expect(yaml(renamed)).toMatchObject({ aliases: [...aliases, '新别称', '旧\uFFFE正式名'] });
    expect(renamed).not.toMatch(/[\uFFFE\uFFFF]/);
  });

  it('refuses promotion of an old project name that cannot be decoded losslessly', async () => {
    const { fake, dealId } = await seed();
    const prior = fake.store.get(path)!.replace('name: 示例项目甲', 'name: "旧\\x20名"');
    expect(yaml(prior).name).toBe('旧 名');
    fake.store.set(path, prior);
    await expect(renameDealNote(fake.app as never, dealId, '示例新名')).rejects.toThrow('「' + path + '」第 3 行');
    expect(fake.store.get(path)).toBe(prior);
    expect(fake.renamed).toEqual([]);
  });

  it.each(['2026-12-08 Team', "'甲:\"乙'"])('keeps legal string %s through two consecutive writes', async input => {
    const { fake, dealId } = await seed();
    const prior = fake.store.get(path)!.replace('aliases: []', 'aliases: ' + input);
    const old = yaml(prior).aliases;
    expect(typeof old).toBe('string');
    fake.store.set(path, prior);
    await addAliasToDeal(fake.app as never, dealId, '新别称');
    const plan = await renameDealNote(fake.app as never, dealId, '示例新名');
    expect(yaml(fake.store.get(plan.toPath)!)).toMatchObject({ name: '示例新名', aliases: [old, '新别称', '示例项目甲'] });
  });
});
