import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReportModal } from '../../src/shell/ReportModal';
import { createDealAndOpen, createEngagementAndOpen, loadSavedReport, previewReport, saveReport } from '../../src/shell/actions';
import { listDeals } from '../../src/core/deals';
import { listEngagements } from '../../src/core/engagements';
import { parseFrontmatter } from '../../src/core/frontmatter';
import { readVaultFiles } from '../../src/shell/vault-port';
import { unblockWrites } from '../../src/shell/lock';
import { makeFakeApp } from '../fakes/fake-app';
import type { FakeEl } from '../mocks/obsidian';
let dir = '';
beforeEach(() => { unblockWrites(); dir = mkdtempSync(join(tmpdir(), 'odf-table-flow-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
const tick = () => new Promise(r => setTimeout(r, 20));
const enter = (el: FakeEl, value: string, event = 'input') => { el.value = value; el.fire(event); };
it('records three consecutive rows to disk without carrying ids, stages or a multi-fund selection, and preserves other same-name projects', async () => {
  const fake = makeFakeApp(); const app = fake.app as never;
  const set = fake.store.set.bind(fake.store); const del = fake.store.delete.bind(fake.store);
  vi.spyOn(fake.store, 'set').mockImplementation((path, text) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); return set(path, text); });
  vi.spyOn(fake.store, 'delete').mockImplementation(path => { rmSync(join(dir, path), { force: true }); return del(path); });
  const a = await createDealAndOpen(app, { name: '示例同名项目' }, () => 'aaaaaaaa');
  const b = await createDealAndOpen(app, { name: '示例同名项目' }, () => 'bbbbbbbb');
  fake.store.set('设置/基金.md', '---\nfunds: [主基金, 专项基金]\n---\n');
  const first = await createEngagementAndOpen(app, { dealId: a.id, fund: '主基金' }, () => '11111111', '2026-12-01');
  const second = await createEngagementAndOpen(app, { dealId: a.id, fund: '专项基金' }, () => '22222222', '2026-12-01');
  const files = await readVaultFiles(app, true);
  const open = async () => {
    const m = new ReportModal(app, listDeals(files), '2026-12-07', '2026-12-09', '作者甲',
      (rows, author, extra) => previewReport(app, { ...extra, rows, author }),
      async (rows, author, extra) => { await saveReport(app, { ...extra, rows, author }); },
      listEngagements(files), (author, week) => loadSavedReport(app, author, week));
    m.open(); await tick(); return m;
  };
  let m = await open(); const el = () => m.contentEl as unknown as FakeEl; const rows = () => el().find('div', 'deal-flow-rows')!.children;
  enter(rows()[0]!.find('select', 'deal')!, a.id, 'change');
  enter(rows()[0]!.find('select', 'engagement')!, first.engagement.id, 'change');
  enter(rows()[0]!.find('select', 'type')!, '决策', 'change');
  enter(rows()[0]!.find('select', 'stage-choice')!, 'to:初聊', 'change');
  enter(rows()[0]!.find('select', 'day')!, '2026-12-11', 'change');
  enter(rows()[0]!.find('input', 'text')!, '第一条：推进');
  rows()[0]!.find('button', 'same-project')!.fire('click');
  expect(rows()[1]!.find('select', 'type')!.value).toBe('进展');
  expect(rows()[1]!.find('select', 'engagement')!.value).toBe('');
  expect(el().find('button', 'save')!.disabled).toBe(true);
  enter(rows()[1]!.find('select', 'engagement')!, second.engagement.id, 'change');
  enter(rows()[1]!.find('input', 'text')!, '第二条：专项交流');
  rows()[1]!.find('input', 'text')!.fire('keydown', { key: 'Enter', preventDefault() {} });
  enter(rows()[2]!.find('select', 'deal')!, b.id, 'change'); enter(rows()[2]!.find('input', 'text')!, '第三条：另一项目');
  expect(el().find('button', 'save')!.disabled).toBe(false);
  el().find('button', 'save')!.fire('click'); await tick();
  const events = [...fake.store.keys()].filter(p => p.startsWith('事件/')).map(p => parseFrontmatter(readFileSync(join(dir, p), 'utf8')));
  expect(events).toHaveLength(3);
  expect(events.map(e => e.data.day)).toEqual(['2026-12-11', '2026-12-11', '2026-12-11']);
  expect(new Set(events.map(e => e.data.event_id)).size).toBe(3);
  expect(events.map(e => [e.data.deal_id, e.data.engagement_id, e.body.trim()])).toEqual([
    [a.id, first.engagement.id, '第一条：推进'], [a.id, second.engagement.id, '第二条：专项交流'], [b.id, null, '第三条：另一项目'],
  ]);
  expect(events.filter(e => e.data.stage_to === '初聊')).toHaveLength(1);
  const before = new Map([...fake.store].filter(([p]) => p.startsWith('事件/')));
  m = await open(); rows()[0]!.find('button', 'same-project')!.fire('click');
  expect(rows()[1]!.find('input', 'text')!.value).toBe('');
  expect(rows()[1]!.find('select', 'engagement')!.value).toBe('');
  enter(rows()[1]!.find('select', 'engagement')!, second.engagement.id, 'change'); enter(rows()[1]!.find('input', 'text')!, '已存行之后再记');
  el().find('button', 'save')!.fire('click'); await tick();
  for (const [path, text] of before) expect(readFileSync(join(dir, path), 'utf8')).toBe(text);
  expect([...fake.store.keys()].filter(p => p.startsWith('事件/'))).toHaveLength(4);
});
