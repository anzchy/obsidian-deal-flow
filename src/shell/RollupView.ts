import { ItemView, type App, type WorkspaceLeaf } from 'obsidian';
import type { MeetingRollup } from '../core/rollup';
import { addDays, isoWeekKey, isValidDate, mondayOf } from '../core/weeks';

export const ROLLUP_VIEW_TYPE = 'deal-flow-rollup';
export interface RollupSource {
  load(week: string): Promise<{ rollup: MeetingRollup; weeks: string[] }>;
  open(path: string): void | Promise<void>;
  today(): string;
}

/** Adapted from #77: one readonly panel, explicit week/refresh loads and separate
 * event/report links. Keep its toolbar alive and ignore late/closed responses. */
export class RollupPanel {
  private week: string;
  private followCurrentWeek = true;
  private sequence = 0;
  private closed = false;
  private available: string[] = [];
  private title: HTMLElement;
  private picker: HTMLSelectElement;
  private status: HTMLElement;
  private content: HTMLElement;

  constructor(private readonly root: HTMLElement, private readonly source: RollupSource) {
    this.week = mondayOf(source.today());
    root.addClass('df-rollup');
    this.title = root.createDiv({ cls: 'rollup-title' });
    const bar = root.createDiv({ cls: 'rollup-bar' });
    this.button(bar, '上一周', 'rollup-prev', () => this.show(addDays(this.week, -7)));
    this.button(bar, '本周', 'rollup-current', () => this.showToday());
    this.button(bar, '下一周', 'rollup-next', () => this.show(addDays(this.week, 7)));
    this.picker = bar.createEl('select', { cls: 'rollup-weeks', attr: { 'aria-label': '选择例会周次' } });
    this.picker.addEventListener('change', () => { void this.show(this.picker.value); });
    this.button(bar, '刷新', 'rollup-refresh', () => this.reopen());
    root.createDiv({ cls: 'rollup-scope', text: '只读汇总所选周所有作者的周报；独立记录的阶段决策不在这里。新提交请点刷新查看。' });
    this.status = root.createDiv({ cls: 'rollup-status', attr: { role: 'status', 'aria-live': 'polite' } });
    this.content = root.createDiv({ cls: 'rollup-content' });
    this.updateWeek();
  }

  private button(parent: HTMLElement, text: string, cls: string, action: () => void | Promise<void>): void {
    parent.createEl('button', { type: 'button', text, cls: `rollup-button ${cls}` }).addEventListener('click', () => {
      void Promise.resolve().then(action).catch(error => {
        if (!this.closed) this.status.setText(`无法打开来源：${error instanceof Error ? error.message : String(error)}。请刷新后重试。`);
      });
    });
  }

  private updateWeek(): void {
    this.title.setText(`例会汇总 · ${isoWeekKey(this.week)}（${this.week} 那一周）`);
    this.picker.empty();
    for (const week of [...new Set([this.week, ...this.available])].sort().reverse()) {
      this.picker.createEl('option', { text: `${isoWeekKey(week)}（${week}）`, value: week });
    }
    this.picker.value = this.week;
  }

  showToday(): Promise<void> { return this.show(this.source.today(), true); }

  /** Reentry refreshes data, retaining explicit navigation or following the default current week. */
  reopen(): Promise<void> {
    return this.show(this.followCurrentWeek ? this.source.today() : this.week, this.followCurrentWeek);
  }

  async show(dateInWeek: string, followCurrentWeek = false): Promise<void> {
    if (this.closed) return;
    if (!isValidDate(dateInWeek)) { this.status.setText('请选择有效的周次。'); return; }
    this.followCurrentWeek = followCurrentWeek;
    this.week = mondayOf(dateInWeek);
    const sequence = ++this.sequence;
    this.updateWeek();
    this.status.setText('正在读取所选周报…');
    this.content.empty();
    try {
      const data = await this.source.load(this.week);
      if (this.closed || sequence !== this.sequence) return;
      this.available = data.weeks;
      this.updateWeek();
      this.status.setText('');
      this.render(data.rollup);
    } catch (error) {
      if (this.closed || sequence !== this.sequence) return;
      this.status.setText('');
      this.content.createDiv({ cls: 'rollup-error', text: `读取失败：${error instanceof Error ? error.message : String(error)}。请点刷新重试。`, attr: { role: 'alert' } });
    }
  }

