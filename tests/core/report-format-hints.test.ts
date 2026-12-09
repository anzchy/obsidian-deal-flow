import { describe, it, expect } from 'vitest';
import { buildSave, draftText, loadReport, PROJECT_ONLY, ReportError, saveFailureText, type BuiltSave, type Row } from '../../src/core/reports';

/**
 * DATA-04:手工把周报(或它的事件笔记)改坏时,载入与保存都要说出「哪个文件、第几行或哪个属性、哪里不对、怎么办」,
 * 而不是笼统报错或静默跳过;已存周报载入不了时,保存新草稿要拒绝并给出位置,绝不覆盖它。全部为虚构数据。
 */
const deal = (id: string, name: string) => [`项目/${name}.md`, `---\ndeal_id: ${id}\nname: ${name}\naliases: []\ntags: [deal]\n---\n`] as const;
const W = '2026-11-30';
const RP = '周报/2026-W49-作者甲.md';
const rng = (...v: string[]) => { let i = 0; return () => v[i++] ?? `f${String(i++).padStart(7, '0')}`; };
const row = (o: Partial<Row> = {}): Row => ({ dealId: 'd-1', type: '进展', text: '与管理层电话沟通', day: '2026-12-03', ...o });
function apply(v: Map<string, string>, r: BuiltSave): void { for (const w of r.writes) v.set(w.path, w.content); }
/** 首次保存 3 条:甲·进展(第 9 行)、甲·决策(第 10 行)、乙·待办(第 13 行) */
function saved() {
  const v = new Map<string, string>([deal('d-1', '示例项目甲'), deal('d-2', '示例项目乙')]);
  apply(v, buildSave(v, { author: '作者甲', week: W, rows: [row({ text: '第一条' }), row({ dealId: 'd-2', type: '待办', text: '第二条', day: '2026-12-04' }), row({ type: '决策', text: '第三条' })] }, rng('00000001', '00000002', '00000003')));
  return v;
}
const loadErr = (v: Map<string, string>): string => {
  try { loadReport(v, '作者甲', W); } catch (e) { expect(e).toBeInstanceOf(ReportError); expect((e as ReportError).code).toBe('load-mismatch'); return (e as Error).message; }
  throw new Error('expected loadReport to refuse');
};
const breakReport = (f: (t: string) => string) => { const v = saved(); v.set(RP, f(v.get(RP)!)); return v; };
const breakEvent = (id: string, f: (t: string) => string) => { const v = saved(); v.set(`事件/${id}.md`, f(v.get(`事件/${id}.md`)!)); return v; };

