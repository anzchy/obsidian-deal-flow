import { beforeEach, expect, it } from 'vitest';
import { LocalDrafts } from '../../src/core/local-drafts';
import { CaptureModal } from '../../src/shell/CaptureModal';
import { createDealAndOpen, loadSavedReport } from '../../src/shell/actions';
import { saveCapture } from '../../src/shell/capture';
import { blockWrites, unblockWrites } from '../../src/shell/lock';
import { makeFakeApp } from '../fakes/fake-app';
import { type FakeEl } from '../mocks/obsidian';
const tick = () => new Promise(r => setTimeout(r, 25));
beforeEach(unblockWrites);
async function setup() {
  const fake = makeFakeApp(); const app = fake.app as never;
  const deal = await createDealAndOpen(app, { name: '示例晨光' }, () => '34343434');
  const disk = new Map<string, string>();
  const drafts = { vault: '/fictional/audit-quick', store: new LocalDrafts({ keys: () => [...disk.keys()], get: k => disk.get(k) ?? null, set: (k, v) => { disk.set(k, v); } }) };
  const scope = (author: string, week = '2026-12-07') => ({ vault: drafts.vault, entry: 'quick' as const, author, week });
  const open = async (author = '作者甲') => {
    const m = new CaptureModal(app, [deal], [], fake.store, null, '2026-12-08', author, async (row, who, base) => { await saveCapture(app, who, row, base); }, drafts);
    m.open(); await tick(); return { m, el: m.contentEl as unknown as FakeEl };
  };
  return { fake, app, deal, disk, drafts, scope, open };
}
const edit = (el: FakeEl, tag: string, cls: string, value: string) => { const c = el.find(tag, cls)!; c.value = value; c.fire('input'); c.fire('change'); };
const click = async (el: FakeEl, cls: string) => { el.find('button', cls)!.fire('click'); await tick(); };
const chooseAndSave = async (el: FakeEl, id: string) => { edit(el, 'select', 'deal', id); await click(el, 'submit'); };

it('H1: restores a persisted empty-author draft through the real loader, then accepts the first author and saves once', async () => {
  const s = await setup(); const a = await s.open(''); edit(a.el, 'input', 'text', '空作者时先记下'); a.m.close();
  expect(s.drafts.store.list(s.scope(''))[0]!.content.rows[0]!.text).toBe('空作者时先记下');
  const b = await s.open(''); await click(b.el, 'restore-draft');
  expect(b.el.find('button', 'submit')!.disabled).toBe(false);
  expect(b.el.find('textarea', 'capture-original')).toBeUndefined();
  edit(b.el, 'input', 'author', '作者甲'); await tick(); await chooseAndSave(b.el, s.deal.id);
  expect((await loadSavedReport(s.app, '作者甲', '2026-12-07'))!.rows.map(r => r.text)).toEqual(['空作者时先记下']);
});

for (const author of ['', '作者甲']) it(`H3: multirow cross-week change protects the original scope even for author '${author}'`, async () => {
  const s = await setup(); const a = await s.open(author);
  edit(a.el, 'textarea', 'capture-raw', '第一条\n第二条'); await click(a.el, 'split-raw');
  edit(a.el, 'input', 'day', '2026-12-01');
  expect(s.drafts.store.list(s.scope(author)).flatMap(d=>d.content.rows.map(r=>r.day))).toEqual(['2026-12-08','2026-12-08']);
  expect(a.el.find('button', 'keep-capture-context')).toBeDefined();
  await click(a.el, 'switch-capture-context');
  const original = s.drafts.store.list(s.scope(author))[0]!;
  expect(original.content.rows.map(r => r.day)).toEqual(['2026-12-08', '2026-12-08']);
  expect(a.el.find('input', 'text')!.value).toBe('');
  edit(a.el, 'input', 'day', '2026-12-08'); await tick(); await click(a.el, 'restore-draft');
  if (!author) { edit(a.el, 'input', 'author', '作者甲'); await tick(); }
  await chooseAndSave(a.el, s.deal.id); await chooseAndSave(a.el, s.deal.id);
  expect((await loadSavedReport(s.app, '作者甲', '2026-12-07'))!.rows.map(r => [r.day,r.text])).toEqual([['2026-12-08','第一条'],['2026-12-08','第二条']]);
  expect(await loadSavedReport(s.app, '作者甲', '2026-11-30')).toBeNull();
});

for (const kind of ['author', 'week'] as const) it(`M2: unsplit source stays in its original ${kind} scope after explicit switching`, async () => {
  const s = await setup(); const a = await s.open(); edit(a.el, 'textarea', 'capture-raw', '尚未拆分甲\n尚未拆分乙');
  if (kind === 'author') edit(a.el, 'input', 'author', '作者乙'); else edit(a.el, 'input', 'day', '2026-12-01');
  expect(s.drafts.store.list(s.scope('作者甲'))[0]!.content.rawText).toBe('尚未拆分甲\n尚未拆分乙');
  expect(a.el.find('button', 'keep-capture-context')).toBeDefined(); await click(a.el, 'switch-capture-context');
  expect(a.el.find('textarea', 'capture-raw')!.value).toBe('');
  expect(s.drafts.store.list(s.scope('作者甲'))[0]!.content.rawText).toBe('尚未拆分甲\n尚未拆分乙');
  expect(s.drafts.store.list(s.scope(kind === 'author' ? '作者乙' : '作者甲',kind === 'week' ? '2026-11-30' : '2026-12-07'))).toEqual([]);
});

