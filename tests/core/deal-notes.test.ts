import { describe, it, expect } from 'vitest';
import { listDeals, suggestDeals, dealSuggestionLabels, dealLabels, renameDeal, addAlias, createDeal } from '../../src/core/deals';
import { activityPlan, dealStatuses, deriveActivity, describeActivityProblems } from '../../src/core/activity';
import { findStageViolations, baselineCandidates, applyNoteEdit } from '../../src/core/stages';
import { buildSave, loadReport, type BuiltSave } from '../../src/core/reports';
import { findDealNoteProblems, describeDealNoteProblems } from '../../src/core/deal-notes';
import { parseFrontmatter } from '../../src/core/frontmatter';

/**
 * DATA-03:在 Obsidian 里手工改项目笔记的属性之后,台账(项目列表、并行状态、最近一次)与时间线(事件按 deal_id 归到项目)仍正确,
 * 核心读取不抛错、不丢项目;读不懂的地方给出「哪篇笔记、第几行、怎么改」的提示。全部为虚构数据。
 */
const T = '2026-12-08';
const eng = (id: string, dealId: string) => [`跟进/${id}.md`, `---\nengagement_id: ${id}\ndeal_id: ${dealId}\nfund_id: 主基金\nstage: 线索\noutcome:\ndrop_reason:\nstarted: 2026-11-01\n---\n`] as const;
const ev = (id: string, dealId: string, engId: string, day: string) => [`事件/${id}.md`, `---\nevent_id: ${id}\ndeal_id: ${dealId}\nengagement_id: ${engId}\ntype: 进展\nweek: 2026-11-30\nday: ${day}\nauthor: 作者甲\nsource: "[[周报/2026-W49-作者甲]]"\n---\n正文\n`] as const;
const note = (fm: string, body = '# 示例项目甲\n') => `---\n${fm}\n---\n${body}`;
const P = '项目/示例项目甲.md';
/** 审计 r3:合法但不在简单属性区白名单里的写法——台账照读,只有一条「从第 N 行起插件读不全」的提示 */
const onlyNotSimple = (problems: ReadonlyArray<{ line: number | null; message: string }>, line: number) =>
  expect(problems).toEqual([expect.objectContaining({ line, message: expect.stringMatching(/写法插件读不全.*「重命名项目」「为项目添加别名」.*不会修改这篇笔记/) })]);
const vault = (dealNote: string, extra: Array<readonly [string, string]> = []) =>
  new Map<string, string>([[P, dealNote], eng('eng-1', 'd-1'), ev('ev-1', 'd-1', 'eng-1', '2026-12-03'), ...extra]);

/** 核心读取的整条链路:任何一步抛错都算失败。返回项目甲在台账里的样子。 */
function readAll(v: Map<string, string>) {
  const deals = listDeals(v);
  const statuses = dealStatuses(v, T);
  const plan = activityPlan(v);
  describeActivityProblems(plan);
  findStageViolations(v);
  baselineCandidates(v);
  dealLabels(deals); dealSuggestionLabels(deals); suggestDeals(deals, '甲');
  const problems = findDealNoteProblems(v);
  describeDealNoteProblems(problems, 3);
  return { deals, deal: deals.find(d => d.id === 'd-1'), status: statuses.find(s => s.deal.id === 'd-1'), plan, problems, activity: deriveActivity(v) };
}

