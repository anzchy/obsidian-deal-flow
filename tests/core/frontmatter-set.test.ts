import { describe, it, expect } from 'vitest';
import { setFrontmatterKey } from '../../src/core/frontmatter';

describe('setFrontmatterKey', () => {
  it('replaces only the target key and keeps every other byte', () => {
    const src = '---\ndeal_id: d-1\n# 手写注释\nnested:\n  a: 1\n  b: 2\nname: 甲\n---\n# 正文\n';
    const out = setFrontmatterKey(src, 'name', '乙');
    expect(out).toBe('---\ndeal_id: d-1\n# 手写注释\nnested:\n  a: 1\n  b: 2\nname: 乙\n---\n# 正文\n');
  });

  it('replaces a block list including its items', () => {
    const src = '---\nx: 1\nsummary:\n  - 旧一\n  - 旧二\nz: 3\n---\n正文\n';
    expect(setFrontmatterKey(src, 'summary', ['新'])).toBe('---\nx: 1\nsummary: [新]\nz: 3\n---\n正文\n');
  });

  it('replaces an inline list', () => {
    expect(setFrontmatterKey('---\ns: [a, b]\n---\n', 's', [])).toBe('---\ns: []\n---\n');
  });

  it('inserts a missing key just before the closing fence', () => {
    expect(setFrontmatterKey('---\na: 1\n---\n正文\n', 'b', '2')).toBe('---\na: 1\nb: 2\n---\n正文\n');
  });

  it('creates a frontmatter block when there is none', () => {
    expect(setFrontmatterKey('# 只有正文\n', 'k', 'v')).toBe('---\nk: v\n---\n# 只有正文\n');
  });

  it('quotes values that need it', () => {
    expect(setFrontmatterKey('---\na: 1\n---\n', 'k', '含: 冒号')).toBe('---\na: 1\nk: "含: 冒号"\n---\n');
  });
});

describe('setFrontmatterKey: audit regressions', () => {
  it('replaces a whole block list even when it contains a blank line', () => {
    const src = '---\nx: 1\nsummary:\n  - 旧一\n\n  - 旧二\nz: 3\n---\n正文\n';
    expect(setFrontmatterKey(src, 'summary', ['新'])).toBe('---\nx: 1\nsummary: [新]\nz: 3\n---\n正文\n');
  });
  it('replaces a zero-indent block list', () => {
    expect(setFrontmatterKey('---\nsummary:\n- a\n- b\nz: 3\n---\n', 'summary', [])).toBe('---\nsummary: []\nz: 3\n---\n');
  });
  it('replaces a block scalar including its blank lines', () => {
    const src = '---\nnote: |\n  第一行\n\n  第二行\nz: 3\n---\n';
    expect(setFrontmatterKey(src, 'note', 'x')).toBe('---\nnote: x\nz: 3\n---\n');
  });
  it('matches a quoted key', () => {
    expect(setFrontmatterKey('---\n"summary": [a]\nz: 3\n---\n', 'summary', ['b'])).toBe('---\nsummary: [b]\nz: 3\n---\n');
  });
  it('does not treat a longer key with the same prefix as the target', () => {
    expect(setFrontmatterKey('---\nsummary_extra: 1\n---\n', 'summary', 'x')).toBe('---\nsummary_extra: 1\nsummary: x\n---\n');
  });

  it('keeps a UTF-8 BOM and edits the real frontmatter instead of prepending a second one', () => {
    const out = setFrontmatterKey('﻿---\na: 1\n---\n正文\n', 'b', '2');
    expect(out).toBe('﻿---\na: 1\nb: 2\n---\n正文\n');
  });
  it('accepts trailing spaces on the fences', () => {
    expect(setFrontmatterKey('--- \na: 1\n--- \n正文\n', 'b', '2')).toBe('--- \na: 1\nb: 2\n--- \n正文\n');
  });
  it('does not mistake a longer dash line for the closing fence', () => {
    const src = '---\na: 1\n----\nb: 2\n---\n正文\n';
    expect(setFrontmatterKey(src, 'c', '3')).toBe('---\na: 1\n----\nb: 2\nc: 3\n---\n正文\n');
  });
  it('refuses to touch a note whose frontmatter is never closed (would edit the body)', () => {
    expect(() => setFrontmatterKey('---\na: 1\n\n正文里有一条分隔线\n---\n', 'b', '2')).not.toThrow();
    expect(() => setFrontmatterKey('---\na: 1\n正文没有结束符\n', 'b', '2')).toThrowError(/frontmatter/);
  });
});
