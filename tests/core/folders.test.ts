import { describe, it, expect } from 'vitest';
import { normalizeFolderPath, setDefaultFolder, getDefaultFolder, folderToOpen, openPathError, registeredFolderText, FolderError } from '../../src/core/folders';
import { parseFrontmatter } from '../../src/core/frontmatter';

const deal = (extra = '') => `---\ndeal_id: d-1\nname: 示例项目甲\naliases: []\ntags: [deal]\n${extra}---\n# 示例项目甲\n`;

describe('normalizeFolderPath', () => {
  it('accepts an absolute path and strips trailing slashes', () => {
    expect(normalizeFolderPath('/Users/x/材料/示例项目甲/')).toBe('/Users/x/材料/示例项目甲');
    expect(normalizeFolderPath('/Users/x/a')).toBe('/Users/x/a');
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
  it('rejects a list or a boolean as "not a single path"', () => {
    for (const v of ['[/a, /b]', 'true', 'false']) {
      const r = folderToOpen(deal(`default_folder: ${v}\n`));
      expect(r.kind).toBe('invalid');
      if (r.kind === 'invalid') expect(r.message).toContain('不是单个路径');
    }
  });
  it('rejects a bare number through the relative-path rule (YAML scalars are strings here)', () => {
    const r = folderToOpen(deal('default_folder: 42\n'));
    expect(r.kind === 'invalid' && r.message).toContain('绝对路径');
  });
  it('keeps meaningful trailing whitespace of a quoted registered path (audit r1 M1)', () => {
    expect(folderToOpen(deal('default_folder: "/Materials/Project "\n'))).toEqual({ kind: 'ok', path: '/Materials/Project ' });
  });
  it('refuses duplicate default_folder keys and names the lines (audit r1 H1)', () => {
    const r = folderToOpen(deal('default_folder: /a\nowner: x\ndefault_folder: /b\n'));
    expect(r.kind).toBe('invalid');
    if (r.kind === 'invalid') { expect(r.message).toContain('重复'); expect(r.message).toMatch(/第 6、8 行/); }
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

describe('normalizeFolderPath: raw value, macOS paths only (audit r1 M1, M2)', () => {
  it('checks control characters on the raw value, including a trailing Tab and NUL', () => {
    for (const p of ['/a/b\t', '\t/a/b', '/a\u0000b', '/a/b\n']) {
      expect(() => normalizeFolderPath(p)).toThrow('控制字符');
    }
  });
  it('keeps meaningful trailing spaces instead of trimming them into another directory', () => {
    expect(normalizeFolderPath('/Materials/Project ')).toBe('/Materials/Project ');
  });
  it('refuses leading spaces (not an absolute path) and says so', () => {
    expect(() => normalizeFolderPath('  /Users/x/a')).toThrow('绝对路径');
  });
  it.each([
    ['//server/share', '//'],
    ['\\\\server\\share', '反斜杠'],
    ['C:\\a', '反斜杠'],
    ['file:///a', '绝对路径'],
    ['/a\\..\\b', '反斜杠'],
  ])('rejects %j with a readable reason', (p, reason) => {
    expect(() => normalizeFolderPath(p)).toThrow(reason);
  });
});

describe('setDefaultFolder writes one line safely (audit r1 H1)', () => {
  const onlyLineChanged = (before: string, after: string, lineNo: number, expected: string) => {
    const a = before.split('\n'), b = after.split('\n');
    expect(b).toHaveLength(a.length);
    a.forEach((l, i) => { if (i !== lineNo - 1) expect(b[i]).toBe(l); });
    expect(b[lineNo - 1]).toBe(expected);
  };
  it('replaces `default_folder : …` (space before the colon) on that line only', () => {
    const src = deal('default_folder : /missing\nowner: 甲\n');
    onlyLineChanged(src, setDefaultFolder(src, '/Users/x/新'), 6, 'default_folder: /Users/x/新');
  });
  it('replaces a quoted key and a value with a trailing comment on that line only', () => {
    const a = deal('"default_folder": /old\n');
    onlyLineChanged(a, setDefaultFolder(a, '/n'), 6, 'default_folder: /n');
    const b = deal('default_folder: "/old" # 旧的\n');
    onlyLineChanged(b, setDefaultFolder(b, '/n'), 6, 'default_folder: /n');
  });
  it('quotes a path with trailing space so it survives a round trip', () => {
    expect(getDefaultFolder(setDefaultFolder(deal(), '/Materials/Project '))).toBe('/Materials/Project ');
  });
  it('refuses duplicate keys with the note path and line numbers', () => {
    const src = deal('default_folder: /a\ndefault_folder : /b\n');
    expect(() => setDefaultFolder(src, '/n', '项目/示例项目甲.md')).toThrowError(FolderError);
    expect(() => setDefaultFolder(src, '/n', '项目/示例项目甲.md')).toThrow(/「项目\/示例项目甲\.md」第 6、7 行/);
  });
  it('refuses duplicate keys even when every copy uses the spaced-colon form', () => {
    const src = deal('default_folder : /a\ndefault_folder : /b\n');
    expect(() => setDefaultFolder(src, '/n', '项目/甲.md')).toThrow(/第 6、7 行/);
  });
  it('refuses a value spread over several lines', () => {
    expect(() => setDefaultFolder(deal('default_folder:\n  sub: /a\n'), '/n', '项目/甲.md')).toThrow(/第 6 行/);
    expect(() => setDefaultFolder(deal('default_folder :\n  - /a\n'), '/n', '项目/甲.md')).toThrow(/第 6 行/);
  });
});

describe('registeredFolderText (what the dialogs show, audit r1 M7)', () => {
  it('shows the raw path, nothing when unregistered, and a readable summary otherwise', () => {
    expect(registeredFolderText(deal('default_folder: /Users/x/甲\n'))).toBe('/Users/x/甲');
    expect(registeredFolderText(deal())).toBeNull();
    expect(registeredFolderText(deal('default_folder: [/a, /b]\n'))).toContain('不是单个路径');
    expect(registeredFolderText(deal('default_folder: true\n'))).toContain('不是单个路径');
    expect(registeredFolderText(deal('default_folder: false\n'))).toContain('不是单个路径');
    expect(registeredFolderText(deal("default_folder: '   '\n"))).toContain('空白');
    expect(registeredFolderText(deal('default_folder: /a\ndefault_folder: /b\n'))).toContain('重复');
  });
});