describe('loadReport names the file and the line or property (DATA-04)', () => {
  it('sanity: the fixture lines are where the tests say', () => {
    const l = saved().get(RP)!.split('\n');
    expect(l[1]).toBe('week: 2026-11-30');
    expect(l[8]).toContain('第一条');
    expect(l[9]).toContain('第三条');
    expect(l[12]).toContain('第二条');
  });

  it('frontmatter that is not valid YAML: file + line + what is wrong, before any property check', () => {
    expect(loadErr(breakReport(t => t.replace('week: ', 'week:')))).toMatch(/^「周报\/2026-W49-作者甲\.md」第 2 行:属性 week 的冒号后面要有一个空格/);
    expect(loadErr(breakReport(t => t.replace('type: weekly', 'type: [weekly')))).toMatch(/第 4 行:.*\]/);
    const unclosed = loadErr(breakReport(t => t.replace(/\n---\n/, '\n')));
    expect(unclosed).toMatch(/第 1 行:.*没有单独一行的 ---/);
    expect(unclosed).not.toContain('type、week、author'); // 不再是笼统的「属性对不上」
  });

  it('missing required properties are named one by one', () => {
    expect(loadErr(breakReport(t => t.replace(/week: .*\n/, '')))).toContain('缺少属性 week(应为 2026-11-30');
    expect(loadErr(breakReport(t => t.replace(/author: .*\n/, '')))).toContain('缺少属性 author(应为「作者甲」)');
    expect(loadErr(breakReport(t => t.replace(/type: .*\n/, '')))).toContain('缺少属性 type(应为 weekly)');
  });

  it('week that does not match the week in the file name: line + both weeks', () => {
    const m = loadErr(breakReport(t => t.replace('week: 2026-11-30', 'week: 2026-12-07')));
    expect(m).toMatch(/「周报\/2026-W49-作者甲\.md」第 2 行:属性 week 是 2026-12-07,与文件名里的周次 2026-W49 对不上\(这一周的周一是 2026-11-30\)/);
    expect(loadErr(breakReport(t => t.replace('week: 2026-11-30', 'week: 下周')))).toMatch(/第 2 行:属性 week「下周」不是有效日期/);
  });

  it('unknown type value on the report, and an author that does not match the file name', () => {
    expect(loadErr(breakReport(t => t.replace('type: weekly', 'type: 周报')))).toMatch(/第 4 行:属性 type 是「周报」,应为 weekly/);
    expect(loadErr(breakReport(t => t.replace('author: 作者甲', 'author: 作者乙')))).toMatch(/第 3 行:属性 author 是「作者乙」,与文件名里的作者「作者甲」对不上/);
  });

  it('several property problems are all listed', () => {
    const m = loadErr(breakReport(t => t.replace('type: weekly', 'type: 周报').replace('author: 作者甲', 'author: 作者乙')));
    expect(m).toContain('第 3 行'); expect(m).toContain('第 4 行');
  });

  it('a duplicated event id: both line numbers', () => {
    const m = loadErr(breakReport(t => t.replace(/(- 进展:第一条 <!-- ev:ev-00000001 -->)/, '$1\n$1')));
    expect(m).toMatch(/第 9 行和第 10 行是同一条记录\(ev-00000001\)/);
  });

  it('a broken record marker: the line that holds it, and how it should look', () => {
    const m = loadErr(breakReport(t => t.replace('<!-- ev:ev-00000001 -->', '<!--ev:ev-00000001-->')));
    expect(m).toMatch(/第 9 行.*ev-00000001.*记录标记写法不对.*<!-- ev:ev-00000001 -->/);
  });

  it('a record moved under 公司事务 (marker intact): its line and that it must sit under a project heading', () => {
    const v = saved();
    const t = v.get(RP)!;
    const line = t.split('\n').find(l => l.includes('ev-00000002'))!;
    v.set(RP, t.replace(`${line}\n`, '') + `\n## 公司事务\n${line}\n`);
    expect(loadErr(v)).toMatch(/第 \d+ 行的记录 ev-00000002 不在项目小节下/);
  });

  it('a malformed record line or an unknown type in the body: line + both versions (existing behaviour kept)', () => {
    expect(loadErr(breakReport(t => t.replace('- 进展:第一条', '- 进展 第一条')))).toMatch(/第 9 行与事件笔记「事件\/ev-00000001\.md」的内容不一致/);
    expect(loadErr(breakReport(t => t.replace('- 进展:第一条', '- 进度:第一条')))).toMatch(/第 9 行.*进度:第一条.*进展:第一条/);
  });

  it('an event note with an unknown type, bad day or unknown project: event path + line + value', () => {
    expect(loadErr(breakEvent('ev-00000001', t => t.replace('type: 进展', 'type: 进度')))).toMatch(/事件「事件\/ev-00000001\.md」第 5 行:类型\(type\)是「进度」,只能是 进展、决策、待办/);
    expect(loadErr(breakEvent('ev-00000001', t => t.replace('day: 2026-12-03', 'day: 12月3日')))).toMatch(/事件「事件\/ev-00000001\.md」第 7 行:日期\(day\)「12月3日」不是有效日期/);
    expect(loadErr(breakEvent('ev-00000001', t => t.replace('deal_id: d-1', 'deal_id: d-9')))).toMatch(/事件「事件\/ev-00000001\.md」第 3 行:项目\(deal_id\)「d-9」找不到对应的项目笔记/);
    expect(loadErr(breakEvent('ev-00000001', t => t.replace(/type: .*\n/, '')))).toMatch(/事件「事件\/ev-00000001\.md」缺少属性 type/);
  });

  it('an event note whose frontmatter is broken: the report line that lists it and the event line', () => {
    const m = loadErr(breakEvent('ev-00000001', t => t.replace('day: ', 'day:')));
    expect(m).toMatch(/事件「事件\/ev-00000001\.md」第 7 行:属性 day 的冒号后面要有一个空格/);
    const gone = loadErr(breakEvent('ev-00000001', t => t.replace(/\n---\n/, '\n'))); // 闭合线没了:event_id 读不出来
    expect(gone).toMatch(/第 9 行列出的记录 ev-00000001.*事件「事件\/ev-00000001\.md」第 1 行:.*没有单独一行的 ---/);
  });

  it('every message says what to do next', () => {
    for (const v of [breakReport(t => t.replace('week: ', 'week:')), breakReport(t => t.replace('type: weekly', 'type: 周报')), breakEvent('ev-00000001', t => t.replace('type: 进展', 'type: 进度'))]) {
      expect(loadErr(v)).toMatch(/请.*改.*「写周报」/);
    }
  });
});

