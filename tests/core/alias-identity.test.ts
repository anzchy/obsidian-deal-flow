import { describe, it, expect } from 'vitest';
import { addAlias, applyRenameToContent, createDeal, dealSuggestionLabels, DealError, firstContactYear, listDeals, renameDeal, suggestDeals, type Deal } from '../../src/core/deals';
import { parseFrontmatter } from '../../src/core/frontmatter';

const note = (id: string, name: string, extra = '', aliases: string[] = []) =>
  `---\ndeal_id: ${id}\nname: ${name}\naliases: [${aliases.join(', ')}]\n${extra}tags: [deal]\n---\n# ${name}\n\n## 跟进\n`;
const vault = (entries: Record<string, string>) => new Map(Object.entries(entries));
const deal = (id: string, name: string, aliases: string[] = [], sector?: string): Deal => ({ id, name, aliases, path: `项目/${name}.md`, ...(sector ? { sector } : {}) });

describe('sector (赛道) on a project', () => {
  it('is read from the note, trimmed, and absent when empty', () => {
    const v = vault({ '项目/甲.md': note('d-1', '示例项目甲', 'sector: " 固态电池 "\n'), '项目/乙.md': note('d-2', '示例项目乙') });
    const ds = listDeals(v);
    expect(ds.find(d => d.id === 'd-1')?.sector).toBe('固态电池');
    expect(ds.find(d => d.id === 'd-2')).not.toHaveProperty('sector');
  });
  it('createDeal writes sector only when given', () => {
    const a = createDeal(vault({}), { name: '示例项目甲', sector: ' 固态电池 ' }, () => 'a1b2c3d4');
    expect(parseFrontmatter(a.writes[0]!.content).data.sector).toBe('固态电池');
    expect(a.deal.sector).toBe('固态电池');
    const b = createDeal(vault({}), { name: '示例项目乙' }, () => 'a1b2c3d4');
    expect(parseFrontmatter(b.writes[0]!.content).data).not.toHaveProperty('sector');
  });
});

describe('suggestDeals (DEAL-02)', () => {
  const ds = [deal('d-1', '示例项目甲', ['甲公司', 'Alpha']), deal('d-2', '示例项目乙', ['乙']), deal('d-3', '甲子科技')];
  it('empty query lists everything in the given order', () => {
    expect(suggestDeals(ds, '  ').map(s => s.deal.id)).toEqual(['d-1', 'd-2', 'd-3']);
  });
  it('finds a project by one of its aliases and says it matched by alias', () => {
    const r = suggestDeals(ds, 'alpha');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ via: 'alias', alias: 'Alpha' });
    expect(r[0]!.deal.id).toBe('d-1');
  });
  it('ranks exact > prefix > contains, then keeps input order', () => {
    const r = suggestDeals([deal('d-1', '甲子科技'), deal('d-2', '示例项目甲'), deal('d-3', '甲')], '甲');
    expect(r.map(s => s.deal.id)).toEqual(['d-3', 'd-1', 'd-2']);
  });
  it('is case/space-insensitive and never fuzzy', () => {
    expect(suggestDeals([deal('d-1', 'Acme  Robotics')], ' acme robotics ').map(s => s.deal.id)).toEqual(['d-1']);
    expect(suggestDeals([deal('d-1', '示例项目甲')], '示例甲')).toEqual([]); // 不是子串,就不猜
  });
  it('a project matching by both name and alias appears once', () => {
    expect(suggestDeals([deal('d-1', '甲公司', ['甲公司简称'])], '甲公司')).toHaveLength(1);
  });
});

describe('dealSuggestionLabels (DEAL-02)', () => {
  it('shows 正式名 · 赛道 · 首次接触年份 using the earliest engagement', () => {
    const ds = [deal('d-1', '示例项目甲', [], '固态电池')];
    const es = [{ dealId: 'd-1', started: '2026-03-02' }, { dealId: 'd-1', started: '2025-11-20' }, { dealId: 'd-2', started: '2020-01-01' }];
    expect(dealSuggestionLabels(ds, es)['d-1']).toBe('示例项目甲 · 固态电池 · 2025');
  });
  it('omits what is unknown, so a plain project keeps its plain name', () => {
    expect(dealSuggestionLabels([deal('d-1', '示例项目甲')])['d-1']).toBe('示例项目甲');
    expect(dealSuggestionLabels([deal('d-1', '示例项目甲')], [{ dealId: 'd-1', started: '2026-01-05' }])['d-1']).toBe('示例项目甲 · 2026');
  });
  it('tells two same-name companies apart by sector and year', () => {
    const ds = [deal('d-1', '示例项目庚', [], '机器人'), deal('d-2', '示例项目庚', [], '储能')];
    const l = dealSuggestionLabels(ds);
    expect(l['d-1']).toBe('示例项目庚 · 机器人');
    expect(l['d-2']).toBe('示例项目庚 · 储能');
  });
  it('still tells apart two companies identical in name, sector and year', () => {
    const ds = [{ ...deal('d-aaaa1111', '示例项目庚', [], '机器人'), path: '项目/示例项目庚.md' }, { ...deal('d-bbbb2222', '示例项目庚', [], '机器人'), path: '项目/示例项目庚 (2).md' }];
    const l = dealSuggestionLabels(ds);
    expect(new Set(Object.values(l)).size).toBe(2);
    expect(l['d-aaaa1111']).toContain('aaaa1111');
  });
  it('firstContactYear ignores malformed dates', () => {
    expect(firstContactYear('d-1', [{ dealId: 'd-1', started: '' }, { dealId: 'd-1', started: '去年' }])).toBe('');
  });
});

