import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, statSync, readdirSync, rmSync, utimesSync, renameSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen, ensureScaffold, registerFolder } from '../../src/shell/actions';
import { systemFolderPort, type FolderPort } from '../../src/shell/folder-port';
import { FolderError } from '../../src/core/folders';
import { afterRegisterNotice, makeSystemFolderOpener, openDealFolder, openOutcomeAction, type FolderOpener } from '../../src/shell/open-folder';
import { OpenFolderModal } from '../../src/shell/OpenFolderModal';
import { FolderModal } from '../../src/shell/FolderModal';
import type { FakeEl } from '../mocks/obsidian';

const seed = async (folderLine = '') => {
  const fake = makeFakeApp();
  await ensureScaffold(fake.app as never);
  const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  if (folderLine) fake.store.set(deal.path, fake.store.get(deal.path)!.replace(/^---\n/, `---\n${folderLine}\n`));
  return { fake, deal };
};
const okPort: FolderPort = { assertDirectory: () => undefined };
const recorder = (result = '') => {
  const calls: string[] = [];
  const opener: FolderOpener = async p => { calls.push(p); return result; };
  return { calls, opener };
};
const snapshotStore = (store: Map<string, string>) => new Map(store);

describe('openDealFolder (FOLD-02)', () => {
  it('opens the registered directory itself through openPath and reports success', async () => {
    const { fake, deal } = await seed('default_folder: /Users/x/材料/示例项目甲');
    const { calls, opener } = recorder('');
    const r = await openDealFolder(fake.app as never, deal.id, okPort, opener);
    expect(r).toEqual({ status: 'opened', path: '/Users/x/材料/示例项目甲' });
    expect(calls).toEqual(['/Users/x/材料/示例项目甲']);
  });

  it('treats a non-empty openPath result as a failure, not a success', async () => {
    const { fake, deal } = await seed('default_folder: /Users/x/材料/示例项目甲');
    const { opener } = recorder('Failed to open path');
    const r = await openDealFolder(fake.app as never, deal.id, okPort, opener);
    expect(r).toEqual({ status: 'failed', path: '/Users/x/材料/示例项目甲', message: 'Failed to open path' });
  });

  it('reports an exception thrown by the opener as a failure', async () => {
    const { fake, deal } = await seed('default_folder: /Users/x/材料/示例项目甲');
    const r = await openDealFolder(fake.app as never, deal.id, okPort, async () => { throw new Error('boom'); });
    expect(r).toMatchObject({ status: 'failed', message: 'boom' });
  });

  it('says unregistered and does not call the opener when no folder is registered', async () => {
    const { fake, deal } = await seed();
    const { calls, opener } = recorder();
    expect(await openDealFolder(fake.app as never, deal.id, okPort, opener)).toMatchObject({ status: 'unregistered', shown: null });
    expect(calls).toEqual([]);
  });

  it.each([
    ['relative', 'default_folder: 材料/示例项目甲', '绝对路径'],
    ['escaping with ..', 'default_folder: /Users/x/../../etc', '..'],
    ['blank', "default_folder: '  '", '不能为空'],
  ])('refuses a %s path before touching the disk or the opener', async (_n, line, reason) => {
    const { fake, deal } = await seed(line);
    const { calls, opener } = recorder();
    let checked = 0;
    const port: FolderPort = { assertDirectory: () => { checked++; } };
    const r = await openDealFolder(fake.app as never, deal.id, port, opener);
    expect(r.status).toBe('unusable');
    if (r.status === 'unusable') expect(r.message).toContain(reason);
    expect(checked).toBe(0);
    expect(calls).toEqual([]);
  });

  it('refuses a path that is missing or not a directory, with the port\'s reason, and does not open it (FOLD-03)', async () => {
    const { fake, deal } = await seed('default_folder: /Users/x/材料/已移走');
    const { calls, opener } = recorder();
    const missing: FolderPort = { assertDirectory: p => { throw new FolderError(`路径不存在:${p}`); } };
    expect(await openDealFolder(fake.app as never, deal.id, missing, opener)).toEqual({ status: 'unusable', path: '/Users/x/材料/已移走', shown: '/Users/x/材料/已移走', message: '路径不存在:/Users/x/材料/已移走' });
    expect(calls).toEqual([]);
  });

  it('rejects an unknown project', async () => {
    const { fake } = await seed();
    await expect(openDealFolder(fake.app as never, 'd-nope', okPort, recorder().opener)).rejects.toThrow('找不到这个项目');
  });

  it('writes nothing to the vault in any outcome', async () => {
    for (const [line, port, result] of [
      ['default_folder: /Users/x/a', okPort, ''],
      ['default_folder: /Users/x/a', okPort, 'Failed to open path'],
      ['default_folder: relative', okPort, ''],
      ['', okPort, ''],
      ['default_folder: /Users/x/a', { assertDirectory: () => { throw new FolderError('路径不存在'); } } as FolderPort, ''],
    ] as const) {
      const { fake, deal } = await seed(line);
      const before = snapshotStore(fake.store);
      await openDealFolder(fake.app as never, deal.id, port, recorder(result).opener);
      expect(fake.store).toEqual(before);
    }
  });
});

