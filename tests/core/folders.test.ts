import { describe, it, expect } from 'vitest';
import { normalizeFolderPath, setDefaultFolder, getDefaultFolder, FolderError } from '../../src/core/folders';
import { parseFrontmatter } from '../../src/core/frontmatter';

const deal = (extra = '') => `---\ndeal_id: d-1\nname: 示例项目甲\naliases: []\ntags: [deal]\n${extra}---\n# 示例项目甲\n`;

describe('normalizeFolderPath', () => {
  it('accepts an absolute path and strips trailing slashes', () => {
    expect(normalizeFolderPath('/Users/x/材料/示例项目甲/')).toBe('/Users/x/材料/示例项目甲');
    expect(normalizeFolderPath('/Users/x/a  ')).toBe('/Users/x/a  ');
    expect(() => normalizeFolderPath('  /Users/x/a')).toThrow('绝对路径');
  });
  it('keeps the root as is', () => { expect(normalizeFolderPath('/')).toBe('/'); });
  it.each(['', '   ', 'relative/path', '../up', './here', '~/docs', 'C:foo'])('rejects %j', p => {
    try { normalizeFolderPath(p); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(FolderError); }
  });
  it('rejects a path with a newline (would break the property line)', () => {
    expect(() => normalizeFolderPath('/a\n/b')).toThrowError(FolderError);
  });
});

describe('setDefaultFolder / getDefaultFolder', () => {
  it('records the path as a plain property and touches nothing else', () => {
    const src = deal('# 手写\nowner: 作者甲\n');
    const out = setDefaultFolder(src, '/Users/x/材料/甲');
    expect(out).toContain('# 手写\nowner: 作者甲\n');
    expect(parseFrontmatter(out).data.default_folder).toBe('/Users/x/材料/甲');
    expect(out.endsWith('# 示例项目甲\n')).toBe(true);
  });
  it('a nested property elsewhere makes the property area not simple: refused, nothing written (r3)', () => {
    expect(() => setDefaultFolder(deal('owner:\n  n: 1\n'), '/a/b')).toThrowError(/不能安全修改.*default_folder/);
  });
  it('replaces an earlier value instead of adding a second line', () => {
    const out = setDefaultFolder(setDefaultFolder(deal(), '/a/b'), '/c/d');
    expect(out.match(/default_folder:/g)).toHaveLength(1);
    expect(getDefaultFolder(out)).toBe('/c/d');
  });
  it('round-trips paths with spaces, colons and non-ASCII characters', () => {
    const p = '/Users/x/My Docs/示例: 项目 #1';
    expect(getDefaultFolder(setDefaultFolder(deal(), p))).toBe(p);
  });
  it('returns null when none is registered or the value is empty', () => {
    expect(getDefaultFolder(deal())).toBeNull();
    expect(getDefaultFolder(deal('default_folder:\n'))).toBeNull();
  });
});

describe('normalizeFolderPath hardening (audit #11)', () => {
  it.each(['/a/../b', '/a/./b', '/a\u0000b'])('rejects %j', p => {
    expect(() => normalizeFolderPath(p)).toThrowError(FolderError);
  });
});

it.each(['//server/share','/a\\b','/a\u0085b','/a\u2028b'])('refuses ambiguous or control-containing open path %j', path => {
  expect(()=>normalizeFolderPath(path)).toThrow(FolderError);
});