describe('addAlias (DEAL-02)', () => {
  const v = vault({ '项目/甲.md': note('d-1', '示例项目甲', '', ['甲公司']) });
  it('appends a trimmed alias', () => expect(addAlias(v, 'd-1', '  Alpha  ').aliases).toEqual(['甲公司', 'Alpha']));
  it('refuses empty, the project name and an existing alias (case-insensitive)', () => {
    for (const a of ['', '  ', '示例项目甲', '甲公司', ' 示例项目甲 ']) {
      expect(() => addAlias(v, 'd-1', a), a).toThrow(DealError);
    }
    expect(() => addAlias(vault({ '项目/甲.md': note('d-1', 'Acme', '', ['Alpha']) }), 'd-1', 'ALPHA')).toThrow(/已经是/);
  });
  it('refuses an unknown project', () => expect(() => addAlias(v, 'd-x', 'x')).toThrow(/找不到/));
  it('an alias that another project already uses is allowed (only a hint; attribution stays a human choice)', () => {
    const two = vault({ '项目/甲.md': note('d-1', '示例项目甲', '', ['甲']), '项目/乙.md': note('d-2', '示例项目乙') });
    const aliases = addAlias(two, 'd-2', '甲').aliases;
    expect(aliases).toEqual(['甲']);
    two.set('项目/乙.md', note('d-2', '示例项目乙', '', aliases));
    expect(suggestDeals(listDeals(two), '甲').map(s => s.deal.id)).toEqual(['d-1', 'd-2']); // 两家都列出来,由人选
  });
});