describe('hand-edited deal notes keep the ledger and timeline right (DATA-03)', () => {
  it('baseline: a plugin-written note reads cleanly with no problems', () => {
    const r = readAll(vault(note('deal_id: d-1\nname: 示例项目甲\naliases: []\ntags: [deal]\nengagement_summary: ["主基金 · 线索"]\nlast_activity: 2026-12-03\nstale_from: 2027-01-03\nstale_next: 主基金 · 线索')));
    expect(r.deal?.name).toBe('示例项目甲');
    expect(r.status?.lastActivity).toBe('2026-12-03');
    expect(r.problems).toEqual([]);
    expect(r.plan.edits.filter(e => e.path === P)).toEqual([]);
  });

  it('name, aliases and sector changed by hand (incl. quotes, block list, indentation style): read as written', () => {
    const r = readAll(vault(note("deal_id: 'd-1'\nname: \"示例项目甲(新名)\"\naliases:\n    - 甲\n    - '甲公司'\nsector:   具身智能   # 用户加的注释\ntags:\n- deal")));
    expect(r.deal).toMatchObject({ name: '示例项目甲(新名)', aliases: ['甲', '甲公司'], sector: '具身智能' });
    expect(suggestDeals(r.deals, '甲公司')[0]?.deal.id).toBe('d-1');
    expect(r.status?.lastActivity).toBe('2026-12-03'); // 时间线(按 deal_id 归属的事件)不受影响
    onlyNotSimple(r.problems, 7); // 行尾注释
  });

  it('string/list mixed up: aliases as a single string, name/sector/deal_id as one-item lists still work', () => {
    const r = readAll(vault(note('deal_id: [d-1]\nname: [示例项目甲]\naliases: 甲\nsector: [具身智能]\ntags: deal')));
    expect(r.deal).toMatchObject({ id: 'd-1', name: '示例项目甲', aliases: ['甲'], sector: '具身智能' });
    expect(r.deal?.nameless).toBeUndefined();
    expect(r.status?.items.map(i => i.engagementId)).toEqual(['eng-1']); // 跟进仍挂在这个项目上
    expect(r.status?.lastActivity).toBe('2026-12-03');
    // deal_id 写成列表:插件认得出,但项目页里按 deal_id 匹配的「跟进」「时间线」表会是空的——要提示
    expect(r.problems).toEqual([expect.objectContaining({ path: P, line: 2, message: expect.stringMatching(/deal_id 写成了列表.*时间线.*deal_id: d-1/) })]);
  });

  it('user-added properties of any shape are ignored and kept', () => {
    const fm = 'deal_id: d-1\nname: 示例项目甲\ntags: [deal]\nrating: 5\ncontacts:\n  ceo: 某人\n  cfo: 某人乙\nnotes: |\n  第一行\n  last_activity: 不是属性\n备注: 用户自己的\nlast_activity_note: 用户的';
    const v = vault(note(fm));
    const r = readAll(v);
    expect(r.deal?.name).toBe('示例项目甲');
    onlyNotSimple(r.problems, 7); // 嵌套的 contacts
    // 审计 r3:属性区不简单时派生属性不写,整篇列入 skipped,一个字节都不改
    expect(r.plan.edits.some(x => x.path === P)).toBe(false);
    expect(r.plan.skipped).toContain(P);
  });

  it('derived properties deleted by hand are rebuilt from events, not treated as errors', () => {
    const v = vault(note('deal_id: d-1\nname: 示例项目甲\ntags: [deal]'));
    const r = readAll(v);
    expect(r.problems).toEqual([]);
    const after = applyNoteEdit(v.get(P)!, r.plan.edits.find(x => x.path === P)!);
    expect(parseFrontmatter(after).data).toMatchObject({ engagement_summary: ['主基金 · 线索'], last_activity: '2026-12-03', stale_from: '2027-01-03', stale_next: '主基金 · 线索' });
  });

  it('a derived property overwritten with a user value of another type is left alone and reported, not thrown', () => {
    const r = readAll(vault(note('deal_id: d-1\nname: 示例项目甲\ntags: [deal]\nengagement_summary: 我自己写的摘要\nlast_activity: [2026-12-01]')));
    expect(r.plan.conflicts.map(c => c.key).sort()).toEqual(['engagement_summary', 'last_activity']);
    expect(r.status?.lastActivity).toBe('2026-12-03'); // 台账的「最近一次」来自事件,不来自被改坏的属性
  });

  it('broken YAML in a deal note: never throws, names the file and line, and says the project is not recognised', () => {
    for (const [fm, line] of [['  deal_id: d-1\nname: 示例项目甲\ntags: [deal]', 2], ['deal_id: d-1\nname:示例项目甲\ntags: [deal]', 3], ['deal_id: d-1\nname: 示例项目甲\ntags: [deal\n', 4]] as const) {
      const r = readAll(vault(note(fm)));
      expect(r.problems.find(p => p.path === P && p.line === line), fm).toBeDefined();
    }
    // 闭合线丢了:插件读不到 deal_id,说清楚这个项目暂时不会出现在哪里
    const r = readAll(vault(`---\ndeal_id: d-1\nname: 示例项目甲\n# 示例项目甲\n`));
    expect(r.deal).toBeUndefined();
    const msgs = r.problems.filter(p => p.path === P).map(p => p.message).join('\n');
    expect(msgs).toContain('没有单独一行的 ---');
    expect(msgs).toMatch(/读不到.*deal_id.*台账/);
  });

  it('no deal tag: still a project for the plugin, but the ledger view will not show it — say so', () => {
    const r = readAll(vault(note('deal_id: d-1\nname: 示例项目甲\ntags: [重点]')));
    expect(r.deal?.id).toBe('d-1');
    expect(r.problems).toEqual([expect.objectContaining({ path: P, message: expect.stringMatching(/没有 deal 标签.*项目台账/) })]);
    expect(readAll(vault(note('deal_id: d-1\nname: 示例项目甲\ntags: ["#deal", 重点]'))).problems).toEqual([]);
    expect(readAll(vault(note('deal_id: d-1\nname: 示例项目甲'), []).set(P, note('deal_id: d-1\nname: 示例项目甲', '正文 #deal\n'))).problems).toEqual([]);
    expect(readAll(vault(note('deal_id: d-1\nname: 示例项目甲\ntags: [deal/重点]'))).problems).toEqual([]);
  });

  it('a missing or unusable name falls back to the path and says so; deal_id that is not text is reported', () => {
    expect(readAll(vault(note('deal_id: d-1\ntags: [deal]'))).problems).toEqual([expect.objectContaining({ message: expect.stringContaining('缺少属性 name') })]);
    const bad = readAll(vault(note('deal_id: [d-1, d-2]\nname: 示例项目甲\ntags: [deal]')));
    expect(bad.deal).toBeUndefined();
    expect(bad.problems).toEqual([expect.objectContaining({ line: 2, message: expect.stringMatching(/deal_id.*不是一段文字.*认不出/) })]);
  });

  it('two notes with the same deal_id are pointed out', () => {
    const r = readAll(vault(note('deal_id: d-1\nname: 示例项目甲\ntags: [deal]'), [['项目/示例项目甲 (1).md', note('deal_id: d-1\nname: 示例项目甲\ntags: [deal]')]]));
    expect(r.problems.map(p => p.message).join('\n')).toMatch(/项目 ID d-1.*「项目\/示例项目甲 \(1\)\.md」/);
  });

  it('other notes in the project folder without deal_id are not reported', () => {
    expect(readAll(vault(note('deal_id: d-1\nname: 示例项目甲\ntags: [deal]'), [['项目/说明.md', '随手记\n']])).problems).toEqual([]);
  });

  it('identity actions keep working on a hand-edited note (one-item lists, string aliases)', () => {
    const v = vault(note('deal_id: [d-1]\nname: [示例项目甲]\naliases: 甲\ntags: [deal]'));
    expect(addAlias(v, 'd-1', '甲公司').aliases).toEqual(['甲', '甲公司']);
    expect(renameDeal(v, 'd-1', '示例项目丙').aliases).toEqual(['甲', '示例项目甲']);
  });

  it('a weekly report keeps loading and saving after the deal note was edited by hand', () => {
    const v = new Map<string, string>([[P, note('deal_id: d-1\nname: 示例项目甲\naliases: []\ntags: [deal]')]]);
    const apply = (r: BuiltSave) => { for (const w of r.writes) v.set(w.path, w.content); for (const x of r.replaces) v.set(x.path, x.after); };
    apply(buildSave(v, { author: '作者甲', week: '2026-11-30', rows: [{ dealId: 'd-1', type: '进展', text: '第一条', day: '2026-12-03' }] }, () => '00000001'));
    v.set(P, note("deal_id: [d-1]\nname: '示例项目甲(改名)'\naliases: 甲\ntags: deal\n自定义: 值"));
    const l = loadReport(v, '作者甲', '2026-11-30')!;
    expect(l.rows.map(r => r.dealId)).toEqual(['d-1']);
  });

  it('describeDealNoteProblems: file and line on every item, a count when there are more, and what to do', () => {
    const ps = [1, 2, 3, 4].map(i => ({ path: `项目/示例${i}.md`, line: i + 1, message: '冒号后面要有一个空格' }));
    const t = describeDealNoteProblems(ps, 3);
    expect(t).toContain('项目/示例1.md 第 2 行:冒号后面要有一个空格');
    expect(t).toContain('还有 1 处');
    expect(t).toContain('检查跟进数据');
    expect(t).not.toContain('项目/示例4.md');
    expect(describeDealNoteProblems([{ path: P, line: null, message: '没有 deal 标签' }], 3)).toContain(`${P}:没有 deal 标签`);
  });

  it('never throws on odd values anywhere in the deal note (fuzz over shapes)', () => {
    const shapes = ['', 'true', 'null', '[]', '[a, b]', '"引号"', "'单引号'", '{a: 1}', '[未闭合', '"未闭合', '|', '>-'];
    for (const s of shapes) for (const key of ['deal_id', 'name', 'aliases', 'sector', 'tags', 'engagement_summary', 'last_activity', 'stale_from', 'stale_next']) {
      const fm = `deal_id: d-1\nname: 示例项目甲\ntags: [deal]\n${key}: ${s}`;
      expect(() => readAll(vault(note(fm))), `${key}: ${s}`).not.toThrow();
    }
  });

  it('createDeal output passes the checker (no false alarms on fresh notes)', () => {
    const { writes } = createDeal(new Map(), { name: '示例项目丁', sector: '新材料' }, () => 'abcd1234');
    expect(findDealNoteProblems(new Map(writes.map(w => [w.path, w.content])))).toEqual([]);
  });
});

