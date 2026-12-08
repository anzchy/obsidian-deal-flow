import { describe, it, expect } from 'vitest';
import { createDeal, listDeals, checkNewDeal, DealError } from '../../src/core/deals';
import { ensureBaseFiles } from '../../src/core/bases';
import { parseFrontmatter } from '../../src/core/frontmatter';

const files = (o: Record<string, string> = {}) => new Map(Object.entries(o));
const rng = (...v: string[]) => { let i = 0; return () => v[i++] ?? 'ffffffff'; };
const note = (id: string, name: string, aliases: string[] = []) =>
  `---\ndeal_id: ${id}\nname: ${name}\naliases: [${aliases.join(', ')}]\ntags: [deal]\n---\n# ${name}\n`;

describe('createDeal', () => {
  it('writes one project note with an opaque deal_id and plain properties', () => {
    const r = createDeal(files(), { name: '示例项目甲' }, rng('a1b2c3d4'));
    expect(r.writes).toHaveLength(1);
    const w = r.writes[0]!;
    expect(w.path).toBe('项目/示例项目甲.md');
    const { data, body } = parseFrontmatter(w.content);
    expect(data).toEqual({ deal_id: 'd-a1b2c3d4', name: '示例项目甲', aliases: [], tags: ['deal'], engagement_summary: [] });
    expect(body).toContain('# 示例项目甲');
    expect(body).toContain('![[事件.base]]');
    expect(body).toContain('![[跟进.base]]');
    expect(r.deal.id).toBe('d-a1b2c3d4');
  });

  it('does not derive the id from the name', () => {
    const a = createDeal(files(), { name: '同名' }, rng('11111111'));
    const b = createDeal(files(), { name: '同名' }, rng('22222222'));
    expect(a.deal.id).not.toBe(b.deal.id);
  });

  it('re-rolls the id on collision with an existing deal', () => {
    const existing = files({ '项目/旧.md': note('d-aaaaaaaa', '旧') });
    const r = createDeal(existing, { name: '新' }, rng('aaaaaaaa', 'bbbbbbbb'));
    expect(r.deal.id).toBe('d-bbbbbbbb');
  });

  it('rejects an empty or whitespace-only name', () => {
    expect(() => createDeal(files(), { name: '   ' }, rng('a1b2c3d4'))).toThrowError(DealError);
    try { createDeal(files(), { name: '' }, rng('a1b2c3d4')); } catch (e) { expect((e as DealError).code).toBe('name-empty'); }
  });

  it('keeps the original name but sanitizes the file name', () => {
    const r = createDeal(files(), { name: '甲/乙: 项目?' }, rng('a1b2c3d4'));
    expect(r.writes[0]!.path).toBe('项目/甲乙 项目.md');
    expect(r.deal.name).toBe('甲/乙: 项目?');
  });

  it('adds a numeric suffix when the path is taken', () => {
    const existing = files({ '项目/示例项目甲.md': note('d-11111111', '示例项目甲') });
    const r = createDeal(existing, { name: '示例项目甲' }, rng('22222222'));
    expect(r.writes[0]!.path).toBe('项目/示例项目甲 (2).md');
  });

  it('stores aliases', () => {
    const r = createDeal(files(), { name: '示例项目甲', aliases: ['甲', ' 示例甲 ', ''] }, rng('a1b2c3d4'));
    expect(parseFrontmatter(r.writes[0]!.content).data.aliases).toEqual(['甲', '示例甲']);
  });
});

describe('listDeals / checkNewDeal', () => {
  const vault = files({
    '项目/甲.md': note('d-11111111', '示例项目甲', ['甲']),
    '项目/乙.md': note('d-22222222', '示例项目乙'),
    '项目/说明.md': '# 没有 deal_id 的普通笔记\n',
    '周报/2026-W49.md': note('d-99999999', '不在项目目录'),
  });

  it('lists only project notes that carry a deal_id', () => {
    expect(listDeals(vault).map(d => d.id).sort()).toEqual(['d-11111111', 'd-22222222']);
  });

  it('finds possible duplicates by name or alias, ignoring case and spaces', () => {
    expect(checkNewDeal(vault, ' 示例项目甲 ').map(d => d.id)).toEqual(['d-11111111']);
    expect(checkNewDeal(vault, '甲').map(d => d.id)).toEqual(['d-11111111']);
    expect(checkNewDeal(vault, '示例项目丙')).toEqual([]);
  });
});

describe('ensureBaseFiles', () => {
  it('creates the project and event bases when missing', () => {
    const w = ensureBaseFiles(files());
    expect(w.map(x => x.path).sort()).toEqual(['视图/事件.base', '视图/超期未动.base', '视图/跟进.base', '视图/跟进看板.base', '视图/项目.base', '视图/周报.base', '视图/已结束.base'].sort());
    const eng = w.find(x => x.path === '视图/跟进.base')!.content;
    expect(eng).toContain("'deal_id == this.deal_id'");
    expect(eng).toContain('file.inFolder("跟进")');
    const events = w.find(x => x.path === '视图/事件.base')!.content;
    expect(events).toContain("'deal_id == this.deal_id'");
    expect(events).toContain('file.inFolder("事件")');
    expect(w.find(x => x.path === '视图/项目.base')!.content).toContain('file.hasTag("deal")');
    expect(w.find(x => x.path === '视图/项目.base')!.content).toContain('note.engagement_summary');
  });

  it('never overwrites an existing base', () => {
    const w = ensureBaseFiles(files({ '视图/项目.base': '用户改过的内容' }));
    expect(w.map(x => x.path).sort()).toEqual(['视图/事件.base', '视图/超期未动.base', '视图/跟进.base', '视图/跟进看板.base', '视图/周报.base', '视图/已结束.base'].sort());
  });

  it('writes nothing when all exist', () => {
    expect(ensureBaseFiles(files({ '视图/项目.base': 'x', '视图/事件.base': 'y', '视图/跟进.base': 'z', '视图/跟进看板.base': 'b', '视图/超期未动.base': 's', '视图/周报.base': 'r', '视图/已结束.base': 'e' }))).toEqual([]);
  });
});

describe('createDeal on a case-insensitive filesystem (audit #3)', () => {
  it('adds a suffix when only the letter case differs', () => {
    const existing = files({ '项目/ABC.md': note('d-11111111', 'ABC') });
    expect(createDeal(existing, { name: 'abc' }, rng('22222222')).writes[0]!.path).toBe('项目/abc (2).md');
  });
});
describe('sanitizeFileName hardening (audit #6)', () => {
  it('drops leading dots and control characters and caps the length', async () => {
    const { sanitizeFileName } = await import('../../src/core/paths');
    expect(sanitizeFileName('..隐藏')).toBe('隐藏');
    expect(sanitizeFileName('.')).toBe('');
    expect(sanitizeFileName('a\u0000b\u001fc')).toBe('abc');
    expect(new TextEncoder().encode(sanitizeFileName('长'.repeat(200))).length).toBeLessThanOrEqual(200);
  });
});

describe('sanitizeFileName: dots mixed with spaces (re-audit #5)', () => {
  it('does not leave a leading dot behind', async () => {
    const { sanitizeFileName } = await import('../../src/core/paths');
    expect(sanitizeFileName('. .hidden')).toBe('hidden');
    expect(sanitizeFileName(' . ')).toBe('');
  });
});