describe('renameDeal (DEAL-03)', () => {
  const v = vault({ '项目/示例项目甲.md': note('d-1', '示例项目甲', '', ['甲公司']), '项目/示例项目乙.md': note('d-2', '示例项目乙') });
  it('keeps the id, turns the old name into an alias, and moves the note to the new name', () => {
    const p = renameDeal(v, 'd-1', '  示例项目丙 ');
    expect(p).toMatchObject({ oldName: '示例项目甲', newName: '示例项目丙', aliases: ['甲公司', '示例项目甲'], toPath: '项目/示例项目丙.md' });
    expect(p.deal.id).toBe('d-1');
  });
  it('applyRenameToContent changes name, aliases and the heading, and nothing else', () => {
    const before = note('d-1', '示例项目甲', '# 注释行\n', ['甲公司']);
    const after = applyRenameToContent(before, renameDeal(vault({ '项目/示例项目甲.md': before }), 'd-1', '示例项目丙'));
    const { data, body } = parseFrontmatter(after);
    expect(data).toMatchObject({ deal_id: 'd-1', name: '示例项目丙', aliases: ['甲公司', '示例项目甲'] });
    expect(body).toBe('# 示例项目丙\n\n## 跟进\n');
    expect(after).toContain('# 注释行');                                   // frontmatter 里的注释不动
  });
  it('does not duplicate an alias that already exists, and drops the new name from the aliases', () => {
    const w = vault({ '项目/示例项目甲.md': note('d-1', '示例项目甲', '', ['示例项目丙', '示例项目甲']) });
    expect(renameDeal(w, 'd-1', '示例项目丙').aliases).toEqual(['示例项目甲']);
  });
  it('rejects an unchanged, empty or unusable new name, and an unknown project', () => {
    expect(() => renameDeal(v, 'd-1', ' 示例项目甲 ')).toThrow(/一样/);
    expect(() => renameDeal(v, 'd-1', '')).toThrow(DealError);
    expect(() => renameDeal(v, 'd-1', '///')).toThrow(/文件名/);
    expect(() => renameDeal(v, 'd-x', '新名')).toThrow(/找不到/);
  });
  it('picks a free file name when the target exists, and never overwrites', () => {
    expect(renameDeal(v, 'd-1', '示例项目乙').toPath).toBe('项目/示例项目乙 (2).md');
  });
  it('leaves a hand-named file where it is (only the name and aliases change)', () => {
    const w = vault({ '项目/我自己起的名字.md': note('d-1', '示例项目甲') });
    expect(renameDeal(w, 'd-1', '示例项目丙').toPath).toBe('项目/我自己起的名字.md');
  });
  it('also follows a numbered duplicate file name', () => {
    const w = vault({ '项目/示例项目甲 (2).md': note('d-1', '示例项目甲'), '项目/示例项目甲.md': note('d-2', '示例项目甲') });
    expect(renameDeal(w, 'd-1', '示例项目丙').toPath).toBe('项目/示例项目丙.md');
  });
  it('after the rename the old name still finds the project', () => {
    const before = note('d-1', '示例项目甲');
    const after = applyRenameToContent(before, renameDeal(vault({ '项目/示例项目甲.md': before }), 'd-1', '示例项目丙'));
    const found = suggestDeals(listDeals(vault({ '项目/示例项目丙.md': after })), '示例项目甲');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ via: 'alias', alias: '示例项目甲' });
    expect(found[0]!.deal.id).toBe('d-1');
  });
  it('handles special characters in the old file name', () => {
    const w = vault({ '项目/甲(乙)+.md': note('d-1', '甲(乙)+') });
    expect(renameDeal(w, 'd-1', '新名').toPath).toBe('项目/新名.md');
  });
  it('keeps a note that lives in a sub-folder of 项目/ in that sub-folder', () => {
    const w = vault({ '项目/半导体/示例项目甲.md': note('d-1', '示例项目甲') });
    expect(renameDeal(w, 'd-1', '示例项目丙').toPath).toBe('项目/半导体/示例项目丙.md');
  });
  it('a note without a usable name is renamable and its fallback path is not kept as an alias', () => {
    for (const fm of ['deal_id: d-1\naliases: []\n', 'deal_id: d-1\nname:\naliases: []\n', 'deal_id: d-1\nname: true\naliases: []\n']) {
      const w = vault({ '项目/甲.md': `---\n${fm}tags: [deal]\n---\n正文\n` });
      const p = renameDeal(w, 'd-1', '示例项目丙');
      expect(p.deal.nameless).toBe(true);
      expect(p.aliases).toEqual([]);
      expect(parseFrontmatter(applyRenameToContent(w.get('项目/甲.md')!, p)).data).toMatchObject({ deal_id: 'd-1', name: '示例项目丙' });
    }
  });
  it('a named project is not flagged nameless', () => {
    expect(listDeals(vault({ '项目/甲.md': note('d-1', '示例项目甲') }))[0]).not.toHaveProperty('nameless');
  });
  it('fences with trailing spaces: only the heading in the body is renamed, a `# 旧名` comment in the frontmatter is left alone', () => {
    const before = '--- \ndeal_id: d-1\nname: 示例项目甲\n# 示例项目甲\naliases: []\n--- \n# 示例项目甲\n';
    const after = applyRenameToContent(before, renameDeal(vault({ '项目/示例项目甲.md': before }), 'd-1', '示例项目丙'));
    expect(after).toBe('--- \ndeal_id: d-1\nname: 示例项目丙\n# 示例项目甲\naliases: [示例项目甲]\n--- \n# 示例项目丙\n');
  });
  it('block-list aliases with a commented-out item survive a rename as valid YAML', () => {
    const before = '---\ndeal_id: d-1\nname: 示例项目甲\naliases:\n  - 甲\n#   - 旧称\n  - 乙\ntags: [deal]\n---\n# 示例项目甲\n';
    const after = applyRenameToContent(before, renameDeal(vault({ '项目/示例项目甲.md': before }), 'd-1', '示例项目丙'));
    expect(parseFrontmatter(after).data).toMatchObject({ deal_id: 'd-1', name: '示例项目丙', aliases: ['甲', '乙', '示例项目甲'], tags: ['deal'] });
  });
});

describe('dealSuggestionLabels: collisions across groups', () => {
  it('stays unique even when a project is named like the label another project gets after the first fix-up', () => {
    const mk = (id: string, name: string, path: string): Deal => ({ id, name, aliases: [], path });
    const ds = [mk('d-aaaaaaaa', '甲', '项目/甲.md'), mk('d-bbbbbbbb', '甲', '项目/甲 (2).md'),
      mk('d-cccccccc', '甲 · 甲 · aaaaaaaa', '项目/c.md'), mk('d-dddddddd', '甲 · 甲 · aaaaaaaa · d-aaaaaaaa', '项目/d.md')];
    const l = dealSuggestionLabels(ds);
    expect(new Set(Object.values(l).map(x => x.trim().toLowerCase())).size).toBe(4);
  });
  it('stays unique even when one project is named like another project\'s expanded label', () => {
    const a = { ...deal('d-aaaa', 'X', [], undefined), path: '项目/X.md' };
    const b = { ...deal('d-bbbb', 'X', [], undefined), path: '项目/X (2).md' };
    const c = { ...deal('d-cccc', 'X · X', [], 'aaaa'), path: '项目/c.md' };
    const l = dealSuggestionLabels([a, b, c]);
    expect(new Set(Object.values(l)).size).toBe(3);
  });
});
