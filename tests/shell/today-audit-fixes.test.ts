import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import DealFlowPlugin from '../../src/main';
import { TODAY_VIEW } from '../../src/shell/TodayView';
import { createDealAndOpen, createEngagementAndOpen, loadSavedReport } from '../../src/shell/actions';
import { saveCapture } from '../../src/shell/capture';
import { completeTodo } from '../../src/shell/todos';
import { deriveToday, type TodayModel } from '../../src/core/today';
import { parseFrontmatter, setFrontmatterKey } from '../../src/core/frontmatter';
import { readTodos } from '../../src/core/todo-state';
import { readVaultFiles } from '../../src/shell/vault-port';
import { blockWrites, unblockWrites } from '../../src/shell/lock';
import { makeTodayApp } from '../fakes/today-app';
import { Modal, type FakeEl, type ItemView, type WorkspaceLeaf } from '../mocks/obsidian';
let dir: string;
const closes: Array<() => Promise<void>> = [];
const day = '2026-12-13', author = '修复虚构作者';
const tick = () => new Promise(resolve => setTimeout(resolve, 85));
const root = (view: ItemView) => view.contentEl;
const model = (view: ItemView) => (view as unknown as { model: TodayModel }).model;
const enter = (node: FakeEl, value: string, event = 'input') => { node.value = value; node.fire(event); };
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'odf-today-fix-')); unblockWrites(); Modal.instances.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 11, 13, 12));
});
afterEach(async () => {
  unblockWrites(); for (const close of closes.splice(0)) await close();
  vi.useRealTimers(); rmSync(dir, { recursive: true, force: true });
});
async function setup() {
  const fake = makeTodayApp(); closes.push(fake.close); const app = fake.app as App;
  const set = fake.store.set.bind(fake.store), del = fake.store.delete.bind(fake.store);
  vi.spyOn(fake.store, 'set').mockImplementation((path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); return set(path, text);
  });
  vi.spyOn(fake.store, 'delete').mockImplementation(path => { rmSync(join(dir, path), { force: true }); return del(path); });
  const plugin = new DealFlowPlugin(app, {} as never);
  await plugin.saveData({ author }); await plugin.onload(); await fake.runLayoutReady();
  const exposed = plugin as unknown as { views: Map<string,(leaf:WorkspaceLeaf)=>ItemView>; commands: Array<{id:string;callback:()=>Promise<void>}> };
  fake.bindViews(exposed.views);
  const deal = await createDealAndOpen(app, { name: '示例今日修复' }, () => '11111111');
  const { engagement } = await createEngagementAndOpen(app, { dealId: deal.id, fund: '主基金' }, () => '22222222', '2026-12-01');
  const command = (id: string) => exposed.commands.find(item => item.id === id)!.callback();
  const open = async () => { await command('open-today'); await tick(); return fake.leaves.find(leaf => leaf.type === TODAY_VIEW)!.view!; };
  return { fake, app, deal, engagement, command, open };
}
it.each(['to:初聊','out:放弃'])('H1 real change-stage command shows independent decision %s and opens its event path', async choice => {
  const s = await setup(); s.fake.state.active = s.engagement.path;
  await s.command('change-stage'); const modal = Modal.instances.at(-1)!;
  enter(modal.contentEl.find('select', 'stage-choice')!, choice, 'change');
  if (choice.startsWith('out:')) enter(modal.contentEl.find('input','stage-reason')!, '虚构策略调整');
  modal.contentEl.find('button', 'submit')!.fire('click'); await tick();
  const note = [...s.fake.store].find(([path, text]) => path.startsWith('事件/') && parseFrontmatter(text).data.type === '决策')!;
  expect(parseFrontmatter(readFileSync(join(dir, note[0]), 'utf8')).data.source).toBeUndefined();
  const files = await readVaultFiles(s.app, true);
  expect(deriveToday(files, day, author).problems).toEqual([]);
  expect(deriveToday(files, '2026-12-14', author).problems).toEqual([]);
  const view = await s.open(); expect(model(view).records.map(event => event.path)).toEqual([note[0]]);
  expect(model(view).records[0]!.source).toBe(null);
  const source = root(view).find('div', 'today-record-row')!.find('button', 'today-source')!;
  expect(source.text).toBe('事件原文'); source.fire('click'); await tick(); expect(s.fake.opened.at(-1)).toBe(note[0]);
});
it.each(['进展','决策'] as const)('H1 a normal weekly %s without stage markers still requires a report source', async type => {
  const s = await setup(); await saveCapture(s.app, author, {dealId:s.deal.id,type,text:'不能冒充独立决策',day});
  const note = [...s.fake.store.keys()].find(path => path.startsWith('事件/'))!;
  await s.app.vault.process(s.app.vault.getAbstractFileByPath(note) as never, raw => setFrontmatterKey(raw,'source',null));
  const view = await s.open(); expect(model(view).records).toEqual([]); expect(model(view).problems).toHaveLength(1);
});
it('H2 unrelated saves cause no read or redraw and relevant updates retain unfinished filters and expanded details', async () => {
  const s = await setup(); const view = await s.open(); const initial = model(view);
  const field = root(view).find('input','today-author')!; enter(field,'未提交的署名'); field.focus();
  const date = root(view).find('input','today-day')!; enter(date,''); // Native date inputs can be cleared before committing change.
  const details = root(view).find('details','today-other')! as FakeEl & {open:boolean}; details.open = true;
  const read = vi.spyOn(s.app.vault,'read'); read.mockClear();
  await s.app.vault.create('个人日记/无关.md','与投资事件无关'); await tick();
  expect(read).not.toHaveBeenCalled(); expect(model(view)).toBe(initial);
  await saveCapture(s.app,author,{dealId:s.deal.id,type:'进展',text:'相关的新记录',day}); await tick();
  expect(root(view).find('input','today-author')).toBe(field); expect(field.value).toBe('未提交的署名');
  expect(root(view).find('input','today-day')).toBe(date); expect(date.value).toBe('');
  expect(root(view).find('details','today-other')).toBe(details); expect(details.open).toBe(true);
  expect(model(view).records.some(event=>event.text==='相关的新记录')).toBe(true);
});
it('H2 rename out of a managed directory refreshes using oldPath', async () => {
  const s = await setup(); await saveCapture(s.app,author,{dealId:s.deal.id,type:'进展',text:'即将移出',day});
  const view = await s.open(); expect(model(view).records).toHaveLength(1);
  const event = model(view).records[0]!; await s.app.vault.rename(s.app.vault.getAbstractFileByPath(event.path) as never,'个人日记/移出的事件.md'); await tick();
  expect(model(view).records).toEqual([]); expect(readFileSync(join(dir,'个人日记/移出的事件.md'),'utf8')).toContain('即将移出');
});
it('H2 reads wait for an in-flight todo completion instead of rendering half-committed diagnostics', async () => {
  const s = await setup(); await saveCapture(s.app,author,{dealId:s.deal.id,type:'待办',text:'跨事务读取',day:'2026-12-03',plannedDay:day});
  const todo = readTodos(await readVaultFiles(s.app,true)).todos[0]!; const view = await s.open();
  const reached = deferred(), release = deferred(), original = s.app.vault.create.bind(s.app.vault);
  const hold = vi.spyOn(s.app.vault,'create').mockImplementation(async(path,text)=>{
    const file = await original(path,text);
    if(path.startsWith('事件/')&&text.includes('completed_todo_id')){reached.resolve();await release.promise;}
    return file;
  });
  const saving = completeTodo(s.app,todo.id,day); await reached.promise;
  try {
    expect(readFileSync(join(dir,todo.path),'utf8')).not.toContain('completed_day:');
    root(view).find('button','refresh-today')!.fire('click');
    await tick(); expect(model(view).problems).toEqual([]); expect(root(view).find('div','today-problems')).toBeUndefined();
  } finally { release.resolve(); await saving; hold.mockRestore(); }
  await tick(); expect(model(view).problems).toEqual([]); expect(model(view).records).toHaveLength(1);
  expect(readFileSync(join(dir,todo.path),'utf8')).toContain('completed_day: '+day);
});
it('H2 paused writes still allow a coherent read-only homepage refresh', async () => {
  const s = await setup(); const view = await s.open(); blockWrites('暂停写入，允许查阅');
  root(view).find('button','refresh-today')!.fire('click'); await tick();
  expect(root(view).all().some(node=>node.text.includes('读取失败'))).toBe(false); expect(model(view)).not.toBe(null);
});
it('M2 one malformed todo is not diagnosed a second time by the event reader', async () => {
  const s = await setup(); await saveCapture(s.app,author,{dealId:s.deal.id,type:'待办',text:'单条坏待办',day});
  const todo = readTodos(await readVaultFiles(s.app,true)).todos[0]!;
  await s.app.vault.process(s.app.vault.getAbstractFileByPath(todo.path) as never,raw=>setFrontmatterKey(raw,'author',null));
  const view = await s.open(); expect(model(view).problems).toHaveLength(1); expect(model(view).problems[0]!.path).toBe(todo.path);
});
it('M2 one bad weekly report is diagnosed once even when multiple events refer to it', async () => {
  const s = await setup(); for(const text of ['第一条','第二条']) await saveCapture(s.app,author,{dealId:s.deal.id,type:'进展',text,day});
  const report=(await loadSavedReport(s.app,author,day))!;
  await s.app.vault.process(s.app.vault.getAbstractFileByPath(report.snapshot.path) as never,raw=>raw+'\n外部添加的非表格文字\n');
  const view=await s.open(); expect(model(view).records).toEqual([]);expect(model(view).problems).toHaveLength(1);expect(model(view).problems[0]!.path).toBe(report.snapshot.path);
});
