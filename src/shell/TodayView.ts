import { ItemView, Notice, type App, type EventRef, type WorkspaceLeaf } from 'obsidian';
import { deriveToday, type TodayModel } from '../core/today';
import { listDeals, dealSuggestionLabels, type Deal } from '../core/deals';
import { engagementLabels, listEngagements } from '../core/engagements';
import type { Todo } from '../core/todo-state';
import { FOLDERS } from '../core/paths';
import { serialized } from './lock';
import { isValidDate } from '../core/weeks';
import { localToday } from './actions';
import { openTodo } from './TodoModal';
import { asFile, readVaultFiles } from './vault-port';

export const TODAY_VIEW = 'deal-flow-today';
export interface TodayOptions {
  getAuthor(): Promise<string>;
  onQuick(): void | Promise<void>;
  onProjects(): void | Promise<void>;
  onReport(): void | Promise<void>;
  onMeeting?: () => void | Promise<void>;
  /** 右侧 AI 工作台(#97);不传则不显示入口 */
  onAi?: () => void | Promise<void>;
  today?: () => string;
}

export class TodayView extends ItemView {
  private author = '';
  private selectedDay: string | null = null;
  private model: TodayModel | null = null;
  private deals = new Map<string, Deal>();
  private labels: Record<string, string> = {};
  private engagements: Record<string, string> = {};
  private error = '';
  private closed = true;
  private sequence = 0;
  private refs: EventRef[] = [];
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private dayTimer?: ReturnType<typeof setInterval>;
  private dataArea: HTMLElement | null = null;
  private errorArea: HTMLElement | null = null;
  private otherBody: HTMLElement | null = null;
  private otherSummary: HTMLElement | null = null;
  private problemArea: HTMLElement | null = null;
  private dateLabel: HTMLElement | null = null;
  private dateInput: HTMLInputElement | null = null;
  private displayedDay = '';


  constructor(leaf: WorkspaceLeaf, private readonly options: TodayOptions) { super(leaf); }
  override getViewType(): string { return TODAY_VIEW; }
  override getDisplayText(): string { return '今天 · Deal Flow'; }
  override getIcon(): string { return 'calendar-check'; }

  override async onOpen(): Promise<void> {
    this.closed = false;
    this.author = await this.options.getAuthor();
    if (this.closed) return;
    const vault = this.app.vault as unknown as {
      on(name: string, callback: (file: {path: string}, oldPath?: string) => void): EventRef;
    };
    const relevant = (path: string | undefined): boolean => path !== undefined
      && [FOLDERS.deals, FOLDERS.engagements, FOLDERS.events, FOLDERS.reports]
        .some(root => path === root || path.startsWith(`${root}/`));
    for (const name of ['create', 'modify', 'delete', 'rename']) {
      this.refs.push(vault.on(name, (file, oldPath) => {
        if (relevant(file.path) || (name === 'rename' && relevant(oldPath))) this.scheduleRefresh();
      }));
    }
    this.dayTimer = setInterval(() => {
      if (!this.selectedDay && this.model?.day !== this.today()) void this.refresh();
    }, 60000);
    await this.refresh();
  }

