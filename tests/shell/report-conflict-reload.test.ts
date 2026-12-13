import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { createDealAndOpen, loadSavedReport, saveReport } from '../../src/shell/actions';
import { saveCapture } from '../../src/shell/capture';
import { ReportReader } from '../../src/shell/report-reader';
import { JOURNAL_PATH } from '../../src/shell/journal';
import { unblockWrites } from '../../src/shell/lock';
import { reportPath } from '../../src/core/weeks';
import { parseFrontmatter } from '../../src/core/frontmatter';
import { makeFakeApp } from '../fakes/fake-app';
import { Modal, type Command, type FakeEl } from '../mocks/obsidian';
import type { Row } from '../../src/core/reports';
let dir: string;
const week = '2026-12-07', today = '2026-12-09', actor = '虚构作者甲';
const tick = () => new Promise(r => setTimeout(r, 10));
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'odf-h7-')); unblockWrites(); Modal.instances.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 11, 9, 12));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true }); });
const enter = (node: FakeEl, value: string, event = 'input') => { node.value = value; node.fire(event); };
const click = async (m: Modal, cls: string) => { m.contentEl.find('button', cls)!.fire('click'); await tick(); };
const rowElements = (m: Modal) => m.contentEl.find('div', 'deal-flow-rows')!.children;
const contents = (m: Modal) => rowElements(m).map(row => row.find('input', 'text')!.value);
const stateRows = (m: Modal) => (m as unknown as { rows: Row[] }).rows;

async function setup(initialV1: boolean) {
  const fake = makeFakeApp(); const notes = join(dir, 'notes'), local = join(dir, 'local'); mkdirSync(local);
  const set = fake.store.set.bind(fake.store), del = fake.store.delete.bind(fake.store);
  vi.spyOn(fake.store, 'set').mockImplementation((path, text) => { mkdirSync(dirname(join(notes, path)), { recursive: true }); writeFileSync(join(notes, path), text); return set(path, text); });
  vi.spyOn(fake.store, 'delete').mockImplementation(path => { rmSync(join(notes, path), { force: true }); return del(path); });
  // Supply the desktop-only adapter outside the frozen fake; use the production
  // ReportModal constructor and local-storage adapter through the real command.
  const app = { ...fake.app, vault: { ...fake.app.vault, adapter: { ...fake.app.vault.adapter, getBasePath: () => notes } } };
  vi.stubGlobal('localStorage', {
    get length() { return readdirSync(local).length; },
    key: (i: number) => { const k = readdirSync(local)[i]; return k ? decodeURIComponent(k) : null; },
    getItem: (key: string) => { try { return readFileSync(join(local, encodeURIComponent(key)), 'utf8'); } catch { return null; } },
    setItem: (key: string, value: string) => writeFileSync(join(local, encodeURIComponent(key)), value),
  });
  const plugin = new DealFlowPlugin(app as never, {} as never); await plugin.saveData({ author: actor }); await plugin.onload(); await fake.runLayoutReady();
  const deal = await createDealAndOpen(app as never, { name: '示例初光' }, () => '11111111');
  const activity = (text: string, day = today) => ({ dealId: deal.id, type: '进展' as const, text, day });
  await saveCapture(app as never, '虚构对照作者', activity('对照作者原文'));
  await saveCapture(app as never, actor, activity('相邻周原文', '2026-12-02'));
  if (initialV1) await saveReport(app as never, { author: actor, week, rows: [activity('V1')], affairs: ['原公司事务'] });
  const command = (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'write-report')!;
  const open = async () => { await command.callback!(); await tick(); return Modal.instances.at(-1)!; };
  const read = (path: string) => readFileSync(join(notes, path), 'utf8');
  return { fake, app, deal, activity, open, read, notes };
}

