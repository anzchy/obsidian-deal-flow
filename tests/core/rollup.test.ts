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
      reportPath: '周报/2026-W49-作者乙.md', eventPath: '事件/ev-b1.md', change: null,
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

it('a bad author report is wholly excluded with a source error; the other author is unaffected', () => {
  const bad = report('作者甲', [['项目/甲','示例项目甲',[{id:'ev-a',deal:'d-1',author:'',text:'不能混入'}]]],['坏篇的事务']);
  bad['事件/ev-a.md'] = bad['事件/ev-a.md']!.replace('author: 作者甲','author: 其他作者');
  const good = report('作者乙', [['项目/甲','示例项目甲',[{id:'ev-b',deal:'d-1',author:'',text:'确认的数据'}]]],['确认事务']);
  const r = meetingRollup(vault(BASE,bad,good), W);
  expect(r.projects[0]!.items.map(i=>i.text)).toEqual(['确认的数据']);
  expect(r.affairs.map(a=>a.text)).toEqual(['确认事务']);
  expect(r.problems).toHaveLength(1); expect(r.problems[0]!.path).toBe('周报/2026-W49-作者甲.md');
  expect(r.reports.find(n=>n.author==='作者甲')).toMatchObject({records:0,affairs:0,problems:1});
});
it('all malformed weekly body data is reported rather than partially included', () => {
  const data = report('作者甲', [['项目/甲','示例项目甲',[{id:'ev-a',deal:'d-1',author:'',text:'原始事件'}]]],['原事务']);
  data['周报/2026-W49-作者甲.md'] += '\n未识别的手写段落\n';
  const r = meetingRollup(vault(BASE,data),W);
  expect(r.projects).toEqual([]); expect(r.affairs).toEqual([]); expect(r.problems[0]!.message).toContain('表格之外');
});
it('duplicate author/week reports are not counted twice and remain visible as affected sources', () => {
  const data=report('作者甲', [['项目/甲','示例项目甲',[{id:'ev-a',deal:'d-1',author:'',text:'冲突副本'}]]]);
  data['周报/2026-W49-作者甲 (2).md']=data['周报/2026-W49-作者甲.md']!;
  const r=meetingRollup(vault(BASE,data),W); expect(r.projects).toEqual([]); expect(r.reports).toHaveLength(2); expect(r.problems).toHaveLength(2);
});
it('invalid week metadata is visible as an unassigned source problem, not silently lost', () => {
  const r=meetingRollup(vault(BASE,{'周报/坏周次.md':'---\ntype: weekly\nweek: 不知道\nauthor: 作者甲\n---\n'}),W);
  expect(r.problems[0]!.path).toBe('周报/坏周次.md'); expect(r.reports).toEqual([]);
});
it('isolates ISO years and never includes standalone stage events without a weekly source', () => {
  const data=report('作者甲',[['项目/甲','示例项目甲',[{id:'ev-a',deal:'d-1',author:'',text:'跨年记录',day:'2027-01-01'}]]],[],'2026-12-28','2026-W53');
  data['事件/独立阶段.md']='---\nevent_id: ev-stage\ndeal_id: d-1\nengagement_id: eng-a\ntype: 决策\nday: 2027-01-01\nweek: 2026-12-28\nauthor: 作者甲\nstage_to: 初聊\n---\n独立阶段\n';
  const r=meetingRollup(vault(BASE,data),'2027-01-03'); expect(r.isoWeek).toBe('2026-W53'); expect(r.projects[0]!.items.map(i=>i.eventId)).toEqual(['ev-a']); expect(r.problems).toEqual([]);
});
it('disambiguates same-name companies by id without modifying input', () => {
  const data=report('作者甲',[
    ['项目/同名A','同名项目',[{id:'ev-a',deal:'d-a',author:'',text:'第一家公司'}]],
    ['项目/同名B','同名项目',[{id:'ev-b',deal:'d-b',author:'',text:'第二家公司'}]],
  ]);
  const v=vault(deal('同名A','d-a','同名项目'),deal('同名B','d-b','同名项目'),data); const before=new Map(v);
  const r=meetingRollup(v,W); expect(r.projects.map(p=>p.dealId)).toEqual(['d-a','d-b']);expect(new Set(r.projects.map(p=>p.name)).size).toBe(2); expect(v).toEqual(before);
});