  private today(): string { return this.options.today?.() ?? localToday(); }
  private scheduleRefresh(): void {
    if (this.closed) return;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => { void this.refresh(); }, 30);
  }

  private async refresh(): Promise<void> {
    const sequence = ++this.sequence;
    try {
      const files = await serialized(() => {
        if (this.closed || sequence !== this.sequence) return Promise.resolve(null);
        return readVaultFiles(this.app, true);
      }, { allowWhenBlocked: true });
      if (!files) return;
      if (this.closed || sequence !== this.sequence) return;
      const deals = listDeals(files), engagements = listEngagements(files);
      this.model = deriveToday(files, this.selectedDay ?? this.today(), this.author);
      this.deals = new Map(deals.map(deal => [deal.id, deal]));
      this.labels = dealSuggestionLabels(deals, engagements);
      this.engagements = engagementLabels(engagements);
      this.error = '';
    } catch (error) {
      if (this.closed || sequence !== this.sequence) return;
      this.error = `读取失败，请刷新后核对；当前可能是上次结果：${error instanceof Error ? error.message : String(error)}`;
    }
    if (!this.closed && sequence === this.sequence) this.draw();
  }

  private button(parent: HTMLElement, text: string, cls: string, action: () => void | Promise<void>): HTMLButtonElement {
    const button = parent.createEl('button', { text, cls });
    button.addEventListener('click', () => {
      void Promise.resolve().then(action).catch(error => {
        if (this.closed) new Notice(String(error));
        else { this.error = String(error); this.draw(); }
      });
    });
    return button;
  }

  private async openFile(path: string): Promise<void> {
    const file = asFile(this.app, path);
    if (!file) throw new Error(`「${path}」找不到，请刷新。`);
    await this.app.workspace.getLeaf('tab').openFile(file);
  }

  private project(parent: HTMLElement, id: string): void {
    const deal = this.deals.get(id);
    if (deal) this.button(parent, this.labels[id] ?? deal.name, 'today-project', () => this.openFile(deal.path));
    else parent.createEl('span', { text: '项目找不到，请核对数据' });
  }

  private section(parent: HTMLElement, title: string, count: number, cls: string): HTMLElement {
    const section = parent.createDiv({ cls });
    section.createEl('h3', { text: `${title} · ${count}` });
    return section;
  }

  private todoRows(parent: HTMLElement, todos: readonly Todo[]): void {
    for (const todo of todos) {
      const row = parent.createDiv({ cls: 'today-todo-row', attr: { 'data-event-id': todo.id } });
      this.project(row, todo.dealId);
      row.createDiv({ text: todo.text });
      const engagement = todo.engagementId ? this.engagements[todo.engagementId] ?? '原跟进找不到' : '仅项目';
      row.createDiv({ cls: 'today-meta', text: `${todo.author} · 计划 ${todo.plannedDay ?? '未安排'} · 记录 ${todo.day} · ${engagement}` });
      this.button(row, '来源周报', 'today-source', () => this.openFile(todo.source));
      this.button(row, '安排/改期/完成', 'edit-todo', () => openTodo(this.app, todo.id, () => this.refresh()));
    }
  }

  private drawShell(): void {
    const root = this.contentEl;
    root.empty(); root.addClass('df-today');
    const nav = root.createEl('nav', { cls: 'today-nav', attr: { 'aria-label': 'Deal Flow 导航' } });
    nav.createEl('h2', { text: 'Deal Flow' });
    this.button(nav, '今天', 'nav-today', async () => {
      this.selectedDay = null;
      if (this.dateInput) this.dateInput.value = this.today();
      this.displayedDay = this.today();
      await this.refresh();
    });
    this.button(nav, '项目', 'nav-projects', () => this.options.onProjects());
    this.button(nav, '周报', 'nav-report', () => this.options.onReport());
    if (this.options.onMeeting) this.button(nav, '例会', 'nav-meeting', () => this.options.onMeeting!());
    if (this.options.onAi) this.button(nav, 'AI 工作台', 'nav-ai', () => this.options.onAi!());
    const main = root.createDiv({ cls: 'today-main' });
    const head = main.createDiv({ cls: 'today-head' });
    head.createEl('h2', { text: '今天' });
    this.button(head, '快速记录', 'today-primary quick-top', () => this.options.onQuick());
    const day = this.model?.day ?? this.selectedDay ?? this.today();
    const weekday = ['日', '一', '二', '三', '四', '五', '六'][new Date(`${day}T12:00:00Z`).getUTCDay()];
    this.dateLabel = main.createDiv({ cls: 'today-date', text: `${day} · 星期${weekday}` });
    this.displayedDay = day;
    const filters = main.createDiv({ cls: 'today-filters' });
    const dateLabel = filters.createEl('label', { text: '查看日期' });
    const date = dateLabel.createEl('input', { type: 'date', cls: 'today-day' }); date.value = day; this.dateInput = date;
    date.addEventListener('change', () => {
      if (isValidDate(date.value)) { this.selectedDay = date.value; void this.refresh(); }
    });
    const authorLabel = filters.createEl('label', { text: '负责人（留空显示全部）' });
    const author = authorLabel.createEl('input', { type: 'text', cls: 'today-author' }); author.value = this.author;
    author.addEventListener('change', () => { this.author = author.value.trim(); author.value = this.author; void this.refresh(); });
    this.button(filters, '刷新', 'refresh-today', () => this.refresh());
    this.errorArea = main.createDiv();
    this.dataArea = main.createDiv({ cls: 'today-content' });
    const others = main.createEl('details', { cls: 'today-other' });
    this.otherSummary = others.createEl('summary');
    this.otherBody = others.createDiv();
    this.problemArea = main.createDiv();
    this.button(main, '记录刚发生的事', 'quick-bottom', () => this.options.onQuick());
  }

  /** Keep editing controls and the native details host alive across data updates. */
  private draw(): void {
    if (!this.dataArea) this.drawShell();
    const main = this.dataArea!;
    const day = this.model?.day ?? this.selectedDay ?? this.today();
    const weekday = ['日', '一', '二', '三', '四', '五', '六'][new Date(`${day}T12:00:00Z`).getUTCDay()];
    this.dateLabel?.setText(`${day} · 星期${weekday}`);
    if (this.dateInput?.value === this.displayedDay) this.dateInput.value = day;
    this.displayedDay = day;
    this.errorArea!.empty();
    if (this.error) this.errorArea!.createDiv({ cls: 'today-error', text: this.error, attr: { role: 'alert' } });
    main.empty();
    this.otherBody!.empty();
    this.problemArea!.empty();
    if (!this.model) return;
    const tasks = this.section(main, '今天要做', this.model.due.length + this.model.overdue.length, 'today-todos');
    if (!this.model.due.length && !this.model.overdue.length) tasks.createDiv({ cls: 'todo-empty', text: '今天没有安排的待办；可快速记录并设置计划日期。' });
    if (this.model.overdue.length) tasks.createDiv({ cls: 'today-warning', text: `计划逾期 ${this.model.overdue.length} 条；与跟进超期未动独立。` });
    this.todoRows(tasks, [...this.model.overdue, ...this.model.due]);
    const attention = this.section(main, '需要关注', this.model.attention.length, 'today-attention');
    attention.createDiv({ cls: 'today-meta', text: '团队跟进 · 只按实际进展/决策计算超期' });
    if (!this.model.attention.length) attention.createDiv({ text: '没有超期未动的跟进。' });
    for (const item of this.model.attention) {
      const row = attention.createDiv({ cls: 'today-attention-row' });
      this.project(row, item.engagement.dealId);
      row.createDiv({ text: `${this.engagements[item.engagement.id]} · ${item.staleDays} 天未动` });
      row.createDiv({ cls: 'today-meta', text: item.lastActivity ? `最近实际活动 ${item.lastActivity}` : `起始日 ${item.engagement.started}（尚无实际进展）` });
      this.button(row, '原跟进', 'today-source', () => this.openFile(item.engagement.path));
    }
    const records = this.section(main, '今天的记录', this.model.records.length, 'today-records');
    if (!this.model.records.length) records.createDiv({ cls: 'records-empty', text: '当天还没有项目事件。' });
    for (const event of this.model.records) {
      const row = records.createDiv({ cls: 'today-record-row', attr: { 'data-event-id': event.id } });
      this.project(row, event.dealId);
      row.createDiv({ text: `${event.type} · ${event.text}` });
      row.createDiv({ cls: 'today-meta', text: `${event.author} · ${event.day}${event.time ? ` ${event.time}` : ''}` });
      const path = event.source ?? event.path;
      this.button(row, event.source ? '来源周报' : '事件原文', 'today-source', () => this.openFile(path));
    }
    this.otherSummary!.setText(`未安排与以后计划 · ${this.model.unplanned.length + this.model.upcoming.length}`);
    this.todoRows(this.otherBody!, [...this.model.unplanned, ...this.model.upcoming]);
    if (this.model.problems.length) {
      const problems = this.section(this.problemArea!, '需要核对的数据', this.model.problems.length, 'today-problems');
      for (const problem of this.model.problems) problems.createDiv({ cls: 'today-error', text: `「${problem.path}」${problem.message}`, attr: { role: 'alert' } });
    }
  }

  override async onClose(): Promise<void> {
    this.closed = true; ++this.sequence;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    if (this.dayTimer) clearInterval(this.dayTimer);
    for (const ref of this.refs) this.app.vault.offref(ref);
    this.refs = []; this.contentEl.empty();
    this.dataArea = this.errorArea = this.otherBody = this.otherSummary = this.problemArea = this.dateLabel = null;
    this.dateInput = null;
  }
}

/** Explicit navigation only: keep every existing leaf and reuse the home leaf. */
export async function openToday(app: App): Promise<void> {
  const existing = app.workspace.getLeavesOfType(TODAY_VIEW)[0];
  const leaf = existing ?? app.workspace.getLeaf('tab');
  if (!existing) await leaf.setViewState({ type: TODAY_VIEW, active: true });
  await app.workspace.revealLeaf(leaf);
}