it.each([false, true])('H7 real write-report command reloads V2 after discarding conflict (initial V1=%s)', async initialV1 => {
  const s = await setup(initialV1);
  let m = await s.open();
  expect(contents(m)).toEqual(initialV1 ? ['V1'] : ['']);
  if (!initialV1) enter(rowElements(m)[0]!.find('select', 'deal')!, s.deal.id, 'change');
  enter(rowElements(m)[0]!.find('input', 'text')!, '本机旧草稿'); m.close();
  m = await s.open();
  expect(contents(m)).toEqual(initialV1 ? ['V1'] : ['']); // actual initialFiles from main.ts
  const initial = (m as unknown as { reader: { initial?: Map<string,string> } }).reader.initial;
  expect(initial).toBeInstanceOf(Map);
  expect(initial!.get(reportPath(actor, week))).toBe(s.fake.store.get(reportPath(actor, week)));
  await saveCapture(s.app as never, actor, s.activity('V2'));
  const v2 = (await loadSavedReport(s.app as never, actor, week))!;
  const originalBytes = new Map(s.fake.store);
  const expectedV2 = initialV1 ? ['V1', 'V2'] : ['V2'];
  expect(v2.rows.map(r => r.text)).toEqual(expectedV2);
  await click(m, 'restore-draft');
  expect(m.contentEl.find('div', 'draft-status')!.text).toContain('已变化');
  expect(m.contentEl.find('textarea', 'draft-text')!.value).toContain('本机旧草稿');
  expect(m.contentEl.find('button', 'save')!.disabled).toBe(true);
  await click(m, 'discard-current-draft');
  expect(contents(m)).toEqual(expectedV2);
  expect(stateRows(m).map(r => r.eventId)).toEqual(v2.rows.map(r => r.eventId));
  expect(new Map(s.fake.store)).toEqual(originalBytes); // discard is read-only for official notes
  for (const [path, text] of originalBytes) expect(s.read(path)).toBe(text);
  expect(m.contentEl.find('textarea', 'affairs')!.value).toBe(initialV1 ? '原公司事务' : '');
  await click(m, 'add');
  const index = rowElements(m).length - 1;
  enter(rowElements(m)[index]!.find('select', 'deal')!, s.deal.id, 'change');
  enter(rowElements(m)[index]!.find('input', 'text')!, '追加V3');
  await click(m, 'preview'); await click(m, 'save');
  expect(m.opened).toBe(false);
  m = await s.open(); expect(contents(m)).toEqual([...expectedV2, '追加V3']);
  const saved = (await loadSavedReport(s.app as never, actor, week))!;
  expect(saved.rows.slice(0, v2.rows.length).map(r => r.eventId)).toEqual(v2.rows.map(r => r.eventId));
  expect(new Set(saved.rows.map(r => r.eventId)).size).toBe(saved.rows.length);
  for (const event of v2.snapshot.events) expect(s.read(event.path)).toBe(event.text);
  for (const event of saved.snapshot.events) {
    const data = parseFrontmatter(s.read(event.path)).data;
    expect(data.source).toContain(saved.snapshot.path.replace(/\.md$/, '')); expect(data.author).toBe(actor);
  }
  const targetPaths = new Set([v2.snapshot.path, ...v2.snapshot.events.map(e => e.path)]);
  for (const [path, text] of originalBytes) if ((path.startsWith('事件/') || path.startsWith('周报/')) && !targetPaths.has(path)) expect(s.read(path)).toBe(text);
  const allReports = await Promise.all([[actor,week], ['虚构对照作者',week], [actor,'2026-11-30']].map(([a,w]) => loadSavedReport(s.app as never,a!,w!)));
  const referred = new Set(allReports.flatMap(r => r?.snapshot.events.map(e => e.path) ?? []));
  expect([...s.fake.store.keys()].filter(p => p.startsWith('事件/')).sort()).toEqual([...referred].sort());
  expect(s.fake.store.has(JOURNAL_PATH)).toBe(false); expect(existsSync(join(s.notes, JOURNAL_PATH))).toBe(false);
  expect([...s.fake.store.keys()].some(p => p.startsWith('设置/保存暂存/'))).toBe(false); m.close();
});

it('opening snapshots cannot be reused after any fresh lookup has begun', async () => {
  const path = join(dir, 'reader.json'); writeFileSync(path, JSON.stringify([['report','V2']]));
  const read = vi.fn(async () => new Map<string,string>(JSON.parse(readFileSync(path,'utf8'))));
  const reader = new ReportReader(read, new Map([['report','T0']]));
  expect((await reader.snapshot(true)).get('report')).toBe('T0'); expect(read).not.toHaveBeenCalled();
  const fresh = reader.snapshot(); const startupAttemptDuringFreshRead = reader.snapshot(true);
  expect((await fresh).get('report')).toBe('V2'); expect((await startupAttemptDuringFreshRead).get('report')).toBe('V2');
  writeFileSync(path, JSON.stringify([['report','V3']]));
  expect((await reader.snapshot(true)).get('report')).toBe('V3'); expect(read).toHaveBeenCalledTimes(2);
});
