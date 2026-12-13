import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { TodayView, TODAY_VIEW, openToday } from '../../src/shell/TodayView';
import { createDealAndOpen } from '../../src/shell/actions';
import { saveCapture } from '../../src/shell/capture';
import { readTodos } from '../../src/core/todos';
import { readVaultFiles } from '../../src/shell/vault-port';
import { unblockWrites } from '../../src/shell/lock';
import { makeTodayApp } from '../fakes/today-app';
import { Modal, type FakeEl, type ItemView, type WorkspaceLeaf } from '../mocks/obsidian';
const tick = () => new Promise(r => setTimeout(r, 70));
const cleanups: Array<() => Promise<void>> = [];
beforeEach(() => { unblockWrites(); Modal.instances.length = 0; });
afterEach(async () => { for (const close of cleanups.splice(0)) await close(); });
const root = (view: unknown) => (view as { contentEl: FakeEl }).contentEl;

function mirror(fake: ReturnType<typeof makeTodayApp>): string {
  const dir = mkdtempSync(join(tmpdir(), 'odf-home-'));
  cleanups.push(async () => { rmSync(dir, { recursive: true, force: true }); });
  const set = fake.store.set.bind(fake.store);
  vi.spyOn(fake.store, 'set').mockImplementation((path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
    return set(path, text);
  });
  return dir;
}

it('registers a visible ribbon and command without startup focus takeover, and reuses one today leaf', async () => {
  const fake = makeTodayApp(); cleanups.push(fake.close);
  const plugin = new DealFlowPlugin(fake.app as never, {} as never);
  await plugin.onload(); await fake.runLayoutReady();
  const p = plugin as unknown as { views: Map<string,(leaf: WorkspaceLeaf)=>ItemView>; ribbons: Array<{title:string;el:FakeEl}>; commands: Array<{id:string;callback:()=>Promise<void>}> };
  fake.bindViews(p.views);
  expect(fake.leaves).toHaveLength(1);
  expect(p.commands.some(command => command.id === 'open-today')).toBe(true);
  const ribbon = p.ribbons.find(item => item.title.includes('今日'))!;
  expect(ribbon).toBeDefined(); ribbon.el.fire('click'); await tick();
  expect(fake.leaves.filter(leaf => leaf.type === TODAY_VIEW)).toHaveLength(1);
  expect(fake.leaves).toContain(fake.original);
  await p.commands.find(command => command.id === 'open-today')!.callback();
  expect(fake.leaves.filter(leaf => leaf.type === TODAY_VIEW)).toHaveLength(1);
  const view = fake.leaves.find(leaf => leaf.type === TODAY_VIEW)!.view!;
  for (const cls of ['nav-today','nav-projects','nav-report','nav-meeting','quick-top','quick-bottom']) expect(root(view).find('button',cls)).toBeDefined();
  expect(root(view).all().some(el => el.tag === 'button' && el.text.includes('例会'))).toBe(true);
});

