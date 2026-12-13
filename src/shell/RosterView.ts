import { ItemView, type App, type WorkspaceLeaf, type EventRef } from 'obsidian';
import { filterRoster, ROSTER_GROUPS, type RosterGroup, type RosterProject } from '../core/roster';
import { STAGES } from '../core/stages';
import { FOLDERS } from '../core/paths';
import { PROJECT_BASE_PATH } from '../core/bases';
import type { RosterServices } from './roster-actions';
import { FolderChangedError } from './open-folder';
import { RosterDrawer, companyIndex } from './roster-drawer';

export const ROSTER_VIEW = 'deal-flow-roster';
const projectKey = (project: RosterProject): string => JSON.stringify([project.deal.id, project.deal.path]);

/** A docked daily ledger. Existing services retain ownership of note writes and validation. */
export class RosterView extends ItemView {
  private projects: RosterProject[] = [];
  private selected = '';
  private query = '';
  private group: RosterGroup | 'all' = 'all';
  private drawerOpen = false;
  private closed = false;
  private revision = 0;
  private feedback = '';
  private root: HTMLElement | null = null;
  private list: HTMLElement | null = null;
  private profile: HTMLElement | null = null;
  private layout: HTMLElement | null = null;
  private status: HTMLElement | null = null;
  private details: RosterDrawer | null = null;
  private renderingDetails = false;
  private shown: RosterProject[] = [];
  private search: HTMLInputElement | null = null;
  private selectedRow: HTMLButtonElement | null = null;
  private refs: EventRef[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly services: RosterServices) { super(leaf); }
  override getViewType(): string { return ROSTER_VIEW; }
  override getDisplayText(): string { return '项目台账'; }
  override getIcon(): string { return 'building-2'; }

