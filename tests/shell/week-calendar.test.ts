import { expect, it, vi } from 'vitest';
import { FakeEl } from '../mocks/obsidian';
import { mountWeekCalendar } from '../../src/shell/WeekCalendar';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen, loadSavedReport, saveReport } from '../../src/shell/actions';
import type { LoadedReport, Row } from '../../src/core/reports';
const tick = () => new Promise(r => setTimeout(r, 15));
const row: Row = { dealId:'d-fiction',text:'已存交流',type:'进展',day:'2026-12-08',eventId:'ev-fiction' };
const loaded = (rows: Row[]): LoadedReport => ({rows,affairs:[],snapshot:{author:'作者甲',week:'2026-12-07',path:'周报/虚构.md',text:'虚构',events:[]}});
it('is collapsed by default, loads only on expand/scope/refresh, shows daily saved/draft, and delegates selection', async () => {
  const root = new FakeEl(); const load = vi.fn(async () => loaded([row])); const select = vi.fn(async () => {});
  const state = {author:'作者甲',selectedDay:'2026-12-08',rows:[row,{...row,eventId:undefined,text:'未存草稿'}]};
  const calendar = mountWeekCalendar(root as never,{...state,loadWeek:load,onSelectDay:select});
  expect(load).not.toHaveBeenCalled(); expect(root.find('button','calendar-day')).toBeUndefined();
  root.find('button','calendar-toggle')!.fire('click'); await tick(); expect(load).toHaveBeenCalledTimes(1);
  expect(root.find('div','calendar-grid')!.children.slice(0,7).map(e=>e.text)).toEqual(['周一','周二','周三','周四','周五','周六','周日']);
  expect(root.all().filter(e=>e.cls.includes('calendar-draft')).map(e=>e.text)).toEqual(['未保存 · 进展 · 未存草稿']);
  for (let i=0;i<5;i++) calendar.update({...state,rows:[{...row,eventId:undefined,text:`草稿${i}`}]});
  expect(load).toHaveBeenCalledTimes(1);
  const day = root.all().find(e=>e.cls.includes('calendar-day')&&e.attrs['data-day']==='2026-12-09')!; day.fire('click'); await tick();
  expect(select).toHaveBeenCalledWith('2026-12-09');
  calendar.update({...state,refresh:true}); await tick(); expect(load).toHaveBeenCalledTimes(2);
  calendar.destroy(); expect(root.children).toHaveLength(0);
});
it('month distinguishes no report from read failure and requests only the current author across ISO years', async () => {
  const fake = makeFakeApp(); const app = fake.app as never;
  const deal = await createDealAndOpen(app,{name:'示例日历项目'},()=> '56565656');
  const rows = [0,1,2].map(i=>({dealId:deal.id,text:`虚构活动${i}`,type:'进展' as const,day:'2027-01-05'}));
  await saveReport(app,{author:'作者乙',week:'2027-01-04',rows:rows.slice(0,2)});
  await saveReport(app,{author:'作者甲',week:'2027-01-04',rows});
  const before = new Map(fake.store);
  const root = new FakeEl(); const load = vi.fn(async (author:string,week:string) => { if(week==='2026-12-28') throw new Error('读取失败的虚构笔记'); return loadSavedReport(app,author,week); });
  mountWeekCalendar(root as never,{author:'作者乙',selectedDay:'2027-01-01',rows:[],loadWeek:load,onSelectDay:()=>{}});
  root.find('button','calendar-toggle')!.fire('click'); await tick(); root.find('button','calendar-month')!.fire('click'); await tick();
  const text=root.all().map(e=>e.text).join('|'); expect(text).toContain('2026-W53 · 读取失败'); expect(text).toContain('2027-W01 · 已写 2 条'); expect(text).toContain('未写');
  expect(load.mock.calls.every(([author])=>author==='作者乙')).toBe(true); expect(fake.store).toEqual(before);
});

it('late answers from a different author never replace current coverage', async () => {
  const root = new FakeEl(); const pending: Array<(v:LoadedReport|null)=>void> = [];
  const state = {author:'作者甲',selectedDay:'2026-12-08',rows:[]};
  const calendar = mountWeekCalendar(root as never,{...state,loadWeek:()=>new Promise(r=>pending.push(r)),onSelectDay:()=>{}});
  root.find('button','calendar-toggle')!.fire('click');
  calendar.update({...state,author:'作者乙'});
  pending[1]!(null); await tick(); pending[0]!(loaded([row])); await tick();
  const text = root.all().map(e=>e.text).join('|'); expect(text).toContain('未写'); expect(text).not.toContain('已写 1 条');
});
