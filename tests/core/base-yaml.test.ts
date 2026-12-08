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

describe('r4 G1: note. is only dropped for plain note properties, only on structural paths', () => {
  const view = (order: string[], props: string[] = [], extra = '') =>
    `${props.length ? `properties:\n${props.map(p => `  ${p}:\n    displayName: 列\n`).join('')}` : ''}${extra}views:\n  - type: table\n    name: 示例\n    order:\n${order.map(o => `      - ${o}\n`).join('')}`;
  it('plain note properties: note.deal and deal are the same column', () => {
    expect(sameBaseMeaning(view(['note.deal']), view(['deal']))).toBe(true);
  });
  it('namespaced names are not shortened: note.file.name ≠ file.name, note.formula.stale ≠ formula.stale, note.this.x ≠ this.x', () => {
    expect(sameBaseMeaning(view(['note.file.name']), view(['file.name']))).toBe(false);
    expect(sameBaseMeaning(view(['note.formula.stale']), view(['formula.stale']))).toBe(false);
    expect(sameBaseMeaning(view(['note.this.x']), view(['this.x']))).toBe(false);
    expect(sameBaseMeaning(view([], ['note.file.name']), view([], ['file.name']))).toBe(false);
  });
  it('properties keys that collide after shortening: not parsed (no silent loss), so not "the same"', () => {
    const both = view(['deal'], ['note.deal', 'deal']);
    expect(parseBaseYaml(both)).not.toBeNull(); // 原样可以解析
    expect(sameBaseMeaning(both, view(['deal'], ['deal']))).toBe(false);
    expect(sameBaseMeaning(both, both)).toBe(false); // 归一化不可靠:退回逐字比较
  });
  it('a formula named property is not touched; filter expressions keep note.', () => {
    expect(sameBaseMeaning(view(['deal'], [], 'formulas:\n  property: note.x\n'), view(['deal'], [], 'formulas:\n  property: x\n'))).toBe(false);
    expect(sameBaseMeaning(`filters:\n  and:\n    - note.outcome.isEmpty()\n${view(['deal'])}`, `filters:\n  and:\n    - outcome.isEmpty()\n${view(['deal'])}`)).toBe(false);
  });
  it('sort[].property is normalised the same way', () => {
    const s = (p: string) => `${view(['deal'])}    sort:\n      - property: ${p}\n        direction: ASC\n`;
    expect(sameBaseMeaning(s('note.stale_from'), s('stale_from'))).toBe(true);
    expect(sameBaseMeaning(s('note.file.mtime'), s('file.mtime'))).toBe(false);
  });
});

describe('r4 G2: an inline comment needs a space or tab before #', () => {
  const v = (name: string) => `views:\n  - type: table\n    name: ${name}\n`;
  it('a view name with a no-break space before # is not cut at the #', () => {
    expect(parseBaseYaml(v('项目 #自定义'))).toEqual({ views: [{ type: 'table', name: '项目 #自定义' }] });
    expect(sameBaseMeaning(v('项目 #自定义'), v('项目'))).toBe(false);
  });
  it('a normal space or tab before # still starts a comment', () => {
    expect(sameBaseMeaning(v('项目 #注释'), v('项目'))).toBe(true);
    expect(sameBaseMeaning(v('项目\t#注释'), v('项目'))).toBe(true);
  });
});

describe('r4 G3: bounded input, never throws', () => {
  const deep = (levels: number) => Array.from({ length: levels }, (_v, i) => `${' '.repeat(i)}k${i}:`).join('\n') + '\n';
  it('6500 nested mappings: null, no exception', () => {
    expect(() => parseBaseYaml(deep(6500))).not.toThrow();
    expect(parseBaseYaml(deep(6500))).toBeNull();
    expect(sameBaseMeaning(deep(6500), deep(6500))).toBe(false);
    expect(groupByProperties(deep(6500))).toBeNull();
  });
  it('nesting deeper than the limit is null even when the file is small', () => {
    expect(parseBaseYaml(deep(20))).not.toBeNull();
    expect(parseBaseYaml(deep(40))).toBeNull();
  });
  it('an over-long line is null', () => {
    expect(parseBaseYaml(`a: ${'x'.repeat(5000)}\n`)).toBeNull();
    expect(parseBaseYaml(`a: ${'x'.repeat(1000)}\n`)).not.toBeNull();
  });
  it('an over-long file is null', () => {
    const many = Array.from({ length: 12000 }, (_v, i) => `key${i}: value number ${i}`).join('\n') + '\n';
    expect(many.length).toBeGreaterThan(256 * 1024);
    expect(parseBaseYaml(many)).toBeNull();
    expect(parseBaseYaml(many.slice(0, 100_000).replace(/\n[^\n]*$/, '\n'))).not.toBeNull();
  });
  it('a long run of spaces in a line without a colon is rejected quickly (single pass)', () => {
    const t = Date.now();
    for (let i = 0; i < 200; i++) parseBaseYaml(`a${' '.repeat(4000)}b\n`);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
