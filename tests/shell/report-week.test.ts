import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { parseFrontmatter } from '../../src/core/frontmatter';
import { createDealAndOpen } from '../../src/shell/actions';
import { JOURNAL_PATH } from '../../src/shell/journal';
import { unblockWrites } from '../../src/shell/lock';
import { makeFakeApp } from '../fakes/fake-app';
import { Modal, type Command, type FakeEl } from '../mocks/obsidian';

const current = '周报/2027-W01-作者甲.md';
const previous = '周报/2026-W53-作者甲.md';
const other = '周报/2026-W53-作者乙.md';
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
let files: string;

beforeEach(() => {
  files = mkdtempSync(join(tmpdir(), 'deal-flow-report-week-'));
  Modal.instances.length = 0;
  unblockWrites();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2027, 0, 6, 12));
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(files, { recursive: true, force: true });
});

const read = (path: string) => readFileSync(join(files, path), 'utf8');
const exists = (path: string) => existsSync(join(files, path));
const field = (m: Modal, tag: string, cls: string) => {
  const el = m.contentEl.find(tag, cls);
  expect(el, cls).toBeDefined();
  return el!;
};
const enter = (el: FakeEl, value: string, event = 'input') => { el.value = value; el.fire(event); };
const click = async (m: Modal, cls: string) => { field(m, 'button', cls).fire('click'); await settle(); };
const goTo = async (m: Modal, day: string) => {
  enter(field(m, 'input', 'week-date'), day);
  await click(m, 'choose-week');
};
const fill = (m: Modal, dealId: string, text: string) => {
  enter(field(m, 'select', 'deal'), dealId, 'change');
  enter(field(m, 'input', 'text'), text);
};
const eventPaths = (store: Map<string, string>) => [...store.keys()].filter(p => p.startsWith('事件/'));

async function setup() {
  const fake = makeFakeApp();
  // The fake supplies Obsidian's API. Mirror its successful writes into
  // ordinary temp files so persistence assertions read independent bytes.
  const set = fake.store.set.bind(fake.store);
  const del = fake.store.delete.bind(fake.store);
  vi.spyOn(fake.store, 'set').mockImplementation((path, content) => {
    mkdirSync(dirname(join(files, path)), { recursive: true });
    writeFileSync(join(files, path), content);
    return set(path, content);
  });
  vi.spyOn(fake.store, 'delete').mockImplementation(path => {
    rmSync(join(files, path), { force: true });
    return del(path);
  });
  const plugin = new DealFlowPlugin(fake.app as never, {} as never);
  await plugin.saveData({ author: '作者甲' });
  await plugin.onload();
  await fake.runLayoutReady();
  const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  const command = (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'write-report')!;
  const open = async () => {
    await command.callback!();
    await settle();
    return Modal.instances.at(-1)!;
  };
  return { fake, deal, open };
}

it('writes and reopens each author and ISO week separately, and edits the old event in place', async () => {
  const { fake, deal, open } = await setup();
  let m = await open();
  expect(field(m, 'div', 'df-sub').text).toContain('2027-W01');
  expect(field(m, 'input', 'author').value).toBe('作者甲');
  expect(field(m, 'select', 'day').value).toBe('2027-01-06');
  fill(m, deal.id, '本周进展');
  await click(m, 'save');
  const currentEvent = eventPaths(fake.store)[0]!;

  m = await open();
  await click(m, 'previous-week');
  expect(field(m, 'div', 'df-sub').text).toContain('2026-W53');
  expect(field(m, 'select', 'day').value).toBe('2026-12-28');
  expect(field(m, 'select', 'day').children.map(el => el.value)).toEqual([
    '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
  ]);
  fill(m, deal.id, '上周进展');
  enter(field(m, 'select', 'day'), '2027-01-01', 'change');
  await click(m, 'preview');
  expect(field(m, 'div', 'plan-lines').children[0]!.text).toContain(previous);
  expect(exists(previous)).toBe(false);
  expect(eventPaths(fake.store)).toEqual([currentEvent]);
  await click(m, 'save');
  expect(parseFrontmatter(read(previous)).data).toMatchObject({ author: '作者甲', week: '2026-12-28' });
  const previousEvent = eventPaths(fake.store)[1]!;
  const previousId = parseFrontmatter(read(previousEvent)).data.event_id;
  expect(parseFrontmatter(read(previousEvent)).data).toMatchObject({
    author: '作者甲', week: '2026-12-28', day: '2027-01-01', source: '[[周报/2026-W53-作者甲]]',
  });

  m = await open();
  await click(m, 'switch-author');
  enter(field(m, 'input', 'author'), '作者乙');
  await goTo(m, '2027-01-03');
  fill(m, deal.id, '乙的上周进展');
  await click(m, 'save');
  expect(parseFrontmatter(read(other)).data).toMatchObject({ author: '作者乙', week: '2026-12-28' });
  const untouched = [current, currentEvent, other, eventPaths(fake.store)[2]!];
  const before = untouched.map(read);

  m = await open();
  expect(field(m, 'input', 'author').value).toBe('作者乙');
  await goTo(m, '2027-01-01');
  expect(field(m, 'input', 'text').value).toBe('乙的上周进展');
  await click(m, 'switch-author');
  const who = field(m, 'input', 'author');
  enter(who, '作者甲');
  who.fire('change');
  await settle();
  await click(m, 'load-saved');
  expect(field(m, 'input', 'text').value).toBe('上周进展');
  enter(field(m, 'input', 'text'), '上周进展补充');
  await click(m, 'save');
  expect(eventPaths(fake.store)).toHaveLength(3);
  const edited = parseFrontmatter(read(previousEvent));
  expect(edited.data).toMatchObject({
    event_id: previousId, week: '2026-12-28', day: '2027-01-01', author: '作者甲', source: '[[周报/2026-W53-作者甲]]',
  });
  expect(edited.body).toBe('上周进展补充\n');
  expect(read(previous)).toContain(`上周进展补充 <!-- ev:${previousId} -->`);
  expect(untouched.map(read)).toEqual(before);
  expect(fake.opened.at(-1)).toBe(previous);
});

