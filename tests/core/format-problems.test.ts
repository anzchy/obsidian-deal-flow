import { describe, it, expect } from 'vitest';
import { frontmatterProblems, propertyLine } from '../../src/core/frontmatter';

// 全部为虚构数据。属性区写坏时,要给出「第几行、哪里不对」;只管插件依赖的属性(审计 r1 H1),
// 插件自己写出的、Obsidian 改写过的、用户自己加的合法写法都不能被误报。
const lines = (...l: string[]) => l.join('\n');
const REPORT = ['type', 'week', 'author'];
const DEAL = ['deal_id', 'name', 'aliases', 'sector', 'tags'];
const EVENT = ['event_id', 'deal_id', 'engagement_id', 'type', 'week', 'day', 'author', 'source'];

describe('frontmatterProblems (DATA-04)', () => {
  it('reports nothing for notes the plugin writes or Obsidian rewrites', () => {
    for (const t of [
      lines('---', 'week: 2026-11-30', 'author: 作者甲', 'type: weekly', '---', '# 2026-W49 周报'),
      lines('---', 'event_id: ev-00000001', 'deal_id: d-1', 'engagement_id:', 'type: 进展', 'source: "[[周报/2026-W49-作者甲]]"', '---', '正文'),
      lines('---', 'deal_id: d-1', 'name: 示例项目甲', 'aliases:', '  - 甲', '  - "乙: 简称"', 'tags: [deal]', 'engagement_summary: ["主基金 · 线索"]', '---'),
      lines('---', 'deal_id: d-1', 'aliases:', '- 甲', '- 乙', '# 注释', 'notes: |', '  第一行', '  key: 不是属性', 'contacts:', '  ceo: 某人', 'rating: 5 # 行尾注释', "quote: 'O''Reilly'", '---'),
      lines('﻿---', 'week: 1', '---'),
      lines('---', 'week: 1', '---').replace(/\n/g, '\r\n'),
      '没有属性区的笔记',
      lines('---', '---', '正文'),
    ]) for (const keys of [REPORT, DEAL, EVENT]) expect(frontmatterProblems(t, keys), t).toEqual([]);
  });

  it('valid YAML the user adds is never reported: names starting with -, names with a colon, Tab in multi-line text, odd user values (r1 H1)', () => {
    const custom = lines('---', 'week: 2026-11-30', 'author: 作者甲', 'type: weekly', '-备注: 合法属性', '回访:二期: 值', '多行: |', '  第一行\t带 Tab', '  \t以 Tab 开头', 'url:https://不是插件的键', 'mine: [没闭合', 'mine: 重复也不管', '- 孤立的列表项', 'note 没有冒号', '---');
    expect(frontmatterProblems(custom, REPORT)).toEqual([]);
    expect(frontmatterProblems(custom.replace('week: 2026-11-30\nauthor: 作者甲\ntype: weekly', 'deal_id: d-1\nname: 甲\ntags: [deal]'), DEAL)).toEqual([]);
  });

  it('an opening --- without a closing one: line 1, only when it holds a key the plugin reads', () => {
    expect(frontmatterProblems(lines('---', 'week: 2026-11-30', '# 正文'), REPORT)).toEqual([{ line: 1, message: expect.stringContaining('没有单独一行的 ---') }]);
    expect(frontmatterProblems(lines('---', '我的分隔线下面的正文'), REPORT)).toEqual([]);
  });

  it('blank lines above the opening --- : the actual fence line (r1 M2)', () => {
    expect(frontmatterProblems(lines('', '', '---', 'week: 2026-11-30', '---', '正文'), REPORT)).toEqual([{ line: 3, message: expect.stringMatching(/上面多了 2 个空行.*第一行/) }]);
    expect(frontmatterProblems(lines('', '---', '用户的分隔线', '---'), REPORT)).toEqual([]);
  });

  it('missing space after the colon, and a missing colon, on plugin keys: file line numbers', () => {
    expect(frontmatterProblems(lines('---', 'week:2026-11-30', 'author 作者甲', 'type: weekly', '---'), REPORT)).toEqual([
      { line: 2, message: expect.stringContaining('属性 week 的冒号后面要有一个空格') },
      { line: 3, message: expect.stringContaining('属性 author 后面缺少冒号') },
    ]);
  });

  it('duplicate plugin key names the earlier line', () => {
    expect(frontmatterProblems(lines('---', 'week: 2026-11-30', 'type: weekly', 'week: 2026-12-07', '---'), REPORT))
      .toEqual([{ line: 4, message: expect.stringMatching(/属性 week 重复了.*第 2 行/) }]);
  });

  it('unclosed list, brace and quotes on plugin keys', () => {
    const p = frontmatterProblems(lines('---', 'tags: [deal', 'sector: {a: 1', 'name: "示例', "aliases: '乙", 'deal_id: "a" ', '---'), DEAL);
    expect(p.map(x => x.line)).toEqual([2, 3, 4, 5]);
    expect(p[0]!.message).toContain(']');
    expect(p[1]!.message).toContain('}');
    expect(p[2]!.message).toContain('引号');
  });

  it('indentation before the first key and tab indentation under a plugin key', () => {
    expect(frontmatterProblems(lines('---', '  deal_id: d-1', 'name: 甲', '---'), DEAL)).toEqual([{ line: 2, message: expect.stringContaining('前面多了缩进') }]);
    expect(frontmatterProblems(lines('---', 'aliases:', '\t- 甲', '---'), DEAL)).toEqual([{ line: 3, message: expect.stringContaining('制表符') }]);
  });

  it('a top-level list item right under a plugin key that already has a value', () => {
    expect(frontmatterProblems(lines('---', 'name: 甲', '- 乙', '---'), DEAL)).toEqual([{ line: 3, message: expect.stringContaining('列表项') }]);
  });

  it('counts lines with a BOM and CRLF the same way as the editor shows them', () => {
    expect(frontmatterProblems('﻿---\r\nweek:x\r\n---\r\n', REPORT)).toEqual([{ line: 2, message: expect.any(String) }]);
  });
});

