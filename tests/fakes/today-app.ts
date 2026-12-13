import { makeFakeApp } from './fake-app';
import type { ItemView, WorkspaceLeaf } from '../mocks/obsidian';

/** Wrap the existing vault fake without changing its persistence semantics. */
export function makeTodayApp() {
  const fake = makeFakeApp();
  let factories = new Map<string, (leaf: WorkspaceLeaf) => ItemView>();
  const leaves: Array<{ app: unknown; view?: ItemView; type: string; setViewState(state: { type: string }): Promise<void>; openFile: (file: { path: string }) => Promise<void> }> = [];
  let app: unknown;
  const createLeaf = (type = 'existing') => {
    const leaf = {
      app, type, view: undefined as ItemView | undefined,
      async setViewState(state: { type: string }) {
        const factory = factories.get(state.type);
        if (!factory) throw new Error('view not registered');
        leaf.type = state.type;
        leaf.view = factory(leaf as unknown as WorkspaceLeaf);
        await leaf.view.onOpen();
      },
      async openFile(file: { path: string }) { fake.opened.push(file.path); },
    };
    leaves.push(leaf);
    return leaf;
  };
  app = {
    ...fake.app,
    workspace: {
      ...fake.app.workspace,
      getLeavesOfType: (type: string) => leaves.filter(leaf => leaf.type === type),
      getLeaf: (fresh: boolean | string = false) => fresh ? createLeaf() : leaves[0]!,
      revealLeaf: async () => undefined,
    },
  };
  const original = createLeaf();
  return {
    ...fake, app, leaves, original,
    bindViews: (views: typeof factories) => { factories = views; },
    close: async () => { for (const leaf of leaves) await leaf.view?.onClose(); },
  };
}