describe('openOutcomeAction', () => {
  it('turns success into a notice', () => {
    expect(openOutcomeAction({ status: 'opened', path: '/a' })).toEqual({ kind: 'opened', notice: '已在 Finder 中打开:/a' });
  });
  it('asks to register when nothing is registered', () => {
    const a = openOutcomeAction({ status: 'unregistered', shown: null });
    expect(a.kind).toBe('reselect');
    if (a.kind === 'reselect') expect(a.why).toContain('还没有登记');
  });
  it('offers to choose again when the path is unusable, keeping the reason', () => {
    const a = openOutcomeAction({ status: 'unusable', path: '/x', shown: '/x', message: '路径不存在:/x' });
    expect(a.kind).toBe('reselect');
    if (a.kind === 'reselect') { expect(a.why).toContain('路径不存在:/x'); expect(a.why).toContain('重新选择'); expect(a.why).not.toContain('。。'); }
    const b = openOutcomeAction({ status: 'unusable', path: '/x', shown: '/x', message: '没有权限访问这个路径:/x。请授权。' });
    if (b.kind === 'reselect') expect(b.why).not.toContain('。。');
  });
  it('throws a FolderError with openPath\'s text when Finder could not open it', () => {
    expect(() => openOutcomeAction({ status: 'failed', path: '/x', message: 'Failed to open path' })).toThrowError(FolderError);
    expect(() => openOutcomeAction({ status: 'failed', path: '/x', message: 'Failed to open path' })).toThrow(/Failed to open path/);
  });
});

describe('FOLD-04 + FOLD-03 on the real filesystem', () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'deal-flow-open-')); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  const snapshot = (dir: string): Record<string, string> => {
    const out: Record<string, string> = {};
    const walk = (d: string): void => {
      for (const n of readdirSync(d).sort()) {
        const p = join(d, n); const s = statSync(p);
        out[p.slice(root.length)] = `${s.isDirectory() ? 'd' : 'f'}:${s.size}:${s.mtimeMs}`;
        if (s.isDirectory()) walk(p);
      }
    };
    walk(dir); return out;
  };

  it('opening leaves names, sizes and modification times in the folder unchanged', async () => {
    const folder = join(root, '示例项目甲');
    mkdirSync(join(folder, '接触材料'), { recursive: true });
    writeFileSync(join(folder, '接触材料', 'readme.txt'), '虚构示例');
    utimesSync(join(folder, '接触材料', 'readme.txt'), 1_700_000_000, 1_700_000_000);
    utimesSync(join(folder, '接触材料'), 1_700_000_000, 1_700_000_000);
    const { fake, deal } = await seed();
    await registerFolder(fake.app as never, deal.id, folder, systemFolderPort);
    const before = snapshot(root);
    const { calls, opener } = recorder('');
    expect(await openDealFolder(fake.app as never, deal.id, systemFolderPort, opener)).toEqual({ status: 'opened', path: folder });
    expect(calls).toEqual([folder]);
    expect(snapshot(root)).toEqual(before);
  });

  it('a folder moved away after registering is reported as missing, not opened', async () => {
    const folder = join(root, '示例项目甲');
    mkdirSync(folder);
    const { fake, deal } = await seed();
    await registerFolder(fake.app as never, deal.id, folder, systemFolderPort);
    renameSync(folder, join(root, '已挪走'));
    const { calls, opener } = recorder('');
    const r = await openDealFolder(fake.app as never, deal.id, systemFolderPort, opener);
    expect(r).toMatchObject({ status: 'unusable', path: folder });
    if (r.status === 'unusable') expect(r.message).toContain('路径不存在');
    expect(calls).toEqual([]);
  });

  it('a registered path that now points at a file is refused', async () => {
    const file = join(root, '示例项目甲.pdf'); writeFileSync(file, 'x');
    const { fake, deal } = await seed(`default_folder: ${file}`);
    const { calls, opener } = recorder('');
    const r = await openDealFolder(fake.app as never, deal.id, systemFolderPort, opener);
    expect(r).toMatchObject({ status: 'unusable' });
    if (r.status === 'unusable') expect(r.message).toContain('不是一个文件夹');
    expect(calls).toEqual([]);
  });
});