// ───── 审计 r1 ─────
describe('r1 H1 / M1', () => {
  it('valid user properties (name starting with -, name with a colon, Tab in multi-line text) raise no warning and keep the deal', () => {
    const r = readAll(vault(note('deal_id: d-1\nname: 示例项目甲\ntags: [deal]\n-备注: 合法属性\n回访:二期: 值\n多行: |\n  第一行\t带 Tab\n  \t以 Tab 开头\nurl:https://不是插件的键')));
    expect(r.deal?.name).toBe('示例项目甲');
    onlyNotSimple(r.problems, 7); // 块文字(没有格式告警,只有「插件读不全」)
    const plain = readAll(vault(note('deal_id: d-1\nname: 示例项目甲\ntags: [deal]\n-备注: 合法属性\n回访:二期: 值')));
    expect(plain.problems).toEqual([]); // 以 - 开头、带冒号的属性名在白名单里
  });

  it('deal tag kept but deal_id deleted: the note is named, with what to do, and the text is not touched', () => {
    const v = vault(note('name: 示例项目甲\ntags: [deal]'));
    const before = v.get(P);
    const r = readAll(v);
    expect(r.deal).toBeUndefined();
    expect(r.problems).toEqual([expect.objectContaining({ path: P, line: 3, message: expect.stringMatching(/带 deal 标签,但缺少属性 deal_id.*找回原来的 deal_id/) })]);
    expect(v.get(P)).toBe(before);
    // 标签写成块列表或一段文字也认得出
    expect(readAll(vault(note('name: 示例项目甲\ntags:\n  - deal'))).problems).toHaveLength(1);
    expect(readAll(vault(note('name: 示例项目甲\ntags: deal'))).problems).toHaveLength(1);
  });

  it('a blank line inserted above the fence: the fence line is named and the project is said to be missing', () => {
    const r = readAll(vault(`\n${note('deal_id: d-1\nname: 示例项目甲\ntags: [deal]')}`));
    expect(r.deal).toBeUndefined();
    expect(r.problems.map(p => [p.line, p.message])).toEqual([
      [2, expect.stringContaining('属性区上面多了 1 个空行')],
      [null, expect.stringMatching(/读不到.*deal_id/)], // 「因为上面的格式问题」排在它指的问题后面
    ]);
  });
});

