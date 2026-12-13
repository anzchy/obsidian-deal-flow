import { Notice, type App } from 'obsidian';
import { rosterProjects, type RosterProject } from '../core/roster';
import { listDeals } from '../core/deals';
import { listEngagements } from '../core/engagements';
import { parseFunds } from '../core/funds';
import { authorKey } from '../core/weeks';
import { createDealAndOpen, createEngagementAndOpen, localToday, randomHex, saveStageDecision, stageDecisionNotices } from './actions';
import { NewDealModal } from './NewDealModal';
import { NewEngagementModal } from './NewEngagementModal';
import { StageChangeModal } from './StageChangeModal';
import { folderActions } from './folder-actions';
import type { FolderPort } from './folder-port';
import type { FolderOpener } from './open-folder';
import { asFile, readVaultFiles } from './vault-port';
import { serialized } from './lock';

export interface RosterServices {
  load(): Promise<RosterProject[]>;
  openNote(path: string): Promise<void>;
  openFolder(id: string, shown: string | null): Promise<void>;
  newProject(): Promise<void>;
  newEngagement(id: string): Promise<void>;
  changeStage(id: string): Promise<void>;
}

export function rosterServices(
  app: App, port: FolderPort, opener: FolderOpener,
  author: () => Promise<string>, remember: (author: string) => Promise<void>,
  changed: (id?: string) => void | Promise<void>,
): RosterServices {
  return {
    // Wait for an in-flight official write instead of displaying its uncommitted files.
    async load() {
      return serialized(async () => rosterProjects(await readVaultFiles(app, true), localToday()), { allowWhenBlocked: true });
    },
    async openNote(path) {
      const file = asFile(app, path);
      if (!file) throw new Error(`找不到来源笔记:${path}`);
      await app.workspace.getLeaf('tab').openFile(file);
    },
    async openFolder(id, shown) {
      await folderActions(app, port, opener, () => { void changed(id); }).open(id, shown);
    },
    async newProject() {
      const files = await readVaultFiles(app);
      new NewDealModal(app, files, async (name, sector) => {
        const deal = await createDealAndOpen(app, { name, ...(sector ? { sector } : {}) }, randomHex, false);
        await changed(deal.id);
        new Notice(`已新建项目「${deal.name}」`);
      }).open();
    },
    async newEngagement(id) {
      const files = await readVaultFiles(app);
      new NewEngagementModal(app, listDeals(files), parseFunds(files), id, async (dealId, fund) => {
        const result = await createEngagementAndOpen(app, { dealId, fund }, randomHex, localToday(), false);
        for (const warning of result.warnings) new Notice(warning, 15000);
        await changed(dealId);
      }, listEngagements(files)).open();
    },
    async changeStage(id) {
      const files = await readVaultFiles(app, true);
      new StageChangeModal(app, listDeals(files), listEngagements(files), id, await author(), async (engagementId, change, who) => {
        const result = await saveStageDecision(app, { engagementId, change, author: who, day: localToday() });
        try { await remember(authorKey(who)); }
        catch { new Notice('阶段已保存,但未能记住作者。'); }
        for (const notice of stageDecisionNotices(result.summary, result.warnings)) new Notice(notice.message, notice.timeout);
        await changed();
      }).open();
    },
  };
}
