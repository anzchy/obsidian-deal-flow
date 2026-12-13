import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import DealFlowPlugin from '../../src/main';
import { RollupPanel, ROLLUP_VIEW_TYPE, type RollupSource } from '../../src/shell/RollupView';
import { meetingRollup, weeksWithReports } from '../../src/core/rollup';
import { createDealAndOpen, loadSavedReport } from '../../src/shell/actions';
import { saveCapture } from '../../src/shell/capture';
import { blockWrites, unblockWrites, serialized } from '../../src/shell/lock';
import { makeTodayApp } from '../fakes/today-app';
import { FakeEl, type ItemView, type WorkspaceLeaf } from '../mocks/obsidian';
const W='2026-11-30', previous='2026-11-23';
const tick=()=>new Promise(resolve=>setTimeout(resolve,40));
const closes:Array<()=>Promise<void>>=[];
let dir:string;
beforeEach(()=>{unblockWrites();dir=mkdtempSync(join(tmpdir(),'odf-rollup-'));vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date(2026,11,3,12));});
afterEach(async()=>{for(const close of closes.splice(0))await close();unblockWrites();vi.useRealTimers();rmSync(dir,{recursive:true,force:true});});
const enter=(node:FakeEl,value:string)=>{node.value=value;node.fire('change');};
function panelSource():RollupSource {
  return {load:async week=>({rollup:meetingRollup(new Map(),week),weeks:[W,previous]}),open:()=>{},today:()=> '2026-12-03'};
}
it('panel keeps selectable week navigation through empty/read-error states and uses the latest request only',async()=>{
  const host=new FakeEl();const requests:Array<{week:string;resolve:(data:Awaited<ReturnType<RollupSource['load']>>)=>void}>=[];
  const source=panelSource();source.load=week=>new Promise(resolve=>requests.push({week,resolve}));
  const panel=new RollupPanel(host as never,source);const first=panel.show(W),second=panel.show(previous);
  const latest=meetingRollup(new Map(),previous);latest.affairs=[{author:'作者乙',text:'较新的响应',reportPath:'周报/乙.md'}];
  requests[1]!.resolve({rollup:latest,weeks:[W,previous]});await second;
  requests[0]!.resolve({rollup:meetingRollup(new Map(),W),weeks:[W,previous]});await first;
  expect(host.find('div','rollup-title')!.text).toContain('2026-W48');expect(host.find('div','rollup-affairs')!.all().map(node=>node.text).join('|')).toContain('较新的响应');
  expect(host.find('select','rollup-weeks')!.value).toBe(previous);
  source.load=async()=>{throw new Error('虚构读取故障');};await panel.show(W);expect(host.find('div','rollup-error')!.text).toContain('虚构读取故障');expect(host.find('button','rollup-refresh')).toBeDefined();
  panel.close();
});
it('panel closure invalidates a late read instead of restoring hidden content',async()=>{
  const host=new FakeEl();let resolve!:(value:Awaited<ReturnType<RollupSource['load']>>)=>void;
  const source=panelSource();source.load=()=>new Promise(done=>{resolve=done;});
  const panel=new RollupPanel(host as never,source);const loading=panel.show(W);const content=host.find('div','rollup-content')!;panel.close();resolve({rollup:meetingRollup(new Map(),W),weeks:[]});await loading;expect(host.children).toEqual([]);expect(content.children).toEqual([]);
});
async function setup(){
  const fake=makeTodayApp(),app=fake.app as never;closes.push(fake.close);const set=fake.store.set.bind(fake.store),del=fake.store.delete.bind(fake.store);
  vi.spyOn(fake.store,'set').mockImplementation((path,text)=>{mkdirSync(dirname(join(dir,path)),{recursive:true});writeFileSync(join(dir,path),text);return set(path,text);});
  vi.spyOn(fake.store,'delete').mockImplementation(path=>{rmSync(join(dir,path),{force:true});return del(path);});
  const plugin=new DealFlowPlugin(app,{} as never);await plugin.saveData({author:'作者甲'});await plugin.onload();await fake.runLayoutReady();
  const exposed=plugin as unknown as{views:Map<string,(leaf:WorkspaceLeaf)=>ItemView>;commands:Array<{id:string;callback:()=>Promise<void>}>};fake.bindViews(exposed.views);
  const deal=await createDealAndOpen(app,{name:'示例例会项目'},()=> '11111111');
  await saveCapture(app,'作者甲',{dealId:deal.id,type:'进展',text:'甲的本周记录',day:'2026-12-02'});
  await saveCapture(app,'作者乙',{dealId:deal.id,type:'待办',text:'乙的本周记录',day:'2026-12-03'});
  const current=await loadSavedReport(app,'作者甲',W);
  const { saveReport }=await import('../../src/shell/actions');await saveReport(app,{author:'作者甲',week:W,rows:current!.rows,affairs:['公司事务独立'],base:current!.snapshot});
  await saveCapture(app,'作者丙',{dealId:deal.id,type:'进展',text:'上一周记录',day:'2026-11-25'});
  const command=(id:string)=>exposed.commands.find(item=>item.id===id)!.callback();
  return{fake,app,command};
}
it('real command and today meeting navigation reuse one readonly leaf with authors, affairs and distinct source jumps',async()=>{
  const s=await setup(),before=new Map(s.fake.store);
  await s.command('open-rollup');await tick();let leaf=s.fake.leaves.find(item=>item.type===ROLLUP_VIEW_TYPE)!;const view=leaf.view!;
  expect(view.contentEl.find('div','rollup-title')!.text).toContain('2026-W49');
  expect(view.contentEl.all().filter(e=>e.cls.split(' ').includes('rollup-report')).map(e=>e.text).join('|')).toContain('作者甲');
  expect(view.contentEl.find('div','rollup-project')!.all().map(e=>e.text).join('|')).toContain('乙的本周记录');
  expect(view.contentEl.find('div','rollup-affairs')!.all().map(e=>e.text).join('|')).toContain('公司事务独立');
  view.contentEl.find('button','rollup-event-link')!.fire('click');await tick();expect(s.fake.opened.at(-1)).toMatch(/^事件\//);
  view.contentEl.find('button','rollup-source-link')!.fire('click');await tick();expect(s.fake.opened.at(-1)).toMatch(/^周报\//);
  view.contentEl.find('div','rollup-affairs')!.find('button','rollup-source-link')!.fire('click');await tick();expect(s.fake.opened.at(-1)).toBe('周报/2026-W49-作者甲.md');
  enter(view.contentEl.find('select','rollup-weeks')!,previous);await tick();expect(view.contentEl.all().filter(e=>e.cls.split(' ').includes('rollup-report')).map(e=>e.text).join('|')).toContain('作者丙');expect(view.contentEl.all().some(e=>e.text.includes('乙的本周记录'))).toBe(false);
  await s.command('open-today');await tick();const home=s.fake.leaves.find(item=>item.view?.getViewType()==='deal-flow-today')!.view!;home.contentEl.find('button','nav-meeting')!.fire('click');await tick();
  expect(s.fake.leaves.filter(item=>item.type===ROLLUP_VIEW_TYPE)).toHaveLength(1);expect(s.fake.store).toEqual(before);for(const[path,text]of before)expect(readFileSync(join(dir,path),'utf8')).toBe(text);
});
it('a readonly refresh waits for writes and remains usable after writes pause',async()=>{
  const s=await setup();await s.command('open-rollup');const view=s.fake.leaves.find(item=>item.type===ROLLUP_VIEW_TYPE)!.view!;
  let release!:()=>void;const held=serialized(()=>new Promise<void>(done=>{release=done;}));await tick();const old=view.contentEl.find('div','rollup-title')!;const read=vi.spyOn((s.app as import('obsidian').App).vault,'read');read.mockClear();
  view.contentEl.find('button','rollup-refresh')!.fire('click');await tick();expect(view.contentEl.find('div','rollup-title')).toBe(old);expect(read).not.toHaveBeenCalled();release();await held;await tick();
  blockWrites('虚构暂停，只读可用');view.contentEl.find('button','rollup-refresh')!.fire('click');await tick();expect(view.contentEl.find('div','rollup-error')).toBeUndefined();
});