describe('saving over a saved report that was hand-broken (DATA-04)', () => {
  it('a fresh draft is refused with the location of the problem, and nothing is written', () => {
    const v = breakReport(t => t.replace('week: ', 'week:'));
    try { buildSave(v, { author: '作者甲', week: W, rows: [row()] }, rng('0000000a')); expect.unreachable(); }
    catch (e) {
      expect((e as ReportError).code).toBe('report-exists');
      const m = (e as Error).message;
      expect(m).toContain('载入不了');
      expect(m).toMatch(/「周报\/2026-W49-作者甲\.md」第 2 行:属性 week 的冒号后面要有一个空格/);
      expect(m).toContain('没有保存');
      expect(m).toContain('草稿');
    }
  });

  it('a broken report is never treated as an empty one (no overwrite even when its body has no records)', () => {
    const v = saved();
    v.set(RP, '---\nweek 2026-11-30\n---\n'); // 属性区写坏、正文也没了
    expect(() => buildSave(v, { author: '作者甲', week: W, rows: [row()] }, rng('0000000a'))).toThrowError(/第 2 行/);
  });

  it('a draft loaded before the report was broken is refused as stale and tells where it is broken now', () => {
    const v = saved();
    const l = loadReport(v, '作者甲', W)!;
    v.set(RP, v.get(RP)!.replace('type: weekly', 'type: 周报'));
    try { buildSave(v, { author: '作者甲', week: W, rows: l.rows, base: l.snapshot }, rng()); expect.unreachable(); }
    catch (e) { expect((e as ReportError).code).toBe('stale'); expect((e as Error).message).toMatch(/第 4 行:属性 type 是「周报」/); }
  });
});

describe('saveFailureText (issue #11: failures say what happened, what state the data is in, what to do)', () => {
  it('a validation problem is shown as is', () => {
    expect(saveFailureText('invalid', '第 1 行缺少项目。')).toBe('第 1 行缺少项目。');
  });
  it('an ordinary failure says the report was not saved and the draft is still here', () => {
    const t = saveFailureText('failed', '磁盘已满');
    expect(t).toContain('周报没有保存');
    expect(t).toContain('磁盘已满');
    expect(t).toContain('草稿还在');
  });
  it('a pending commit says the result is not yet known and to restart', () => {
    const t = saveFailureText('pending', '提交状态无法确认');
    expect(t).toContain('待确认');
    expect(t).toContain('提交状态无法确认');
    expect(t).toContain('先点下面的「复制完整草稿」'); // 审计 r1 H2:重启前先留底
  });
  it('paused writes say nothing was started', () => {
    const t = saveFailureText('paused', '本次保存没有开始:检测到保存日志');
    expect(t).toContain('本次保存没有开始');
    expect(t).toContain('草稿还在');
  });
});

