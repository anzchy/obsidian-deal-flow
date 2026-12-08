import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, statSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen, ensureScaffold, registerFolder } from '../../src/shell/actions';
import { systemFolderPort, makeFolderPort, type FolderPort } from '../../src/shell/folder-port';
import { getDefaultFolder } from '../../src/core/folders';
import { FolderModal } from '../../src/shell/FolderModal';
import { FolderError } from '../../src/core/folders';
import type { FakeEl } from '../mocks/obsidian';

const seed = async () => {
  const fake = makeFakeApp();
  await ensureScaffold(fake.app as never);
  const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  return { fake, deal };
};
const okPort: FolderPort = { assertDirectory: () => undefined };

describe('registerFolder', () => {
  it('records the path on the project note, replacing any earlier value', async () => {
    const { fake, deal } = await seed();
    await registerFolder(fake.app as never, deal.id, '/Users/x/材料/甲/', okPort);
    expect(getDefaultFolder(fake.store.get(deal.path)!)).toBe('/Users/x/材料/甲');
    await registerFolder(fake.app as never, deal.id, '/Users/x/材料/新', okPort);
    expect(getDefaultFolder(fake.store.get(deal.path)!)).toBe('/Users/x/材料/新');
    expect(fake.store.get(deal.path)!.match(/default_folder:/g)).toHaveLength(1);
  });

  it('rejects a path that is not an existing directory and changes nothing', async () => {
    const { fake, deal } = await seed();
    const before = fake.store.get(deal.path);
    const missing: FolderPort = { assertDirectory: p => { throw new FolderError(`路径不存在:${p}`); } };
    await expect(registerFolder(fake.app as never, deal.id, '/no/such/dir', missing)).rejects.toThrow('路径不存在');
    expect(fake.store.get(deal.path)).toBe(before);
  });

  it('rejects relative paths and unknown projects before touching anything', async () => {
    const { fake, deal } = await seed();
    await expect(registerFolder(fake.app as never, deal.id, 'relative', okPort)).rejects.toThrow('绝对路径');
    await expect(registerFolder(fake.app as never, 'd-nope', '/a/b', okPort)).rejects.toThrow('找不到这个项目');
  });

  // Codex r2 H1–H3:白名单之外的属性区写法,登记被拒绝,项目笔记在磁盘上逐字节不变
  it.each([
    ['H1 block list with a user comment between items', (c: string) => c.replace(/^---\n/, '---\ndefault_folder:\n  - /Users/x/旧甲\n  # 用户的注释\n  - /Users/x/旧乙\n')],
    ['H1 block scalar holding only indented # text', (c: string) => c.replace(/^---\n/, '---\ndefault_folder: |\n  # 这一行是值,不是注释\n')],
    ['H2 quoted key with an escape', (c: string) => c.replace(/^---\n/, '---\n"default\\u005ffolder": /Users/x/旧\n')],
    ['H2 explicit key', (c: string) => c.replace(/^---\n/, '---\n? default_folder\n: /Users/x/旧\n')],
    ['H3 bare CR inside CRLF', (c: string) => c.replace(/^---\n/, '---\ndefault_folder: /Users/x/旧\rowner: 甲\n').replace(/\n/g, '\r\n')],
  ])('%s: refused, note unchanged byte for byte', async (_n, mutate) => {
    const { fake, deal } = await seed();
    fake.store.set(deal.path, mutate(fake.store.get(deal.path)!));
    const before = fake.store.get(deal.path)!;
    await expect(registerFolder(fake.app as never, deal.id, '/Users/x/新', okPort)).rejects.toThrow(/请在 Obsidian 里直接改 default_folder/);
    expect(fake.store.get(deal.path)).toBe(before);
  });
});

describe('FOLD-04: the material folder is never modified (real filesystem)', () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'deal-flow-test-')); });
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

  it('leaves names, sizes and modification times unchanged', async () => {
    const folder = join(root, '示例项目甲');
    mkdirSync(join(folder, '接触材料'), { recursive: true });
    writeFileSync(join(folder, '接触材料', 'readme.txt'), '虚构示例');
    utimesSync(join(folder, '接触材料', 'readme.txt'), 1_700_000_000, 1_700_000_000);
    const before = snapshot(root);
    const { fake, deal } = await seed();
    await registerFolder(fake.app as never, deal.id, folder, systemFolderPort);
    expect(snapshot(root)).toEqual(before);
    expect(getDefaultFolder(fake.store.get(deal.path)!)).toBe(folder);
  });

  it('the system port refuses a missing path and a plain file', () => {
    const file = join(root, 'a.txt'); writeFileSync(file, 'x');
    expect(() => systemFolderPort.assertDirectory(join(root, 'nope'))).toThrow('路径不存在');
    expect(() => systemFolderPort.assertDirectory(file)).toThrow('不是一个文件夹');
    expect(() => systemFolderPort.assertDirectory(root)).not.toThrow();
  });
});

