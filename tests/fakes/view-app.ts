import { WorkspaceLeaf, type ItemView } from '../mocks/obsidian';
import type { makeFakeApp } from './fake-app';

/** Docked views sit beside the existing note API; this never controls a native app or vault. */
export function attachViewWorkspace(
  fake: ReturnType<typeof makeFakeApp>, views: Map<string, (leaf: WorkspaceLeaf) => ItemView>,
) {
  const original = fake.app.workspace.getLeaf;
  type Leaf = WorkspaceLeaf & {
    view?: ItemView;
    setViewState: (state: { type: string }) => Promise<void>;
    openFile: ReturnType<typeof original>['openFile'];
  };
  const leaves: Leaf[] = [], revealed: Leaf[] = [];
  const workspace = fake.app.workspace as typeof fake.app.workspace & {
    getLeavesOfType: (type: string) => Leaf[];
    revealLeaf: (leaf: Leaf) => Promise<void>;
  };
  workspace.getLeavesOfType = type => leaves.filter(leaf => leaf.view?.getViewType() === type);
  workspace.revealLeaf = async leaf => { revealed.push(leaf); };
  workspace.getLeaf = ((fresh?: boolean | string) => {
    if (!fresh) return original();
    const leaf = new WorkspaceLeaf(fake.app) as Leaf;
    leaf.openFile = file => original().openFile(file);
    leaf.setViewState = async ({ type }) => {
      const factory = views.get(type);
      if (!factory) throw new Error(`View not registered: ${type}`);
      leaf.view = factory(leaf);
      await leaf.view.onOpen();
    };
    leaves.push(leaf);
    return leaf;
  }) as never;
  return { leaves, revealed };
}
