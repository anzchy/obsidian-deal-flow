import { describe, it, expect } from 'vitest';
import { meetingRollup, weeksWithReports } from '../../src/core/rollup';

// 例会汇总(VIEW-08)的核心规则。数据全部虚构;「选中的周」由测试注入。

const W = '2026-11-30'; // 2026-W49 的周一
type Files = Record<string, string>;

const deal = (file: string, id: string, name: string): Files => ({
  [`项目/${file}.md`]: `---\ndeal_id: ${id}\nname: ${name}\naliases: []\ntags: [deal]\n---\n# ${name}\n`,
});
const eng = (id: string, dealId: string, fund: string, stage = '尽调', outcome = ''): Files => ({
  [`跟进/${id}.md`]: `---\nengagement_id: ${id}\ndeal_id: ${dealId}\nfund_id: ${fund}\nstage: ${outcome ? '' : stage}\noutcome: ${outcome}\nstarted: 2026-10-01\n---\n`,
});
interface Ev { id: string; deal: string; type?: string; day?: string; author: string; week?: string; eng?: string; text: string; extra?: string; source?: string }
const ev = (e: Ev, reportPath: string): Files => ({
  [`事件/${e.id}.md`]: `---\nevent_id: ${e.id}\ndeal_id: ${e.deal}\nengagement_id: ${e.eng ?? ''}\ntype: ${e.type ?? '进展'}\nweek: ${e.week ?? W}\nday: ${e.day ?? '2026-12-01'}\nauthor: ${e.author}\nsource: "${e.source ?? `[[${reportPath.replace(/\.md$/, '')}]]`}"\n${e.extra ?? ''}---\n${e.text}\n`,
});
/** 一份插件格式的周报:sections 为 [项目路径(不含 .md), 项目名, 事件[]],affairs 为公司事务。 */
const report = (author: string, sections: Array<[string, string, Ev[]]>, affairs: string[] = [], week = W, iso = '2026-W49'): Files => {
  const path = `周报/${iso}-${author}.md`;
  const blocks = sections.map(([p, n, evs]) => `## [[${p}|${n}]]\n${evs.map(e => `- ${e.type ?? '进展'}:${e.text} <!-- ev:${e.id} -->`).join('\n')}\n`);
  if (affairs.length) blocks.push(`## 公司事务\n${affairs.map(a => `- ${a}`).join('\n')}\n`);
  const out: Files = { [path]: `---\nweek: ${week}\nauthor: ${author}\ntype: weekly\n---\n# ${iso} 周报\n\n${blocks.join('\n')}` };
  for (const [, , evs] of sections) for (const e of evs) Object.assign(out, ev({ ...e, author, week: e.week ?? week }, path));
  return out;
};
const vault = (...parts: Files[]): Map<string, string> => new Map(Object.entries(Object.assign({}, ...parts)));

const BASE = { ...deal('乙', 'd-2', '示例项目乙'), ...deal('甲', 'd-1', '示例项目甲'), ...eng('eng-a', 'd-1', '主基金'), ...eng('eng-b', 'd-2', '专项基金A') };
const flat = (r: ReturnType<typeof meetingRollup>) => r.projects.map(p => [p.name, p.items.map(i => `${i.author}:${i.text}`)]);

