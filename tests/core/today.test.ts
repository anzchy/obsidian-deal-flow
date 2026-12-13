import { expect, it } from 'vitest';
import { buildSave, type BuiltSave, type Row } from '../../src/core/reports';
import { applyNoteEdit } from '../../src/core/stages';
import { deriveToday } from '../../src/core/today';
const apply=(files:Map<string,string>,built:BuiltSave)=>{const next=new Map(files);for(const w of built.writes)next.set(w.path,w.content);for(const r of built.replaces)next.set(r.path,r.after);for(const e of built.edits)next.set(e.path,applyNoteEdit(next.get(e.path)!,e));return next;};
function seed(){
  let files=new Map([['项目/a.md','---\ndeal_id: d-a\nname: 示例工作台\naliases: []\n---\n'],['跟进/a.md','---\nengagement_id: eng-a\ndeal_id: d-a\nfund: 主基金\nstage: 初聊\nstarted: 2026-11-01\n---\n']]);
  let id=0;const random=()=>String(++id).padStart(8,'0');
  const rows:Row[]=[{dealId:'d-a',type:'待办',text:'今天访谈',day:'2026-12-03',plannedDay:'2026-12-13'}, {dealId:'d-a',type:'待办',text:'逾期待办',day:'2026-12-03',plannedDay:'2026-12-12'},{dealId:'d-a',type:'待办',text:'尚未安排',day:'2026-12-03'}];
  files=apply(files,buildSave(files,{author:'作者甲',week:'2026-11-30',rows},random));
  files=apply(files,buildSave(files,{author:'作者乙',week:'2026-11-30',rows:[{...rows[0]!,text:'另一作者待办'}]},random));
  files=apply(files,buildSave(files,{author:'作者甲',week:'2026-12-07',rows:[{dealId:'d-a',type:'进展',text:'今日项目记录',day:'2026-12-13',engagementId:'project-only'}],affairs:['没有日期的公司事务']},random));
  return files;
}
it('derives due, overdue, unplanned, stale followups and real dated records without fabricating company affairs or time',()=>{
  const model=deriveToday(seed(),'2026-12-13','作者甲');
  expect(model.due.map(t=>t.text)).toEqual(['今天访谈']);expect(model.overdue.map(t=>t.text)).toEqual(['逾期待办']);expect(model.unplanned.map(t=>t.text)).toEqual(['尚未安排']);
  expect(model.attention).toHaveLength(1);expect(model.records.map(e=>e.text)).toEqual(['今日项目记录']);expect(model.records[0]!.time).toBe(null);expect(model.problems).toEqual([]);
});
it('cross-day and cross-week recomputation moves the same ids between buckets without duplicates',()=>{
  const files=seed();const sunday=deriveToday(files,'2026-12-13','作者甲'),monday=deriveToday(files,'2026-12-14','作者甲');
  expect(monday.due).toEqual([]);expect(monday.overdue.map(t=>t.id).sort()).toEqual([...sunday.due,...sunday.overdue].map(t=>t.id).sort());expect(monday.records).toEqual([]);
  expect(new Set([...monday.due,...monday.overdue,...monday.unplanned,...monday.upcoming].map(t=>t.id)).size).toBe(3);
});
it('keeps authors distinct, exposes malformed/duplicate event errors and never duplicates records',()=>{
  const files=seed();expect(deriveToday(files,'2026-12-13','作者乙').due.map(t=>t.text)).toEqual(['另一作者待办']);
  const event=[...files].find(([p,t])=>p.startsWith('事件/')&&t.includes('今日项目记录'))!;files.set('事件/duplicate.md',event[1]);
  const model=deriveToday(files,'2026-12-13','作者甲');expect(model.records).toEqual([]);expect(model.problems.some(p=>p.message.includes('重复'))).toBe(true);
});
