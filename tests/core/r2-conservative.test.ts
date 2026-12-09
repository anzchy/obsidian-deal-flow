import { describe, it, expect } from 'vitest';
import { buildSave, loadReport, ReportError, PROJECT_ONLY, type BuiltSave, type Row } from '../../src/core/reports';
import { frontmatterKeyState, frontmatterProblems, parseFrontmatter, setFrontmatterKey, UnsafePropertyError } from '../../src/core/frontmatter';
import { isProtectedEvent } from '../../src/core/stages';
import { findDealNoteProblems } from '../../src/core/deal-notes';

/**
 * 审计 r2:拿不准就保守拒绝,不猜着解析。解析、写入、检查共用同一份「一个值占几行」的判断。全部为虚构数据。
 */
const deal = (id: string, name: string) => [`项目/${name}.md`, `---\ndeal_id: ${id}\nname: ${name}\naliases: []\ntags: [deal]\n---\n`] as const;
const eng = (id: string, dealId: string) => [`跟进/${id}.md`, `---\nengagement_id: ${id}\ndeal_id: ${dealId}\nfund_id: 主基金\nstage: 初聊\noutcome:\nstarted: 2026-01-01\n---\n`] as const;
const W = '2026-11-30';
const RP = '周报/2026-W49-作者甲.md';
const rng = (...v: string[]) => { let i = 0; return () => v[i++] ?? `f${String(i++).padStart(7, '0')}`; };
const row = (o: Partial<Row> = {}): Row => ({ dealId: 'd-1', type: '进展', text: '与管理层电话沟通', day: '2026-12-03', ...o });
function apply(v: Map<string, string>, r: BuiltSave): void {
  for (const w of r.writes) v.set(w.path, w.content);
  for (const x of r.replaces) { expect(v.get(x.path)).toBe(x.before); v.set(x.path, x.after); }
  for (const x of r.removes) { expect(v.get(x.path)).toBe(x.before); v.delete(x.path); }
}
/** 甲·进展 ev-00000001、乙·待办 ev-00000002、甲·决策 ev-00000003;事件笔记第 4 行是 engagement_id,第 7 行 day,第 9 行 source */
function saved() {
  const v = new Map<string, string>([deal('d-1', '示例项目甲'), deal('d-2', '示例项目乙'), eng('eng-1', 'd-1')]);
  apply(v, buildSave(v, { author: '作者甲', week: W, rows: [row({ text: '第一条' }), row({ dealId: 'd-2', type: '待办', text: '第二条', day: '2026-12-04' }), row({ type: '决策', text: '第三条' })] }, rng('00000001', '00000002', '00000003')));
  return v;
}
const load = (v: Map<string, string>) => loadReport(v, '作者甲', W)!;
const loadErr = (v: Map<string, string>): string => {
  try { loadReport(v, '作者甲', W); } catch (e) { expect(e).toBeInstanceOf(ReportError); return (e as Error).message; }
  throw new Error('expected loadReport to refuse');
};
const EV = (id: string) => `事件/${id}.md`;
const addProp = (t: string, extra: string) => t.replace(/\n---\n/, `\n${extra}\n---\n`);
/** 两段文字哪几行(从 1 起)不同;行数不同时把多出的也算上 */
const changedLines = (a: string, b: string): number[] => {
  const x = a.split('\n'), y = b.split('\n');
  return Array.from({ length: Math.max(x.length, y.length) }, (_, i) => i).filter(i => x[i] !== y[i]).map(i => i + 1);
};