  override async onOpen(): Promise<void> {
    this.closed = false;
    this.root = this.contentEl.createDiv({ cls: 'df-roster' });
    this.details = new RosterDrawer(this.root);
    this.drawShell();
    const roots = [FOLDERS.deals, FOLDERS.engagements, FOLDERS.events, FOLDERS.reports].map(root => `${root}/`);
    const watched = (path: string | undefined): boolean => !!path && roots.some(root => path === root.slice(0, -1) || path.startsWith(root));
    const observe = (file: { path: string }, oldPath?: string): void => {
      if (!watched(file.path) && !watched(oldPath)) return;
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.refresh();
      }, 80);
    };
    this.refs.push(
      this.app.vault.on('create', observe), this.app.vault.on('modify', observe),
      this.app.vault.on('delete', observe), this.app.vault.on('rename', observe),
    );
    await this.refresh();
  }

  override async onClose(): Promise<void> {
    this.closed = true;
    ++this.revision;
    if (this.timer) clearTimeout(this.timer);
    for (const ref of this.refs) this.app.vault.offref(ref);
    this.refs = [];
    this.details?.clear();
    this.details = null;
    this.selectedRow = null;
    this.shown = [];
    this.root = this.list = this.profile = this.layout = this.status = this.search = null;
    this.contentEl.empty();
  }

  async refresh(dealId?: string): Promise<void> {
    const revision = ++this.revision;
    this.status?.setText(this.feedback || '正在刷新名册…');
    try {
      const projects = await this.services.load();
      if (this.closed || revision !== this.revision) return;
      this.projects = projects;
      if (dealId) {
        const project = projects.find(p => p.deal.id === dealId);
        if (project) this.selected = projectKey(project);
      }
      this.render();
      this.status?.setText(this.feedback);
    } catch (error) {
      if (!this.closed && revision === this.revision) {
        this.showFeedback(`未能刷新名册,原显示保留:${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private button(parent: HTMLElement, label: string, cls: string, action: () => void | Promise<void>, disabled = false, focusKey?: string): HTMLButtonElement {
    const button = parent.createEl('button', { text: label, cls: `roster-button ${cls}` });
    button.disabled = disabled;
    if (this.renderingDetails) this.details?.register(button, focusKey ?? `${cls}:${label}`);
    button.addEventListener('click', () => {
      if (button.disabled) return;
      button.disabled = true;
      this.showFeedback('');
      void Promise.resolve().then(action).catch(error => {
        this.showFeedback(error instanceof Error ? error.message : String(error));
      }).finally(() => { button.disabled = disabled; });
    });
    return button;
  }

  private showFeedback(message: string): void {
    this.feedback = message;
    this.status?.setText(message);
  }

  private async openMaterialFolder(project: RosterProject): Promise<void> {
    try {
      await this.services.openFolder(project.deal.id, project.folderShown);
    } catch (error) {
      if (error instanceof FolderChangedError) {
        const current = this.projects.find(item => projectKey(item) === projectKey(project));
        if (current) current.folderShown = error.shown;
        this.render();
      }
      throw error;
    }
  }

  private drawShell(): void {
    if (!this.root) return;
    this.root.empty();
    const toolbar = this.root.createDiv({ cls: 'roster-toolbar' });
    toolbar.createEl('h2', { text: '项目台账' });
    const search = toolbar.createEl('input', {
      type: 'search', cls: 'roster-search', placeholder: '搜索名称或别名', attr: { 'aria-label': '搜索公司' },
    });
    search.value = this.query;
    this.search = search;
    search.addEventListener('input', () => {
      this.showFeedback('');
      this.query = search.value;
      this.render();
    });
    const filter = toolbar.createEl('select', { cls: 'roster-filter', attr: { 'aria-label': '筛选分组' } });
    filter.createEl('option', { value: 'all', text: '全部分组' });
    for (const [value, text] of ROSTER_GROUPS) filter.createEl('option', { value, text });
    filter.value = this.group;
    filter.addEventListener('change', () => {
      this.showFeedback('');
      this.group = filter.value as RosterGroup | 'all';
      this.render();
    });
    this.button(toolbar, '刷新', 'roster-refresh', () => this.refresh());
    this.button(toolbar, '项目表格', 'roster-open-base', () => this.services.openNote(PROJECT_BASE_PATH));
    this.button(toolbar, '新建项目', 'roster-new-project', () => this.services.newProject());
    this.status = this.root.createDiv({ cls: 'roster-message', attr: { role: 'status', 'aria-live': 'polite' } });
    const layout = this.root.createDiv({ cls: 'roster-layout' });
    this.layout = layout;
    this.list = layout.createDiv({ cls: 'roster-list', attr: { 'aria-label': '公司名册' } });
    this.profile = layout.createDiv({ cls: 'roster-profile', attr: { 'aria-label': '公司档案' } });
    this.root.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Escape' && this.drawerOpen) {
        event.preventDefault();
        this.closeDetails();
      }
    });
    this.render();
  }

  private render(restoreFocus = true): void {
    if (!this.list || !this.profile || !this.root) return;
    const focus = restoreFocus ? this.details?.captureFocus() : null;
    this.list.empty();
    this.profile.empty();
    this.details?.clear();
    this.selectedRow = null;
    const shown = filterRoster(this.projects, this.query, this.group);
    this.shown = shown;
    if (!shown.some(project => projectKey(project) === this.selected)) {
      this.selected = shown[0] ? projectKey(shown[0]) : '';
    }
    this.drawCompanies(shown);
    if (!shown.length) {
      this.list.createDiv({ text: '没有匹配的项目。' });
      this.profile.createDiv({ text: '新建项目后即可在这里查看档案。' });
      this.drawerOpen = false;
      this.profile.hidden = false;
      if (focus) this.search?.focus();
      return;
    }
    const project = shown.find(item => projectKey(item) === this.selected)!;
    // One actionable detail region occupies the dossier slot at every pane width.
    this.profile.hidden = this.drawerOpen;
    if (this.drawerOpen) {
      this.drawDetails(project);
      if (focus) this.details?.focus(focus);
    } else {
      this.drawProfile(this.profile, project, false);
    }
  }

  private drawCompanies(projects: readonly RosterProject[]): void {
    for (const [group, title] of ROSTER_GROUPS) {
      const members = projects.filter(project => project.group === group);
      if (!members.length) continue;
      this.list!.createEl('h3', { text: `${title} · ${members.length}`, cls: 'roster-group' });
      for (const project of members) {
        const selected = this.selected === projectKey(project);
        const row = this.list!.createEl('button', {
          cls: 'roster-company',
          attr: { 'aria-pressed': String(selected), 'aria-expanded': String(selected && this.drawerOpen),
            ...(this.drawerOpen ? { 'aria-controls': this.details!.id } : {}), 'data-deal-id': project.deal.id },
        });
        row.createEl('span', { text: project.deal.name, cls: 'roster-company-name' });
        if (selected) this.selectedRow = row;
        row.addEventListener('click', () => this.openDetails(project));
        row.addEventListener('keydown', (event: KeyboardEvent) => {
          if (event.isComposing || event.keyCode === 229) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            this.openDetails(project);
            return;
          }
          const index = companyIndex(this.shown.findIndex(item => projectKey(item) === projectKey(project)), event.key, this.shown.length);
          if (index !== null && this.shown[index]) {
            event.preventDefault();
            this.selected = projectKey(this.shown[index]!);
            this.render(false);
            this.selectedRow?.focus();
          }
        });
        if (!project.engagements.length) row.createEl('span', { text: '○ 未接触', cls: 'roster-dot' });
        for (const item of project.engagements) {
          row.createEl('span', {
            text: `${item.dot === 'other' ? '○' : '●'} ${item.label}${item.stale ? ' · 超期' : ''}`,
            cls: `roster-dot roster-${item.dot}`,
          });
        }
      }
    }
  }

  private openDetails(project: RosterProject): void {
    this.showFeedback('');
    this.selected = projectKey(project);
    this.drawerOpen = true;
    this.render(false);
    this.details?.focus('close');
  }

  private closeDetails(): void {
    this.drawerOpen = false;
    this.render(false);
    this.selectedRow?.focus();
  }

  private drawDetails(project: RosterProject): void {
    this.details?.draw({
      host: this.layout!,
      companies: this.shown.map(item => ({ key: projectKey(item), name: item.deal.name })),
      selected: projectKey(project), close: () => this.closeDetails(),
      select: (key, focus) => {
        this.selected = key;
        this.showFeedback('');
        this.render(false);
        this.details?.focus(focus);
      },
      content: parent => {
        this.renderingDetails = true;
        try { this.drawProfile(parent, project, true); }
        finally { this.renderingDetails = false; }
      },
    });
  }

  private drawProfile(parent: HTMLElement, project: RosterProject, detail: boolean): void {
    parent.createEl('h2', { text: project.deal.name, cls: 'roster-project-title',
      ...(detail ? { attr: { id: this.details!.headingId } } : {}) });
    parent.createDiv({ text: project.deal.path, cls: 'roster-note-path' });
    if (project.ambiguous) {
      parent.createDiv({ text: '项目 ID 重复,请先检查项目数据；已停用归属和材料夹操作。', cls: 'roster-message' });
    }
    const actions = parent.createDiv({ cls: 'roster-actions' });
    this.button(actions, '打开项目笔记', 'roster-open-project', () => this.services.openNote(project.deal.path));
    this.button(actions, '在 Finder 中打开', detail ? 'drawer-open-folder' : 'roster-open-folder',
      () => this.openMaterialFolder(project), project.ambiguous);
    if (!detail) this.button(actions, '完整详情', 'roster-details', () => this.openDetails(project));
    const returning = project.engagements.some(item => item.engagement.outcome === '放弃');
    this.button(actions, returning ? '重新跟进' : '新建跟进', 'roster-new-engagement',
      () => this.services.newEngagement(project.deal.id), project.ambiguous);
    parent.createDiv({ text: `材料夹：${project.folderShown ?? '尚未登记'}`, cls: 'roster-folder-path' });
    this.drawEngagements(parent, project, detail);
    this.drawNextStep(parent, project);
    this.drawTimeline(parent, project);
  }

  private drawEngagements(parent: HTMLElement, project: RosterProject, detail: boolean): void {
    parent.createEl('h3', { text: '跟进' });
    for (const item of project.engagements) {
      const section = parent.createDiv({ cls: 'roster-engagement' });
      const engagement = item.engagement;
      section.createEl('h4', { text: item.label });
      if (engagement.outcome) section.createDiv({ text: `结局：${engagement.outcome}` });
      else section.createDiv({
        text: STAGES.map(stage => stage === engagement.stage ? `【${stage}】` : stage).join(' → '), cls: 'roster-stage-progress',
      });
      if (item.stale) section.createDiv({
        text: `超期未动：已 ${item.staleDays} 天没有归属于这条跟进的进展或决策`, cls: 'roster-stale',
      });
      if (engagement.outcome === '放弃') section.createDiv({
        text: `放弃原因：${item.dropReason ?? '未记录'}`, cls: 'roster-drop-reason',
      });
      if (detail) {
        this.button(section, '打开跟进笔记', 'drawer-open-engagement', () => this.services.openNote(engagement.path), false, `engagement:${engagement.path}`);
        if (engagement.outcome === null) this.button(section, '更改阶段或结局', 'drawer-change-stage',
          () => this.services.changeStage(engagement.id), project.ambiguous, `stage:${engagement.id}`);
      }
    }
    if (!project.engagements.length) parent.createDiv({ text: '未接触，尚无跟进。' });
  }

  private drawNextStep(parent: HTMLElement, project: RosterProject): void {
    parent.createEl('h3', { text: '下一步' });
    if (project.todoProblems.length) {
      parent.createDiv({ text: '待办数据异常，未能确定下一步。', cls: 'roster-message' });
      for (const problem of project.todoProblems) {
        this.button(parent, `检查待办：${problem.message}`, 'roster-open-todo', () => this.services.openNote(problem.path), false, `problem:${problem.path}`);
      }
      return;
    }
    const next = project.nextStep;
    if (!next) {
      parent.createDiv({ text: '未安排', cls: 'roster-next-step' });
      return;
    }
    const box = parent.createDiv({ cls: next.overdue ? 'roster-next-step roster-todo-overdue' : 'roster-next-step' });
    box.createDiv({ text: `${next.todo.plannedDay} · ${next.todo.text}` });
    box.createDiv({ text: `负责人：${next.todo.author} · 归属：${next.engagementLabel} · ${next.overdue ? '已逾期' : '未逾期'}` });
    this.button(box, '待办原文', 'roster-open-todo', () => this.services.openNote(next.todo.path));
    this.button(box, '来源周报', 'roster-open-todo-source', () => this.services.openNote(next.todo.source));
  }

  private drawTimeline(parent: HTMLElement, project: RosterProject): void {
    parent.createEl('h3', { text: '最近动态' });
    for (const event of project.events.slice(0, 30)) {
      const line = parent.createDiv({ cls: 'roster-event' });
      line.createDiv({ text: `${event.day} · ${event.type} · ${event.author}` });
      line.createDiv({ text: event.text });
      if (event.sourcePath) this.button(line, '来源周报', 'roster-open-source', () => this.services.openNote(event.sourcePath!), false, `source:${event.path}`);
      this.button(line, '事件原文', 'roster-open-event', () => this.services.openNote(event.path), false, `event:${event.path}`);
    }
    if (!project.events.length) parent.createDiv({ text: '还没有已保存的事件。' });
  }
}

export async function openRoster(app: App): Promise<void> {
  const existing = app.workspace.getLeavesOfType(ROSTER_VIEW)[0];
  const leaf = existing ?? app.workspace.getLeaf('tab');
  if (!existing) await leaf.setViewState({ type: ROSTER_VIEW, active: true });
  await app.workspace.revealLeaf(leaf);
}
