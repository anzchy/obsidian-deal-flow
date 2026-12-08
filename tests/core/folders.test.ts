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
  it('uses one control-character rule: Unicode Cc (incl. U+0085) and U+2028/U+2029 (Codex r2 low)', () => {
    for (const p of ['/a\u0085b', '/a\u2028b', '/a\u2029b', '/a\u009fb', '/a\u007fb']) expect(() => normalizeFolderPath(p), JSON.stringify(p)).toThrow('控制字符');
    expect(normalizeFolderPath('/a\u2003b')).toBe('/a\u2003b'); // 中间的全角/特殊空白是目录名的一部分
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
  it('replaces a single-line value with a trailing comment on that line only', () => {
    const b = deal('default_folder: "/old" # 旧的\n');
    onlyLineChanged(b, setDefaultFolder(b, '/n'), 6, 'default_folder: /n');
  });
  it('replaces an empty value (default_folder:) on that line only', () => {
    const b = deal('default_folder:\nowner: 甲\n');
    onlyLineChanged(b, setDefaultFolder(b, '/n'), 6, 'default_folder: /n');
  });
  it('quotes a path with trailing space so it survives a round trip', () => {
    expect(getDefaultFolder(setDefaultFolder(deal(), '/Materials/Project '))).toBe('/Materials/Project ');
  });
  it('refuses duplicate keys with the note path and line numbers', () => {
    const src = deal('default_folder: /a\ndefault_folder: /b\n');
    expect(() => setDefaultFolder(src, '/n', '项目/示例项目甲.md')).toThrowError(FolderError);
    expect(() => setDefaultFolder(src, '/n', '项目/示例项目甲.md')).toThrow(/「项目\/示例项目甲\.md」第 6、7 行/);
  });
  it('refuses `default_folder : …` (space before the colon): not a simple key, names the line', () => {
    expect(() => setDefaultFolder(deal('default_folder : /missing\nowner: 甲\n'), '/n', '项目/甲.md')).toThrow(/第 6 行/);
    expect(() => setDefaultFolder(deal('default_folder : /a\ndefault_folder : /b\n'), '/n', '项目/甲.md')).toThrowError(FolderError);
  });
  it('refuses a value spread over several lines', () => {
    expect(() => setDefaultFolder(deal('default_folder:\n  sub: /a\n'), '/n', '项目/甲.md')).toThrow(/第 6 行/);
    expect(() => setDefaultFolder(deal('default_folder :\n  - /a\n'), '/n', '项目/甲.md')).toThrow(/第 6 行/);
  });
});

/**
 * r2 总原则:写 default_folder 用白名单。属性区全部是简单写法、default_folder 不存在或恰好一行单行标量时才写;
 * 其余一律拒绝,笔记逐字节不变,提示在 Obsidian 里直接改,并给出笔记路径与能定位到的行号。
 */