describe('H2: multi-line and single-line lists parse the same, so deletion protection is the same', () => {
  const VALUES = ['null', '""', "''", '~', 'false', 'true', '原因', '原因, ', 'null, null', ' ', '"", 原因'];
  for (const key of ['reason', 'outcome', 'stage_from', 'stage_to']) {
    for (const val of VALUES) {
      it(`${key}: [${val}]`, () => {
        const single = `${key}: [${val}]`;
        const multi = `${key}: [\n  ${val}\n]`;
        const a = parseFrontmatter(`---\n${single}\n---\n`).data[key];
        const b = parseFrontmatter(`---\n${multi}\n---\n`).data[key];
        expect(b).toEqual(a);
        const refused = (form: string): boolean => {
          const v = saved();
          v.set(EV('ev-00000003'), addProp(v.get(EV('ev-00000003'))!, form));
          const [r1, r2, r3] = load(v).rows;
          const keep = [r1!, r2!, r3!].filter(r => r.eventId !== 'ev-00000003');
          try { buildSave(v, { author: '作者甲', week: W, rows: keep, base: load(v).snapshot, confirmedRemovals: ['ev-00000003'] }, rng('0000000a')); return false; }
          catch (e) { expect((e as Error).message).toMatch(/不可删除/); return true; }
        };
        // 审计 r3:多行写法不在简单属性区里,事件一律按受保护处理(失败即安全);单行写法按读出的值判断
        expect(refused(multi)).toBe(true);
        expect(refused(single)).toBe(isProtectedEvent({ [key]: a! }));
      });
    }
  }
  it('explicit null and "" are kept; only the empty item after a trailing comma is dropped', () => {
    expect(parseFrontmatter('---\nreason: [\n  null\n]\n---\n').data.reason).toEqual([null]);
    expect(parseFrontmatter('---\nreason: [\n  "",\n]\n---\n').data.reason).toEqual(['']);
    expect(parseFrontmatter('---\nreason: [a, ]\n---\n').data.reason).toEqual(['a']);
    expect(isProtectedEvent(parseFrontmatter('---\nreason: [\n  null\n]\n---\n').data)).toBe(true);
  });
});

describe('H1 (r2, tightened in r3): anything outside the simple property area is refused, note untouched', () => {
  const t = (...l: string[]) => ['---', 'deal_id: d-1', 'name: 示例项目甲', ...l, 'tags: [deal]', '---', '# 示例项目甲', ''].join('\n');
  it('a closer alone at column 0 is part of the value: unsafe, and the writer refuses instead of leaving an orphan ]', () => {
    const c = t('aliases: [甲别名,', ']');
    expect(parseFrontmatter(c).data.aliases).toEqual(['甲别名']);
    expect(frontmatterKeyState(c, 'aliases')).toBe('unsafe');
    expect(() => setFrontmatterKey(c, 'aliases', ['甲别名', '乙'])).toThrowError(UnsafePropertyError);
    expect(() => setFrontmatterKey(c, 'aliases', ['甲别名', '乙'])).toThrowError(/第 4 行:列表或花括号没有在这一行闭合.*请在 Obsidian 里直接改 aliases/);
    expect(frontmatterProblems(c, ['aliases', 'tags'])).toEqual([]); // 读得懂,只是不能安全改写
  });
  it('a comment after the key, then a block list: not simple, refused instead of swallowing the comments (r3 H4)', () => {
    const c = t('aliases: # 旧称', '  - 甲', '  # 中间的注释', '  - 乙', '# 列表后面的注释');
    expect(parseFrontmatter(c).data.aliases).toEqual(['甲', '乙']); // 读取照常
    expect(frontmatterKeyState(c, 'aliases')).toBe('unsafe');
    expect(() => setFrontmatterKey(c, 'aliases', ['甲', '乙', '丙'])).toThrowError(UnsafePropertyError);
  });
  it('other unsure spans are refused: unclosed list, nested map, continuation lines, space before the colon, duplicates', () => {
    for (const bad of [['aliases: [甲,', 'x: 1'], ['aliases:', '  a: 1'], ['aliases: 甲', '  续行'], ['aliases: 甲', '- 乙'], ['aliases : [甲]'], ['aliases: [甲]', 'aliases: [乙]'], ['aliases: "甲', '  乙"']]) {
      const c = t(...bad);
      expect(frontmatterKeyState(c, 'aliases'), bad.join('|')).toBe('unsafe');
      expect(() => setFrontmatterKey(c, 'aliases', ['丙']), bad.join('|')).toThrowError(UnsafePropertyError);
    }
  });
  it('report: an engagement_id written as a multi-line list is refused on load with its line, never shown as project-only', () => {
    const v = saved();
    v.set(EV('ev-00000001'), v.get(EV('ev-00000001'))!.replace('engagement_id: eng-1', 'engagement_id: [eng-1,\n]'));
    expect(loadErr(v)).toMatch(/事件「事件\/ev-00000001\.md」第 4 行:跟进\(engagement_id\)「\[eng-1\]」不是一段文字/);
  });
  it('report: an event whose engagement_id is not simple (multi-line quoted, comment after the key) is read-only: not modified, not deleted (r3)', () => {
    for (const form of ['engagement_id: "\n  "', 'engagement_id: # 备注']) {
      const v = saved();
      const before = v.get(EV('ev-00000002'))!.replace('engagement_id:', form);
      v.set(EV('ev-00000002'), before);
      const l = load(v);
      expect(l.rows.find(r => r.eventId === 'ev-00000002')!.locked, form).toMatch(/事件笔记第 4 行.*按受保护处理/);
      const rows = l.rows.map(r => (r.eventId === 'ev-00000002' ? { ...r, dealId: 'd-1', engagementId: 'eng-1' } : r));
      expect(() => buildSave(v, { author: '作者甲', week: W, rows, base: l.snapshot }, rng('0000000a')), form).toThrowError(/不可修改/);
      expect(() => buildSave(v, { author: '作者甲', week: W, rows: l.rows.filter(r => r.eventId !== 'ev-00000002'), base: l.snapshot, confirmedRemovals: ['ev-00000002'] }, rng('0000000a')), form).toThrowError(/不可删除/);
      expect(v.get(EV('ev-00000002'))).toBe(before);
    }
  });
  it('report: re-picking the engagement on a simple event changes only that line', () => {
    const v = saved();
    v.set(EV('ev-00000001'), v.get(EV('ev-00000001'))!.replace('engagement_id: eng-1', 'engagement_id:'));
    const l = load(v);
    expect(l.rows[0]!.engagementId).toBe(PROJECT_ONLY);
    const before = v.get(EV('ev-00000001'))!;
    const r = buildSave(v, { author: '作者甲', week: W, rows: l.rows.map((x, i) => (i === 0 ? { ...x, engagementId: 'eng-1' } : x)), base: l.snapshot }, rng('0000000a'));
    const rep = r.replaces.find(x => x.path === EV('ev-00000001'))!;
    expect(changedLines(before, rep.after)).toEqual([4]);
    expect(rep.after.split('\n')[3]).toBe('engagement_id: eng-1');
  });
});

