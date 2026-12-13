import { Notice, type App } from 'obsidian';
import { listDeals } from '../core/deals';
import { listEngagements } from '../core/engagements';
import { registeredFolderText } from '../core/folders';
import { registerFolder } from './actions';
import { FolderModal } from './FolderModal';
import { OpenFolderModal } from './OpenFolderModal';
import { afterRegisterNotice, openDealFolder, openFolderPath, openOutcomeAction, type FolderOpener } from './open-folder';
import type { FolderPort } from './folder-port';
import { readVaultFiles } from './vault-port';

/** Both command and project drawer use the same verified open/reselect flow. */
export function folderActions(app: App, port: FolderPort, opener: FolderOpener, changed: () => void = () => {}) {
  const register = async (id: string, why: string, shown: string | null): Promise<void> => {
    const files = await readVaultFiles(app);
    new FolderModal(app, listDeals(files), id, key => key === id ? shown : registeredFolderText(files.get(listDeals(files).find(d => d.id === key)?.path ?? '') ?? ''), async (selected, raw) => {
      const path = await registerFolder(app, selected, raw, port);
      const name = listDeals(files).find(d => d.id === selected)?.name ?? selected;
      new Notice(`已为「${name}」登记材料夹:${path}`);
      const result = afterRegisterNotice(await openFolderPath(path, port, opener));
      new Notice(result.message, result.timeout); changed();
    }, listEngagements(files), why).open();
  };
  const run = async (id: string, shown?: string | null): Promise<void | (() => void)> => {
    const result = openOutcomeAction(await openDealFolder(app, id, port, opener, shown));
    if (result.kind === 'opened') { new Notice(result.notice); return; }
    return () => { void register(id, result.why, result.shown).catch(e => { new Notice(`未能打开登记材料夹窗口:${e instanceof Error ? e.message : String(e)}`, 10000); }); };
  };
  return {
    async open(id: string, shown?: string | null): Promise<void> { const next = await run(id, shown); if (next) next(); },
    async picker(selected: string | null): Promise<void> {
      const files = await readVaultFiles(app); const deals = listDeals(files);
      new OpenFolderModal(app, deals, selected, id => registeredFolderText(files.get(deals.find(d => d.id === id)?.path ?? '') ?? ''), run, listEngagements(files)).open();
    },
  };
}