describe('OpenFolderModal', () => {
  const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }, { id: 'd-2', name: '示例项目乙', aliases: [], path: '项目/乙.md' }];
  const tick = () => new Promise(r => setTimeout(r, 0));
  const make = (pre: string | null, onSubmit: (id: string) => Promise<void | (() => void)>, cur: Record<string, string> = {}) => {
    const m = new OpenFolderModal({} as never, deals, pre, id => cur[id] ?? null, onSubmit);
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    return { m, el, select: el.find('select')!, hint: el.find('div', 'deal-flow-hint')!, button: el.find('button', 'submit')! };
  };
  const isOpen = (m: OpenFolderModal) => (m as unknown as { opened: boolean }).opened;

  it('preselects the open project, shows its registered path, and submits the chosen id', async () => {
    const out: string[] = [];
    const { m, select, hint, button } = make('d-2', async id => { out.push(id); }, { 'd-2': '/Users/x/乙' });
    expect(select.value).toBe('d-2');
    expect(hint.text).toContain('/Users/x/乙');
    button.fire('click'); await tick();
    expect(out).toEqual(['d-2']);
    expect(isOpen(m)).toBe(false);
  });

  it('updates the hint when switching to a project without a folder', () => {
    const { select, hint } = make('d-1', async () => undefined, { 'd-1': '/Users/x/甲' });
    select.value = 'd-2'; select.fire('change');
    expect(hint.text).toContain('还没有登记');
  });

  it('keeps the dialog open and shows why when opening fails', async () => {
    const { m, el, button } = make('d-1', async () => { throw new FolderError('Finder 没有打开材料夹:Failed to open path'); });
    button.fire('click'); await tick();
    expect(isOpen(m)).toBe(true);
    expect(el.find('div', 'deal-flow-error')!.text).toContain('Failed to open path');
  });

  it('runs the follow-up (re-select) only after the picker has closed', async () => {
    const order: string[] = [];
    let m!: OpenFolderModal;
    ({ m } = make('d-1', async () => () => { order.push(isOpen(m) ? 'followup-while-open' : 'followup-after-close'); }));
    (m as unknown as { contentEl: FakeEl }).contentEl.find('button', 'submit')!.fire('click'); await tick();
    expect(order).toEqual(['followup-after-close']);
  });

  it('with no projects only says so', () => {
    const m = new OpenFolderModal({} as never, [], null, () => null, async () => undefined);
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    expect(el.find('select')).toBeUndefined();
  });
});

describe('FolderModal shows why it was opened for re-selection (FOLD-03)', () => {
  it('displays the initial reason in the error line', () => {
    const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }];
    const m = new FolderModal({} as never, deals, 'd-1', () => '/Users/x/已移走', async () => undefined, [], '路径不存在:/Users/x/已移走。请重新选择材料夹');
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    expect(el.find('div', 'deal-flow-error')!.text).toContain('路径不存在');
    expect(el.find('div', 'deal-flow-hint')!.text).toContain('/Users/x/已移走');
  });
});