// ───── 审计 r1 ─────
import { stageEventFields } from '../../src/core/stages';
import { setFrontmatterKey } from '../../src/core/frontmatter';

/** 用户自己加的、合法的 YAML 属性(以 - 开头的名字、名字里带冒号、多行文字里有 Tab) */
const CUSTOM = '-备注: 合法属性\n回访:二期: 值\n多行: |\n  第一行\t带 Tab\n  \t以 Tab 开头\n';
const addCustom = (t: string): string => t.replace(/\n---\n/, `\n${CUSTOM}---\n`);

describe('valid user properties never lock a report; events with them are read-only (r1 H1, r3)', () => {
  it('on the report, a plain event and a locked event: loads, edits and saves, and every custom line is kept', () => {
    const v = saved();
    let locked = v.get('事件/ev-00000003.md')!;
    for (const [k, val] of Object.entries(stageEventFields({ kind: 'advance', from: '线索', toStage: '初聊', outcome: null, reason: '' }))) locked = setFrontmatterKey(locked, k, val);
    v.set('事件/ev-00000003.md', addCustom(locked));
    v.set('事件/ev-00000001.md', addCustom(v.get('事件/ev-00000001.md')!));
    v.set(RP, addCustom(v.get(RP)!));
    const l = loadReport(v, '作者甲', W)!;
    expect(l.rows.map(r => r.eventId)).toEqual(['ev-00000001', 'ev-00000003', 'ev-00000002']);
    expect(l.rows[1]!.locked).toBeDefined();
    // 审计 r3:事件笔记的属性区不是简单属性区(块文字、Tab)→ 按受保护处理,只读;周报本身照常编辑保存
    expect(l.rows[0]!.locked).toMatch(/插件读不全\(事件笔记第 \d+ 行:.*\),按受保护处理/);
    expect(() => buildSave(v, { author: '作者甲', week: W, rows: l.rows.map(r => (r.eventId === 'ev-00000001' ? { ...r, text: '改' } : r)), base: l.snapshot }, rng('0000000a'))).toThrowError(/不可修改/);
    // 改普通事件(没有自定义属性)的正文 → 生成编辑保存计划并落到 vault 上
    const rows = l.rows.map(r => (r.eventId === 'ev-00000002' ? { ...r, text: '第二条(改过)' } : r));
    const r = buildSave(v, { author: '作者甲', week: W, rows, base: l.snapshot }, rng('0000000a'));
    for (const x of r.replaces) v.set(x.path, x.after);
    expect(r.replaces.map(x => x.path).sort()).toEqual([RP, '事件/ev-00000002.md'].sort());
    for (const p of [RP, '事件/ev-00000001.md', '事件/ev-00000003.md']) expect(v.get(p), p).toContain(CUSTOM);
    expect(v.get('事件/ev-00000002.md')).toContain('第二条(改过)');
    expect(loadReport(v, '作者甲', W)!.rows.find(x => x.eventId === 'ev-00000002')!.text).toBe('第二条(改过)');
  });
});

