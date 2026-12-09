import { describe, it, expect } from 'vitest';
import { parseFrontmatter, setFrontmatterKey, UnsafePropertyError } from '../../src/core/frontmatter';

/** 审计 r3:属性区不是简单属性区时写入拒绝(抛 UnsafePropertyError,调用方不写盘);原文不会被改动。 */
const refused = (src: string, key: string, value: Parameters<typeof setFrontmatterKey>[2], why: RegExp) => {
  expect(() => setFrontmatterKey(src, key, value)).toThrowError(UnsafePropertyError);
  expect(() => setFrontmatterKey(src, key, value)).toThrowError(why);
};

describe('setFrontmatterKey', () => {
  it('replaces only the target key and keeps every other byte (standalone comments are simple)', () => {
    const src = '---\ndeal_id: d-1\n# 手写注释\ntags: [deal]\nname: 甲\n---\n# 正文\n';
    expect(setFrontmatterKey(src, 'name', '乙')).toBe('---\ndeal_id: d-1\n# 手写注释\ntags: [deal]\nname: 乙\n---\n# 正文\n');
  });
  it('a nested mapping anywhere in the property area is not simple: refused (r3)', () => {
    refused('---\ndeal_id: d-1\nnested:\n  a: 1\nname: 甲\n---\n', 'name', '乙', /第 4 行:有缩进的内容/);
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
  it('a blank line between list items is not simple: refused (r3)', () => {
    refused('---\nx: 1\nsummary:\n  - 旧一\n\n  - 旧二\nz: 3\n---\n正文\n', 'summary', ['新'], /第 5 行:列表项之间/);
  });
  it('replaces a zero-indent block list', () => {
    expect(setFrontmatterKey('---\nsummary:\n- a\n- b\nz: 3\n---\n', 'summary', [])).toBe('---\nsummary: []\nz: 3\n---\n');
  });
  it('a block scalar is not simple: refused (r3 H4)', () => {
    refused('---\nnote: |\n  第一行\n\n  第二行\nz: 3\n---\n', 'note', 'x', /第 2 行:.*块文字/);
  });
  it('a quoted key is not simple: refused, never appended as a second key (r3 H2)', () => {
    refused('---\n"summary": [a]\nz: 3\n---\n', 'summary', ['b'], /第 2 行:属性名带引号/);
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
  it('does not mistake a longer dash line for the closing fence (a ---- line inside is not simple: refused)', () => {
    refused('---\na: 1\n----\nb: 2\n---\n正文\n', 'c', '3', /第 3 行:这一行读不懂/);
  });
  it('refuses to touch a note whose frontmatter is never closed (would edit the body)', () => {
    refused('---\na: 1\n正文没有结束符\n', 'b', '2', /第 1 行:属性区以 --- 开头但没有闭合/);
  });

  it('writes list items that contain braces or a non-breaking space before # in quotes, so they read back intact', () => {
    const ids = ['ev-a{b}', 'ev-a\u00a0#b', 'ev-c, d', 'ev-plain'];
    const out = setFrontmatterKey('---\nname: x\n---\n', 'stage_baseline_events', ids);
    expect(parseFrontmatter(out).data.stage_baseline_events).toEqual(ids);
  });

  it('refuses to edit a note that mixes CRLF and LF line endings (it would rewrite the body\'s line endings), but edits pure CRLF and pure LF fine', () => {
    expect(() => setFrontmatterKey('---\r\nstage: 线索\r\n---\r\n正文第一行\n正文第二行\n', 'stage', '初聊')).toThrow('混用了两种换行符');
    expect(setFrontmatterKey('---\r\nstage: 线索\r\n---\r\n正文\r\n', 'stage', '初聊')).toBe('---\r\nstage: 初聊\r\n---\r\n正文\r\n');
    expect(setFrontmatterKey('---\nstage: 线索\n---\n正文\n', 'stage', '初聊')).toBe('---\nstage: 初聊\n---\n正文\n');
  });

  describe('comments inside a block list are not simple: refused, never swallowed (r3 H4)', () => {
    it('a top-level `#` line between items', () => {
      refused('---\naliases:\n  - 甲\n#   - 旧称\n  - 乙\nname: x\n---\n正文\n', 'aliases', ['新'], /第 4 行:列表项之间/);
    });
    it('an indented comment between items', () => {
      refused('---\naliases:\n  - 甲\n  # 说明\n  - 乙\nname: x\n---\n', 'aliases', ['丙'], /第 4 行:列表项之间/);
    });
    it('a comment after the key line', () => {
      refused('---\naliases: # 备注: |\n  - 甲\nname: x\n---\n', 'aliases', ['丙'], /第 2 行:/);
    });
    it('a comment AFTER the list is a standalone comment and is kept', () => {
      expect(setFrontmatterKey('---\naliases:\n  - 甲\n# 下面是赛道\nsector: 电池\n---\n', 'aliases', ['乙'])).toBe('---\naliases: ["乙"]\n# 下面是赛道\nsector: 电池\n---\n');
      expect(setFrontmatterKey('---\naliases:\n  - 甲\n  # 缩进的尾注释\nsector: 电池\n---\n', 'aliases', ['乙'])).toBe('---\naliases: ["乙"]\n  # 缩进的尾注释\nsector: 电池\n---\n');
    });
  });
});