describe('command 在 Finder 中打开 (open-folder) end to end', () => {
  const tick = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0)); };
  /** 两个项目:甲、乙;当前打开的是乙(audit r1 M4:必须显式设置 state.active,否则预选逻辑测不到)。 */
  const boot = async (lines: { 甲?: string; 乙?: string }, portOk: (p: string) => boolean = () => true) => {
    const { default: DealFlowPlugin } = await import('../../src/main');
    const { Modal, Notice } = await import('../mocks/obsidian');
    Notice.reset();
    const fake = makeFakeApp();
    await ensureScaffold(fake.app as never);
    const jia = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
    const yi = await createDealAndOpen(fake.app as never, { name: '示例项目乙' }, () => 'b2c3d4e5');
    const put = (path: string, line?: string) => { if (line) fake.store.set(path, fake.store.get(path)!.replace(/^---\n/, `---\n${line}\n`)); };
    put(jia.path, lines.甲); put(yi.path, lines.乙);
    fake.state.active = yi.path;
    const plugin = new DealFlowPlugin(fake.app as never, {} as never);
    const opened: string[] = [];
    plugin.folderOpener = async p => { opened.push(p); return ''; };
    plugin.folderPort = { assertDirectory: p => { if (!portOk(p)) throw new FolderError(`路径不存在:${p}`); } };
    await plugin.onload();
    const cmd = (plugin as unknown as { commands: Array<{ id: string; callback: () => Promise<void> }> }).commands.find(c => c.id === 'open-folder')!;
    const lastModal = () => Modal.instances.at(-1) as unknown as { contentEl: FakeEl; opened: boolean; close(): void };
    const click = (m: { contentEl: FakeEl }, cls = 'submit') => m.contentEl.find('button', cls)!.fire('click');
    return { fake, jia, yi, plugin, opened, cmd, lastModal, click, notices: () => Notice.messages.join('\n') };
  };

  it('preselects the open project page (乙, not the first project) and opens its folder', async () => {
    const { yi, opened, cmd, lastModal, click, notices } = await boot({ 甲: 'default_folder: /Users/x/材料/甲', 乙: 'default_folder: /Users/x/材料/乙' });
    await cmd.callback();
    const picker = lastModal();
    expect(picker).toBeInstanceOf(OpenFolderModal);
    expect(picker.contentEl.find('select')!.value).toBe(yi.id);
    click(picker); await tick();
    expect(opened).toEqual(['/Users/x/材料/乙']);
    expect(notices()).toContain('已在 Finder 中打开:/Users/x/材料/乙');
  });

  it('when the folder was moved away: explains, lets the user choose again, records it and opens the new one', async () => {
    const { fake, yi, opened, cmd, lastModal, click } = await boot({ 乙: 'default_folder: /Users/x/材料/已移走' }, p => p !== '/Users/x/材料/已移走');
    await cmd.callback();
    const picker = lastModal();
    click(picker); await tick();
    expect(picker.opened).toBe(false);
    const again = lastModal();
    expect(again).toBeInstanceOf(FolderModal);
    expect(again.opened).toBe(true);
    expect(again.contentEl.find('div', 'deal-flow-error')!.text).toContain('路径不存在:/Users/x/材料/已移走');
    expect(opened).toEqual([]);
    again.contentEl.find('input')!.value = '/Users/x/材料/新位置';
    click(again); await tick();
    expect(fake.store.get(yi.path)).toContain('default_folder: /Users/x/材料/新位置');
    expect(opened).toEqual(['/Users/x/材料/新位置']);
  });

  it('M1 (r2): the target note is changed while the vault scan is still reading other notes: the last read is the note itself, so nothing stale opens', async () => {
    const { fake, yi, opened, cmd, lastModal, click } = await boot({ 甲: 'default_folder: /Users/x/甲', 乙: 'default_folder: /before' });
    await cmd.callback();
    const picker = lastModal();
    fake.store.set('设置/之后才扫描到的笔记.md', '虚构\n'); // 扫描顺序里排在乙之后
    // 全库扫描先读到乙(/before),在读后面的笔记时,乙被同步改成 /after
    const real = fake.app.vault.read.bind(fake.app.vault);
    let seenYi = false;
    fake.app.vault.read = (async (f: { path: string }) => {
      const c = await real(f as never);
      if (f.path === yi.path) seenYi = true;
      else if (seenYi && fake.store.get(yi.path)!.includes('/before')) fake.store.set(yi.path, fake.store.get(yi.path)!.replace('/before', '/after'));
      return c;
    }) as never;
    click(picker); await tick();
    expect(seenYi).toBe(true);
    expect(opened).not.toContain('/before');
    expect(picker.contentEl.all().map(e => e.text).join('\n')).toContain('/after');
  });

  it('r2 whitelist: `default_folder : /missing` (space before the colon) is refused byte for byte, with the line number, and nothing opens', async () => {
    const { fake, yi, opened, cmd, lastModal, click } = await boot({ 乙: 'default_folder : /missing' }, p => p !== '/missing');
    const before = fake.store.get(yi.path)!;
    await cmd.callback();
    click(lastModal()); await tick();
    const reg = lastModal();
    reg.contentEl.find('input')!.value = '/Users/x/材料/新位置';
    click(reg); await tick();
    expect(fake.store.get(yi.path)).toBe(before);
    expect(opened).toEqual([]);
    const text = reg.contentEl.all().map(e => e.text).join('\n');
    expect(text).toMatch(/第 2 行/);
    expect(text).toContain('请在 Obsidian 里直接改 default_folder');
  });

  it('M3: after re-registering, opens exactly the path just saved, even if the note is changed again right after', async () => {
    const { fake, yi, opened, cmd, lastModal, click } = await boot({ 乙: 'default_folder: /Users/x/已移走' }, p => p !== '/Users/x/已移走');
    // 登记写入的那一刻,别处(同步)又把这一行改成了别的值
    fake.app.vault.on('modify', (f: { path: string }) => {
      const c = fake.store.get(f.path)!;
      if (f.path === yi.path && c.includes('/Users/x/新位置')) fake.store.set(f.path, c.replace('/Users/x/新位置', '/Users/x/别处'));
    });
    await cmd.callback();
    click(lastModal()); await tick();
    const reg = lastModal();
    reg.contentEl.find('input')!.value = '/Users/x/新位置';
    click(reg); await tick();
    expect(opened).toEqual(['/Users/x/新位置']);
  });

  it('H1: duplicate default_folder keys: registering is refused with the lines, the note is byte-identical, nothing is opened', async () => {
    const { fake, yi, opened, cmd, lastModal, click, notices } = await boot({ 乙: 'default_folder: /old-a\ndefault_folder: /old-b' });
    const before = fake.store.get(yi.path)!;
    await cmd.callback();
    click(lastModal()); await tick();
    const reg = lastModal();
    expect(reg).toBeInstanceOf(FolderModal);
    expect(reg.contentEl.find('div', 'deal-flow-error')!.text).toContain('重复');
    reg.contentEl.find('input')!.value = '/Users/x/材料/新位置';
    click(reg); await tick();
    expect(reg.opened).toBe(true);
    expect(reg.contentEl.find('div', 'deal-flow-error')!.text).toMatch(/第 3 行/);
    expect(fake.store.get(yi.path)).toBe(before);
    expect(opened).toEqual([]);
    expect(notices()).not.toContain('已登记');
  });

  it('M3: the note changed while the picker was open: shows the new value and asks to confirm before opening', async () => {
    const { fake, yi, opened, cmd, lastModal, click } = await boot({ 乙: 'default_folder: /before' });
    await cmd.callback();
    const picker = lastModal();
    expect(picker.contentEl.find('div', 'deal-flow-hint')!.text).toContain('/before');
    fake.store.set(yi.path, fake.store.get(yi.path)!.replace('/before', '/after'));
    click(picker); await tick();
    expect(opened).toEqual([]);
    expect(picker.opened).toBe(true);
    expect(picker.contentEl.find('div', 'deal-flow-hint')!.text).toContain('/after');
    expect(picker.contentEl.find('div', 'deal-flow-error')!.text).toContain('/after');
    click(picker); await tick();
    expect(opened).toEqual(['/after']);
  });

  it('M7: a list value is shown as "not a single path" in both dialogs, never as "not registered"', async () => {
    const { cmd, lastModal, click } = await boot({ 乙: 'default_folder: [/a, /b]' });
    await cmd.callback();
    const picker = lastModal();
    expect(picker.contentEl.find('div', 'deal-flow-hint')!.text).toContain('不是单个路径');
    click(picker); await tick();
    const reg = lastModal();
    expect(reg.contentEl.find('div', 'deal-flow-hint')!.text).toContain('不是单个路径');
    expect(reg.contentEl.find('div', 'deal-flow-hint')!.text).not.toContain('还没有登记');
  });

  it('Low: cancelling the re-select dialog leaves the note byte-identical and never calls the opener', async () => {
    const { fake, yi, opened, cmd, lastModal, click } = await boot({ 乙: 'default_folder: /Users/x/已移走' }, () => false);
    const before = new Map(fake.store);
    await cmd.callback();
    click(lastModal()); await tick();
    const reg = lastModal();
    click(reg, 'cancel'); await tick();
    expect(reg.opened).toBe(false);
    expect(fake.store.get(yi.path)).toBe(before.get(yi.path));
    expect(fake.store).toEqual(before);
    expect(opened).toEqual([]);
  });

  it('Low: if opening right after re-registering fails, the dialog still closes and a notice says why', async () => {
    let gone = false;
    const { plugin, opened, cmd, lastModal, click, notices } = await boot({ 乙: 'default_folder: /Users/x/已移走' }, p => p !== '/Users/x/已移走' && !gone);
    plugin.folderOpener = async p => { opened.push(p); return 'Failed to open path'; };
    await cmd.callback();
    click(lastModal()); await tick();
    const reg = lastModal();
    reg.contentEl.find('input')!.value = '/Users/x/新位置';
    click(reg); await tick();
    expect(reg.opened).toBe(false);
    expect(opened).toEqual(['/Users/x/新位置']);
    expect(notices()).toContain('已为「示例项目乙」登记材料夹');
    expect(notices()).toContain('Failed to open path');
    // 刚登记完、自动打开之前目录又被移走:不调用打开器,通知说明
    const r2 = await boot({ 乙: 'default_folder: /Users/x/已移走' }, p => p !== '/Users/x/已移走' && !gone);
    r2.plugin.folderPort = { assertDirectory: p => { if (p === '/Users/x/已移走' || gone) throw new FolderError(`路径不存在:${p}`); gone = true; } };
    await r2.cmd.callback();
    r2.click(r2.lastModal()); await tick();
    const reg2 = r2.lastModal();
    reg2.contentEl.find('input')!.value = '/Users/x/又移走';
    r2.click(reg2); await tick();
    expect(reg2.opened).toBe(false);
    expect(r2.opened).toEqual([]);
    expect(r2.notices()).toContain('路径不存在:/Users/x/又移走');
  });

  it('when Finder returns an error string the picker stays open with that text and nothing is written', async () => {
    const { fake, plugin, cmd, lastModal, click, notices } = await boot({ 乙: 'default_folder: /Users/x/材料/乙' });
    plugin.folderOpener = async () => 'Failed to open path';
    const before = new Map(fake.store);
    await cmd.callback();
    const picker = lastModal();
    click(picker); await tick();
    expect(picker.opened).toBe(true);
    expect(picker.contentEl.find('div', 'deal-flow-error')!.text).toContain('Failed to open path');
    expect(notices()).not.toContain('已在 Finder 中打开');
    expect(fake.store).toEqual(before);
  });
});