  private render(rollup: MeetingRollup): void {
    const reports = this.content.createDiv({ cls: 'rollup-reports' });
    reports.createEl('h3', { text: '本周周报' });
    for (const report of rollup.reports) {
      const state = report.problems ? '待检查（未计入）' : `${report.records} 条记录 · ${report.affairs} 条公司事务`;
      this.button(reports, `${report.author} · ${state}`, 'rollup-report', () => this.source.open(report.path));
    }
    if (rollup.problems.length) {
      const issues = this.content.createDiv({ cls: 'rollup-problems', attr: { role: 'status' } });
      issues.createEl('h3', { text: `汇总不完整 · ${rollup.problems.length} 处来源需要核对` });
      for (const problem of rollup.problems) {
        const row = issues.createDiv({ cls: 'rollup-problem' });
        row.createDiv({ text: problem.message });
        this.button(row, problem.path, 'rollup-source-link', () => this.source.open(problem.path));
      }
    }
    if (!rollup.projects.length && !rollup.affairs.length) {
      const message = rollup.problems.length ? '本周没有可确认内容，请先核对列出的来源。'
        : rollup.reports.length ? '这一周有周报，但没有可显示的记录。' : '这一周还没有人写周报。';
      this.content.createDiv({ cls: 'rollup-empty', text: message });
      return;
    }
    for (const project of rollup.projects) {
      const section = this.content.createDiv({ cls: 'rollup-project' });
      section.createEl('h3', { text: project.name });
      for (const item of project.items) {
        const row = section.createDiv({ cls: 'rollup-item' });
        row.createDiv({ text: `${item.type} · ${item.text}` });
        row.createDiv({ cls: 'rollup-meta', text: [item.author, item.day, item.fund, item.change].filter(Boolean).join(' · ') });
        this.button(row, '事件原文', 'rollup-event-link', () => this.source.open(item.eventPath));
        this.button(row, '原周报', 'rollup-source-link', () => this.source.open(item.reportPath));
      }
    }
    if (rollup.affairs.length) {
      const section = this.content.createDiv({ cls: 'rollup-affairs' });
      section.createEl('h3', { text: '公司事务' });
      for (const affair of rollup.affairs) {
        const row = section.createDiv({ cls: 'rollup-affair', text: `${affair.text} — ${affair.author}` });
        this.button(row, '原周报', 'rollup-source-link', () => this.source.open(affair.reportPath));
      }
    }
  }

  close(): void { this.closed = true; ++this.sequence; this.root.empty(); this.root.removeClass('df-rollup'); }
}

export class RollupView extends ItemView {
  private panel: RollupPanel | null = null;
  constructor(leaf: WorkspaceLeaf, private readonly source: RollupSource) { super(leaf); }
  override getViewType(): string { return ROLLUP_VIEW_TYPE; }
  override getDisplayText(): string { return '例会汇总'; }
  override getIcon(): string { return 'calendar-range'; }
  override async onOpen(): Promise<void> { this.panel = new RollupPanel(this.contentEl, this.source); await this.panel.showToday(); }
  refresh(): Promise<void> { return this.panel?.reopen() ?? Promise.resolve(); }
  showWeek(day: string): Promise<void> { return this.panel?.show(day) ?? Promise.resolve(); }
  override async onClose(): Promise<void> { this.panel?.close(); this.panel = null; }
}

export async function openRollup(app: App): Promise<void> {
  const existing = app.workspace.getLeavesOfType(ROLLUP_VIEW_TYPE)[0];
  const leaf = existing ?? app.workspace.getLeaf('tab');
  if (!existing) await leaf.setViewState({ type: ROLLUP_VIEW_TYPE, active: true });
  await app.workspace.revealLeaf(leaf);
  if (existing && leaf.view instanceof RollupView) await leaf.view.refresh();
}