describe('locations point at the real place (r1 M2)', () => {
  it('a body line that only mentions the id is not mistaken for the broken marker on the next line', () => {
    const v = breakReport(t => t.replace('- 进展:第一条 <!-- ev:ev-00000001 -->', '- 进展:第一条 见 ev-00000003 <!-- ev:ev-00000001 -->').replace('<!-- ev:ev-00000003 -->', '<!--ev:ev-00000003-->'));
    expect(loadErr(v)).toMatch(/第 10 行像是记录 ev-00000003/);
  });
  it('no unique marker-shaped line: no line number is guessed', () => {
    const v = breakReport(t => t.replace('<!-- ev:ev-00000001 -->', '(ev-00000001 的标记被删了)'));
    const m = loadErr(v);
    expect(m).toContain('没有列出事件 ev-00000001');
    expect(m).not.toMatch(/第 \d+ 行/);
  });
  it('an event note that still exists but whose event_id was cleared or changed: its path and line', () => {
    expect(loadErr(breakEvent('ev-00000001', t => t.replace('event_id: ev-00000001', 'event_id:')))).toMatch(/第 9 行列出的记录 ev-00000001 对应的事件笔记「事件\/ev-00000001\.md」文件还在,但读不出 event_id:第 2 行:属性 event_id 是空的,应为 ev-00000001/);
    expect(loadErr(breakEvent('ev-00000001', t => t.replace('event_id: ev-00000001', 'event_id: ev-ffffffff')))).toMatch(/第 2 行:属性 event_id 是「ev-ffffffff」/);
  });
  it('a blank line above the report fence: the fence line, not three missing properties', () => {
    const m = loadErr(breakReport(t => `\n${t}`));
    expect(m).toMatch(/「周报\/2026-W49-作者甲\.md」第 2 行:属性区上面多了 1 个空行/);
    expect(m).not.toContain('缺少属性');
  });
  it('source, author and week of an event are named one by one', () => {
    const m = loadErr(breakEvent('ev-00000001', t => t.replace('author: 作者甲', 'author: 作者乙').replace('week: 2026-11-30', 'week: 2026-12-07')));
    expect(m).toMatch(/不属于这份周报:第 8 行:作者\(author\)是「作者乙」,应为「作者甲」;第 6 行:周\(week\)是 2026-12-07,应为 2026-11-30/);
    expect(m).not.toContain('来源');
    expect(loadErr(breakEvent('ev-00000001', t => t.replace('[[周报/2026-W49-作者甲]]', '[[周报/2026-W49-作者乙]]')))).toMatch(/第 9 行:来源\(source\)是「\[\[周报\/2026-W49-作者乙\]\]」,应为「\[\[周报\/2026-W49-作者甲\]\]」/);
  });
});

describe('draftText (r1 H2: the whole draft as plain text)', () => {
  it('every row with company, type, day, attribution, stage change and text; then company affairs', () => {
    const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/示例项目甲.md' }];
    const engs = [{ id: 'eng-1', dealId: 'd-1', fund: '主基金', stage: '线索', outcome: null, started: '2026-11-01', path: '跟进/eng-1.md' }];
    const t = draftText({ author: '作者甲', week: '2026-12-02', affairs: ['行政:续签租约', ''], rows: [
      row({ text: '第一条\n第二行', engagementId: PROJECT_ONLY }),
      row({ type: '决策', text: '推进', engagementId: 'eng-1', stage: { toStage: '初聊' } }),
      row({ dealId: '', text: '还没选公司' }),
    ] }, deals, engs);
    expect(t).toBe([
      '周报草稿 · 作者甲 · 2026-W49(2026-11-30 这一周)', '',
      '- 示例项目甲 · 进展 · 2026-12-03 · 仅项目:第一条 第二行',
      '- 示例项目甲 · 决策 · 2026-12-03 · 主基金 · 线索 · 阶段变化 → 初聊:推进',
      '- (未选公司) · 进展 · 2026-12-03:还没选公司',
      '', '公司事务:', '- 行政:续签租约', '',
    ].join('\n'));
  });
});