describe('OpenFolderModal closed while opening (audit r1 M5)', () => {
  it('does not close again or run the follow-up after the user dismissed it', async () => {
    let resolve!: (v: (() => void) | void) => void;
    let followed = 0;
    const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }];
    const m = new OpenFolderModal({} as never, deals, 'd-1', () => '/a', () => new Promise(r => { resolve = r; }));
    m.open();
    let closes = 0;
    const orig = m.onClose.bind(m); m.onClose = () => { closes++; orig(); };
    (m as unknown as { contentEl: FakeEl }).contentEl.find('button', 'submit')!.fire('click');
    m.close();
    resolve(() => { followed++; });
    await new Promise(r => setTimeout(r, 0));
    expect(followed).toBe(0);
    expect(closes).toBe(1);
  });
});

describe('FolderModal clears the previous error when switching project (audit r1 M6)', () => {
  it('shows the initial reason, and switching to another project clears it', () => {
    const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }, { id: 'd-2', name: '示例项目乙', aliases: [], path: '项目/乙.md' }];
    const m = new FolderModal({} as never, deals, 'd-1', () => null, async () => undefined, [], '路径不存在:/Users/x/已移走');
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    expect(el.find('div', 'deal-flow-error')!.text).toContain('路径不存在');
    const sel = el.find('select')!; sel.value = 'd-2'; sel.fire('change');
    expect(el.find('div', 'deal-flow-error')!.text).toBe('');
  });
});