it('updates local todos live, opens the common completion confirmation and moves one progress into today records', async () => {
  const fake = makeTodayApp(); cleanups.push(fake.close); const app = fake.app as never;
  const dir = mirror(fake);
  const deal = await createDealAndOpen(app,{name:'示例今日项目'},()=> '11111111');
  let day='2026-12-16', quick=0, projects=0, reports=0;
  const view = new TodayView({app} as never, {getAuthor:async()=> '作者甲',onQuick:async()=>{quick++;},onProjects:async()=>{projects++;},onReport:async()=>{reports++;},today:()=>day});
  cleanups.push(()=>view.onClose()); await view.onOpen();
  expect(root(view).find('div','todo-empty')!.text).toContain('没有');
  await saveCapture(app,'作者甲',{dealId:deal.id,type:'待办',text:'当天要完成',day:'2026-12-03',plannedDay:day});
  await saveCapture(app,'作者乙',{dealId:deal.id,type:'待办',text:'另一作者的待办',day:'2026-12-03',plannedDay:day});await tick();
  expect(root(view).find('div','today-todos')!.all().some(el=>el.text.includes('另一作者的待办'))).toBe(false);
  expect(root(view).find('button','edit-todo')).toBeDefined();
  expect(root(view).find('div','today-todos')!.all().filter(el=>el.cls==='today-todo-row')).toHaveLength(1);
  root(view).find('button','edit-todo')!.fire('click');await tick();
  const modal=Modal.instances.at(-1)!;const completed=modal.contentEl.find('input','completed-day')!;completed.value=day;completed.fire('change');modal.contentEl.find('button','submit')!.fire('click');await tick();
  const completedTodo=readTodos(await readVaultFiles(app,true)).todos.find(todo=>todo.author==='作者甲')!;expect(completedTodo.completedDay).toBe(day);
  expect(readFileSync(join(dir,completedTodo.path),'utf8')).toContain('completed_day: '+day);
  expect(root(view).find('div','today-records')!.all().some(el=>el.text.includes('完成待办'))).toBe(true);
  expect(root(view).find('div','today-record-row')!.find('div','today-meta')!.text).toBe('作者甲 · '+day);
  const authorFilter=root(view).find('input','today-author')!;authorFilter.value='作者乙';authorFilter.fire('change');await tick();expect(root(view).find('div','records-empty')).toBeDefined();
  const back=root(view).find('input','today-author')!;back.value='作者甲';back.fire('change');await tick();
  expect(root(view).find('div','today-todos')!.all().filter(el=>el.cls.includes('today-todo-row'))).toHaveLength(0);
  root(view).find('button','quick-top')!.fire('click');root(view).find('button','quick-bottom')!.fire('click');root(view).find('button','nav-projects')!.fire('click');root(view).find('button','nav-report')!.fire('click');await tick();
  expect([quick,projects,reports]).toEqual([2,1,1]);
  day='2026-12-17';root(view).find('button','refresh-today')!.fire('click');await tick();
  expect(root(view).find('div','today-date')!.text).toContain(day);expect(root(view).find('div','records-empty')).toBeDefined();
});
it('homepage quick capture stays on home while the original command still opens the saved report',async()=>{
  const fake=makeTodayApp();cleanups.push(fake.close);const app=fake.app as never;mirror(fake);
  const plugin=new DealFlowPlugin(app,{} as never);await plugin.saveData({author:'作者甲'});await plugin.onload();await fake.runLayoutReady();
  const p=plugin as unknown as {views:Map<string,(leaf:WorkspaceLeaf)=>ItemView>;commands:Array<{id:string;callback:()=>Promise<void>}>};fake.bindViews(p.views);
  const deal=await createDealAndOpen(app,{name:'示例首页记录'},()=> '11111111');await openToday(app);await tick();
  const view=fake.leaves.find(leaf=>leaf.type===TODAY_VIEW)!.view!;
  const fillAndSave=async(text:string)=>{const m=Modal.instances.at(-1)!;const select=m.contentEl.find('select','deal')!;select.value=deal.id;select.fire('change');const input=m.contentEl.find('input','text')!;input.value=text;input.fire('input');m.contentEl.find('button','submit')!.fire('click');await tick();m.close();};
  root(view).find('button','quick-top')!.fire('click');await tick();const opened=fake.opened.length;await fillAndSave('首页原地记录');
  expect(fake.opened).toHaveLength(opened);expect(root(view).find('div','today-records')!.all().some(el=>el.text.includes('首页原地记录'))).toBe(true);
  await p.commands.find(command=>command.id==='quick-capture')!.callback();await tick();await fillAndSave('命令记录');
  expect(fake.opened.at(-1)).toMatch(/^周报\//);
});

it('closing before author settings resolve cannot install late watchers or redraw the closed page',async()=>{
  const fake=makeTodayApp();cleanups.push(fake.close);let resolve!:(author:string)=>void;
  const view=new TodayView({app:fake.app} as never,{getAuthor:()=>new Promise(r=>{resolve=r;}),onQuick:()=>{},onProjects:()=>{},onReport:()=>{}});cleanups.push(()=>view.onClose());
  const vault=(fake.app as {vault:{on:()=>unknown}}).vault;const on=vi.spyOn(vault,'on');
  const opening=view.onOpen();await view.onClose();resolve('作者甲');await opening;expect(on).not.toHaveBeenCalled();expect(root(view).children).toEqual([]);
});
