import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, statSync, readdirSync, rmSync, utimesSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen, ensureScaffold, registerFolder } from '../../src/shell/actions';
import { systemFolderPort, type FolderPort } from '../../src/shell/folder-port';
import { FolderError } from '../../src/core/folders';
import { openDealFolder, openOutcomeAction, type FolderOpener } from '../../src/shell/open-folder';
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
    expect(await openDealFolder(fake.app as never, deal.id, okPort, opener)).toEqual({ status: 'unregistered' });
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
    expect(await openDealFolder(fake.app as never, deal.id, missing, opener)).toEqual({ status: 'unusable', path: '/Users/x/材料/已移走', message: '路径不存在:/Users/x/材料/已移走' });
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
    const a = openOutcomeAction({ status: 'unregistered' });
    expect(a.kind).toBe('reselect');
    if (a.kind === 'reselect') expect(a.why).toContain('还没有登记');
  });
  it('offers to choose again when the path is unusable, keeping the reason', () => {
    const a = openOutcomeAction({ status: 'unusable', path: '/x', message: '路径不存在:/x' });
    expect(a.kind).toBe('reselect');
    if (a.kind === 'reselect') { expect(a.why).toContain('路径不存在:/x'); expect(a.why).toContain('重新选择'); expect(a.why).not.toContain('。。'); }
    const b = openOutcomeAction({ status: 'unusable', path: '/x', message: '没有权限访问这个路径:/x。请授权。' });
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
  const tick = () => new Promise(r => setTimeout(r, 0));
  const boot = async (folderLine: string, portOk: (p: string) => boolean) => {
    const { default: DealFlowPlugin } = await import('../../src/main');
    const { Modal, Notice } = await import('../mocks/obsidian');
    Notice.reset();
    const { fake, deal } = await seed(folderLine);
    const plugin = new DealFlowPlugin(fake.app as never, {} as never);
    const opened: string[] = [];
    plugin.folderOpener = async p => { opened.push(p); return ''; };
    plugin.folderPort = { assertDirectory: p => { if (!portOk(p)) throw new FolderError(`路径不存在:${p}`); } };
    await plugin.onload();
    const cmd = (plugin as unknown as { commands: Array<{ id: string; callback: () => Promise<void> }> }).commands.find(c => c.id === 'open-folder')!;
    const lastModal = () => Modal.instances.at(-1) as unknown as { contentEl: FakeEl; opened: boolean };
    return { fake, deal, plugin, opened, cmd, lastModal, notices: () => Notice.messages.join('\n') };
  };

  it('preselects the open project page and opens its folder directly', async () => {
    const { deal, opened, cmd, lastModal, notices } = await boot('default_folder: /Users/x/材料/示例项目甲', () => true);
    await cmd.callback();
    const picker = lastModal();
    expect(picker).toBeInstanceOf(OpenFolderModal);
    expect(picker.contentEl.find('select')!.value).toBe(deal.id);
    picker.contentEl.find('button', 'submit')!.fire('click'); await tick();
    expect(opened).toEqual(['/Users/x/材料/示例项目甲']);
    expect(notices()).toContain('已在 Finder 中打开:/Users/x/材料/示例项目甲');
  });

  it('when the folder was moved away: explains, lets the user choose again, records it and opens the new one', async () => {
    const { fake, deal, opened, cmd, lastModal } = await boot('default_folder: /Users/x/材料/已移走', p => p !== '/Users/x/材料/已移走');
    await cmd.callback();
    const picker = lastModal();
    picker.contentEl.find('button', 'submit')!.fire('click'); await tick();
    expect(picker.opened).toBe(false);
    const again = lastModal();
    expect(again).toBeInstanceOf(FolderModal);
    expect(again.opened).toBe(true);
    expect(again.contentEl.find('div', 'deal-flow-error')!.text).toContain('路径不存在:/Users/x/材料/已移走');
    expect(opened).toEqual([]);
    again.contentEl.find('input')!.value = '/Users/x/材料/新位置';
    again.contentEl.find('button', 'submit')!.fire('click'); await tick(); await tick();
    expect(fake.store.get(deal.path)).toContain('default_folder: /Users/x/材料/新位置');
    expect(opened).toEqual(['/Users/x/材料/新位置']);
  });

  it('when Finder returns an error string the picker stays open with that text and nothing is written', async () => {
    const { fake, plugin, cmd, lastModal, notices } = await boot('default_folder: /Users/x/材料/示例项目甲', () => true);
    plugin.folderOpener = async () => 'Failed to open path';
    const before = snapshotStore(fake.store);
    await cmd.callback();
    const picker = lastModal();
    picker.contentEl.find('button', 'submit')!.fire('click'); await tick();
    expect(picker.opened).toBe(true);
    expect(picker.contentEl.find('div', 'deal-flow-error')!.text).toContain('Failed to open path');
    expect(notices()).not.toContain('已在 Finder 中打开');
    expect(fake.store).toEqual(before);
  });
});
