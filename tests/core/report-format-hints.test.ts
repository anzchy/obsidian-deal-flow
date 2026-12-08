import { describe, it, expect } from 'vitest';
import { buildSave, loadReport, ReportError, saveFailureText, type BuiltSave, type Row } from '../../src/core/reports';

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
    expect(loadErr(breakReport(t => t.replace('week: ', 'week:')))).toMatch(/^「周报\/2026-W49-作者甲\.md」第 2 行:冒号后面要有一个空格/);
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
    expect(m).toMatch(/事件「事件\/ev-00000001\.md」第 7 行:冒号后面要有一个空格/);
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
      expect(m).toMatch(/「周报\/2026-W49-作者甲\.md」第 2 行:冒号后面要有一个空格/);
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
    expect(t).toContain('草稿还在');
  });
  it('paused writes say nothing was started', () => {
    const t = saveFailureText('paused', '本次保存没有开始:检测到保存日志');
    expect(t).toContain('本次保存没有开始');
    expect(t).toContain('草稿还在');
  });
});
