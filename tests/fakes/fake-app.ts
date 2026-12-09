import { TFile } from '../mocks/obsidian';

/** 内存版 vault:行为对齐 Obsidian——create 在目标已存在时抛错。 */
export function makeFakeApp(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const folders = new Set<string>();
  /** 磁盘上有、但 Obsidian 不索引的文件(例如 `.DS_Store`):只在 adapter 层可见 */
  const hiddenFiles = new Set<string>();
  /**
   * 「内存文件树滞后」开关(B3 时的假设,C 批诊断证明不是原因;保留它只为确认实现不依赖内存树):打开后,vault.delete(文件) 已从磁盘删掉,但父目录的 children 里仍留着它(ghosts),
   * 直到测试关掉开关。磁盘层(adapter)始终准确。
   */
  const lag = { tree: false };
  const ghosts = new Set<string>();
  /** 与真机(Obsidian 1.15.1)一致:不递归删目录,哪怕是空的,也报 ERR_FS_EISDIR */
  const eisdir = (p: string) => Object.assign(new Error(`ERR_FS_EISDIR Path is a directory: rm returned EISDIR (is a directory) ${p}`), { code: 'ERR_FS_EISDIR' });
  const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
  const directly = (dir: string, all: Iterable<string>) => [...all].filter(p => parentOf(p) === dir);
  const opened: string[] = [];
  /** 打开的文件与打开位置(getLeaf 的参数,如 'tab') */
  const openedIn: Array<[string, unknown]> = [];
  const viewStates: Array<{ type: string; active?: boolean }> = [];
  const leaves: Array<{ viewType?: string }> = [];
  const revealed: unknown[] = [];
  const renamed: Array<[string, string]> = [];
  let layoutCallbacks: Array<() => void> = [];
  const failOn: { rmdir?: (path: string) => Error | undefined; create?: (path: string) => Error | undefined; delete?: (path: string) => Error | undefined; rename?: (path: string) => Error | undefined; process?: (path: string) => Error | undefined } = {};
  const state: { active?: string } = {};
  const files = () => [...store.keys()].map(p => new TFile(p));
  // 与 Obsidian 一致:vault.on('create'|'modify'|'delete'|'rename', cb) 返回引用,offref 取消;自己的写入也会触发事件
  type Handler = (f: { path: string }, oldPath?: string) => void;
  const handlers: Array<{ name: string; cb: Handler; ref: object }> = [];
  const emit = (name: string, path: string, oldPath?: string): void => { for (const h of [...handlers]) if (h.name === name) h.cb({ path }, oldPath); };

  const app = {
    vault: {
      getFiles: () => files(),
      cachedRead: async (f: TFile) => store.get(f.path) ?? '',
      read: async (f: TFile) => store.get(f.path) ?? '',
      create: async (path: string, content: string) => {
        const err = failOn.create?.(path); if (err) throw err;
        if ([...store.keys()].some(k => k.toLowerCase() === path.toLowerCase())) throw new Error('File already exists.');
        store.set(path, content); emit('create', path); return new TFile(path);
      },
      // 与真机一致:新建文件夹也会派发 vault 的 create 事件(参数是 TFolder)
      createFolder: async (path: string) => { folders.add(path); emit('create', path); },
      // 与真机一致:删文件夹时不传 force 一律报 EISDIR(空的也一样);传 force 才连里面一起删
      delete: async (f: TFile, force?: boolean) => {
        const err = failOn.delete?.(f.path); if (err) throw err;
        if (!store.has(f.path) && folders.has(f.path)) {
          const inside = (p: string) => p.startsWith(`${f.path}/`);
          if (!force) throw eisdir(f.path);
          for (const h of [...hiddenFiles]) if (inside(h)) hiddenFiles.delete(h);
          for (const d of [...folders]) if (inside(d)) folders.delete(d);
          for (const k of [...store.keys()]) if (inside(k)) { store.delete(k); emit('delete', k); }
          folders.delete(f.path); emit('delete', f.path); return; // 与真机一致:删文件夹也派发 delete 事件
        }
        store.delete(f.path); if (lag.tree) ghosts.add(f.path); emit('delete', f.path);
      },
      // 与 Obsidian 的 vault.rename 一致:目标已存在时抛错;不更新链接
      rename: async (f: TFile, newPath: string) => {
        const err = failOn.rename?.(f.path); if (err) throw err;
        if ([...store.keys()].some(k => k.toLowerCase() === newPath.toLowerCase() && k !== f.path)) throw new Error('Destination file already exists!');
        const c = store.get(f.path) ?? ''; store.delete(f.path); store.set(newPath, c); renamed.push([f.path, newPath]); emit('rename', newPath, f.path);
      },
      process: async (f: TFile, fn: (c: string) => string) => { const perr = failOn.process?.(f.path); if (perr) throw perr; const next = fn(store.get(f.path) ?? ''); store.set(f.path, next); emit('modify', f.path); return next; },
      getAbstractFileByPath: (path: string) => (store.has(path) ? new TFile(path)
        : folders.has(path) ? { path, children: [...directly(path, store.keys()), ...directly(path, folders), ...(lag.tree ? directly(path, ghosts) : [])].map(p => ({ path: p })) } : null),
      // 磁盘层:与 Obsidian 的 DataAdapter 一致;list 返回 vault 内的完整路径;rmdir 不递归时一律报 EISDIR(真机 1.15.1 实测,空目录也一样)
      adapter: {
        exists: async (p: string) => store.has(p) || folders.has(p) || hiddenFiles.has(p),
        list: async (d: string) => {
          if (!folders.has(d)) throw new Error('ENOENT');
          return { files: [...directly(d, store.keys()), ...directly(d, hiddenFiles)], folders: directly(d, folders) };
        },
        rmdir: async (d: string, recursive: boolean) => {
          const err = failOn.rmdir?.(d); if (err) throw err;
          if (!folders.has(d)) throw new Error('ENOENT');
          const inside = (p: string) => p.startsWith(`${d}/`);
          if (!recursive) throw eisdir(d);
          for (const x of [folders, hiddenFiles]) for (const p of [...x]) if (inside(p)) x.delete(p);
          for (const k of [...store.keys()]) if (inside(k)) store.delete(k);
          folders.delete(d);
        },
      },
      on: (name: string, cb: Handler) => { const ref = {}; handlers.push({ name, cb, ref }); return ref; },
      offref: (ref: object) => { const i = handlers.findIndex(h => h.ref === ref); if (i !== -1) handlers.splice(i, 1); },
    },
    fileManager: {
      // 行为对齐 Obsidian:目标已存在时抛错;成功后原路径消失。链接更新由真 Obsidian 完成,这里只记录调用。
      renameFile: async (f: TFile, newPath: string) => {
        const err = failOn.rename?.(f.path); if (err) throw err;
        if ([...store.keys()].some(k => k.toLowerCase() === newPath.toLowerCase() && k !== f.path)) throw new Error('Destination file already exists!');
        const c = store.get(f.path) ?? ''; store.delete(f.path); store.set(newPath, c); renamed.push([f.path, newPath]); emit('rename', newPath, f.path);
      },
    },
    workspace: {
      onLayoutReady: (cb: () => void) => { layoutCallbacks.push(cb); },
      getActiveFile: () => (state.active ? new TFile(state.active) : null),
      // 标签页:openFile 记录打开的文件;setViewState 记录视图状态,并让 getLeavesOfType 找得到它
      getLeaf: (where?: unknown) => {
        const leaf: { viewType?: string; where?: unknown; app?: unknown; openFile: (f: TFile) => Promise<void>; setViewState: (s: { type: string; active?: boolean }) => Promise<void> } = {
          where,
          openFile: async (f: TFile) => { opened.push(f.path); openedIn.push([f.path, where]); },
          setViewState: async (s: { type: string; active?: boolean }) => { leaf.viewType = s.type; viewStates.push(s); if (!leaves.includes(leaf)) leaves.push(leaf); },
        };
        leaf.app = app;
        return leaf;
      },
      getLeavesOfType: (type: string) => leaves.filter(l => l.viewType === type),
      revealLeaf: async (leaf: unknown) => { revealed.push(leaf); },
    },
  };
  /** 模拟「别处(同步、别的编辑器)」改了文件:写入内容并触发与 Obsidian 一致的事件 */
  const externalWrite = (path: string, content: string): void => { const had = store.has(path); store.set(path, content); emit(had ? 'modify' : 'create', path); };
  const externalDelete = (path: string): void => { store.delete(path); emit('delete', path); };
  return {
    app, store, folders, hiddenFiles, lag, opened, openedIn, viewStates, leaves, revealed, renamed, failOn, state, externalWrite, externalDelete, emit, listenerCount: () => handlers.length,
    runLayoutReady: async () => { const cbs = layoutCallbacks; layoutCallbacks = []; cbs.forEach(c => c()); await new Promise(r => setTimeout(r, 0)); },
  };
}
