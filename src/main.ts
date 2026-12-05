import { Notice, Platform, Plugin, apiVersion } from 'obsidian';
import { MIN_APP_VERSION, versionAtLeast } from './core/version';
import { dealLabels, listDeals } from './core/deals';
import { parseFunds } from './core/funds';
import { BASE_SPECS, applyRecordChanges, findOutdatedBases, readDismissedBaseVersions, readRecordedBaseVersions, reconcileRecordedVersions } from './core/bases';
import { listEngagements } from './core/engagements';
import { readManagedBases, createDealAndOpen, createEngagementAndOpen, ensureScaffold, localToday, openLedger, previewReport, registerFolder, saveReport, updateBaseWithBackup } from './shell/actions';
import { BaseUpdateModal } from './shell/BaseUpdateModal';
import { getDefaultFolder } from './core/folders';
import { FolderModal } from './shell/FolderModal';
import { ReportModal } from './shell/ReportModal';
import { recoverPending } from './shell/journal';
import { authorKey, mondayOf } from './core/weeks';
import { NewDealModal } from './shell/NewDealModal';
import { DealIdentityModal } from './shell/DealIdentityModal';
import { addAliasToDeal, renameDealNote } from './shell/deal-identity';
import { NewEngagementModal } from './shell/NewEngagementModal';
import { readVaultFiles } from './shell/vault-port';
import { reportErrors } from './shell/report';

export default class DealFlowPlugin extends Plugin {
  private dataChain: Promise<unknown> = Promise.resolve();