describe('setDefaultFolder whitelist: anything not plainly simple is refused, byte for byte (Codex r2)', () => {
  const refuses = (src: string, line?: RegExp) => {
    let err: unknown = null;
    try { setDefaultFolder(src, '/Users/x/新', '项目/示例项目甲.md'); } catch (e) { err = e; }
    expect(err, JSON.stringify(src)).toBeInstanceOf(FolderError);
    const msg = (err as Error).message;
    expect(msg).toContain('「项目/示例项目甲.md」');
    expect(msg).toContain('请在 Obsidian 里直接改 default_folder');
    if (line) expect(msg).toMatch(line);
  };

  // H1:多行值(块列表夹注释、块标量里只有缩进的 # 文本)——原来登记后列表项与注释被删
  it.each([
    ['block list with a comment between items', 'default_folder:\n  - /a\n  # 用户的注释\n  - /b\nowner: 甲\n'],
    ['unindented block list', 'default_folder:\n- /a\n# 注释\n- /b\n'],
    ['block scalar holding only indented # text', 'default_folder: |\n  # 这是正文,不是注释\nowner: 甲\n'],
    ['folded block scalar', 'default_folder: >\n  /a\n'],
    ['plain scalar continued on the next line', 'default_folder: /a\n  /b\n'],
    ['comment then a continuation', 'default_folder: /a\n# 注释\n  续行\n'],
  ])('H1: refuses a multi-line default_folder (%s)', (_n, extra) => refuses(deal(extra), /第 6 行/));

  // H2:合法但插件不能确定键名的写法——原来判为缺失,登记时保留旧键又追加一个
  it.each([
    ['double-quoted key with an escape', '"default\\u005ffolder": /old\n'],
    ['double-quoted key', '"default_folder": /old\n'],
    ['single-quoted key', "'default_folder': /old\n"],
    ['explicit key', '? default_folder\n: /old\n'],
    ['anchor on the key', '&k default_folder: /old\n'],
    ['merge key', '<<: {default_folder: /old}\n'],
    ['flow mapping value spanning lines', 'meta: {a: 1,\n  default_folder: /old}\n'],
    ['unclosed double-quoted value that hides a key', 'note: "第一行\ndefault_folder: /old"\n'],
    ['unclosed single-quoted value', "note: '第一行\nowner: 甲'\n"],
    ['document end marker', 'owner: 甲\n...\n'],
    ['tab indentation', 'tags2:\n\t- a\n'],
  ])('H2: refuses a frontmatter the plugin cannot read for sure (%s)', (_n, extra) => refuses(deal(extra)));

  // H3:CRLF 里混入裸 CR——原来替换器把两条属性当一行,保存后 owner 消失
  it('H3: refuses a bare CR inside CRLF text and leaves the note unchanged', () => {
    const src = deal('default_folder: /old\rowner: 甲\n').replace(/\n/g, '\r\n');
    refuses(src, /单独的回车符/);
  });
  it('refuses a bare CR in LF text, mixed CRLF/LF, and Unicode line breaks in the properties', () => {
    refuses(deal('owner: 甲\rx: 1\n'), /单独的回车符/);
    refuses(deal('owner: 甲\n').replace('deal_id: d-1\n', 'deal_id: d-1\r\n'));
    for (const ch of ['\u0085', '\u2028', '\u2029']) refuses(deal(`owner: 甲${ch}default_folder: /old\n`));
  });
  it('refuses a frontmatter that opens but never closes', () => {
    refuses('---\ndeal_id: d-1\n# 示例项目甲\n');
  });

  it('accepts what the plugin and ordinary users write: flow lists, quoted values, comments, nested lists of other keys, CRLF', () => {
    const src = '---\n# 用户的注释\ndeal_id: d-1\nname: "示例项目甲"\naliases: ["甲, 旧名", \'乙\']\ntags: [deal]\nengagement_summary:\n  - 主基金 · 线索\n  # 夹在列表里的注释\n  - 专项 · 已投\nsector: 半导体 # 行尾注释\nempty:\nnotes: |\n  多行正文\n  default_folder: 这是正文里的字\n---\n正文 default_folder: x\n';
    const out = setDefaultFolder(src, '/Users/x/新');
    expect(out).toBe(src.replace('\n---\n正文', '\ndefault_folder: /Users/x/新\n---\n正文'));
    const crlf = src.replace(/\n/g, '\r\n');
    expect(setDefaultFolder(crlf, '/Users/x/新')).toBe(out.replace(/\n/g, '\r\n'));
  });
  it('a note without any frontmatter gets a new block; a BOM is kept', () => {
    expect(setDefaultFolder('\uFEFF# 甲\n', '/a')).toBe('\uFEFF---\ndefault_folder: /a\n---\n# 甲\n');
  });
  it('writing twice keeps a single line', () => {
    const out = setDefaultFolder(setDefaultFolder(deal(), '/a/b'), '/c/d');
    expect(out.match(/default_folder/g)).toHaveLength(1);
    expect(getDefaultFolder(out)).toBe('/c/d');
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