describe('meetingRollup: merge every author of the chosen week by project (VIEW-08)', () => {
  const v = vault(BASE,
    report('作者乙', [['项目/甲', '示例项目甲', [{ id: 'ev-b1', deal: 'd-1', eng: 'eng-a', text: '乙写的甲一', author: '' }, { id: 'ev-b2', deal: 'd-1', eng: 'eng-a', text: '乙写的甲二', author: '' }]]], ['报销流程调整']),
    report('作者甲', [
      ['项目/乙', '示例项目乙', [{ id: 'ev-a1', deal: 'd-2', eng: 'eng-b', text: '甲写的乙', author: '' }]],
      ['项目/甲', '示例项目甲', [{ id: 'ev-a2', deal: 'd-1', eng: 'eng-a', text: '甲写的甲', author: '' }]],
    ], ['团队周会改到周三', '新同事入职']),
  );
  const r = meetingRollup(v, W);

  it('groups by project in name order; within a project by author, then the order in that author\'s report', () => {
    expect(flat(r)).toEqual([
      ['示例项目甲', ['作者甲:甲写的甲', '作者乙:乙写的甲一', '作者乙:乙写的甲二']],
      ['示例项目乙', ['作者甲:甲写的乙']],
    ]);
    // 作者甲在作者乙之前(按作者名排序),同一作者保持周报里的顺序
    expect(r.projects[0]!.items.map(i => i.eventId)).toEqual(['ev-a2', 'ev-b1', 'ev-b2']);
  });

  it('every record carries its author, type, day, fund and the report and event it came from', () => {
    expect(r.projects[0]!.items[1]).toMatchObject({
      author: '作者乙', type: '进展', day: '2026-12-01', fund: '主基金', text: '乙写的甲一',
      reportPath: '周报/2026-W49-作者乙.md', eventPath: '事件/ev-b1.md', change: null, problem: null,
    });
  });

  it('company affairs are their own group, never mixed into a project, each labelled with its author', () => {
    expect(r.affairs).toEqual([
      { author: '作者甲', text: '团队周会改到周三', reportPath: '周报/2026-W49-作者甲.md' },
      { author: '作者甲', text: '新同事入职', reportPath: '周报/2026-W49-作者甲.md' },
      { author: '作者乙', text: '报销流程调整', reportPath: '周报/2026-W49-作者乙.md' },
    ]);
    const projectTexts = r.projects.flatMap(p => p.items.map(i => i.text));
    for (const a of r.affairs) expect(projectTexts).not.toContain(a.text);
  });

  it('lists who handed in a report, with how many records and affairs each', () => {
    expect(r.reports).toEqual([
      { author: '作者甲', path: '周报/2026-W49-作者甲.md', records: 2, affairs: 2, problems: 0 },
      { author: '作者乙', path: '周报/2026-W49-作者乙.md', records: 2, affairs: 1, problems: 0 },
    ]);
    expect(r.problems).toEqual([]);
    expect(r.week).toBe(W);
    expect(r.isoWeek).toBe('2026-W49');
  });

  it('any day of the week selects the same week; other weeks are not mixed in', () => {
    const other = vault(BASE, report('作者丙', [['项目/甲', '示例项目甲', [{ id: 'ev-c1', deal: 'd-1', eng: 'eng-a', text: '上一周的', day: '2026-11-25', author: '' }]]], [], '2026-11-23', '2026-W48'));
    const both = new Map([...v, ...other]);
    expect(meetingRollup(both, '2026-12-06')).toEqual(meetingRollup(both, W));
    const current = meetingRollup(both, '2026-12-03');
    const previous = meetingRollup(both, '2026-11-26');
    expect(current.reports.map(n => n.author)).toEqual(['作者甲', '作者乙']);
    expect(current.projects.flatMap(p => p.items.map(i => i.eventId))).not.toContain('ev-c1');
    expect(previous.reports.map(n => n.author)).toEqual(['作者丙']);
    expect(previous.projects.flatMap(p => p.items.map(i => i.eventId))).toEqual(['ev-c1']);
  });

  it('an empty week returns an empty rollup', () => {
    expect(meetingRollup(v, '2026-12-07')).toMatchObject({ reports: [], projects: [], affairs: [], problems: [] });
  });

  it('refuses an invalid date', () => {
    expect(() => meetingRollup(v, '2026-13-01')).toThrow();
  });
});