  /**
   * 读-改-写插件数据,串行执行:记住作者名与「保留我的版本」都会写同一份数据,
   * 并发时后完成的一方不能覆盖先完成的一方写入的字段。
   */
  private patchData(fn: (prev: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
    const run = async (): Promise<void> => {
      const prev = await this.loadData();
      const base = prev && typeof prev === 'object' && !Array.isArray(prev) ? (prev as Record<string, unknown>) : {};
      await this.saveData(fn(base));
    };
    const next = this.dataChain.then(run, run);
    this.dataChain = next.catch(() => undefined);
    return next;
  }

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
        // 失败要抛给弹窗:弹窗保持打开、输入保留,原因显示在弹窗里。
        new NewDealModal(this.app, files, async (name, sector) => {
          const deal = await createDealAndOpen(this.app, { name, ...(sector ? { sector } : {}) });
          const file = deal.path.replace(/^.*\//, '').replace(/\.md$/, '');
          new Notice(file === deal.name ? `已新建项目「${deal.name}」` : `已新建项目「${deal.name}」(笔记:${file})`);
        }).open();
      }),
    });
    this.addCommand({
      id: 'add-alias',
      name: '为项目添加别名',
      callback: () => reportErrors(async () => {
        const files = await readVaultFiles(this.app);
        const deals = listDeals(files);
        const activePath = this.app.workspace.getActiveFile()?.path;
        const preselect = deals.find(d => d.path === activePath)?.id ?? null;
        new DealIdentityModal(this.app, 'alias', deals, preselect, async (dealId, alias) => {
          const r = await addAliasToDeal(this.app, dealId, alias);
          new Notice(`已为「${r.deal.name}」添加别名「${r.aliases.at(-1)}」`);
        }, listEngagements(files)).open();
      }),
    });
    this.addCommand({
      id: 'rename-deal',
      name: '重命名项目',
      callback: () => reportErrors(async () => {
        const files = await readVaultFiles(this.app);
        const deals = listDeals(files);
        const activePath = this.app.workspace.getActiveFile()?.path;
        const preselect = deals.find(d => d.path === activePath)?.id ?? null;
        new DealIdentityModal(this.app, 'rename', deals, preselect, async (dealId, name) => {
          const p = await renameDealNote(this.app, dealId, name);
          const kept = !p.deal.nameless && p.aliases.some(a => a.trim().toLowerCase() === p.oldName.trim().toLowerCase());
          new Notice(`已把「${p.deal.nameless ? p.deal.path : p.oldName}」改名为「${p.newName}」${kept ? ',旧名保留为别名' : ''}`);
        }, listEngagements(files)).open();
      }),
    });
    this.addCommand({
      id: 'new-engagement',
      name: '新建跟进',
      callback: () => reportErrors(async () => {
        await ensureScaffold(this.app);
        const files = await readVaultFiles(this.app);
        const deals = listDeals(files);
        const activePath = this.app.workspace.getActiveFile()?.path;
        const preselect = deals.find(d => d.path === activePath)?.id ?? null;
        new NewEngagementModal(this.app, deals, parseFunds(files), preselect, async (dealId, fund) => {
          const { engagement } = await createEngagementAndOpen(this.app, { dealId, fund });
          new Notice(`已为「${dealLabels(deals)[dealId] ?? dealId}」新建跟进:${engagement.fund} · ${engagement.stage ?? '线索'}`);
        }, listEngagements(files)).open();
      }),
    });
    this.addCommand({
      id: 'register-folder',
      name: '登记材料夹',
      callback: () => reportErrors(async () => {
        const files = await readVaultFiles(this.app);
        const deals = listDeals(files);
        const activePath = this.app.workspace.getActiveFile()?.path;
        const preselect = deals.find(d => d.path === activePath)?.id ?? null;
        const current = (id: string): string | null => {
          const d = deals.find(x => x.id === id);
          return d ? getDefaultFolder(files.get(d.path) ?? '') : null;
        };
        new FolderModal(this.app, deals, preselect, current, async (dealId, path) => {
          const saved = await registerFolder(this.app, dealId, path);
          new Notice(`已为「${dealLabels(deals)[dealId] ?? dealId}」登记材料夹:${saved}`);
        }, listEngagements(files)).open();
      }),
    });
    this.addCommand({
      id: 'write-report',
      name: '写周报',
      callback: () => reportErrors(async () => {
        await ensureScaffold(this.app);
        const files = await readVaultFiles(this.app, true);
        const today = localToday();
        const week = mondayOf(today);
        const remembered = ((await this.loadData()) as { author?: string } | null)?.author ?? '';
        new ReportModal(this.app, listDeals(files), week, today, remembered,
          (rows, author) => previewReport(this.app, { author, week, rows }),
          async (rows, author) => {
            // 不经过 reportErrors:失败要抛给弹窗,弹窗保持打开、草稿保留。
            const { plan, path } = await saveReport(this.app, { author, week, rows });
            try {
              await this.patchData(base => ({ ...base, author: authorKey(author) }));
            } catch {
              new Notice('周报已保存,但未能记住作者名,下次需要重新填写。');
            }
            new Notice(`已保存周报:${plan.add.length} 条事件(${path})`);
          },
          listEngagements(files),
        ).open();
      }),
    });
    this.addCommand({ id: 'open-ledger', name: '打开项目台账', callback: () => reportErrors(() => openLedger(this.app)) });

    this.app.workspace.onLayoutReady(() => {
      void reportErrors(async () => {
        const n = await recoverPending(this.app);
        if (n > 0) new Notice(`上次保存周报时中断,已回滚 ${n} 个未完成的文件,请重新保存。`, 10000);
        await ensureScaffold(this.app);
        const files = await readManagedBases(this.app);
        const data = await this.loadData();
        // 让记录跟上磁盘上能确认的事实。Obsidian 的 Bases 编辑器重写文件时会丢掉首行标记(真机验收 B9),
        // 有了记录,标记丢了也不会被误判成旧版本。记录失败不阻塞启动,只影响标记丢失后的识别。
        let recorded = readRecordedBaseVersions(data);
        const changes = reconcileRecordedVersions(files, recorded);
        if (Object.keys(changes.set).length > 0 || changes.clear.length > 0) {
          try {
            await this.patchData(b => ({ ...b, baseVersions: applyRecordChanges(readRecordedBaseVersions(b), changes) }));
            recorded = applyRecordChanges(recorded, changes);
          } catch { /* 见上 */ }
        }
        const updates = findOutdatedBases(files, readDismissedBaseVersions(data), BASE_SPECS, recorded);
        if (updates.length > 0) {
          new BaseUpdateModal(
            this.app,
            updates,
            async u => {
              const done = await updateBaseWithBackup(this.app, u.path, u.latestContent, u.currentContent);
              // 更新成功:记下新版本(失败也不影响已经写好的文件,文件首行本来就有标记)
              try { await this.patchData(b => ({ ...b, baseVersions: { ...readRecordedBaseVersions(b), [u.path]: u.latestVersion } })); } catch { /* 见上 */ }
              return done;
            },
            u => this.patchData(base => ({
              ...base,
              dismissedBaseVersions: { ...readDismissedBaseVersions(base), [u.path]: u.latestVersion },
            })),
          ).open();
        }
      });
    });
  }
}