it('H4: saving all source lines retires the complete draft and reopening offers no already-saved source', async () => {
  const s = await setup(); const a = await s.open(); edit(a.el, 'textarea', 'capture-raw', '首条原文\n末条原文'); await click(a.el, 'split-raw');
  await chooseAndSave(a.el, s.deal.id); expect(s.drafts.store.list(s.scope('作者甲'))[0]!.content.rows.map(r=>r.text)).toEqual(['末条原文']);
  await chooseAndSave(a.el, s.deal.id);
  expect(s.drafts.store.list(s.scope('作者甲'))).toEqual([]);
  expect(a.el.find('textarea', 'capture-raw')!.value).toBe('');
  edit(a.el, 'input', 'day', '2026-12-01'); expect(a.el.find('button', 'keep-capture-context')).toBeUndefined();
  a.m.close(); const b = await s.open(); expect(b.el.find('button', 'restore-draft')).toBeUndefined();
  expect((await loadSavedReport(s.app,'作者甲','2026-12-07'))!.rows.map(r=>r.text)).toEqual(['首条原文','末条原文']);
});

it('H4: historical discard retires the selected draft plus its source chain without retiring another window', async () => {
  const s = await setup();
  const content = { rows: [{dealId:'',type:'进展' as const,text:'历史原文',day:'2026-12-08'}], affairs:'', loaded:null };
  s.drafts.store.write(s.scope('作者甲'),'source',content);
  s.drafts.store.write(s.scope('作者甲'),'leaf',{...content,sourceIds:['source']});
  s.drafts.store.write(s.scope('作者甲'),'independent',{...content,rows:[{...content.rows[0]!,text:'另一窗口'}]});
  const a = await s.open();
  const items = a.el.all().filter(c=>c.cls.split(/\s+/).includes('discard-stored-draft'));
  const leaf = items.find(c=>c.attrs['data-draft-id']==='leaf'); expect(leaf).toBeDefined(); leaf!.fire('click'); await tick();
  expect(s.drafts.store.list(s.scope('作者甲')).map(d=>d.id)).toEqual(['independent']);
});

it('M4: discarding input does not enable saving while the shared journal lock remains paused', async () => {
  const s = await setup(); const a = await s.open(); edit(a.el,'input','text','暂停前输入'); edit(a.el,'select','deal',s.deal.id);
  blockWrites('等待恢复日志'); await click(a.el,'submit'); expect(a.el.find('button','submit')!.disabled).toBe(true);
  await click(a.el,'discard-current-draft');
  expect(s.drafts.store.list(s.scope('作者甲'))).toEqual([]);
  expect(a.el.find('button','submit')!.disabled).toBe(true); expect(a.el.find('button','submit')!.text).toBe('保存已暂停');
  const before = new Map(s.fake.store); edit(a.el,'input','text','丢弃后输入'); await click(a.el,'submit'); expect(s.fake.store).toEqual(before);
});

it('H3: previously persisted mixed-week input is preserved with an explicit scope error instead of reusing the wrong snapshot', async () => {
  const s = await setup();
  s.drafts.store.write(s.scope('作者甲'),'old-mixed',{rows:[{dealId:s.deal.id,type:'进展',text:'旧版错周甲',day:'2026-12-01'},{dealId:s.deal.id,type:'进展',text:'旧版错周乙',day:'2026-12-08'}],affairs:'',loaded:null,rawText:'旧版错周甲\n旧版错周乙'});
  const a = await s.open(); await click(a.el,'restore-draft');
  expect(a.el.find('div','draft-status')!.text).toContain('日期不在当前周');
  expect(a.el.find('textarea','capture-copy')!.value).toContain('旧版错周甲');
  const before = new Map(s.fake.store); await click(a.el,'refresh-capture-target'); await click(a.el,'submit');
  expect(s.fake.store).toEqual(before); expect(a.el.find('button','submit')!.disabled).toBe(true);
  expect(s.drafts.store.list(s.scope('作者甲')).some(d=>d.content.rows.some(r=>r.text==='旧版错周乙'))).toBe(true);
});

it('H4: successful source cleanup keeps newly pasted, still-unconfirmed lines recoverable', async () => {
  const s = await setup(); const a = await s.open();
  edit(a.el,'textarea','capture-raw','先确认的行'); await click(a.el,'split-raw');
  edit(a.el,'textarea','capture-raw','先确认的行\n稍后才拆的行'); await chooseAndSave(a.el,s.deal.id);
  const draft = s.drafts.store.list(s.scope('作者甲'))[0]!;
  expect(draft.content.rawText).toBe('先确认的行\n稍后才拆的行');
  a.m.close(); const b = await s.open(); await click(b.el,'restore-draft'); await click(b.el,'split-raw');
  expect(s.drafts.store.list(s.scope('作者甲'))[0]!.content.rows.map(r=>r.text)).toEqual(['稍后才拆的行']);
  expect((await loadSavedReport(s.app,'作者甲','2026-12-07'))!.rows.map(r=>r.text)).toEqual(['先确认的行']);
});