describe('stage changes come from the event itself, not the engagement\'s current state', () => {
  it('shows advance, outcome with reason, and flags an incomplete decision', () => {
    const v = vault(BASE, report('作者甲', [['项目/甲', '示例项目甲', [
      { id: 'ev-1', deal: 'd-1', eng: 'eng-a', type: '决策', text: '推进', author: '', extra: 'stage_from: 初聊\nstage_to: 深入\noutcome:\nreason:\n' },
      { id: 'ev-2', deal: 'd-1', eng: 'eng-a', type: '决策', text: '放弃', author: '', extra: 'stage_from: 深入\nstage_to:\noutcome: 放弃\nreason: 估值过高(虚构)\n' },
      { id: 'ev-3', deal: 'd-1', eng: 'eng-a', type: '决策', text: '手改坏的', author: '', extra: 'reason: 只剩原因\n' },
    ]]]));
    expect(meetingRollup(v, W).projects[0]!.items.map(i => i.change)).toEqual([
      '阶段:初聊 → 深入', '结局:放弃(原因:估值过高(虚构))', '决策记录不完整',
    ]);
  });

  it('shows only the fund of the engagement (its current stage is not history), and flags a broken attribution', () => {
    const v = vault(BASE, report('作者甲', [['项目/甲', '示例项目甲', [
      { id: 'ev-1', deal: 'd-1', eng: 'eng-a', text: '归属正常', author: '' },
      { id: 'ev-2', deal: 'd-1', eng: 'eng-x', text: '跟进不见了', author: '' },
      { id: 'ev-3', deal: 'd-1', eng: 'eng-b', text: '跟进属于乙', author: '' },
      { id: 'ev-4', deal: 'd-1', text: '仅项目', author: '' },
    ]]]));
    const items = meetingRollup(v, W).projects[0]!.items;
    expect(items.map(i => [i.fund, i.problem])).toEqual([
      ['主基金', null], [null, '跟进找不到(eng-x)'], [null, '跟进属于别的项目(eng-b)'], [null, null],
    ]);
  });
});

describe('projects: identity by deal_id, current name, disambiguated duplicates, missing ones kept', () => {
  it('a renamed project shows its current name; two projects with the same name are told apart; ties break by deal_id', () => {
    const v = vault(
      { ...deal('甲-新名', 'd-1', '示例项目甲(新名)'), ...deal('同名A', 'd-7', '同名公司'), ...deal('同名B', 'd-3', '同名公司') },
      report('作者甲', [
        ['项目/甲', '示例项目甲', [{ id: 'ev-1', deal: 'd-1', text: '改名前写的', author: '' }]],
        ['项目/同名A', '同名公司', [{ id: 'ev-2', deal: 'd-7', text: '甲', author: '' }]],
        ['项目/同名B', '同名公司', [{ id: 'ev-3', deal: 'd-3', text: '乙', author: '' }]],
      ]),
    );
    const r = meetingRollup(v, W);
    expect(r.projects.map(p => [p.dealId, p.name])).toEqual([
      ['d-1', '示例项目甲(新名)'],
      ['d-3', '同名公司 · 同名B · 3'],
      ['d-7', '同名公司 · 同名A · 7'],
    ]);
  });

  it('an event whose project is missing stays visible in a separate group with the raw deal_id, last', () => {
    const v = vault(BASE, report('作者甲', [
      ['项目/丢失', '丢失的项目', [{ id: 'ev-1', deal: 'd-404', text: '找不到项目', author: '' }]],
      ['项目/甲', '示例项目甲', [{ id: 'ev-2', deal: 'd-1', text: '正常', author: '' }]],
    ]));
    const r = meetingRollup(v, W);
    expect(r.projects.map(p => [p.dealId, p.name, p.missing])).toEqual([['d-1', '示例项目甲', false], ['d-404', '项目找不到(d-404)', true]]);
  });
});