describe('FolderModal asks to confirm a pasted path with trailing whitespace (audit r1 M1)', () => {
  it('first click explains the exact path, second click registers it unchanged', async () => {
    const out: string[] = [];
    const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }];
    const m = new FolderModal({} as never, deals, 'd-1', () => null, async (_d, p) => { out.push(p); });
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    el.find('input')!.value = '/Materials/Project ';
    el.find('button', 'submit')!.fire('click'); await new Promise(r => setTimeout(r, 0));
    expect(out).toEqual([]);
    expect(el.find('div', 'deal-flow-error')!.text).toContain('「/Materials/Project ⎵」');
    el.find('button', 'submit')!.fire('click'); await new Promise(r => setTimeout(r, 0));
    expect(out).toEqual(['/Materials/Project ']);
  });

  const two = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }, { id: 'd-2', name: '示例项目乙', aliases: [], path: '项目/乙.md' }];
  const modal = (onSubmit: (d: string, p: string) => Promise<void>, current: (id: string) => string | null = () => null) => {
    const m = new FolderModal({} as never, two, 'd-1', current, onSubmit);
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    const click = async () => { el.find('button', 'submit')!.fire('click'); await new Promise(r => setTimeout(r, 0)); };
    return { el, input: el.find('input')!, select: el.find('select')!, click };
  };

  it('low (r2): a confirmation seen for 甲 does not carry over to 乙, nor to an edited input', async () => {
    const out: string[] = [];
    const { input, select, click } = modal(async (d, p) => { out.push(`${d}:${p}`); });
    input.value = '/Materials/Project ';
    await click(); // 甲:看到确认提示
    select.value = 'd-2'; select.fire('change');
    await click(); // 切到乙后的第一次点击:只是再次提示,不登记
    expect(out).toEqual([]);
    await click();
    expect(out).toEqual(['d-2:/Materials/Project ']);
    // 输入一变(哪怕又改回同一个值),之前的确认作废
    const again = modal(async (d, p) => { out.push(`${d}:${p}`); });
    again.input.value = '/Materials/Other ';
    await again.click();
    again.input.fire('input');
    await again.click();
    expect(out).toHaveLength(1);
    await again.click();
    expect(out).toEqual(['d-2:/Materials/Project ', 'd-1:/Materials/Other ']);
  });

  it.each([['U+2003 em space', '/Materials/Project\u2003'], ['U+3000', '/Materials/Project\u3000'], ['U+00A0', '/Materials/Project\u00a0']])('low (r2): a trailing %s also asks for confirmation', async (_n, v) => {
    const out: string[] = [];
    const { input, click, el } = modal(async (_d, p) => { out.push(p); });
    input.value = v;
    await click();
    expect(out).toEqual([]);
    expect(el.find('div', 'deal-flow-error')!.text).toContain('⎵');
  });

  it('M2 (r2): pasting clipboard text that contains a line break is refused before the input strips it', () => {
    const { input, el } = modal(async () => undefined);
    for (const raw of ['/Users/x/甲\n/Users/x/乙', '/Users/x/甲\r\n', '/a\rb', '/a\u2028b']) {
      let prevented = false;
      input.fire('paste', { clipboardData: { getData: (t: string) => (t === 'text/plain' ? raw : '') }, preventDefault: () => { prevented = true; } });
      expect(prevented, JSON.stringify(raw)).toBe(true);
      expect(el.find('div', 'deal-flow-error')!.text).toContain('换行');
    }
    let prevented = false;
    input.fire('paste', { clipboardData: { getData: () => '/Users/x/甲' }, preventDefault: () => { prevented = true; } });
    expect(prevented).toBe(false);
  });

  it('M3 (r2): registered paths are shown in a whitespace-preserving element, with trailing whitespace marked', () => {
    const { el, select } = modal(async () => undefined, id => (id === 'd-1' ? '/a/My  Docs' : '/a/My Docs '));
    const hint = el.find('div', 'deal-flow-hint')!;
    expect(hint.cls.split(' ')).toContain('df-path-text');
    expect(hint.text).toContain('/a/My  Docs(');
    select.value = 'd-2'; select.fire('change');
    expect(hint.text).toContain('/a/My Docs ⎵');
    const picker = new OpenFolderModal({} as never, two, 'd-2', () => '/a/My Docs ', async () => undefined);
    picker.open();
    const ph = (picker as unknown as { contentEl: FakeEl }).contentEl.find('div', 'deal-flow-hint')!;
    expect(ph.cls.split(' ')).toContain('df-path-text');
    expect(ph.text).toContain('/a/My Docs ⎵');
  });
});

