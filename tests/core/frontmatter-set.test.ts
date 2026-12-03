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