describe('FolderModal', () => {
  const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }, { id: 'd-2', name: '示例项目乙', aliases: [], path: '项目/乙.md' }];
  const open = (pre: string | null, cur: Record<string, string>, out: Array<[string, string]>) => {
    const m = new FolderModal({} as never, deals, pre, id => cur[id] ?? null, async (d, p) => { out.push([d, p]); });
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    return { el, select: el.find('select')!, input: el.find('input')!, hint: el.find('div', 'deal-flow-hint')!, button: el.find('button', 'submit')! };
  };
  it('preselects the open project, shows the current path, and submits', async () => {
    const out: Array<[string, string]> = [];
    const { select, input, hint, button } = open('d-2', { 'd-2': '/old/path' }, out);
    expect(select.value).toBe('d-2'); expect(hint.text).toContain('/old/path');
    input.value = '/new/path'; button.fire('click'); await new Promise(r => setTimeout(r, 0));
    expect(out).toEqual([['d-2', '/new/path']]);
  });
  it('keeps the dialog open with the typed path and shows why when registering fails (audit #11)', async () => {
    const m = new FolderModal({} as never, deals, 'd-1', () => null, async () => { throw new Error('路径不存在:/x'); });
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    el.find('input')!.value = '/x'; el.find('button', 'submit')!.fire('click'); await new Promise(r => setTimeout(r, 0));
    expect((m as unknown as { opened: boolean }).opened).toBe(true);
    expect(el.find('div', 'deal-flow-error')!.text).toBe('路径不存在:/x');
    expect(el.find('input')!.value).toBe('/x');
  });
  it('closes only after a successful registration', async () => {
    const out: string[] = [];
    const m = new FolderModal({} as never, deals, 'd-1', () => null, async (_d, p) => { out.push(p); });
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    el.find('input')!.value = '/ok'; el.find('button', 'submit')!.fire('click'); await new Promise(r => setTimeout(r, 0));
    expect(out).toEqual(['/ok']); expect((m as unknown as { opened: boolean }).opened).toBe(false);
  });
  it('states that nothing in the folder will be changed', () => {
    expect(open(null, {}, []).hint.text).toContain('不会复制、移动或修改');
  });
});

describe('systemFolderPort reports the real reason (audit #9)', () => {
  const err = (code: string) => Object.assign(new Error(code), { code });
  it('says "not found" only for ENOENT', () => {
    expect(() => makeFolderPort(() => { throw err('ENOENT'); }).assertDirectory('/x')).toThrow('路径不存在');
  });
  it('reports a permission problem as such instead of calling the path missing', () => {
    for (const code of ['EACCES', 'EPERM']) {
      expect(() => makeFolderPort(() => { throw err(code); }).assertDirectory('/x')).toThrow('没有权限');
    }
  });
  it('reports any other system error with its code', () => {
    expect(() => makeFolderPort(() => { throw err('EIO'); }).assertDirectory('/x')).toThrow('EIO');
  });
});

describe('FolderModal with same-name projects', () => {
  it('labels same-name projects differently and says when nothing is registered yet', () => {
    const dup = [
      { id: 'd-1aaaaaaa', name: '示例项目庚', aliases: [], path: '项目/示例项目庚.md' },
      { id: 'd-2bbbbbbb', name: '示例项目庚', aliases: [], path: '项目/示例项目庚 (2).md' },
    ];
    const m = new FolderModal({} as never, dup, null, () => null, async () => undefined);
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    const opts = el.find('select')!.children;
    expect(new Set(opts.map(o => o.text)).size).toBe(2);
    expect(el.find('div', 'deal-flow-hint')!.text).toContain('还没有登记');
  });
});

describe('FolderModal submits the chosen same-name project (audit low)', () => {
  const dup = [
    { id: 'd-1aaaaaaa', name: '示例项目庚', aliases: [], path: '项目/示例项目庚.md' },
    { id: 'd-2bbbbbbb', name: '示例项目庚', aliases: [], path: '项目/示例项目庚 (2).md' },
  ];
  it('keeps full deal ids as option values, updates the hint on switch, and submits the selected id', async () => {
    const out: Array<[string, string]> = [];
    const current = (id: string) => (id === 'd-2bbbbbbb' ? '/已登记/路径' : null);
    const m = new FolderModal({} as never, dup, 'd-1aaaaaaa', current, async (d, p) => { out.push([d, p]); });
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    const sel = el.find('select')!;
    expect(sel.children.map(o => o.value)).toEqual(['d-1aaaaaaa', 'd-2bbbbbbb']);
    expect(sel.value).toBe('d-1aaaaaaa');
    expect(el.find('div', 'deal-flow-hint')!.text).toContain('还没有登记');
    sel.value = 'd-2bbbbbbb'; sel.fire('change');
    expect(el.find('div', 'deal-flow-hint')!.text).toContain('/已登记/路径');
    el.find('input')!.value = '/新路径'; el.find('button', 'submit')!.fire('click'); await new Promise(r => setTimeout(r, 0));
    expect(out).toEqual([['d-2bbbbbbb', '/新路径']]);
  });
});