it('completed todo and linked progress stay in their original report weeks and are never rewritten by the rollup', async () => {
  const { planComplete } = await import('../../src/core/todos');
  const { applyNoteEdit } = await import('../../src/core/stages');
  const data=report('作者甲',[['项目/甲','示例项目甲',[{id:'ev-todo',deal:'d-1',author:'',type:'待办',text:'跨周事项'}]]]);
  const v=vault(BASE,data), prepared=planComplete(v,'ev-todo','2026-12-08',{},()=> '12345678');
  for(const write of prepared.built.writes)v.set(write.path,write.content);
  for(const replace of prepared.built.replaces)v.set(replace.path,replace.after);
  for(const edit of prepared.built.edits)v.set(edit.path,applyNoteEdit(v.get(edit.path)!,edit));
  const before=new Map(v);
  expect(meetingRollup(v,W).projects[0]!.items.map(i=>i.eventId)).toEqual(['ev-todo']);
  expect(meetingRollup(v,'2026-12-07').projects[0]!.items.map(i=>i.eventId)).toEqual(['ev-12345678']);
  expect(v).toEqual(before);
});

it.each([undefined, 'weeky', 'meeting'])('diagnoses a managed weekly note with damaged type %s, excluding all its content', type => {
  const bad = report('作者甲', [['项目/甲', '示例项目甲', [{id:'ev-a',deal:'d-1',author:'',text:'坏篇不可计入'}]]], ['坏篇事务']);
  const path = '周报/2026-W49-作者甲.md';
  bad[path] = bad[path]!.replace('type: weekly\n', type === undefined ? '' : `type: ${type}\n`);
  const good = report('作者乙', [['项目/甲', '示例项目甲', [{id:'ev-b',deal:'d-1',author:'',text:'正常作者'}]]]);
  const r = meetingRollup(vault(BASE,bad,good), W);
  expect(r.problems).toEqual([expect.objectContaining({path, message:expect.stringContaining('type')})]);
  expect(r.projects.flatMap(p=>p.items).map(item=>item.text)).toEqual(['正常作者']);
  expect(r.affairs).toEqual([]);
  expect(r.reports.find(n=>n.author==='作者甲')).toMatchObject({problems:1,records:0});
});
it('keeps damaged renamed event-owned reports visible but ignores ordinary non-weekly notes', () => {
  const data=report('作者甲', [['项目/甲','示例项目甲',[{id:'ev-a',deal:'d-1',author:'',text:'来源变更'}]]]);
  const old='周报/2026-W49-作者甲.md', renamed='周报/改名后的原稿.md';
  data[renamed]=data[old]!.replace('type: weekly','type: broken');delete data[old];
  data['事件/ev-a.md']=data['事件/ev-a.md']!.replace('周报/2026-W49-作者甲','周报/改名后的原稿');
  data['周报/例会说明.md']='---\ntype: meeting\nweek: 2026-11-30\nauthor: 普通笔记\n---\n不是周报\n';
  const r=meetingRollup(vault(BASE,data),W);
  expect(r.problems).toEqual([expect.objectContaining({path:renamed,message:expect.stringContaining('type')})]);
  expect(r.reports.map(n=>n.author)).toEqual(['作者甲']);expect(r.projects).toEqual([]);
});
it('recognizes an affairs-only managed filename without event evidence and does not infer content from broken metadata', () => {
  const data=report('作者甲',[],['纯事务原文']);
  const path='周报/2026-W49-作者甲.md';
  data[path]=data[path]!.replace('type: weekly','type: broken');
  const r=meetingRollup(vault(data),W);
  expect(r.reports).toEqual([expect.objectContaining({path,problems:1,affairs:0})]);
  expect(r.problems[0]!.message).toContain('type');expect(r.affairs).toEqual([]);
  data[path]=data[path]!.replace(`week: ${W}`,'week: broken');
  const invalid=meetingRollup(vault(data),W);
  expect(invalid.problems).toEqual([expect.objectContaining({path,message:expect.stringContaining('type')})]);
  expect(invalid.problems[0]!.message).toContain('周次');expect(invalid.reports).toEqual([]);
});