it('keeps a pending deletion and edits on cancel, and clears them only after explicit discard', async () => {
  const { fake, deal, open } = await setup();
  let m = await open();
  fill(m, deal.id, '要保留');
  await click(m, 'add');
  const second = m.contentEl.find('div', 'deal-flow-rows')!.children[1]!;
  enter(second.find('select', 'deal')!, deal.id, 'change');
  enter(m.contentEl.find('div', 'deal-flow-rows')!.children[1]!.find('input', 'text')!, '准备移除');
  await click(m, 'save');
  const previousBytes = read(current);
  const paths = eventPaths(fake.store);

  m = await open();
  m.contentEl.find('div', 'deal-flow-rows')!.children[1]!.find('button', 'del')!.fire('click');
  enter(field(m, 'input', 'text'), '尚未保存的补充');
  enter(field(m, 'textarea', 'affairs'), '尚未保存的事务');
  await click(m, 'save');
  expect(field(m, 'button', 'save').text).toContain('将删除 1 条');
  await click(m, 'previous-week');
  expect(field(m, 'div', 'df-sub').text).toContain('2027-W01');
  expect(field(m, 'button', 'keep-week-draft').focused).toBe(true);
  expect(read(current)).toBe(previousBytes);
  expect(paths.every(exists)).toBe(true);
  expect(exists(previous)).toBe(false);
  await click(m, 'keep-week-draft');
  expect(field(m, 'input', 'week-date').focused).toBe(true);
  expect(field(m, 'input', 'text').value).toBe('尚未保存的补充');
  expect(field(m, 'textarea', 'affairs').value).toBe('尚未保存的事务');
  expect(field(m, 'button', 'save').text).toContain('将删除 1 条');
  await click(m, 'previous-week');
  await click(m, 'discard-week-draft');
  expect(field(m, 'div', 'df-sub').text).toContain('2026-W53');
  expect(field(m, 'button', 'save').text).toBe('保存周报');
  expect(m.contentEl.find('div', 'deal-flow-plan')).toBeUndefined();
  fill(m, deal.id, '独立的上周草稿');
  await click(m, 'save');
  expect(read(previous)).toContain('独立的上周草稿');
  expect(read(previous)).not.toContain('尚未保存');
  expect(read(current)).toBe(previousBytes);
  expect(paths.every(exists)).toBe(true);
});

it('accepts a date outside the adjacent weeks and rejects an invalid date without changing the draft', async () => {
  const { deal, open } = await setup();
  const m = await open();
  await goTo(m, '2026-11-18');
  expect(field(m, 'div', 'df-sub').text).toContain('2026-W47');
  expect(field(m, 'input', 'week-date').value).toBe('2026-11-16');
  expect(field(m, 'select', 'day').value).toBe('2026-11-16');
  fill(m, deal.id, '十一月补记');
  await goTo(m, '2026-11-31');
  expect(field(m, 'div', 'week-note').text).toBe('请选择有效日期。');
  await click(m, 'save');
  expect(read('周报/2026-W47-作者甲.md')).toContain('十一月补记');
  expect(exists(current)).toBe(false);
  expect(exists(previous)).toBe(false);
});

