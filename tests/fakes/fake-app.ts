import { TFile } from '../mocks/obsidian';

/** 内存版 vault:行为对齐 Obsidian——create 在目标已存在时抛错。 */
export function makeFakeApp(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const folders = new Set<string>();
  const opened: string[] = [];
  const renamed: Array<[string, string]> = [];
  let layoutCallbacks: Array<() => void> = [];
  const failOn: { create?: (path: string) => Error | undefined; delete?: (path: string) => Error | undefined; rename?: (path: string) => Error | undefined; process?: (path: string) => Error | undefined } = {};
  const state: { active?: string } = {};
  const files = () => [...store.keys()].map(p => new TFile(p));

  const app = {
    vault: {
      getFiles: () => files(),
      cachedRead: async (f: TFile) => store.get(f.path) ?? '',
      read: async (f: TFile) => store.get(f.path) ?? '',
      create: async (path: string, content: string) => {
        const err = failOn.create?.(path); if (err) throw err;
        if ([...store.keys()].some(k => k.toLowerCase() === path.toLowerCase())) throw new Error('File already exists.');
        store.set(path, content); return new TFile(path);
      },
      createFolder: async (path: string) => { folders.add(path); },
      delete: async (f: TFile) => { const err = failOn.delete?.(f.path); if (err) throw err; store.delete(f.path); },
      process: async (f: TFile, fn: (c: string) => string) => { const perr = failOn.process?.(f.path); if (perr) throw perr; const next = fn(store.get(f.path) ?? ''); store.set(f.path, next); return next; },
      getAbstractFileByPath: (path: string) => (store.has(path) ? new TFile(path) : folders.has(path) ? { path } : null),
    },
    fileManager: {
      // 行为对齐 Obsidian:目标已存在时抛错;成功后原路径消失。链接更新由真 Obsidian 完成,这里只记录调用。
      renameFile: async (f: TFile, newPath: string) => {
        const err = failOn.rename?.(f.path); if (err) throw err;
        if ([...store.keys()].some(k => k.toLowerCase() === newPath.toLowerCase() && k !== f.path)) throw new Error('Destination file already exists!');
        const c = store.get(f.path) ?? ''; store.delete(f.path); store.set(newPath, c); renamed.push([f.path, newPath]);
      },
    },
    workspace: {
      onLayoutReady: (cb: () => void) => { layoutCallbacks.push(cb); },
      getActiveFile: () => (state.active ? new TFile(state.active) : null),
      getLeaf: () => ({ openFile: async (f: TFile) => { opened.push(f.path); } }),
    },
  };
  return {
    app, store, folders, opened, renamed, failOn, state,
    runLayoutReady: async () => { const cbs = layoutCallbacks; layoutCallbacks = []; cbs.forEach(c => c()); await new Promise(r => setTimeout(r, 0)); },
  };
}
