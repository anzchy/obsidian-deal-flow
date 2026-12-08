import { describe, it, expect } from 'vitest';
import { normalizeFolderPath, setDefaultFolder, getDefaultFolder, folderToOpen, openPathError, FolderError } from '../../src/core/folders';
import { parseFrontmatter } from '../../src/core/frontmatter';

const deal = (extra = '') => `---\ndeal_id: d-1\nname: 示例项目甲\naliases: []\ntags: [deal]\n${extra}---\n# 示例项目甲\n`;

describe('normalizeFolderPath', () => {
  it('accepts an absolute path and strips trailing slashes', () => {
    expect(normalizeFolderPath('/Users/x/材料/示例项目甲/')).toBe('/Users/x/材料/示例项目甲');
    expect(normalizeFolderPath('  /Users/x/a  ')).toBe('/Users/x/a');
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
    const src = deal('# 手写\nowner:\n  n: 1\n');
    const out = setDefaultFolder(src, '/Users/x/材料/甲');
    expect(out).toContain('# 手写\nowner:\n  n: 1\n');
    expect(parseFrontmatter(out).data.default_folder).toBe('/Users/x/材料/甲');
    expect(out.endsWith('# 示例项目甲\n')).toBe(true);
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

describe('folderToOpen (FOLD-02/03: only an absolute directory path is opened)', () => {
  it('returns the normalized registered path', () => {
    expect(folderToOpen(deal('default_folder: /Users/x/材料/示例项目甲/\n'))).toEqual({ kind: 'ok', path: '/Users/x/材料/示例项目甲' });
  });
  it('says unregistered when the property is missing or empty', () => {
    expect(folderToOpen(deal())).toEqual({ kind: 'unregistered' });
    expect(folderToOpen(deal('default_folder: ""\n'))).toEqual({ kind: 'unregistered' });
    expect(folderToOpen(deal('default_folder:\n'))).toEqual({ kind: 'unregistered' });
  });
  it.each([
    ['relative', 'default_folder: 材料/甲\n', '绝对路径'],
    ['home shortcut', 'default_folder: ~/材料/甲\n', '绝对路径'],
    ['escapes with ..', 'default_folder: /Users/x/../../etc\n', '..'],
    ['dot segment', 'default_folder: /Users/./x\n', '.'],
    ['blank string', "default_folder: '   '\n", '不能为空'],
  ])('rejects a hand-edited %s path with a reason', (_n, line, reason) => {
    const r = folderToOpen(deal(line));
    expect(r.kind).toBe('invalid');
    if (r.kind === 'invalid') expect(r.message).toContain(reason);
  });
  it('rejects a value that is not a single path (list or number)', () => {
    expect(folderToOpen(deal('default_folder: [/a, /b]\n')).kind).toBe('invalid');
    expect(folderToOpen(deal('default_folder: 42\n')).kind).toBe('invalid');
  });
});

describe('openPathError (shell.openPath returns "" on success, error text otherwise)', () => {
  it('treats only the empty string as success', () => {
    expect(openPathError('')).toBeNull();
    expect(openPathError('Failed to open path')).toBe('Failed to open path');
    expect(openPathError('   ')).toBe('未知错误');
    expect(openPathError(undefined)).toBe('未知错误');
  });
});