describe('H3: the full key name is cut at the real separator, then compared exactly', () => {
  it('report: a custom key `week notes:v2` is not week', () => {
    const v = saved();
    v.set(RP, addProp(v.get(RP)!, 'week notes:v2: 示例'));
    expect(() => load(v)).not.toThrow();
  });
  it('event: a custom key `day memo:x` is not day', () => {
    const v = saved();
    v.set(EV('ev-00000001'), addProp(v.get(EV('ev-00000001'))!, 'day memo:x: 示例'));
    expect(() => load(v)).not.toThrow();
  });
  it('deal note: a custom key `name memo:phase` raises nothing', () => {
    const v = new Map([[`项目/示例项目甲.md`, '---\ndeal_id: d-1\nname: 示例项目甲\nname memo:phase: 示例\ntags: [deal]\n---\n']]);
    expect(findDealNoteProblems(v)).toEqual([]);
  });
  it('a real plugin key with a missing space or colon is still found', () => {
    expect(frontmatterProblems('---\nweek:2026-11-30\nauthor 作者甲\n---\n', ['week', 'author']).map(p => p.line)).toEqual([2, 3]);
    expect(frontmatterProblems('---\nweekly:x\nauthors 甲\n---\n', ['week', 'author'])).toEqual([]);
  });
});

