import { expect, it } from 'vitest';
import { buildSave, loadReport, type BuiltSave, type Row } from '../../src/core/reports';
import { applyNoteEdit } from '../../src/core/stages';
import { parseFrontmatter } from '../../src/core/frontmatter';
import { deriveActivity } from '../../src/core/activity';
import { readTodos, nextSteps, planComplete, planReschedule } from '../../src/core/todos';
const apply = (files: Map<string,string>, built: BuiltSave) => {
  const next = new Map(files); for (const w of built.writes) next.set(w.path,w.content); for (const r of built.replaces) next.set(r.path,r.after); for (const e of built.edits) next.set(e.path,applyNoteEdit(next.get(e.path)!,e)); for (const r of built.removes) next.delete(r.path); return next;
};
const seed = () => {
  const files = new Map([['项目/示例甲.md','---\ndeal_id: d-a\nname: 示例甲\naliases: []\n---\n']]);
  return apply(files,buildSave(files,{author:'作者甲',week:'2026-11-30',rows:[{dealId:'d-a',type:'待办',text:'准备访谈',day:'2026-12-03'}],affairs:['原公司事务']},()=> '11111111'));
};
it('legacy todos start open and unscheduled; next steps only consider planned open todos', () => {
  const files=seed(); const read=readTodos(files); expect(read.problems).toEqual([]); const todo=read.todos[0]!;
  expect(todo).toMatchObject({id:'ev-11111111',author:'作者甲',day:'2026-12-03',plannedDay:null,completedDay:null,engagementId:null});
  expect(nextSteps([todo]).has('d-a')).toBe(false);
  expect(nextSteps([{...todo,id:'b',plannedDay:'2026-12-20'}, {...todo,id:'a',plannedDay:'2026-12-18'}, {...todo,id:'done',plannedDay:'2026-12-01',completedDay:'2026-12-02'}]).get('d-a')!.id).toBe('a');
});
it('rescheduling keeps id, record day, source and actual activity; validates the date', () => {
  const files=seed(), before=deriveActivity(files); const first=planReschedule(files,'ev-11111111','2026-12-18'); const next=apply(files,first.built);
  expect(readTodos(next).todos[0]).toMatchObject({id:'ev-11111111',day:'2026-12-03',plannedDay:'2026-12-18'});
  expect(deriveActivity(next)).toEqual(before); const again=apply(next,planReschedule(next,'ev-11111111','2027-01-05').built);
  expect(readTodos(again).todos[0]!.plannedDay).toBe('2027-01-05'); expect(()=>planReschedule(again,'ev-11111111','2026-99-99')).toThrow('计划日期');
  expect(loadReport(again,'作者甲','2026-11-30')!.affairs).toEqual(['原公司事务']);
});
it('completion atomically plans one linked progress in its completion week and repeated completion is a no-op', () => {
  const files=seed(); const old=loadReport(files,'作者甲','2026-11-30')!;
  const planned=planComplete(files,'ev-11111111','2026-12-16',{},()=> '22222222'); const next=apply(files,planned.built);
  const todo=readTodos(next).todos[0]!; expect(todo).toMatchObject({id:'ev-11111111',completedDay:'2026-12-16',completionEventId:'ev-22222222'});
  const progress=loadReport(next,'作者甲','2026-12-14')!.rows[0]!; expect(progress).toMatchObject({type:'进展',day:'2026-12-16',engagementId:'project-only'});
  expect(parseFrontmatter(next.get('事件/ev-22222222.md')!).data.completed_todo_id).toBe(todo.id);
  expect(loadReport(next,'作者甲','2026-11-30')!.rows[0]!.locked).toContain('待办'); expect(progress.locked).toContain('关联');
  expect(planComplete(next,todo.id,'2026-12-20',{},()=> '33333333').built.plan.noop).toBe(true);
  expect(()=>buildSave(next,{author:'作者甲',week:'2026-11-30',rows:old.rows,affairs:old.affairs,base:old.snapshot},()=> '44444444')).toThrow('改动过');
  for(const [author,week] of [['作者甲','2026-11-30'],['作者甲','2026-12-14']]) {
    const loaded=loadReport(next,author!,week!)!;
    expect(()=>buildSave(next,{author:author!,week:week!,rows:[],affairs:['保留事务'],base:loaded.snapshot,confirmedRemovals:loaded.rows.map(r=>r.eventId!)},()=> '55555555')).toThrow('不可删除');
  }
});
it('a saved todo record day is immutable while its plan can change through normal historical editing', () => {
  const files=seed(), loaded=loadReport(files,'作者甲','2026-11-30')!;
  const input={author:'作者甲',week:'2026-11-30',affairs:loaded.affairs,base:loaded.snapshot};
  expect(()=>buildSave(files,{...input,rows:[{...loaded.rows[0]!,day:'2026-12-04'}]},()=> '22222222')).toThrow('记录日');
  const next=apply(files,buildSave(files,{...input,rows:[{...loaded.rows[0]!,plannedDay:'2026-12-20'}]},()=> '22222222'));
  expect(readTodos(next).todos[0]!.plannedDay).toBe('2026-12-20');
});
it('ended original engagements require explicit project-only completion and never select a new engagement', () => {
  let files=seed(); files.set('跟进/old.md','---\nengagement_id: eng-old\ndeal_id: d-a\nfund: 主基金\nstage: 初聊\nstarted: 2026-11-01\n---\n');
  const loaded=loadReport(files,'作者甲','2026-11-30')!; files=apply(files,buildSave(files,{author:'作者甲',week:'2026-11-30',rows:[{...loaded.rows[0]!,engagementId:'eng-old'}],affairs:loaded.affairs,base:loaded.snapshot},()=> '33333333'));
  files.set('跟进/old.md',files.get('跟进/old.md')!.replace('stage: 初聊','stage:\noutcome: 放弃\ndrop_reason: 虚构原因'));
  files.set('跟进/new.md','---\nengagement_id: eng-new\ndeal_id: d-a\nfund: 主基金\nstage: 线索\nstarted: 2026-12-14\n---\n');
  expect(()=>planComplete(files,'ev-11111111','2026-12-16',{},()=> '44444444')).toThrow('原跟进');
  const next=apply(files,planComplete(files,'ev-11111111','2026-12-16',{projectOnly:true},()=> '44444444').built);
  expect(readTodos(next).todos[0]!.engagementId).toBe('eng-old'); expect(parseFrontmatter(next.get('事件/ev-44444444.md')!).data.engagement_id).toBe(null);
});