describe('after registering from the open flow, the auto-open result (r2 low)', () => {
  it('says it was registered and why opening failed, not the pre-registration guidance', () => {
    expect(afterRegisterNotice({ status: 'opened', path: '/a' }).message).toBe('已在 Finder 中打开:/a');
    const gone = afterRegisterNotice({ status: 'unusable', path: '/a', shown: '/a', message: '路径不存在:/a' });
    expect(gone.message).toBe('已登记,自动打开失败:路径不存在:/a。可以重新运行「在 Finder 中打开」。');
    expect(gone.message).not.toContain('请重新选择');
    expect(afterRegisterNotice({ status: 'failed', path: '/a', message: 'Failed to open path' }).message).toContain('自动打开失败:Failed to open path');
  });
});

describe('systemFolderOpener calls shell.openPath and fails readably (audit r1 M8)', () => {
  it('calls openPath (not showItemInFolder) with the path and returns its result', async () => {
    const calls: string[] = [];
    const shell = { openPath: async (p: string) => { calls.push(`openPath:${p}`); return ''; }, showItemInFolder: (p: string) => { calls.push(`show:${p}`); } };
    expect(await makeSystemFolderOpener(() => ({ shell }))('/Users/x/甲')).toBe('');
    expect(calls).toEqual(['openPath:/Users/x/甲']);
  });
  it('rejects with a readable Chinese message when electron or openPath is missing', async () => {
    for (const load of [() => ({}), () => ({ shell: {} }), () => undefined, () => { throw new Error('Cannot find module'); }]) {
      await expect(makeSystemFolderOpener(load)('/a')).rejects.toThrow('无法调用系统的「打开文件夹」');
    }
  });
});

