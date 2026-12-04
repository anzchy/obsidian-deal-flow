import { TFile } from '../mocks/obsidian';

/** 内存版 vault:行为对齐 Obsidian——create 在目标已存在时抛错。 */
export function makeFakeApp(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const folders = new Set<string>();
  const opened: string[] = [];
  let layoutCallbacks: Array<() => void> = [];
  const failOn: { create?: (path: string) => Error | undefined; delete?: (path: string) => Error | undefined } = {};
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
      process: async (f: TFile, fn: (c: string) => string) => { const next = fn(store.get(f.path) ?? ''); store.set(f.path, next); return next; },
      getAbstractFileByPath: (path: string) => (store.has(path) ? new TFile(path) : folders.has(path) ? { path } : null),
    },
    workspace: {
      onLayoutReady: (cb: () => void) => { layoutCallbacks.push(cb); },
      getActiveFile: () => (state.active ? new TFile(state.active) : null),
      getLeaf: () => ({ openFile: async (f: TFile) => { opened.push(f.path); } }),
    },
  };
  return {
    app, store, folders, opened, failOn, state,
    runLayoutReady: async () => { const cbs = layoutCallbacks; layoutCallbacks = []; cbs.forEach(c => c()); await new Promise(r => setTimeout(r, 0)); },
  };
}
