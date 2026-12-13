import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen, createEngagementAndOpen, loadSavedReport, saveReport } from '../../src/shell/actions';
import { saveCapture } from '../../src/shell/capture';
import { completeTodo, rescheduleTodo } from '../../src/shell/todos';
import { readTodos } from '../../src/core/todos';
import { deriveActivity } from '../../src/core/activity';
import { readVaultFiles } from '../../src/shell/vault-port';
import { recoverPending, JOURNAL_PATH } from '../../src/shell/journal';
import { unblockWrites } from '../../src/shell/lock';
let dir:string;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'odf-todos-'));unblockWrites();});
afterEach(()=>rmSync(dir,{recursive:true,force:true}));
async function seed() {
  const root=mkdtempSync(join(dir,'case-')); const fake=makeFakeApp(),app=fake.app as never; const set=fake.store.set.bind(fake.store),del=fake.store.delete.bind(fake.store);
  vi.spyOn(fake.store,'set').mockImplementation((p,t)=>{mkdirSync(dirname(join(root,p)),{recursive:true});writeFileSync(join(root,p),t);return set(p,t);});
  vi.spyOn(fake.store,'delete').mockImplementation(p=>{rmSync(join(root,p),{force:true});return del(p);});
  const deal=await createDealAndOpen(app,{name:'示例待办项目'},()=> '11111111');
  const {engagement}=await createEngagementAndOpen(app,{dealId:deal.id,fund:'主基金'},()=> '22222222','2026-11-01');
  await saveCapture(app,'作者甲',{dealId:deal.id,engagementId:engagement.id,type:'待办',text:'安排技术交流',day:'2026-12-03',plannedDay:'2026-12-15'});
  const todo=readTodos(await readVaultFiles(app,true)).todos[0]!;
  return {fake,app,todo,deal,engagement,root};
}
it('records a planned todo via quick capture, reschedules without activity, completes cross-week once, and historical saving cannot reopen it',async()=>{
  const s=await seed();expect(s.todo.plannedDay).toBe('2026-12-15');
  const old=(await loadSavedReport(s.app,'作者甲','2026-11-30'))!;
  const activity=deriveActivity(await readVaultFiles(s.app,true));
  await rescheduleTodo(s.app,s.todo.id,'2026-12-18');
  expect(deriveActivity(await readVaultFiles(s.app,true))).toEqual(activity);
  expect(readFileSync(join(s.root,s.todo.path),'utf8')).toContain('planned_day: 2026-12-18');
  await completeTodo(s.app,s.todo.id,'2026-12-16');await completeTodo(s.app,s.todo.id,'2026-12-16');
  const done=readTodos(await readVaultFiles(s.app,true));expect(done.problems).toEqual([]);expect(done.todos[0]!.id).toBe(s.todo.id);expect(done.todos[0]!.completedDay).toBe('2026-12-16');
  const current=(await loadSavedReport(s.app,'作者甲','2026-12-14'))!;expect(current.rows).toHaveLength(1);expect(current.rows[0]!.engagementId).toBe(s.engagement.id);
  expect(deriveActivity(await readVaultFiles(s.app,true)).engagements.get(s.engagement.id)!.lastActivity).toBe('2026-12-16');
  await expect(saveReport(s.app,{author:'作者甲',week:'2026-11-30',rows:old.rows,affairs:old.affairs,base:old.snapshot})).rejects.toThrow('改动过');
  const historical=(await loadSavedReport(s.app,'作者甲','2026-11-30'))!,bytes=new Map(s.fake.store);
  await saveReport(s.app,{author:'作者甲',week:'2026-11-30',rows:historical.rows,affairs:historical.affairs,base:historical.snapshot});expect(s.fake.store).toEqual(bytes);
  for(const [p,t] of bytes)expect(readFileSync(join(s.root,p),'utf8')).toBe(t);
  expect(s.fake.store.has(JOURNAL_PATH)).toBe(false);
});
it('each completion write fault recovers to wholly open or wholly completed and retry creates exactly one progress',async()=>{
  const first=await seed();const operations:string[]=[];
  for(const method of ['create','process','delete','rename'] as const){const original=first.fake.app.vault[method].bind(first.fake.app.vault) as (...args:unknown[])=>unknown;vi.spyOn(first.fake.app.vault,method).mockImplementation(((...args:unknown[])=>{operations.push(method);return original(...args);}) as never);}
  await completeTodo(first.app,first.todo.id,'2026-12-16');expect(operations.length).toBeGreaterThan(4);
  for(let point=1;point<=operations.length;point++){
    unblockWrites();const s=await seed();const before=new Map(s.fake.store);let count=0,hit=false;
    for(const method of ['create','process','delete','rename'] as const){const original=s.fake.app.vault[method].bind(s.fake.app.vault) as (...args:unknown[])=>unknown;vi.spyOn(s.fake.app.vault,method).mockImplementation(((...args:unknown[])=>{count++;if(count===point){hit=true;return Promise.reject(new Error('注入写入失败'));}return original(...args);}) as never);}
    await completeTodo(s.app,s.todo.id,'2026-12-16').catch(()=>undefined);expect(hit).toBe(true);await recoverPending(s.app);
    const read=readTodos(await readVaultFiles(s.app,true));expect(read.problems).toEqual([]);
    if(!read.todos[0]!.completedDay)expect(s.fake.store).toEqual(before);
    for(const [p,t] of s.fake.store)expect(readFileSync(join(s.root,p),'utf8')).toBe(t);
    expect(s.fake.store.has(JOURNAL_PATH)).toBe(false);
    const progress=await loadSavedReport(s.app,'作者甲','2026-12-14');expect(progress?.rows.length??0).toBe(read.todos[0]!.completedDay?1:0);
    await completeTodo(s.app,s.todo.id,'2026-12-16');expect((await loadSavedReport(s.app,'作者甲','2026-12-14'))!.rows).toHaveLength(1);
  }
});
it('ordinary report edits cannot move a todo record day or delete either completed record',async()=>{
  const s=await seed();const initial=(await loadSavedReport(s.app,'作者甲','2026-11-30'))!;
  await expect(saveReport(s.app,{author:'作者甲',week:'2026-11-30',rows:[{...initial.rows[0]!,day:'2026-12-04'}],affairs:initial.affairs,base:initial.snapshot})).rejects.toThrow('记录日');
  await completeTodo(s.app,s.todo.id,'2026-12-16');
  for(const week of ['2026-11-30','2026-12-14']){
    const report=(await loadSavedReport(s.app,'作者甲',week))!,before=new Map(s.fake.store);
    await expect(saveReport(s.app,{author:'作者甲',week,rows:[],affairs:['保留事务'],base:report.snapshot,confirmedRemovals:report.rows.map(r=>r.eventId!)})).rejects.toThrow('不可删除');
    expect(s.fake.store).toEqual(before);
    for(const [p,t] of before)expect(readFileSync(join(s.root,p),'utf8')).toBe(t);
  }
});
it('stale todo confirmations are rejected without overwriting a later reschedule',async()=>{
  const s=await seed(),before=s.fake.store.get(s.todo.path)!;
  await rescheduleTodo(s.app,s.todo.id,'2026-12-20');
  await expect(completeTodo(s.app,s.todo.id,'2026-12-16',{expectedText:before})).rejects.toThrow('别处修改');
  expect(readFileSync(join(s.root,s.todo.path),'utf8')).toContain('planned_day: 2026-12-20');
});