describe('r1b G2 / G5: broken openings and event fields', () => {
  for (const [label, f, line, text] of [
    ['blank line before', (t: string) => `\n${t}`, 2, '上面多了 1 个空行'],
    ['missing opening ---', (t: string) => t.replace(/^---\n/, ''), 1, '缺少开头的 ---'],
    ['---- opening', (t: string) => t.replace(/^---\n/, '----\n'), 1, '现在是「----」'],
    ['leading spaces', (t: string) => t.replace(/^---\n/, '  ---\n'), 1, '现在是「  ---」'],
  ] as const) {
    it(`report: ${label} -> fence line, not missing properties`, () => {
      const m = loadErr(breakReport(f));
      expect(m).toContain(`「周报/2026-W49-作者甲.md」第 ${line} 行:`);
      expect(m).toContain(text);
      expect(m).not.toContain('缺少属性');
    });
    it(`event: ${label} -> the event file and its line, not "找不到事件笔记"`, () => {
      const m = loadErr(breakEvent('ev-00000001', f));
      expect(m).toMatch(new RegExp(`事件「事件/ev-00000001\\.md」第 ${line} 行:`));
      expect(m).toContain(text);
      expect(m).not.toContain('找不到事件笔记');
    });
  }
  it('event_id deleted or written as a list: the file is still there, with its line', () => {
    expect(loadErr(breakEvent('ev-00000001', t => t.replace('event_id: ev-00000001\n', '')))).toMatch(/文件还在,但读不出 event_id:缺少属性 event_id/);
    expect(loadErr(breakEvent('ev-00000001', t => t.replace('event_id: ev-00000001', 'event_id: [ev-00000001, ev-2]')))).toMatch(/第 2 行:属性 event_id 是「\[ev-00000001, ev-2\]」/);
  });
  it('deal_id as a list or a boolean is "not text", not "missing", with its line', () => {
    expect(loadErr(breakEvent('ev-00000001', t => t.replace('deal_id: d-1', 'deal_id: [d-1, d-2]')))).toMatch(/第 3 行:项目\(deal_id\)「\[d-1, d-2\]」不是一段文字/);
    expect(loadErr(breakEvent('ev-00000001', t => t.replace('deal_id: d-1', 'deal_id: true')))).toMatch(/第 3 行:项目\(deal_id\)「true」不是一段文字/);
    expect(loadErr(breakEvent('ev-00000001', t => t.replace('deal_id: d-1', 'deal_id:')))).toMatch(/第 3 行:属性 deal_id 是空的/);
  });
  it('a day outside the week: line, the week range and what to do', () => {
    expect(loadErr(breakEvent('ev-00000001', t => t.replace('day: 2026-12-03', 'day: 2026-12-20')))).toMatch(/第 7 行:日期 2026-12-20 不在这一周\(2026-11-30 至 2026-12-06\).*请/);
  });
});

describe('r1b G3: valid YAML on a report and its events loads and saves', () => {
  it("'' escapes, quotes in a map, multi-line flow with the closer on its own line, Tab in block text", () => {
    const extra = "我的_note: 'O''Reilly #1'\n我的_tags: ['It''s #1']\nmeta: {\"a #b\": 1}\n列表: [\n\n  一,\n  二\n]\n映射: {\n  a: 1\n}\nnotes: |\n  \t内容带 Tab\n";
    const v = saved();
    for (const p of [RP, '事件/ev-00000001.md']) v.set(p, v.get(p)!.replace(/\n---\n/, `\n${extra}---\n`));
    const l = loadReport(v, '作者甲', W)!;
    expect(l.rows[0]!.locked).toMatch(/按受保护处理/); // 事件的属性区不简单(审计 r3)
    const rows = l.rows.map(r => (r.eventId === 'ev-00000002' ? { ...r, text: '改过' } : r));
    const r = buildSave(v, { author: '作者甲', week: W, rows, base: l.snapshot }, rng('0000000a'));
    for (const x of r.replaces) v.set(x.path, x.after);
    for (const p of [RP, '事件/ev-00000001.md']) expect(v.get(p)).toContain(extra);
    expect(loadReport(v, '作者甲', W)!.rows.find(x => x.eventId === 'ev-00000002')!.text).toBe('改过');
  });
});
