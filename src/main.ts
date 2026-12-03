import { Notice, Platform, Plugin, apiVersion } from 'obsidian';
import { MIN_APP_VERSION, versionAtLeast } from './core/version';
import { createDealAndOpen, ensureViews, openLedger } from './shell/actions';
import { NewDealModal } from './shell/NewDealModal';
import { readVaultFiles } from './shell/vault-port';
import { reportErrors } from './shell/report';

export default class DealFlowPlugin extends Plugin {
  override async onload(): Promise<void> {
    if (!Platform.isDesktop) {
      new Notice('Deal Flow 仅支持桌面版 Obsidian。');
      return;
    }
    if (!versionAtLeast(apiVersion, MIN_APP_VERSION)) {
      new Notice(`Deal Flow 需要 Obsidian ${MIN_APP_VERSION} 或更高版本(当前 ${apiVersion}),请先更新 Obsidian。`, 10000);
      return;
    }

    this.addCommand({
      id: 'new-deal',
      name: '新建项目',
      callback: () => reportErrors(async () => {
        const files = await readVaultFiles(this.app);
        new NewDealModal(this.app, files, name => reportErrors(async () => {
          const deal = await createDealAndOpen(this.app, { name });
          new Notice(`已新建项目「${deal.name}」`);
        })).open();
      }),
    });
    this.addCommand({ id: 'open-ledger', name: '打开项目台账', callback: () => reportErrors(() => openLedger(this.app)) });

    this.app.workspace.onLayoutReady(() => { void reportErrors(() => ensureViews(this.app)); });
  }
}