describe('M1: duplicates, list elements and value types', () => {
  const D = ['deal_id', 'name', 'aliases', 'sector', 'tags'];
  it('a multi-line aliases that is the second occurrence of a key is reported', () => {
    expect(frontmatterProblems('---\naliases: [甲]\nname: 甲\naliases: [\n  乙\n]\n---\n', D)).toEqual([{ line: 4, message: expect.stringMatching(/属性 aliases 重复了.*第 2 行/) }]);
  });
  it('an unclosed quote inside a list is reported; a list split over two lines with O\'Reilly is fine', () => {
    expect(frontmatterProblems('---\naliases: ["缺引号]\nname: 甲\n---\n', D)).toEqual([{ line: 2, message: expect.stringContaining('引号没有配对') }]);
    expect(frontmatterProblems("---\naliases: [\n  O'Reilly]\nname: 甲\n---\n", D)).toEqual([]);
    expect(parseFrontmatter("---\naliases: [\n  O'Reilly]\n---\n").data.aliases).toEqual(["O'Reilly"]);
  });
  it('aliases: true on a deal note gets a hint with its line', () => {
    const v = new Map([[`项目/示例项目甲.md`, '---\ndeal_id: d-1\nname: 示例项目甲\naliases: true\ntags: [deal]\n---\n']]);
    expect(findDealNoteProblems(v)).toEqual([{ path: '项目/示例项目甲.md', line: 4, message: expect.stringContaining('属性 aliases 应是别名列表') }]);
  });
});

describe('M2: deal-note detection only looks at the would-be property block, whole tags only', () => {
  it('an ordinary note with a dash separator and `tags: [deal-flow]` in its text is not a deal note', () => {
    const v = new Map([['项目/说明.md', '# 说明\n\n---\n\ntags: [deal-flow]\n正文\n'], ['项目/另一篇.md', '随手记\n---\ntags: [deal]\n---\n']]);
    expect(findDealNoteProblems(v)).toEqual([]);
  });
  it('a deal note whose opening --- was deleted, starting with a custom property, gets the broken-fence hint', () => {
    const v = new Map([['项目/示例项目甲.md', '备注: 自定义\ndeal_id: d-1\nname: 示例项目甲\ntags: [deal]\n---\n# 示例项目甲\n']]);
    const p = findDealNoteProblems(v);
    expect(p[0]).toEqual({ path: '项目/示例项目甲.md', line: 1, message: expect.stringContaining('缺少开头的 ---') });
    expect(p[1]).toEqual({ path: '项目/示例项目甲.md', line: null, message: expect.stringContaining('因为上面的格式问题') });
  });
});

describe('M3: a listed event note in a subfolder with event_id cleared', () => {
  it('found by file name in any subfolder, with its path and line', () => {
    const v = saved();
    v.set('事件/归档/ev-00000001.md', v.get(EV('ev-00000001'))!.replace('event_id: ev-00000001', 'event_id:'));
    v.delete(EV('ev-00000001'));
    expect(loadErr(v)).toMatch(/对应的事件笔记「事件\/归档\/ev-00000001\.md」文件还在,但读不出 event_id:第 2 行:属性 event_id 是空的/);
  });
  it('two candidates: does not guess', () => {
    const v = saved();
    const t = v.get(EV('ev-00000001'))!.replace('event_id: ev-00000001', 'event_id:');
    v.set('事件/归档/ev-00000001.md', t); v.set('事件/旧/ev-00000001.md', t); v.delete(EV('ev-00000001'));
    const m = loadErr(v);
    expect(m).toMatch(/事件笔记没找到或有多处/);
    expect(m).not.toMatch(/第 2 行/);
  });
});

describe('L1: present but empty is not "missing", and gets its line', () => {
  it('report week', () => {
    const v = saved();
    v.set(RP, v.get(RP)!.replace('week: 2026-11-30', 'week:'));
    expect(loadErr(v)).toMatch(/第 2 行:属性 week 是空的/);
  });
  it('event source and day', () => {
    const v = saved();
    v.set(EV('ev-00000001'), v.get(EV('ev-00000001'))!.replace(/source: .*/, 'source:'));
    expect(loadErr(v)).toMatch(/第 9 行:属性 source 是空的/);
    const w = saved();
    w.set(EV('ev-00000001'), w.get(EV('ev-00000001'))!.replace(/day: .*/, 'day:'));
    expect(loadErr(w)).toMatch(/第 7 行:属性 day 是空的/);
  });
  it('a missing property still says missing', () => {
    const v = saved();
    v.set(EV('ev-00000001'), v.get(EV('ev-00000001'))!.replace(/source: .*\n/, ''));
    expect(loadErr(v)).toMatch(/缺少属性 source/);
  });
});
