import { TFile } from '../mocks/obsidian';

/** 内存版 vault:行为对齐 Obsidian——create 在目标已存在时抛错。 */
export function makeFakeApp(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const folders = new Set<string>();
  const opened: string[] = [];
  let layoutCallbacks: Array<() => void> = [];
  const failOn: { create?: (path: string) => Error | undefined } = {};
  const files = () => [...store.keys()].map(p => new TFile(p));

  const app = {
    vault: {
      getFiles: () => files(),
      cachedRead: async (f: TFile) => store.get(f.path) ?? '',
      create: async (path: string, content: string) => {
        const err = failOn.create?.(path); if (err) throw err;
        if (store.has(path)) throw new Error('File already exists.');
        store.set(path, content); return new TFile(path);
      },
      createFolder: async (path: string) => { folders.add(path); },
      getAbstractFileByPath: (path: string) => (store.has(path) ? new TFile(path) : folders.has(path) ? { path } : null),
    },
    workspace: {
      onLayoutReady: (cb: () => void) => { layoutCallbacks.push(cb); },
      getLeaf: () => ({ openFile: async (f: TFile) => { opened.push(f.path); } }),
    },
  };
  return {
    app, store, folders, opened, failOn,
    runLayoutReady: async () => { const cbs = layoutCallbacks; layoutCallbacks = []; cbs.forEach(c => c()); await new Promise(r => setTimeout(r, 0)); },
  };
}
