import { installLocalMcp } from './shell/mcp/install';
import { RollupView, ROLLUP_VIEW_TYPE, openRollup } from './shell/RollupView';
import { rollupSource } from './shell/rollup-source';
import { RosterView, openRoster, ROSTER_VIEW } from './shell/RosterView';
import { rosterServices } from './shell/roster-actions';
import { folderActions } from './shell/folder-actions';
import { systemFolderOpener, type FolderOpener } from './shell/open-folder';
import { systemFolderPort, type FolderPort } from './shell/folder-port';

import { TodayView, TODAY_VIEW, openToday } from './shell/TodayView';
import { Notice, Platform, Plugin, apiVersion } from 'obsidian';
import { MIN_APP_VERSION, versionAtLeast } from './core/version';
import { dealLabels, listDeals } from './core/deals';
import { parseFunds } from './core/funds';
import { BASE_SPECS, BOARD_BASE_PATH, ENDED_BASE_PATH, REPORTS_BASE_PATH, STALE_BASE_PATH, applyRecordChanges, findOutdatedBases, readDismissedBaseVersions, readRecordedBaseVersions, reconcileRecordedVersions } from './core/bases';
import { listEngagements } from './core/engagements';
import { describeRebuild, loadSavedReport, openBase, readManagedBases, rebuildActivity, createDealAndOpen, createEngagementAndOpen, ensureScaffold, localToday, openLedger, previewReport, registerFolder, saveReport, saveStageDecision, stageDecisionNotices, acceptStageBaseline, updateBaseWithBackup } from './shell/actions';
import { StageChangeModal } from './shell/StageChangeModal';
import { BaselineModal } from './shell/BaselineModal';
import { baselineCandidates, findStageViolations, type StageViolation } from './core/stages';
import { describeDealNoteProblems, findDealNoteProblems } from './core/deal-notes';
import { BaseUpdateModal } from './shell/BaseUpdateModal';
import { getDefaultFolder } from './core/folders';
import { FolderModal } from './shell/FolderModal';
import { ReportModal } from './shell/ReportModal';
import { CaptureModal } from './shell/CaptureModal';
import { saveCapture } from './shell/capture';
import { recoverPending } from './shell/journal';
import { authorKey, mondayOf } from './core/weeks';
import { NewDealModal } from './shell/NewDealModal';
import { DealIdentityModal } from './shell/DealIdentityModal';
import { addAliasToDeal, renameDealNote } from './shell/deal-identity';
import { NewEngagementModal } from './shell/NewEngagementModal';
import { readStageFiles, readVaultFiles } from './shell/vault-port';
import { reportErrors } from './shell/report';
import { WritesPausedError } from './shell/lock';
import { AiWorkbenchView, AI_WORKBENCH_VIEW, openWorkbench } from './ai/AiWorkbenchView';
import type { ReportSeed } from './ai/seed';
import { normalizeAiSettings } from './ai/settings';
import type { SecretStorageLike } from './ai/secrets';

export default class DealFlowPlugin extends Plugin {
  folderPort: FolderPort = systemFolderPort;
  folderOpener: FolderOpener = systemFolderOpener;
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