describe('records that cannot be confirmed leave the normal list and are reported with paths (汇总不完整)', () => {
  const ok = (id: string): Ev => ({ id, deal: 'd-1', eng: 'eng-a', text: `正常${id}`, author: '' });

  it('a listed id with no event note, or with two copies, is reported; the rest of the report still shows', () => {
    const base = report('作者甲', [['项目/甲', '示例项目甲', [ok('ev-1'), ok('ev-2'), ok('ev-3')]]], ['事务照常']);
    delete base['事件/ev-2.md'];
    base['事件/ev-3 (冲突副本).md'] = base['事件/ev-3.md']!;
    const r = meetingRollup(vault(BASE, base), W);
    expect(r.projects[0]!.items.map(i => i.eventId)).toEqual(['ev-1']);
    expect(r.affairs.map(a => a.text)).toEqual(['事务照常']);
    expect(r.problems.map(p => p.path)).toEqual(['周报/2026-W49-作者甲.md', '周报/2026-W49-作者甲.md']);
    expect(r.problems.map(p => p.message).join('\n')).toMatch(/ev-2.*找不到事件笔记/);
    expect(r.problems.map(p => p.message).join('\n')).toMatch(/ev-3.*2 篇事件笔记.*事件\/ev-3 \(冲突副本\)\.md/);
    expect(r.reports[0]).toMatchObject({ records: 1, problems: 2 });
  });

  it('an event whose source, author or week does not match the report is not shown', () => {
    const base = report('作者甲', [['项目/甲', '示例项目甲', [ok('ev-1'), ok('ev-2'), ok('ev-3')]]]);
    base['事件/ev-1.md'] = base['事件/ev-1.md']!.replace('author: 作者甲', 'author: 作者乙');
    base['事件/ev-2.md'] = base['事件/ev-2.md']!.replace(`week: ${W}`, 'week: 2026-11-23');
    base['事件/ev-3.md'] = base['事件/ev-3.md']!.replace('source: "[[周报/2026-W49-作者甲]]"', 'source: "[[周报/2026-W49-作者乙]]"');
    const r = meetingRollup(vault(BASE, base), W);
    expect(r.projects).toEqual([]);
    expect(r.problems.map(p => p.message.match(/ev-\d/)![0])).toEqual(['ev-1', 'ev-2', 'ev-3']);
    for (const p of r.problems) expect(p.message).toContain('不属于这份周报');
  });

  it('a historical plain-path source (no link brackets) still counts as this report', () => {
    const base = report('作者甲', [['项目/甲', '示例项目甲', [ok('ev-1')]]]);
    base['事件/ev-1.md'] = base['事件/ev-1.md']!.replace('source: "[[周报/2026-W49-作者甲]]"', 'source: 周报/2026-W49-作者甲.md');
    expect(meetingRollup(vault(BASE, base), W).projects[0]!.items).toHaveLength(1);
  });

  it('an event that says it came from the report but is not listed in it is reported, not shown', () => {
    const base = report('作者甲', [['项目/甲', '示例项目甲', [ok('ev-1')]]]);
    Object.assign(base, ev({ ...ok('ev-9'), author: '作者甲' }, '周报/2026-W49-作者甲.md'));
    const r = meetingRollup(vault(BASE, base), W);
    expect(r.projects[0]!.items.map(i => i.eventId)).toEqual(['ev-1']);
    expect(r.problems).toEqual([{ path: '周报/2026-W49-作者甲.md', message: expect.stringMatching(/事件\/ev-9\.md.*没有列出/) }]);
  });

  it('the same id listed twice in one report is shown once and reported', () => {
    const base = report('作者甲', [['项目/甲', '示例项目甲', [ok('ev-1'), ok('ev-1')]]]);
    const r = meetingRollup(vault(BASE, base), W);
    expect(r.projects[0]!.items.map(i => i.eventId)).toEqual(['ev-1']);
    expect(r.problems.map(p => p.message).join()).toMatch(/ev-1.*出现了两次/);
  });

  it('an event claimed by two reports is shown once, under the report its source points to', () => {
    const a = report('作者甲', [['项目/甲', '示例项目甲', [ok('ev-1')]]]);
    const b = report('作者乙', [['项目/甲', '示例项目甲', [ok('ev-1')]]]);
    delete b['事件/ev-1.md']; // 只有一篇事件笔记,它的 source 指向作者甲的周报
    const r = meetingRollup(vault(BASE, a, b), W);
    expect(r.projects[0]!.items.map(i => [i.eventId, i.author])).toEqual([['ev-1', '作者甲']]);
    expect(r.problems).toEqual([{ path: '周报/2026-W49-作者乙.md', message: expect.stringMatching(/ev-1.*不属于这份周报/) }]);
  });

  it('a day outside the week or an unknown type is reported, not shown', () => {
    const r = meetingRollup(vault(BASE, report('作者甲', [['项目/甲', '示例项目甲', [
      { ...ok('ev-1'), day: '2026-12-08' }, { ...ok('ev-2'), type: '闲聊' },
    ]]])), W);
    expect(r.projects).toEqual([]);
    expect(r.problems.map(p => p.message).join('\n')).toMatch(/ev-1.*不在这一周[\s\S]*ev-2.*类型/);
  });

  it('report text edited outside the plugin: records still come from the event notes, and the edit is reported', () => {
    const base = report('作者甲', [['项目/甲', '示例项目甲', [ok('ev-1')]]]);
    base['周报/2026-W49-作者甲.md'] += '\n手写的一段说明,不是记录\n';
    const r = meetingRollup(vault(BASE, base), W);
    expect(r.projects[0]!.items.map(i => i.text)).toEqual(['正常ev-1']);
    expect(r.problems).toEqual([{ path: '周报/2026-W49-作者甲.md', message: expect.stringMatching(/插件之外的改动.*手写的一段说明/) }]);
  });

  it('two report files for the same author and week (e.g. a sync conflict copy) are both shown and reported', () => {
    const a = report('作者甲', [['项目/甲', '示例项目甲', [ok('ev-1')]]]);
    const copy = { '周报/2026-W49-作者甲 (2).md': a['周报/2026-W49-作者甲.md']! };
    const r = meetingRollup(vault(BASE, a, copy), W);
    expect(r.reports.map(x => x.path)).toEqual(['周报/2026-W49-作者甲 (2).md', '周报/2026-W49-作者甲.md']);
    expect(r.problems.some(p => /同一位作者.*两份周报/.test(p.message))).toBe(true);
  });

  it('a CRLF report and CRLF events read the same as LF', () => {
    const lf = report('作者甲', [['项目/甲', '示例项目甲', [ok('ev-1')]]], ['事务']);
    const crlf = Object.fromEntries(Object.entries(lf).map(([k, c]) => [k, c.replace(/\n/g, '\r\n')]));
    expect(meetingRollup(vault(BASE, crlf), W)).toEqual(meetingRollup(vault(BASE, lf), W));
  });

  it('a week across the year boundary uses the ISO week key of its Monday', () => {
    const v = vault(BASE, report('作者甲', [['项目/甲', '示例项目甲', [{ ...ok('ev-1'), day: '2026-12-29' }]]], [], '2026-12-28', '2026-W53'));
    const r = meetingRollup(v, '2027-01-02');
    expect(r).toMatchObject({ week: '2026-12-28', isoWeek: '2026-W53' });
    expect(r.projects[0]!.items).toHaveLength(1);
  });
});

describe('weeksWithReports (for the week picker)', () => {
  it('lists the Mondays that have at least one weekly report, newest first, ignoring other notes', () => {
    const v = vault(BASE,
      report('作者甲', [], [], '2026-11-23', '2026-W48'),
      report('作者甲', [], ['x'], W),
      report('作者乙', [], ['y'], W),
      { '周报/随手记.md': '---\ntype: note\nweek: 2026-11-16\n---\n', '周报/坏的.md': '---\ntype: weekly\nweek: 哪天\n---\n' },
    );
    expect(weeksWithReports(v)).toEqual([W, '2026-11-23']);
  });
});
