import { describe, it, expect } from 'vitest';
import { parseFrontmatter, serializeFrontmatter } from '../../src/core/frontmatter';

describe('frontmatter', () => {
  it('parses flat scalars, empty values and inline lists', () => {
    const { data, body } = parseFrontmatter('---\ndeal_id: d-1a2b3c4d\nname: 示例项目甲\naliases: [甲, 示例甲]\nstage: \ntags: [deal]\n---\n# 正文\n');
    expect(data).toEqual({ deal_id: 'd-1a2b3c4d', name: '示例项目甲', aliases: ['甲', '示例甲'], stage: null, tags: ['deal'] });
    expect(body).toBe('# 正文\n');
  });

  it('parses block lists and quoted strings', () => {
    const { data } = parseFrontmatter('---\naliases:\n  - 甲\n  - "含: 冒号"\nnote: \'单引号\'\n---\n');
    expect(data.aliases).toEqual(['甲', '含: 冒号']);
    expect(data.note).toBe('单引号');
  });

  it('returns empty data when there is no frontmatter', () => {
    expect(parseFrontmatter('# 只有正文\n')).toEqual({ data: {}, body: '# 只有正文\n' });
  });

  it('keeps date-like and numeric-looking values as strings', () => {
    const { data } = parseFrontmatter('---\nstarted: 2026-09-15\nid: 007\n---\n');
    expect(data).toEqual({ started: '2026-09-15', id: '007' });
  });

  it('round-trips values that need quoting', () => {
    const input = { deal_id: 'd-00000001', name: '含: 冒号 # 井号', aliases: ['甲', '带 "引号"'], empty: null, flag: true };
    const text = serializeFrontmatter(input) + '正文\n';
    const back = parseFrontmatter(text);
    expect(back.data).toEqual(input);
    expect(back.body).toBe('正文\n');
  });

  it('serializes an empty list and null as readable YAML', () => {
    expect(serializeFrontmatter({ aliases: [], stage: null })).toBe('---\naliases: []\nstage:\n---\n');
  });
});

describe('parseFrontmatter: audit regressions', () => {
  it('reads zero-indent block lists', () => {
    expect(parseFrontmatter('---\nfunds:\n- 主基金\n- 专项基金A\n---\n').data.funds).toEqual(['主基金', '专项基金A']);
  });
  it('reads an inline list followed by a comment', () => {
    expect(parseFrontmatter('---\nfunds: [主基金, 专项基金A] # 备注\n---\n').data.funds).toEqual(['主基金', '专项基金A']);
  });
  it('handles an escaped backslash before a closing quote', () => {
    expect(parseFrontmatter('---\nl: ["a\\\\", "b"]\n---\n').data.l).toEqual(['a\\', 'b']);
  });
  it('tolerates a BOM and fence trailing spaces', () => {
    expect(parseFrontmatter('﻿--- \na: 1\n--- \n正文\n')).toEqual({ data: { a: '1' }, body: '正文\n' });
  });
});

describe('parseFrontmatter: re-audit regressions', () => {
  it('keeps reading a block list across blank lines and comment lines', () => {
    expect(parseFrontmatter('---\nfunds:\n  - 主基金\n\n  # 备注\n  - 专项基金A\nz: 1\n---\n').data).toEqual({ funds: ['主基金', '专项基金A'], z: '1' });
  });
  it("does not treat an apostrophe inside a bare word as a quote", () => {
    expect(parseFrontmatter("---\nl: [O'Reilly, 专项基金A]\nname: O'Reilly # 备注\n---\n").data).toEqual({ l: ["O'Reilly", '专项基金A'], name: "O'Reilly" });
  });
});

describe('frontmatterKeyState (audit r2 H2)', () => {
  it('whole-area simplicity: indented children, continuation lines, comments between items are unsafe; plain block lists are ok', async () => {
    const { frontmatterKeyState } = await import('../../src/core/frontmatter');
    expect(frontmatterKeyState('---\na:\n  b: 1\n---\n', 'a')).toBe('unsafe');
    expect(frontmatterKeyState('---\na:\n  续行\nc: 1\n---\n', 'a')).toBe('unsafe');
    expect(frontmatterKeyState('---\na: 文\n  续行\n---\n', 'a')).toBe('unsafe');
    expect(frontmatterKeyState('---\na:\n  - x\n  # 注释\n\n  - y\nc: 1\n---\n', 'a')).toBe('unsafe'); // 列表项之间的注释与空行(审计 r3 H4)
    expect(frontmatterKeyState('---\na:\n  - x\n  - y\n# 列表后的注释\nc: 1\n---\n', 'a')).toBe('ok');
    expect(frontmatterKeyState('---\na:\n- x\n- y\n---\n', 'a')).toBe('ok');
    expect(frontmatterKeyState('---\na: 2026-01-01\nb:\n  c: 1\n---\n', 'a')).toBe('unsafe'); // 别处的嵌套也让整块不简单(审计 r3)
    expect(frontmatterKeyState('---\na:\n---\n', 'a')).toBe('ok');
  });
});