it('ignores an author offer from the departed week even when the author stayed the same', async () => {
  const { fake, deal, open } = await setup();
  let m = await open();
  fill(m, deal.id, '本周只属于甲');
  await click(m, 'save');
  const before = read(current);
  m = await open();
  await click(m, 'switch-author');
  const readNote = fake.app.vault.read;
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let intercepted = false;
  vi.spyOn(fake.app.vault, 'read').mockImplementation(async file => {
    if (file.path === current && !intercepted) { intercepted = true; await delayed; }
    return readNote(file);
  });
  const who = field(m, 'input', 'author');
  enter(who, '作者甲');
  who.fire('change');
  await settle();
  expect(intercepted).toBe(true);
  await click(m, 'previous-week');
  release();
  await settle();
  expect(m.contentEl.find('button', 'load-saved')).toBeUndefined();
  expect(field(m, 'input', 'text').value).toBe('');
  fill(m, deal.id, '上周补记');
  await click(m, 'save');
  expect(read(previous)).toContain('上周补记');
  expect(read(current)).toBe(before);
});

it('blocks controls during a week load and refuses to overwrite a malformed report in that week', async () => {
  const { fake, deal, open } = await setup();
  const damaged = '---\nweek: 2026-12-28\n';
  fake.externalWrite(previous, damaged);
  const m = await open();
  const readNote = fake.app.vault.read;
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const spy = vi.spyOn(fake.app.vault, 'read').mockImplementation(async file => {
    if (file.path === previous) await delayed;
    return readNote(file);
  });
  field(m, 'button', 'previous-week').fire('click');
  await settle();
  for (const [tag, cls] of [['input', 'week-date'], ['input', 'author'], ['button', 'save'], ['button', 'preview']]) {
    expect(field(m, tag!, cls!).disabled).toBe(true);
  }
  release();
  await settle();
  spy.mockRestore();
  expect(field(m, 'div', 'df-sub').text).toContain('2026-W53');
  expect(field(m, 'div', 'load-note').text).toContain(previous);
  expect(field(m, 'div', 'load-note').text).toContain('第 1 行');
  expect(m.contentEl.find('button', 'load-saved')).toBeUndefined();
  fill(m, deal.id, '应被保留的补写草稿');
  await click(m, 'save');
  expect(field(m, 'div', 'deal-flow-msg').text).toContain(previous);
  expect(field(m, 'input', 'text').value).toBe('应被保留的补写草稿');
  expect(read(previous)).toBe(damaged);
  expect(exists(current)).toBe(false);
  expect(exists(JOURNAL_PATH)).toBe(false);
  expect(eventPaths(fake.store)).toEqual([]);
});

it('leaves an uncertain save in the selected week with a copy of that week’s draft', async () => {
  const { fake, deal, open } = await setup();
  const m = await open();
  await click(m, 'previous-week');
  fill(m, deal.id, '上周待确认');
  const processNote = fake.app.vault.process;
  const readNote = fake.app.vault.read;
  let markerWritten = false;
  vi.spyOn(fake.app.vault, 'process').mockImplementation(async (file, edit) => {
    const content = await processNote(file, edit);
    if (file.path === JOURNAL_PATH) {
      markerWritten = true;
      throw new Error('模拟提交标记写入后报错');
    }
    return content;
  });
  vi.spyOn(fake.app.vault, 'read').mockImplementation(async file => {
    if (markerWritten && file.path === JOURNAL_PATH) throw new Error('模拟日志读回失败');
    return readNote(file);
  });
  await click(m, 'save');
  expect(field(m, 'div', 'deal-flow-msg').text).toContain('周报保存的结果待确认');
  expect(field(m, 'input', 'week-date').disabled).toBe(true);
  expect(field(m, 'button', 'choose-week').disabled).toBe(true);
  expect(field(m, 'button', 'copy-draft').disabled).toBe(false);
  await goTo(m, '2027-01-06');
  expect(field(m, 'div', 'df-sub').text).toContain('2026-W53');
  const copy = field(m, 'textarea', 'draft-text').value;
  expect(copy).toContain('作者甲');
  expect(copy).toContain('2026-W53');
  expect(copy).toContain('上周待确认');
  expect(JSON.parse(read(JOURNAL_PATH)).committed).toBe(true);
  expect(read(previous)).toContain('上周待确认');
  expect(exists(current)).toBe(false);
});
