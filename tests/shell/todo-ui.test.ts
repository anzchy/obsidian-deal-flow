import { beforeEach, expect, it, vi } from 'vitest';
import { CaptureModal } from '../../src/shell/CaptureModal';
import { ReportModal } from '../../src/shell/ReportModal';
import * as todoActions from '../../src/shell/todos';
import { CommitPendingError } from '../../src/shell/journal';
import { openTodo } from '../../src/shell/TodoModal';
import { createDealAndOpen, loadSavedReport, previewReport, saveReport } from '../../src/shell/actions';
import { saveCapture } from '../../src/shell/capture';
import { readTodos } from '../../src/core/todos';
import { listDeals } from '../../src/core/deals';
import { readVaultFiles } from '../../src/shell/vault-port';
import { unblockWrites } from '../../src/shell/lock';
import { makeFakeApp } from '../fakes/fake-app';
import { Modal, type FakeEl } from '../mocks/obsidian';
const tick=()=>new Promise(r=>setTimeout(r,15));
const enter=(el:FakeEl,value:string,event='input')=>{el.value=value;el.fire(event);};
beforeEach(()=>{unblockWrites();Modal.instances.length=0;});
it('quick capture exposes a planned day only for a todo and does not carry it into the next record',async()=>{
  const fake=makeFakeApp(),app=fake.app as never;const d=await createDealAndOpen(app,{name:'示例UI项目'},()=> '11111111');const files=await readVaultFiles(app,true);
  const m=new CaptureModal(app,listDeals(files),[],files,d.id,'2026-12-03','作者甲',async(row,a)=>{await saveCapture(app,a,row);});m.open();let root=m.contentEl as unknown as FakeEl;
  enter(root.find('select','type')!,'待办','change');enter(root.find('input','planned-day')!,'2026-12-18','change');enter(root.find('input','text')!,'安排访谈');root.find('button','submit')!.fire('click');await tick();
  expect(readTodos(await readVaultFiles(app,true)).todos[0]!.plannedDay).toBe('2026-12-18');expect(root.find('input','planned-day')).toBeUndefined();
});
it('the shared todo dialog announces the original author/week/project and performs plan and completion through normal actions',async()=>{
  const fake=makeFakeApp(),app=fake.app as never;const d=await createDealAndOpen(app,{name:'示例UI项目'},()=> '11111111');await saveCapture(app,'作者甲',{dealId:d.id,type:'待办',text:'待完成事项',day:'2026-12-03'});
  const id=readTodos(await readVaultFiles(app,true)).todos[0]!.id;await openTodo(app,id);let m=Modal.instances.at(-1)!,root=m.contentEl;
  enter(root.find('input','planned-day')!,'2026-12-18','change');root.find('button','save-plan')!.fire('click');await tick();expect(readTodos(await readVaultFiles(app,true)).todos[0]!.plannedDay).toBe('2026-12-18');
  await openTodo(app,id);m=Modal.instances.at(-1)!;root=m.contentEl;enter(root.find('input','completed-day')!,'2026-12-16','change');
  expect(root.find('div','completion-target')!.text).toContain('作者甲');expect(root.find('div','completion-target')!.text).toContain('2026-W51');expect(root.find('div','completion-target')!.text).toContain('示例UI项目');
  root.find('button','submit')!.fire('click');await tick();expect((await loadSavedReport(app,'作者甲','2026-12-14'))!.rows).toHaveLength(1);
});
it('weekly table accepts a todo plan and offers the shared editor after reloading the saved event',async()=>{
  const fake=makeFakeApp(),app=fake.app as never;const d=await createDealAndOpen(app,{name:'示例UI项目'},()=> '11111111');const files=await readVaultFiles(app,true);
  const open=async()=>{const m=new ReportModal(app,listDeals(files),'2026-11-30','2026-12-03','作者甲',(rows,a,extra)=>previewReport(app,{rows,author:a,...extra}),async(rows,a,extra)=>{await saveReport(app,{rows,author:a,...extra});},[],(a,w)=>loadSavedReport(app,a,w));m.open();await tick();return m;};
  let m=await open();let root=m.contentEl as unknown as FakeEl;enter(root.find('select','deal')!,d.id,'change');enter(root.find('select','type')!,'待办','change');enter(root.find('input','text')!,'周报待办');enter(root.find('input','planned-day')!,'2026-12-18','change');root.find('button','save')!.fire('click');await tick();
  m=await open();root=m.contentEl as unknown as FakeEl;expect(root.find('input','planned-day')!.value).toBe('2026-12-18');expect(root.find('select','day')!.disabled).toBe(true);root.find('button','edit-todo')!.fire('click');await tick();expect(Modal.instances.at(-1)!.contentEl.find('input','completed-day')).toBeDefined();
});

it('an uncertain completion keeps the dialog neutral and disables another submit',async()=>{
  const fake=makeFakeApp(),app=fake.app as never;const d=await createDealAndOpen(app,{name:'示例结果待确认'},()=> '11111111');
  await saveCapture(app,'作者甲',{dealId:d.id,type:'待办',text:'保留待核对事项',day:'2026-12-03'});
  const id=readTodos(await readVaultFiles(app,true)).todos[0]!.id;
  const fail=vi.spyOn(todoActions,'completeTodo').mockRejectedValueOnce(new CommitPendingError('提交标记待核对'));
  try{await openTodo(app,id);const m=Modal.instances.at(-1)!;m.contentEl.find('button','submit')!.fire('click');await tick();expect(m.contentEl.find('div','todo-message')!.text).toContain('结果待确认');expect(m.contentEl.find('button','submit')!.disabled).toBe(true);}
  finally{fail.mockRestore();}
});
