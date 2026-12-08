import { describe, it, expect } from 'vitest';
import { frontmatterProblems, propertyLine } from '../../src/core/frontmatter';

// 全部为虚构数据。属性区写坏时,要给出「第几行、哪里不对」;插件自己写出的、Obsidian 改写过的写法不能被误报。
const lines = (...l: string[]) => l.join('\n');

describe('frontmatterProblems (DATA-04)', () => {
  it('reports nothing for notes the plugin writes or Obsidian rewrites', () => {
    for (const t of [
      lines('---', 'week: 2026-11-30', 'author: 作者甲', 'type: weekly', '---', '# 2026-W49 周报'),
      lines('---', 'event_id: ev-00000001', 'deal_id: d-1', 'engagement_id:', 'type: 进展', 'source: "[[周报/2026-W49-作者甲]]"', '---', '正文'),
      lines('---', 'deal_id: d-1', 'name: 示例项目甲', 'aliases:', '  - 甲', '  - "乙: 简称"', 'tags: [deal]', 'engagement_summary: ["主基金 · 线索"]', '---'),
      lines('---', 'deal_id: d-1', 'aliases:', '- 甲', '- 乙', '# 注释', 'notes: |', '  第一行', '  key: 不是属性', 'contacts:', '  ceo: 某人', 'rating: 5 # 行尾注释', "quote: 'O''Reilly'", '---'),
      lines('﻿---', 'a: 1', '---'),
      lines('---', 'a: 1', '---').replace(/\n/g, '\r\n'),
      '没有属性区的笔记',
      lines('---', '---', '正文'),
    ]) expect(frontmatterProblems(t), t).toEqual([]);
  });

  it('an opening --- without a closing one: line 1', () => {
    expect(frontmatterProblems(lines('---', 'week: 2026-11-30', '# 正文'))).toEqual([{ line: 1, message: expect.stringContaining('没有单独一行的 ---') }]);
  });

  it('missing space after the colon, and a line that is not 属性: 值 at all, with file line numbers', () => {
    const p = frontmatterProblems(lines('---', 'week:2026-11-30', 'author 作者甲', 'type: weekly', '---'));
    expect(p).toEqual([
      { line: 2, message: expect.stringContaining('冒号后面要有一个空格') },
      { line: 3, message: expect.stringContaining('不是「属性: 值」的写法') },
    ]);
  });

  it('duplicate key names the earlier line', () => {
    expect(frontmatterProblems(lines('---', 'week: 2026-11-30', 'type: weekly', 'week: 2026-12-07', '---')))
      .toEqual([{ line: 4, message: expect.stringMatching(/属性 week 重复了.*第 2 行/) }]);
  });

  it('unclosed list, brace and quotes', () => {
    const p = frontmatterProblems(lines('---', 'tags: [deal', 'm: {a: 1', 'name: "示例', "alias: '乙", 'ok: "a" ', '---'));
    expect(p.map(x => x.line)).toEqual([2, 3, 4, 5]);
    expect(p[0]!.message).toContain(']');
    expect(p[1]!.message).toContain('}');
    expect(p[2]!.message).toContain('引号');
  });

  it('indentation before the first key and tab indentation', () => {
    expect(frontmatterProblems(lines('---', '  deal_id: d-1', 'name: 甲', '---'))).toEqual([{ line: 2, message: expect.stringContaining('缩进') }]);
    expect(frontmatterProblems(lines('---', 'aliases:', '\t- 甲', '---'))).toEqual([{ line: 3, message: expect.stringContaining('制表符') }]);
  });

  it('a top-level list item without a key above it', () => {
    expect(frontmatterProblems(lines('---', 'name: 甲', '- 乙', '---'))).toEqual([{ line: 3, message: expect.stringContaining('列表项') }]);
  });

  it('counts lines with a BOM and CRLF the same way as the editor shows them', () => {
    expect(frontmatterProblems('﻿---\r\nweek:x\r\n---\r\n')).toEqual([{ line: 2, message: expect.any(String) }]);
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