describe('r1b G2 / G3 / G4 on deal notes', () => {
  const fm = 'deal_id: d-1\nname: 示例项目甲\ntags: [deal]';
  for (const [label, text, line] of [
    ['blank line before', `\n---\n${fm}\n---\n# 甲\n`, 2],
    ['missing opening ---', `${fm}\n---\n# 甲\n`, 1],
    ['---- opening', `----\n${fm}\n---\n# 甲\n`, 1],
    ['leading spaces', ` ---\n${fm}\n---\n# 甲\n`, 1],
  ] as const) {
    it(`${label}: the deal is named with the fence line and said to be missing`, () => {
      const r = readAll(vault(text));
      expect(r.deal).toBeUndefined();
      expect(r.problems.find(p => p.line === line)?.message).toMatch(/---/);
      expect(r.problems.some(p => p.line === null && /读不到.*deal_id/.test(p.message))).toBe(true);
    });
  }
  it('an ordinary note in the project folder with dash lines is not reported', () => {
    expect(readAll(vault(note(fm), [['项目/说明.md', '# 说明\n\n----\n一段文字\n---\n'], ['项目/草稿.md', '\n---\n只是分隔线\n---\n']])).problems).toEqual([]);
  });
  it("G3: '' escapes, quotes in a map, multi-line flow tags (still counts as the deal tag), Tab in block text: no warning", () => {
    const r = readAll(vault(note("deal_id: d-1\nname: 'O''Reilly #1'\ntags: [\n\n  deal,\n  重点\n]\nsector: {\"a #b\": 1}\nmeta: {\n  a: 1\n}\nnotes: |\n  \t内容带 Tab")));
    expect(r.deal?.name).toBe("O'Reilly #1");
    onlyNotSimple(r.problems, 4); // 引号里的 ' #' 不是注释(第 3 行简单);多行的 [ … ] 从第 4 行起不简单,提示停在第一处

  });
  it('G4: deal_id empty or [] -> its line, and no reference to problems above', () => {
    for (const v of ['deal_id:', 'deal_id: []']) {
      const r = readAll(vault(note(`${v}\nname: 示例项目甲\ntags: [deal]`)));
      expect(r.problems).toEqual([{ path: P, line: 2, message: expect.stringContaining('属性 deal_id 是空的') }]);
      expect(r.problems[0]!.message).not.toContain('上面');
    }
  });
});