describe('symlinks on the real filesystem (Low)', () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'deal-flow-link-')); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });
  it('refuses a symlink to a plain file and a dangling symlink', async () => {
    const file = join(root, 'a.pdf'); writeFileSync(file, 'x');
    symlinkSync(file, join(root, 'to-file'));
    symlinkSync(join(root, 'nope'), join(root, 'dangling'));
    for (const [name, reason] of [['to-file', '不是一个文件夹'], ['dangling', '路径不存在']] as const) {
      const { fake, deal } = await seed(`default_folder: ${join(root, name)}`);
      const { calls, opener } = recorder('');
      const r = await openDealFolder(fake.app as never, deal.id, systemFolderPort, opener);
      expect(r.status).toBe('unusable');
      if (r.status === 'unusable') expect(r.message).toContain(reason);
      expect(calls).toEqual([]);
    }
  });
});

it('preserves a real directory trailing space through registration and verified opening without invoking Finder', async () => {
  const root=mkdtempSync(join(tmpdir(),'deal-flow-space-'));
  try {
    const folder=join(root,'示例目录 ');mkdirSync(folder);
    const {fake,deal}=await seed();await registerFolder(fake.app as never,deal.id,folder,systemFolderPort);
    expect(fake.store.get(deal.path)).toContain('示例目录 ');
    const before=new Map(fake.store);const {calls,opener}=recorder();
    expect(await openDealFolder(fake.app as never,deal.id,systemFolderPort,opener)).toEqual({status:'opened',path:folder});
    expect(calls).toEqual([folder]);expect(fake.store).toEqual(before);
  } finally {rmSync(root,{recursive:true,force:true});}
});
