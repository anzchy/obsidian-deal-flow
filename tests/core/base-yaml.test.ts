import { describe, it, expect } from 'vitest';
import { groupByProperties, parseBaseYaml, sameBaseMeaning } from '../../src/core/base-yaml';
import { BASE_SPECS } from '../../src/core/bases';

// 虚构的 .base 片段;语义比较只用于「是不是插件的模板」这一判断(真机验收 r3)。
const BASE = `# deal-flow-base-version: 1
filters:
  and:
    - file.inFolder("跟进")
    - '!note.engagement_id.isEmpty()'
formulas:
  stale: 'if(note.stale_from.isEmpty(), "", "超期:" + note.stale_next)'
views:
  - type: table
    name: 示例
    order:
      - note.deal
      - formula.stale
    sort:
      - property: note.stale_from
        direction: ASC
`;

describe('parseBaseYaml', () => {
  it('every template the plugin ships (current and historical) parses, so it can be compared by meaning', () => {
    for (const s of BASE_SPECS) for (const t of [s.content, ...Object.values(s.historical).flat()]) expect(parseBaseYaml(t), s.path).not.toBeNull();
  });
  it('reads maps, lists of scalars and lists of maps; strips quotes and comments', () => {
    expect(parseBaseYaml(BASE)).toEqual({
      filters: { and: ['file.inFolder("跟进")', '!note.engagement_id.isEmpty()'] },
      formulas: { stale: 'if(note.stale_from.isEmpty(), "", "超期:" + note.stale_next)' },
      views: [{ type: 'table', name: '示例', order: ['note.deal', 'formula.stale'], sort: [{ property: 'note.stale_from', direction: 'ASC' }] }],
    });
  });
  it('unsupported syntax gives null (the caller falls back to byte comparison)', () => {
    for (const t of ['a: [x, y]\n', 'a: {x: 1}\n', 'a: |\n  text\n', 'a: &x 1\n', 'a:\n\t- x\n', 'a: 1\na: 2\n', "a: 'open\n", 'a:\n    - x\n  - y\n']) expect(parseBaseYaml(t), t).toBeNull();
  });
});

describe('sameBaseMeaning', () => {
  const rewritten = BASE
    .replace(/^#.*\n/, '')
    .replace("'!note.engagement_id.isEmpty()'", '"!note.engagement_id.isEmpty()"')
    .replace(`'if(note.stale_from.isEmpty(), "", "超期:" + note.stale_next)'`, 'if(note.stale_from.isEmpty(), "", "超期:" + note.stale_next)')
    .replace('      - note.deal\n', '      - deal\n')
    .replace('property: note.stale_from', 'property: stale_from');
  it('ignores the marker, quote style, note. prefixes in columns/sort, key order, blank lines, CRLF and BOM', () => {
    expect(sameBaseMeaning(BASE, rewritten)).toBe(true);
    const reordered = 'views:' + rewritten.split('views:')[1] + '\n\n' + rewritten.split('views:')[0];
    expect(sameBaseMeaning(BASE, reordered)).toBe(true);
    expect(sameBaseMeaning(BASE, '\uFEFF' + rewritten.replace(/\n/g, '\r\n'))).toBe(true);
  });
  it('does not ignore changes in meaning: values, list order, extra or missing entries, expressions', () => {
    expect(sameBaseMeaning(BASE, rewritten.replace('ASC', 'DESC'))).toBe(false);
    expect(sameBaseMeaning(BASE, rewritten.replace('      - deal\n      - formula.stale\n', '      - formula.stale\n      - deal\n'))).toBe(false);
    expect(sameBaseMeaning(BASE, rewritten.replace('    - "!note.engagement_id.isEmpty()"\n', ''))).toBe(false);
    expect(sameBaseMeaning(BASE, rewritten + 'extra: x\n')).toBe(false);
    // 筛选表达式里的 note. 不是列名,不做长短写法的等同
    expect(sameBaseMeaning(BASE, rewritten.replace('"!note.engagement_id.isEmpty()"', '"!engagement_id.isEmpty()"'))).toBe(false);
  });
  it('an unparsable side is never "the same"', () => {
    expect(sameBaseMeaning(BASE, 'filters: [x]\n')).toBe(false);
  });
});

describe('groupByProperties', () => {
  it('returns each view’s groupBy.property without quotes', () => {
    const k = (p: string) => `views:\n  - type: kanban\n    name: 看板\n    groupBy:\n      property: ${p}\n      direction: ASC\n`;
    expect(groupByProperties(k('formula.stage_column'))).toEqual(['formula.stage_column']);
    expect(groupByProperties(k('"note.stage"'))).toEqual(['note.stage']);
    expect(groupByProperties(BASE)).toEqual([]);
    expect(groupByProperties('views: [x]\n')).toBeNull();
  });
});