    installLocalMcp(this);
    this.registerView(ROSTER_VIEW, leaf => {
      let view: RosterView;
      view = new RosterView(leaf, rosterServices(this.app, this.folderPort, this.folderOpener,
        async () => ((await this.loadData()) as { author?: string } | null)?.author ?? '',
        author => this.patchData(base => ({ ...base, author })), id => view.refresh(id)));
      return view;
    });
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
          const { engagement, warnings } = await createEngagementAndOpen(this.app, { dealId, fund });
          new Notice(`已为「${dealLabels(deals)[dealId] ?? dealId}」新建跟进:${engagement.fund} · ${engagement.stage ?? '线索'}`);
          for (const w of warnings) new Notice(w, 15000);
        }, listEngagements(files)).open();
      }),
    });
    this.addCommand({
      id: 'open-folder', name: '在 Finder 中打开',
      callback: () => reportErrors(async () => {
        const files = await readVaultFiles(this.app);
        const selected = listDeals(files).find(d => d.path === this.app.workspace.getActiveFile()?.path)?.id ?? null;
        await folderActions(this.app, this.folderPort, this.folderOpener).picker(selected);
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
    const quickCapture = (openAfterSave = true) => reportErrors(async () => {
        await ensureScaffold(this.app);
        const files = await readVaultFiles(this.app, true);
        const deals = listDeals(files);
        const activePath = this.app.workspace.getActiveFile()?.path;
        const selected = deals.find(d => d.path === activePath)?.id ?? null;
        const remembered = ((await this.loadData()) as { author?: string } | null)?.author ?? '';
        new CaptureModal(this.app, deals, listEngagements(files), files, selected, localToday(), remembered, async (row, author, base) => {
          const { warnings } = await saveCapture(this.app, author, row, base, { openNote: openAfterSave });
          try { await this.patchData(base => ({ ...base, author: authorKey(author) })); }
          catch { new Notice('记录已保存,但未能记住作者名。'); }
          for (const w of warnings) new Notice(w, 15000);
        }).open();
    });
    this.addCommand({ id: 'quick-capture', name: '快速记录', callback: () => quickCapture() });
    const writeReport = (seeded?: { author: string; week: string; seed: ReportSeed }) => reportErrors(async () => {
        await ensureScaffold(this.app);
        const files = await readVaultFiles(this.app, true);
        const today = localToday();
        const week = seeded?.week ?? mondayOf(today);
        const remembered = seeded?.author ?? ((await this.loadData()) as { author?: string } | null)?.author ?? '';
        new ReportModal(this.app, listDeals(files), week, today, remembered,
          (rows, author, extra) => previewReport(this.app, { author, week: extra.week, rows, affairs: extra.affairs, ...(extra.base ? { base: extra.base } : {}) }),
          async (rows, author, extra) => {
            // 不经过 reportErrors:失败要抛给弹窗,弹窗保持打开、草稿保留。
            const { plan, path, warnings } = await saveReport(this.app, {
              author, week: extra.week, rows, affairs: extra.affairs,
              ...(extra.base ? { base: extra.base } : {}), ...(extra.confirmedRemovals ? { confirmedRemovals: extra.confirmedRemovals } : {}),
            });
            if (!plan.noop) { // 没有任何改动:什么都不写,连插件数据也不动
              try {
                await this.patchData(base => ({ ...base, author: authorKey(author) }));
              } catch {
                new Notice('周报已保存,但未能记住作者名,下次需要重新填写。');
              }
            }
            for (const w of warnings) new Notice(w, 15000);
            const stage = plan.changes?.length ? `;已更新跟进阶段:${plan.changes.join(';')}` : '';
            if (plan.noop) new Notice(`周报没有改动,未写入任何文件(${path})`);
            else if (!extra.base) new Notice(`已保存周报:${plan.add.length} 条事件(${path})${stage}`);
            else new Notice(`已保存周报(${path}):新增 ${plan.add.length} 条、改动 ${plan.update?.length ?? 0} 条、移除 ${plan.remove.length} 条事件${stage}`);
          },
          listEngagements(files),
          (author, selectedWeek) => loadSavedReport(this.app, author, selectedWeek),
          undefined, files, seeded?.seed,
        ).open();
    });
    this.addCommand({ id: 'write-report', name: '写周报', callback: () => writeReport() });
    this.registerView(ROLLUP_VIEW_TYPE, leaf => new RollupView(leaf, rollupSource(this.app)));
    const showRollup = () => reportErrors(() => openRollup(this.app));
    this.addCommand({ id: 'open-rollup', name: '打开例会汇总', callback: showRollup });
    this.registerView(TODAY_VIEW, leaf => new TodayView(leaf, {
      getAuthor: async () => ((await this.loadData()) as { author?: string } | null)?.author ?? '',
      onQuick: () => quickCapture(false),
      onProjects: () => reportErrors(() => openRoster(this.app)),
      onReport: () => writeReport(),
      onMeeting: showRollup,
      onAi: () => showAi(),
    }));
    const showToday = () => reportErrors(() => openToday(this.app));
    this.addCommand({ id: 'open-today', name: '打开今日工作台', callback: showToday });
    this.addRibbonIcon('calendar-check', '打开今日工作台', () => { void showToday(); });
    this.registerView(AI_WORKBENCH_VIEW, leaf => new AiWorkbenchView(leaf, {
      getAuthor: async () => ((await this.loadData()) as { author?: string } | null)?.author ?? '',
      readDeals: async () => listDeals(await readVaultFiles(this.app, true)),
      openReport: (author, week, seed) => writeReport({ author, week, seed }),
      loadAi: async () => normalizeAiSettings(((await this.loadData()) as { ai?: unknown } | null)?.ai),
      saveAi: ai => this.patchData(base => ({ ...base, ai })),
      secrets: (this.app as unknown as { secretStorage?: SecretStorageLike }).secretStorage,
    }));
    const showAi = () => reportErrors(() => openWorkbench(this.app));
    this.addCommand({ id: 'open-ai-workbench', name: '打开 AI 工作台', callback: showAi });
    this.addCommand({
      id: 'change-stage',
      name: '更改跟进阶段',
      callback: () => reportErrors(async () => {
        await ensureScaffold(this.app);
        const files = await readVaultFiles(this.app, true);
        const deals = listDeals(files);
        const engagements = listEngagements(files);
        // 当前打开的是跟进笔记就选中它;是项目页且只有一条进行中的跟进也自动选中
        const activePath = this.app.workspace.getActiveFile()?.path;
        const active = engagements.find(e => e.path === activePath)
          ?? (() => { const d = deals.find(x => x.path === activePath); const live = d ? engagements.filter(e => e.dealId === d.id && e.outcome === null) : []; return live.length === 1 ? live[0] : undefined; })();
        const remembered = ((await this.loadData()) as { author?: string } | null)?.author ?? '';
        new StageChangeModal(this.app, deals, engagements, active?.id ?? null, remembered, async (engagementId, change, author) => {
          // 不经过 reportErrors:失败要抛给弹窗,弹窗保持打开、输入保留。
          const { summary, warnings } = await saveStageDecision(this.app, { engagementId, change, author, day: localToday() });
          try { await this.patchData(base => ({ ...base, author: authorKey(author) })); } catch { /* 记不住作者名不影响已保存的变更 */ }
          for (const n of stageDecisionNotices(summary, warnings)) new Notice(n.message, n.timeout);
        }).open();
      }),
    });
    this.addCommand({
      id: 'check-stages',
      name: '检查跟进数据',
      callback: () => reportErrors(async () => {
        const files = await readStageFiles(this.app);
        const v = findStageViolations(files);
        const notes = findDealNoteProblems(files); // 手工改过的项目笔记(DATA-03)
        if (v.length === 0 && notes.length === 0) { new Notice('跟进数据一致:每条跟进的阶段与结局都能由决策事件解释;项目笔记的属性都能读懂。', 5000); return; }
        if (v.length > 0) new Notice(describeViolations(v, 8), 15000);
        if (notes.length > 0) new Notice(describeDealNoteProblems(notes, 8), 15000);
      }),
    });
    this.addCommand({
      id: 'accept-baseline',
      name: '把跟进的当前状态记作起点',
      callback: () => reportErrors(async () => {
        const items = baselineCandidates(await readStageFiles(this.app));
        new BaselineModal(this.app, items, async shown => {
          // 不经过 reportErrors:失败要抛给弹窗,弹窗保持打开。
          const n = await acceptStageBaseline(this.app, shown);
          new Notice(`已把 ${n} 条跟进的当前状态记作起点。`);
          // 起点确认的就是手工改过的现状:项目的并行摘要可能还是旧的,按跟进重建一次(审计 M4)。不产生事件,所以不重置任何计时。
          try { const msg = describeRebuild(await rebuildActivity(this.app)); if (msg !== null) new Notice(msg, 10000); }
          catch (e) { new Notice(`起点已记录,但没能同步项目的并行状态:${e instanceof Error ? e.message : String(e)}。可用命令「重建「最近一次」与超期」重试。`, 15000); }
        }).open();
      }),
    });
    this.addCommand({ id: 'open-ledger', name: '打开项目台账', callback: () => reportErrors(() => openRoster(this.app)) });
    this.addCommand({ id: 'open-project-table', name: '打开项目表格', callback: () => reportErrors(() => openLedger(this.app)) });
    // 打开前检查同名文件是否仍是插件的受管模板,不是就先提示(审计 M2)
    const openManaged = async (path: string): Promise<void> =>
      openBase(this.app, path, msg => new Notice(msg, 15000), readRecordedBaseVersions(await this.loadData()));
    this.addCommand({ id: 'open-board', name: '打开跟进看板', callback: () => reportErrors(() => openManaged(BOARD_BASE_PATH)) });
    this.addCommand({ id: 'open-stale', name: '打开超期未动', callback: () => reportErrors(() => openManaged(STALE_BASE_PATH)) });
    this.addCommand({ id: 'open-reports', name: '打开周报列表', callback: () => reportErrors(() => openManaged(REPORTS_BASE_PATH)) });
    this.addCommand({ id: 'open-ended', name: '打开已结束', callback: () => reportErrors(() => openManaged(ENDED_BASE_PATH)) });
    this.addCommand({
      id: 'rebuild-activity',
      name: '重建「最近一次」与超期',
      callback: () => reportErrors(async () => {
        const r = await rebuildActivity(this.app);
        new Notice(describeRebuild(r) ?? '「最近一次」与超期起算日都和事件一致,没有要改的。');
      }),
    });

    this.addCommand({
      id: 'check-base-updates',
      name: '检查视图更新',
      callback: () => this.checkBaseUpdates(true),
    });

    this.app.workspace.onLayoutReady(() => {
      // 视图版本检查单独排在最后:前面任何一步失败(脚手架、重建)都不能让它被跳过(v0.0.6 真机 r3 没看到提示)
      void reportErrors(async () => {
        const n = await recoverPending(this.app, msg => new Notice(msg, 15000));
        if (n > 0) new Notice(`上次保存时中断,已回滚 ${n} 个未完成的文件,请重新保存。`, 10000);
        await ensureScaffold(this.app);
        // 阶段只能经校验动作变化;但用户仍可能在 Obsidian 里直接改属性。启动时核对一次,对不上就说清楚(不自动改回)。检查失败不阻塞启动。
        // 阶段检查与项目笔记检查共用一次读盘(审计 r1 G7);读不了就两项都跳过,不阻塞启动
        let stageFiles: Map<string, string> | null = null;
        try { stageFiles = await readStageFiles(this.app); } catch { /* 只是提示 */ }
        if (stageFiles !== null) {
          try {
            const bad = findStageViolations(stageFiles);
            if (bad.length > 0) new Notice(describeViolations(bad, 3), 15000);
          } catch { /* 只是提示 */ }
          // 项目笔记被手工改得插件读不懂、或会让台账/时间线显示不对(DATA-03):说出哪篇、第几行。只读,不改文件;失败不阻塞启动。
          try {
            const notes = findDealNoteProblems(stageFiles);
            if (notes.length > 0) new Notice(describeDealNoteProblems(notes, 3), 15000);
          } catch { /* 只是提示 */ }
        }
        // 「最近一次」与超期起算日是按事件算出的派生属性:插件自己的保存会一并更新;插件之外的改动(删了事件笔记、同步带来的事件)
        // 在启动时按事件重建一次(VIEW-06)。失败不阻塞启动,可用命令「重建「最近一次」与超期」重试。
        try {
          const msg = describeRebuild(await rebuildActivity(this.app));
          if (msg !== null) new Notice(msg, 8000);
        } catch (e) {
          if (!(e instanceof WritesPausedError)) new Notice(`启动时没能重建「最近一次」与超期:${e instanceof Error ? e.message : String(e)}`, 10000);
        }
      }).finally(() => this.checkBaseUpdates(false));
    });
  }

  private baseCheck: Promise<void> | null = null;
  private baseModalOpen = false;

  /**
   * 检查受管视图有没有新版本(VIEW-12):有就打开更新提示,只提示不自动改。
   * 启动时自动跑一次(manual=false,没有更新时不打扰);命令「检查视图更新」随时重试(manual=true,总给一句结果)。
   * 同一时刻只有一次检查、一个提示弹窗:避免重复弹窗,也避免两个弹窗拿着不同的快照各自写同一个文件。
   */
  private checkBaseUpdates(manual: boolean): Promise<void> {
    if (this.baseModalOpen) {
      if (manual) new Notice('视图更新提示已经打开,请在弹窗里选择「更新」「保留我的版本」或「稍后」。');
      return Promise.resolve();
    }
    if (this.baseCheck) {
      if (manual) new Notice('正在检查视图更新,请稍候。');
      return this.baseCheck;
    }
    const run = async (): Promise<void> => {
      try {
        const files = await readManagedBases(this.app);
        const data = await this.loadData();
        // 让记录跟上磁盘上能确认的事实。Obsidian 的 Bases 编辑器重写文件时会丢掉首行标记(真机验收 B9),
        // 有了记录,标记丢了也不会被误判成旧版本。记录失败不阻塞检查,只影响标记丢失后的识别。
        let recorded = readRecordedBaseVersions(data);
        const changes = reconcileRecordedVersions(files, recorded);
        if (Object.keys(changes.set).length > 0 || changes.clear.length > 0) {
          try {
            await this.patchData(b => ({ ...b, baseVersions: applyRecordChanges(readRecordedBaseVersions(b), changes) }));
            recorded = applyRecordChanges(recorded, changes);
          } catch { /* 见上 */ }
        }
        const dismissed = readDismissedBaseVersions(data);
        const updates = findOutdatedBases(files, dismissed, BASE_SPECS, recorded);
        if (updates.length === 0) {
          if (manual) {
            // 用户选过「保留我的版本」的不再提示(遵守原有选择),但要说清楚为什么没提示
            const kept = findOutdatedBases(files, {}, BASE_SPECS, recorded).map(u => `「${u.label}」(v${u.currentVersion},已选择保留,v${u.latestVersion} 不再提示)`);
            new Notice(kept.length > 0
              ? `没有需要更新的视图。${kept.join('、')}。`
              : '视图都是最新版本,没有需要更新的。', 10000);
          }
          return;
        }
        this.baseModalOpen = true;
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
          () => { this.baseModalOpen = false; },
        ).open();
      } catch (e) {
        this.baseModalOpen = false;
        const err = e instanceof Error ? e.message : String(e);
        new Notice(manual
          ? `检查视图更新失败:${err}。没有改动任何文件,可以稍后再运行「检查视图更新」。`
          : `启动时没能检查视图更新:${err}。没有改动任何文件,可用命令「检查视图更新」重试。`, 10000);
      }
    };
    const p = run().finally(() => { this.baseCheck = null; });
    this.baseCheck = p;
    return p;
  }
}

/** 把一致性检查的结果写成给人看的几行:最多列 max 条,其余只给数量。 */
function describeViolations(v: readonly StageViolation[], max: number): string {
  const lines = v.slice(0, max).map(x => `· ${x.path}:${x.problems.join(';')}`);
  const more = v.length > max ? [`……还有 ${v.length - max} 条`] : [];
  const tail = v.some(x => x.baselinable) ? '阶段、回退和结局请用「更改跟进阶段」或周报里的决策来改。其中事件历史解释不了现状的,如果现状本来就对(比如以前手工改过),可以用「把跟进的当前状态记作起点」确认;数据本身有问题的要先改正。' : '阶段、回退和结局请用「更改跟进阶段」或周报里的决策来改。';
  return [`有 ${v.length} 条跟进的阶段与记录对不上(可能是在 Obsidian 里直接改了属性):`, ...lines, ...more, tail].join('\n');
}