describe('propertyLine', () => {
  it('finds the line of a top-level key (quoted or not), or null', () => {
    const t = lines('---', 'week: 2026-11-30', '"author": 作者甲', 'aliases:', '  - week: 不是', '---', 'week: 正文里的不算');
    expect(propertyLine(t, 'week')).toBe(2);
    expect(propertyLine(t, 'author')).toBe(3);
    expect(propertyLine(t, 'type')).toBeNull();
    expect(propertyLine('正文', 'week')).toBeNull();
  });
});

describe('broken openings (r1 G2)', () => {
  const block = ['week: 2026-11-30', 'author: 作者甲', 'type: weekly', '---', '正文'];
  it('blank line before, missing opening, ---- and leading spaces: each named at its line', () => {
    expect(frontmatterProblems(lines('', '---', ...block), REPORT)).toEqual([{ line: 2, message: expect.stringContaining('上面多了 1 个空行') }]);
    expect(frontmatterProblems(lines(...block), REPORT)).toEqual([{ line: 1, message: expect.stringContaining('缺少开头的 ---') }]);
    expect(frontmatterProblems(lines('----', ...block), REPORT)).toEqual([{ line: 1, message: expect.stringContaining('现在是「----」') }]);
    expect(frontmatterProblems(lines('  ---', ...block), REPORT)).toEqual([{ line: 1, message: expect.stringContaining('现在是「  ---」') }]);
    expect(frontmatterProblems(lines('', '----', ...block), REPORT)).toEqual([{ line: 2, message: expect.stringMatching(/上面多了 1 个空行.*现在是「----」/) }]);
  });
  it('ordinary notes with a horizontal rule or a dash line are not reported', () => {
    expect(frontmatterProblems(lines('# 说明', '', '----', '一段文字', '---'), DEAL)).toEqual([]);
    expect(frontmatterProblems(lines('随手记', '---', '分隔线下面'), DEAL)).toEqual([]);
    expect(frontmatterProblems(lines('', '---', '只是分隔线', '---'), DEAL)).toEqual([]);
  });
});

describe('more valid YAML that must not be reported (r1 G3)', () => {
  for (const [label, extra] of [
    ["'' escape followed by ' #'", "tags: ['It''s #1', deal]\nname: 'O''Reilly #1'"],
    ['quotes inside an inline map', 'sector: {"a #b": 1}'],
    ['multi-line flow list and map, closer on its own line, blank line inside', 'tags: [\n\n  deal,\n  重点\n]\nsector: {\n  a: 1\n}'],
    ['Tab inside block text of a plugin key', 'name: |\n  \t内容带 Tab\n  第二行'],
  ] as const) {
    it(label, () => {
      expect(frontmatterProblems(lines('---', 'deal_id: d-1', extra, '---'), DEAL)).toEqual([]);
      expect(frontmatterProblems(lines('---', 'week: 2026-11-30', 'author: 作者甲', 'type: weekly', extra.replace(/^(tags|name|sector):/gm, '我的_$1:'), '---'), REPORT)).toEqual([]);
    });
  }
  it("parsing keeps '' escapes before # and reads multi-line flow lists", async () => {
    const { parseFrontmatter } = await import('../../src/core/frontmatter');
    const d = parseFrontmatter(lines('---', "name: 'O''Reilly #1' # 注释", 'tags: [\n\n  deal,\n  "重点"\n]', 'after: 1', '---')).data;
    expect(d).toEqual({ name: "O'Reilly #1", tags: ['deal', '重点'], after: '1' });
  });
  it('an unclosed multi-line list on a plugin key is still reported', () => {
    expect(frontmatterProblems(lines('---', 'tags: [', '  deal', 'name: 甲', '---'), DEAL)).toEqual([{ line: 2, message: expect.stringContaining(']') }]);
  });
});
