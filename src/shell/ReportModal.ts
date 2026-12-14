import { Modal, Notice, type App } from 'obsidian';
import type { VaultFiles } from '../core/bases';
import { captureCandidates } from '../core/capture';
import { openTodo } from './TodoModal';
import { ReportReader } from './report-reader';
import { readVaultFiles } from './vault-port';
import { mountWeekCalendar, calendarMemory, type WeekCalendarMemory, type WeekCalendarHandle } from './WeekCalendar';
import { mountInlineDealCreate } from './inline-create';
import { mountReportGuide } from './ReportGuide';
import type { DraftScope, LocalDraft } from '../core/local-drafts';
import { reportDraftStore, type ReportDraftStore } from './local-drafts';
import { dealSuggestionLabels, suggestDeals, type Deal } from '../core/deals';
import { attributableEngagements, engagementLabels, type Engagement } from '../core/engagements';
import { EVENT_TYPES, PROJECT_ONLY, ReportError, draftText, resolveEngagement, saveFailureText, validateRowsWithEntities, type EventType, type LoadedReport, type ReportSnapshot, type Row, type SavePlan } from '../core/reports';
import { parseStageChoice, stageOptions } from '../core/stages';
import { addDays, authorKey, isValidDate, isoWeekKey, mondayOf } from '../core/weeks';
import { CommitPendingError } from './journal';
import { WritesPausedError } from './lock';
import { ALERT_ATTR, STATUS_ATTR, dialogField, styleModal } from './dialog';
import { mergeSeed, type ReportSeed } from '../ai/seed';

type Control = HTMLInputElement | HTMLSelectElement | HTMLButtonElement | HTMLTextAreaElement | HTMLFieldSetElement;
/** 随表格交给预览/保存的周次、公司事务、载入快照与预览确认过的移除 ID。 */
export interface DraftExtra { week: string; affairs: string[]; base?: ReportSnapshot; confirmedRemovals?: string[] }
/**
 * 周报录入:一张可编辑表格,一行一条(公司 | 类型 | 内容 | 日期),下面是公司事务。先预览,再保存。
 * 这位作者在选中周已有周报时自动载入它(WEEK-09):行带着永久 ID,插入、上下移、删除都不会让 ID 错位;
 * 已记录阶段变化或结局的行锁定(WEEK-10),只能上下移;有将移除的记录时,必须先看过预览再保存。
 *
 * 状态约定(避免异步竞态):
 * - 载入/预览/保存期间,编辑控件都被禁用(setBusy);
 * - 仍然保留"编辑版本号":预览返回时如果期间内容变过,就丢弃它,绝不渲染过期的预览;
 * - 任何编辑都会立刻移除已渲染的预览(clearPlan),不重绘,所以输入焦点不丢;
 * - 弹窗关闭后返回的预览不再绘制;保存失败改用提示告诉用户,而不是画进看不见的弹窗。
 */
export class ReportModal extends Modal {
  private rows: Row[];
  private plan: SavePlan | null = null;
  private busy = false;
  private closed = false;
  private rev = 0;
  private planEl: HTMLElement | null = null;
  private controls: Control[] = [];
  private secondaryWrites: Control[] = [];
  /** 每一行「公司」筛选框里的文字(只是界面状态,不是草稿内容,改它不会让预览失效) */
  private filters = new WeakMap<Row, string>();
  /** 每一行「阶段变化」下拉当前选的值(界面状态;真正的内容在 row.stage 里) */
  private stageChoices = new WeakMap<Row, string>();
  private saveBtn: HTMLButtonElement | null = null;
  /** 忙碌的原因:只有保存时主按钮才写「保存中…」,预览时保持原样 */
  private busyKind: 'preview' | 'save' | null = null;
  /** 一直禁用的控件(锁定行、已载入时的作者框):忙碌结束后也不恢复 */
  private fixed = new Set<Control>();
  /** 载入的已存周报(编辑模式);null 表示写新周报 */
  private loaded: LoadedReport | null = null;
  /** 公司事务输入框里的文字 */
  private affairs = '';
  /** 载入失败的原因(显示在弹窗里,这位作者在该周的保存会被核心拒绝) */
  private loadError = '';
  /** 改了作者之后发现那人在该周已有周报:提示可载入 */
  private offer: string | null = null;
  /** 载入提示与「载入」按钮所在的一小块 */
  private loadArea: HTMLElement | null = null;
  private offerSeq = 0;
  private loadBtn: HTMLButtonElement | null = null;
  /** 保存结果待确认或写入已暂停:草稿只在这个弹窗里,要提供整份复制(审计 r1 H2) */
  private draftAtRisk = false;
  /** 留底用的完整草稿文字框(只在保存结果未知或写入暂停时显示) */
  private draftTa: HTMLTextAreaElement | null = null;
  private copyArea: HTMLElement | null = null;
  private writesPaused = false;
  private signing = false;
  private authorInput: HTMLInputElement | null = null;
  private ownsAuthor(): boolean { return !!this.loaded || (this.author.trim() !== '' && !this.signing && (this.hasDraftChanges() || this.restoredIds.length > 0)); }
  private syncCopy(): void {
    if (!this.copyArea) return;
    if (!this.draftAtRisk) { this.copyArea.empty(); this.draftTa = null; return; }
    if (!this.draftTa) this.drawDraftCopy(this.copyArea); else this.draftTa.value = this.currentDraft();
  }
  private weekDate: HTMLInputElement | null = null;
  private draftId = this.newDraftId();
  private restoredIds: string[] = [];
  private draftFinished = false;
  private draftWritten = false;
  private draftConflict = false;
  private draftStatus = '';
  private draftArea: HTMLElement | null = null;
  private rowNotes = new Map<Row, HTMLElement>();
  private validationNote: HTMLElement | null = null;
  private recentArea: HTMLElement | null = null;
  private recentFiles: VaultFiles = new Map();
  private rowInputs = new WeakMap<Row, HTMLInputElement>();
  private composing = false;
  private guideArea: HTMLElement | null = null;
  private exampleRow: Row | null = null;
  private selectedDay: string;
  private calendar: WeekCalendarHandle | null = null;
  private calendarView: WeekCalendarMemory;
  private calendarAuthor: string;
  private reader?: ReportReader;
  private calendarHost: HTMLElement | null = null;
  private requestWeek: ((week: string, day?: string) => void) | null = null;
  private drawCalendar(): void {
    if (!this.calendarHost || !this.loader || this.closed) return;
    const state = { author: this.calendarAuthor, selectedDay: this.selectedDay, rows: this.rows, disabled: this.busy || this.draftAtRisk };
    if (this.calendar) this.calendar.update(state);
    else this.calendar = mountWeekCalendar(this.calendarHost, {
      ...state, memory: this.calendarView,
      ...(this.reader ? { loadWeeks: (author: string, weeks: readonly string[]) => this.reader!.weeks(author, weeks) } : {}),
      loadWeek: (author, week) => this.loader!(author, week),
      onSelectDay: day => { if (!this.busy && !this.draftAtRisk && isValidDate(day)) this.requestWeek?.(mondayOf(day), day); },
    });
  }


  private drawGuide(): void {
    if (!this.guideArea) return;
    this.guideArea.empty();
    if (this.loaded) return;
    mountReportGuide(this.guideArea, (example, start) => {
      if (this.busy || this.closed) return;
      if (start && this.exampleRow && this.rows.includes(this.exampleRow)) { this.rowInputs.get(this.exampleRow)?.focus(); return; }
      const empty = [...this.rows].reverse().find(r => !r.eventId && !r.stage && r.text.trim() === '');
      const row = empty ?? this.blankRow(this.defaultDay());
      row.type = example.type; row.text = example.text;
      if (!empty) this.rows.push(row);
      this.exampleRow = row; this.plan = null; this.rev++; this.draw(''); this.rowInputs.get(row)?.focus();
    }, () => this.busy || this.closed || this.draftConflict);
  }


  private rowProblems(): string[][] {
    const originals = this.loaded ? new Map(this.loaded.rows.filter(r => r.eventId).map(r => [r.eventId!, r])) : undefined;
    return validateRowsWithEntities(this.deals, this.engagements, this.rows, this.week, originals);
  }
  private refreshValidation(): void {
    const problems = this.rowProblems();
    this.rows.forEach((r, i) => {
      const note = this.rowNotes.get(r); if (!note) return;
      note.setText(problems[i]!.length ? `第 ${i + 1} 行：${problems[i]!.join('、')}。` : '');
      if (problems[i]!.length) note.addClass('df-error'); else note.removeClass('df-error');
    });
    const count = problems.filter(p => p.length > 0).length;
    let authorProblem = '';
    try { authorKey(this.author); } catch (e) { authorProblem = e instanceof Error ? e.message : String(e); }
    this.validationNote?.setText(count ? `${count} 行未补全，请按行内提示补充。${authorProblem}` : authorProblem || '各行已补全；保存前可预览改动。');
    if (this.authorInput) this.authorInput.disabled = this.busy || this.draftAtRisk || this.ownsAuthor();
    if (this.saveBtn) this.saveBtn.disabled = this.busy || this.draftConflict || this.writesPaused || count > 0 || authorProblem !== '';
  }
  /** Only an unowned/first signature can move its temporary slot. Authored
   * content uses the explicit switch, preserving its original scope and ids. */
  private changeSignature(author: string): void {
    if (author === this.author || this.ownsAuthor()) return;
    this.signing = true;
    const previous = this.drafts ? this.draftScope() : null;
    const previousIds = this.draftWritten ? [this.draftId, ...this.restoredIds] : [];
    this.author = author; this.draftId = this.newDraftId(); this.draftWritten = false; this.restoredIds = []; this.draftStatus = '';
    this.clearPlan();
    if (previous && this.draftWritten) {
      try { for (const id of previousIds) this.drafts!.store.retire(previous, id); }
      catch (e) { this.draftStatus = `署名已更改，旧本机副本清理失败：${String(e)}`; this.drawDraftArea(); }
    }
  }
  private appendRow(source?: Row, sameCompany = false): void {
    if (this.busy || this.closed) return;
    const day = source && isValidDate(source.day) && mondayOf(source.day) === this.week ? source.day : this.defaultDay();
    const next = this.blankRow(day);
    if (sameCompany && source && this.deals.some(d => d.id === source.dealId)) next.dealId = source.dealId;
    const found = source ? this.rows.indexOf(source) : -1;
    const index = found >= 0 ? found + 1 : this.rows.length;
    if (sameCompany && found < 0 && !this.loaded && !this.hasDraftChanges()) this.rows = [next];
    else this.rows.splice(index, 0, next);
    this.plan = null; this.rev++; this.draw(''); this.rowInputs.get(next)?.focus();
  }
  private enterNext(input: HTMLInputElement, row: Row): void {
    input.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing || this.composing || e.keyCode === 229 || this.busy) return;
      e.preventDefault(); this.appendRow(row, true);
    });
  }
  private drawRecent(): void {
    const area = this.recentArea; if (!area) return;
    area.empty(); area.createEl('span', { cls: 'df-hint', text: '最近项目 · 点一下带入空白记录' });
    const labels = dealSuggestionLabels(this.deals, this.engagements);
    for (const deal of captureCandidates(this.deals, this.recentFiles, '').slice(0, 8)) {
      const button = area.createEl('button', { cls: 'df-btn recent-project', text: labels[deal.id] ?? deal.name });
      button.disabled = this.busy || this.draftConflict || this.draftAtRisk;
      button.addEventListener('click', () => {
        if (this.busy || this.draftConflict || this.draftAtRisk) return;
        this.appendRow({ ...this.blankRow(this.defaultDay()), dealId: deal.id }, true);
      });
    }
  }


  private newDraftId(): string { return `${Date.now()}-${Math.random().toString(36).slice(2)}`; }
  private draftScope(): DraftScope { return { vault: this.drafts!.vault, entry: 'report', author: this.author.trim(), week: this.week }; }
  private persistDraft(): boolean {
    if (!this.drafts || this.draftFinished) return true;
    try {
      if (!this.hasDraftChanges() && !this.draftConflict) {
        if (this.draftWritten) {
          this.retireDraft(); this.draftId = this.newDraftId(); this.restoredIds = []; this.draftWritten = false;
          this.draftStatus = '当前内容与已存周报一致，没有待恢复改动。';
        }
        return true;
      }
      this.drafts.store.write(this.draftScope(), this.draftId, { rows: this.rows, affairs: this.affairs, loaded: this.loaded, sourceIds: this.restoredIds });
      this.draftWritten = true;
      if (!this.draftConflict) this.draftStatus = '已暂存到本机；关闭后可选择恢复。';
      this.draftAtRisk = this.draftConflict || this.writesPaused;
      return true;
    } catch (e) {
      this.draftStatus = `本机暂存失败：${e instanceof Error ? e.message : String(e)} 请复制完整草稿留底。`;
      this.draftAtRisk = true;
      return false;
    }
  }
  private retireDraft(): void {
    if (!this.drafts) return;
    // Each key is independent: failure leaves a recoverable draft, never partial vault writes.
    for (const id of new Set([this.draftId, ...this.restoredIds])) this.drafts.store.retire(this.draftScope(), id);
  }
  private discardDraft(): void {
    if (this.busy) return;
    try { this.retireDraft(); } catch (e) { this.draftStatus = `丢弃失败：${String(e)}`; this.drawDraftArea(); return; }
    const hadConflict = this.draftConflict;
    this.draftId = this.newDraftId(); this.draftWritten = false; this.restoredIds = []; this.draftConflict = false; this.draftAtRisk = this.writesPaused;
    if (hadConflict) this.loaded = null;
    this.rows = this.loaded?.rows.map(r => ({ ...r })) ?? [this.blankRow(this.defaultDay())];
    this.affairs = this.loaded?.affairs.join('\n') ?? ''; this.plan = null; this.rev++; this.draftStatus = '已明确丢弃本机草稿。'; this.draw('');
    if (hadConflict && this.loader) void this.load(this.author, true);
  }
  private async restoreDraft(draft: LocalDraft): Promise<void> {
    if (this.busy || this.closed) return;
    this.setBusy(true, 'preview');
    const revision = this.rev;
    let current: LoadedReport | null = null;
    let error = '';
    try { current = this.loader && this.author.trim() ? await (this.reader ? this.reader.load(this.author, this.week) : this.loader(this.author.trim(), this.week)) : null; }
    catch (e) { error = String(e); }
    this.setBusy(false);
    if (this.closed || revision !== this.rev) return;
    // Do not replace text typed since the offer: it has its own durable slot.
    if (!this.persistDraft()) { this.drawDraftArea(); this.syncCopy(); return; }
    this.signing = false;
    this.draftId = this.newDraftId(); this.draftWritten = false; this.restoredIds = [...new Set([draft.id, ...(draft.content.sourceIds ?? [])])];
    const content = draft.content;
    this.loaded = content.loaded;
    this.rows = content.rows.map(r => ({ ...r })); this.affairs = content.affairs;
    this.stageChoices = new WeakMap();
    for (const row of this.rows) {
      if (row.stage?.toStage) this.stageChoices.set(row, `to:${row.stage.toStage}`);
      else if (row.stage?.outcome) this.stageChoices.set(row, `out:${row.stage.outcome}`);
    }
    this.draftConflict = error !== '' || JSON.stringify(current?.snapshot ?? null) !== JSON.stringify(content.loaded?.snapshot ?? null);
    this.draftAtRisk ||= this.draftConflict;
    this.draftStatus = this.draftConflict ? `目标周报已变化或无法读取；保留原快照和文字，请复制后协调。${error}` : '已恢复本机草稿；请重新预览并确认。';
    this.plan = null; this.rev++; this.draw('');
  }
  private drawDraftArea(): void {
    if (!this.draftArea || !this.drafts) return;
    const area = this.draftArea; area.empty();
    area.createDiv({ cls: 'df-note draft-status', text: this.draftStatus || '草稿只暂存本机，不计入正式记录。', attr: STATUS_ATTR });
    area.createDiv({ cls: 'df-hint', text: '恢复会替换当前表格；当前编辑会先另存为本机草稿。' });
    try {
      for (const draft of this.drafts.store.list(this.draftScope()).filter(d => d.id !== this.draftId && !this.restoredIds.includes(d.id))) {
        const restore = area.createEl('button', { text: `恢复本机草稿（${new Date(draft.updated).toLocaleString()}）`, cls: 'df-btn restore-draft' });
        restore.disabled = this.busy || this.draftConflict;
        restore.addEventListener('click', () => { void this.restoreDraft(draft); });
        const discard = area.createEl('button', { text: '丢弃这份本机草稿', cls: 'df-btn discard-stored-draft' });
        discard.disabled = this.busy;
        discard.addEventListener('click', () => {
          if (this.busy) return;
          try { for (const id of new Set([draft.id, ...(draft.content.sourceIds ?? [])])) this.drafts!.store.retire(this.draftScope(), id); this.drawDraftArea(); }
          catch (e) { this.draftStatus = `丢弃失败：${String(e)}`; this.drawDraftArea(); }
        });
      }
    } catch (e) {
      area.createDiv({ cls: 'df-error', text: String(e), attr: ALERT_ATTR });
    }
    const discard = area.createEl('button', { text: '丢弃当前草稿', cls: 'df-btn discard-current-draft' });
    discard.disabled = this.busy;
    discard.addEventListener('click', () => this.discardDraft());
    if (this.draftConflict) {
      const ta = area.createEl('textarea', { cls: 'draft-original', attr: { readonly: 'true', 'aria-label': '草稿原快照' } });
      ta.value = JSON.stringify(this.loaded?.snapshot ?? null, null, 2);
    }
  }

  constructor(
    app: App,
    private deals: readonly Deal[],
    private week: string,
    private readonly today: string,
    private author: string,
    private readonly preview: (rows: Row[], author: string, extra: DraftExtra) => Promise<SavePlan>,
    private readonly onSave: (rows: Row[], author: string, extra: DraftExtra) => Promise<void>,
    private readonly engagements: readonly Engagement[] = [],
    /** 读这位作者在指定周的周报(没有返回 null;对不上抛错,消息给用户看) */
    private readonly loader?: (author: string, week: string) => Promise<LoadedReport | null>,
    private readonly drafts: ReportDraftStore | undefined = reportDraftStore(app),
    initialFiles?: VaultFiles,
    /** AI 工作台放进来的待核对内容(#97、#99):载入已存周报之后追加成新行,不改已有行 */
    private seed?: ReportSeed,
  ) {
    super(app);
    styleModal(this, true); this.modalEl.addClass('df-report');
    this.selectedDay = mondayOf(this.today) === this.week ? this.today : this.week;
    this.rows = [this.blankRow(this.defaultDay())];
    this.calendarView = calendarMemory(this.selectedDay); this.calendarAuthor = author.trim();
    this.recentFiles = initialFiles ?? new Map();
    if (typeof app.vault?.getFiles === 'function') this.reader = new ReportReader(() => readVaultFiles(app, true), initialFiles);
  }
  private defaultDay(): string { return isValidDate(this.selectedDay) && mondayOf(this.selectedDay) === this.week ? this.selectedDay : (mondayOf(this.today) === this.week ? this.today : this.week); }
  private blankRow(day: string): Row { return { dealId: '', type: '进展', text: '', day }; }

  private hasDraftChanges(): boolean {
    const original = this.loaded?.rows ?? [this.blankRow(this.defaultDay())];
    return this.affairs !== (this.loaded?.affairs.join('\n') ?? '')
      || this.rows.length !== original.length
      || this.rows.some((row, i) => {
        const before = original[i]!;
        return row.eventId !== before.eventId || row.dealId !== before.dealId || row.type !== before.type
          || row.text !== before.text || row.day !== before.day || row.engagementId !== before.engagementId || row.plannedDay !== before.plannedDay
          || row.stage !== undefined;
      });
  }

  private async switchWeek(week: string, selectedDay = week): Promise<void> {
    if (this.busy || this.closed || this.draftAtRisk || week === this.week) return;
    this.draftId = this.newDraftId(); this.draftWritten = false; this.restoredIds = []; this.draftStatus = '';
    this.week = week; this.selectedDay = selectedDay;
    this.offerSeq++;
    this.loaded = null;
    this.rows = [this.blankRow(this.defaultDay())];
    this.affairs = '';
    this.offer = null;
    this.loadError = '';
    this.plan = null;
    this.rev++;
    this.draw('');
    if (this.author.trim() !== '') await this.load(this.author, true);
    if (!this.closed && this.week === week) this.weekDate?.focus();
  }

  private drawWeekPicker(body: HTMLElement): void {
    const area = body.createDiv({ cls: 'df-field' });
    const picker = area.createDiv({ cls: 'df-week-picker' });
    const previous = this.track(picker.createEl('button', { text: '上周', cls: 'df-btn previous-week' }));
    const date = this.track(picker.createEl('input', { type: 'date', cls: 'week-date', attr: { 'aria-label': '周内任意日期' } }));
    date.value = this.week;
    this.weekDate = date;
    const choose = this.track(picker.createEl('button', { text: '切换到该日期所在周', cls: 'df-btn choose-week' }));
    const note = area.createDiv({ cls: 'df-note week-note', attr: STATUS_ATTR });
    const confirm = area.createDiv({ cls: 'df-week-picker' });
    confirm.hidden = true;
    const keep = this.track(confirm.createEl('button', { text: '保留当前草稿', cls: 'df-btn keep-week-draft' }));
    const discard = this.track(confirm.createEl('button', { text: '放弃草稿并切换', cls: 'df-btn discard-week-draft' }));
    let requested = this.week, requestedDay = this.selectedDay;
    const request = (week: string, day = week): void => {
      if (this.busy || this.closed || this.draftAtRisk) return;
      if (week === this.week) {
        if (day !== this.selectedDay) {
          const pristine = !this.loaded && !this.hasDraftChanges();
          this.selectedDay = day;
          if (pristine && this.rows.length === 1) this.rows[0]!.day = day;
          this.draw(''); return;
        }
        date.value = this.week;
        note.setText('');
        confirm.hidden = true;
      } else if (this.hasDraftChanges()) {
        requested = week; requestedDay = day;
        note.setText(`切到 ${isoWeekKey(week)} 前，请处理当前未保存的草稿。`);
        confirm.hidden = false;
        keep.focus();
      } else {
        void this.switchWeek(week, day);
      }
    };
    this.requestWeek = request;
    this.calendarHost = area.createDiv({ cls: 'report-calendar-host' }); this.drawCalendar();
    previous.addEventListener('click', () => request(addDays(mondayOf(this.today), -7)));
    date.addEventListener('input', () => {
      note.setText('');
      confirm.hidden = true;
    });
    choose.addEventListener('click', () => {
      if (this.busy || this.draftAtRisk) return;
      const week = isValidDate(date.value) ? mondayOf(date.value) : '';
      if (!isValidDate(week) || !isValidDate(addDays(week, 6))) {
        confirm.hidden = true;
        note.setText('请选择有效日期。');
        return;
      }
      request(week);
    });
    keep.addEventListener('click', () => {
      if (confirm.hidden) return;
      request(this.week, this.selectedDay);
      date.focus();
    });
    discard.addEventListener('click', () => {
      if (confirm.hidden || this.busy) return;
      try { this.retireDraft(); void this.switchWeek(requested, requestedDay); }
      catch (e) { note.setText(`丢弃失败：${String(e)}`); }
    });
    if (this.draftAtRisk) {
      for (const control of [previous, date, choose]) this.fixed.add(control);
      note.setText('请先复制当前草稿留底，并按保存提示处理。');
    }
  }

  override onOpen(): void {
    this.closed = false; this.rev++; this.draw('');
    this.contentEl.addEventListener('compositionstart', () => { this.composing = true; });
    this.contentEl.addEventListener('compositionend', () => { this.composing = false; });
    if (this.reader) void this.reader.snapshot(true).then(files => {
      if (!this.closed) { this.recentFiles = files; this.drawRecent(); }
    }).catch(() => { if (this.recentArea) this.recentArea.createEl('span', { text: '最近记录暂时读不到，仍可选公司。', cls: 'df-hint' }); });
    if (this.loader && this.author.trim() !== '') void this.load(this.author, true, true).then(() => this.applySeed());
    else this.applySeed();
  }

  /** 工作台的内容只追加为新行与新公司事务;与表格已有内容相同的跳过。仍要用户预览并确认保存。 */
  private applySeed(): void {
    const seed = this.seed;
    if (!seed || this.closed) return;
    this.seed = undefined;
    const r = mergeSeed(this.rows, this.affairs, seed, !this.loaded && !this.hasDraftChanges());
    this.rows = r.rows; this.affairs = r.affairs;
    const notes: string[] = [];
    r.added.forEach((row, i) => {
      if (row.stage?.toStage) this.stageChoices.set(row, `to:${row.stage.toStage}`);
      else if (row.stage?.outcome) this.stageChoices.set(row, `out:${row.stage.outcome}`);
      if (r.addedHints[i]) notes.push(`第 ${this.rows.indexOf(row) + 1} 行:${r.addedHints[i]}`);
    });
    notes.push(...(seed.notes ?? []));
    const affairs = seed.affairs.length ? `、公司事务 ${seed.affairs.length} 条` : '';
    const skipped = r.skipped ? `;与表格已有内容相同的 ${r.skipped} 条已跳过` : '';
    this.plan = null; this.rev++;
    this.draw(`已从 AI 工作台(${seed.source})放入 ${r.added.length} 条记录${affairs}${skipped}。请逐条核对公司、类型、日期与归属,再预览、确认保存;不保存不会写入任何文件。${notes.length ? `\n${notes.join(';')}。` : ''}`);
  }

  /**
   * 读盘载入这位作者在选中周的周报。auto:打开弹窗或切周后自动载入(没有就保持空草稿);否则是人点了「载入」。
   * 载入会替换当前草稿;失败时把原因留在弹窗里。
   */
  private async load(author: string, auto: boolean, initial = false): Promise<void> {
    if (!this.loader || this.busy || this.closed || this.draftAtRisk) return;
    if (!this.persistDraft()) { this.drawDraftArea(); this.syncCopy(); return; }
    const rev = ++this.rev;
    this.offerSeq++;
    this.setBusy(true, 'preview');
    try {
      const got = await (this.reader ? this.reader.load(author, this.week, initial) : this.loader(author, this.week));
      this.setBusy(false);
      if (this.closed || rev !== this.rev) return;
      this.offer = null;
      this.loadError = '';
      if (got) {
        this.draftId = this.newDraftId(); this.draftWritten = false; this.restoredIds = []; this.signing = false;
        this.loaded = got;
        this.rows = got.rows.map(r => ({ ...r }));
        this.affairs = got.affairs.join('\n');
        this.author = author;
      } else if (!auto) {
        this.loadError = `「${author}」${this.weekLabel()}还没有周报。`;
      }
      this.plan = null; this.rev++; this.draw('');
    } catch (e) {
      this.setBusy(false);
      if (this.closed || rev !== this.rev) return;
      this.offer = null; // 载入失败:只显示原因,不再给「载入」按钮
      this.loadError = e instanceof Error ? e.message : String(e);
      this.plan = null; this.rev++; this.draw('');
    }
  }

  /** 作者框失去焦点后:这个人在选中周已有周报就提示可以载入(不自动替换已经写了的草稿)。 */
  private async checkOffer(author: string): Promise<void> {
    if (!this.loader || this.loaded || this.draftAtRisk || author.trim() === '') return;
    const seq = ++this.offerSeq; // 只认最后一次检查的结果:先发出的检查晚回来,不能盖掉后来的
    let has = false;
    let err = '';
    try { has = (await (this.reader ? this.reader.load(author, this.week) : this.loader(author, this.week))) !== null; } catch (e) { err = e instanceof Error ? e.message : String(e); }
    if (this.closed || seq !== this.offerSeq || this.author !== author || this.loaded || this.draftAtRisk) return;
    this.offer = has ? author : null; // 载入会失败的不给「载入」按钮,只显示原因
    this.loadError = err;
    this.drawLoadArea(); // 只重画这一小块:不清掉别的提示,输入焦点也不丢
  }

  private weekLabel(): string { return this.week === mondayOf(this.today) ? '本周' : '所选周'; }

  /** 作者框下面的载入提示:失败原因,或「载入 X 的已存周报」按钮。 */
  private drawLoadArea(): void {
    const area = this.loadArea;
    if (!area) return;
    if (this.loadBtn) { this.controls = this.controls.filter(c => c !== this.loadBtn); this.loadBtn = null; } // 旧按钮已脱离页面,不再跟着忙碌态
    area.empty();
    if (this.loadError !== '') area.createDiv({ cls: 'df-msg df-error load-note', text: this.loadError, attr: ALERT_ATTR });
    if (this.offer !== null && !this.loaded && !this.draftAtRisk) {
      const who = this.offer;
      const ld = this.track(area.createEl('button', { text: `载入「${who}」${this.weekLabel()}已存的周报(会替换当前草稿)`, cls: 'df-btn load-saved' }));
      ld.disabled = this.busy;
      this.loadBtn = ld;
      ld.addEventListener('click', () => { void this.load(who, false); });
    }
  }

  /** 载入时有、现在表格里没有的记录 ID:保存会移除它们。 */
  private removals(): string[] {
    if (!this.loaded) return [];
    const kept = new Set(this.rows.map(r => r.eventId).filter((x): x is string => x !== undefined));
    return this.loaded.rows.map(r => r.eventId!).filter(id => !kept.has(id));
  }

  private extra(): DraftExtra {
    return {
      week: this.week,
      affairs: this.affairs.split('\n'),
      ...(this.loaded ? { base: this.loaded.snapshot } : {}),
      ...(this.plan ? { confirmedRemovals: this.plan.remove.map(r => r.id) } : {}),
    };
  }

  private track<T extends Control>(c: T): T { this.controls.push(c); return c; }

  private draw(msg: string): void {
    this.persistDraft();
    this.calendar?.destroy(); this.calendar = null; this.calendarHost = null; this.requestWeek = null;
    this.copyArea = null; this.draftTa = null;
    const { contentEl } = this;
    contentEl.empty();
    this.planEl = null;
    this.controls = []; this.secondaryWrites = [];
    this.fixed = new Set();
    this.saveBtn = null;
    this.rowNotes.clear(); this.validationNote = null;
    // 结构:头 / 体 / 尾(尾固定在底部,提示条紧贴它上方,所以保存被拒时一定看得见)。样式见 styles.css 与 DESIGN.md §10。
    const head = contentEl.createDiv({ cls: 'df-head' });
    head.createEl('h3', { cls: 'df-title', text: '写周报' });
    head.createDiv({ cls: 'df-sub', text: `${isoWeekKey(this.week)} · ${this.week.slice(5)} 起` });
    const body = contentEl.createDiv({ cls: 'df-body' });
    if (this.deals.length === 0) body.createDiv({ cls: 'df-hint', text: '还没有项目。可在公司一栏点「新建项目」，确认后再保存周报。' });
    this.guideArea = body.createDiv(); this.drawGuide();
    this.draftArea = body.createDiv({ cls: 'local-draft-area' });
    this.drawDraftArea();
    this.drawWeekPicker(body);
    const field = dialogField(body, this.loaded ? `作者 · 正在编辑这位作者${this.weekLabel()}已保存的周报` : '作者 · 一人一周一篇,别人的周报不会被覆盖');
    const who = this.track(field.createEl('input', { type: 'text', cls: 'author', placeholder: '你的名字' }));
    who.value = this.author; this.authorInput = who;
    who.addEventListener('input', () => {
      if (this.busy || this.draftAtRisk) return;
      this.changeSignature(who.value);
      this.offerSeq++; // 作者变了:还在路上的检查结果一律作废
      if (this.offer !== null || this.loadError !== '') { this.offer = null; this.loadError = ''; this.drawLoadArea(); }
    });
    who.addEventListener('change', () => { if (!this.busy) { this.signing = false; this.author = this.author.trim(); this.calendarAuthor = this.author; who.value = this.author; this.refreshValidation(); this.drawCalendar(); void this.checkOffer(this.author); } });
    if (this.draftAtRisk) this.fixed.add(who);
    if (this.ownsAuthor()) this.fixed.add(who);
    {
      const sw = this.track(field.parentElement!.createEl('button', { text: '换作者（先保留当前草稿）', cls: 'df-btn df-ghost switch-author' }));
      if (this.draftAtRisk) this.fixed.add(sw);
      sw.addEventListener('click', () => {
        if (this.busy || this.draftAtRisk) return;
        if (!this.persistDraft()) { this.drawDraftArea(); this.syncCopy(); return; }
        this.signing = false; this.draftId = this.newDraftId(); this.draftWritten = false; this.restoredIds = []; this.draftStatus = '';
        this.loaded = null; this.rows = [this.blankRow(this.defaultDay())]; this.affairs = ''; this.author = ''; this.calendarAuthor = ''; this.offer = null; this.loadError = '';
        this.plan = null; this.rev++; this.draw('');
      });
    }
    this.loadArea = field.parentElement!.createDiv({ cls: 'load-area' });
    this.drawLoadArea();
    this.recentArea = body.createDiv({ cls: 'recent-projects' }); this.drawRecent();
    const paste = body.createEl('textarea', { cls: 'report-paste', placeholder: '粘贴一段话整理成记录 · 即将推出', attr: { disabled: true, 'aria-label': '粘贴整理（即将推出）', rows: 2 } });
    paste.disabled = true;
    const labels = dealSuggestionLabels(this.deals, this.engagements);
    const grid = body.createDiv({ cls: 'report-table', attr: { role: 'table', 'aria-label': '周报记录表格' } });
    const header = grid.createDiv({ cls: 'report-table-head', attr: { role: 'row' } });
    for (const text of ['公司', '类型', '内容', '日期', '归属', '阶段变化', '操作']) header.createDiv({ text, attr: { role: 'columnheader' } });
    const table = grid.createDiv({ cls: 'df-rows deal-flow-rows', attr: { role: 'rowgroup' } });
    this.rows.forEach((r, i) => {
      const line = table.createDiv({ cls: 'df-row deal-flow-row', attr: { role: 'row', 'aria-label': `第 ${i + 1} 行` } });
      const cells = Array.from({ length: 7 }, () => line.createDiv({ cls: 'report-cell', attr: { role: 'cell' } }));
      const company = cells[0]!, typeCell = cells[1]!, content = cells[2]!, date = cells[3]!, attribution = cells[4]!, stage = cells[5]!, actions = cells[6]!;
      actions.addClass('report-actions');
      const lockedRow = r.locked !== undefined;
      const find = this.track(company.createEl('input', { type: 'text', cls: 'deal-filter', placeholder: '名字或别名…', attr: { 'aria-label': '按名字或别名筛选公司' } }));
      find.value = this.filters.get(r) ?? '';
      const deal = this.track(company.createEl('select', { cls: 'deal', attr: { 'aria-label': '公司' } }));
      const hint = company.createDiv({ cls: 'df-note filter-note', attr: STATUS_ATTR });
      const inline = this.track(company.createEl('fieldset', { cls: 'report-inline' })); this.secondaryWrites.push(inline); let mounted = false;
      if (this.draftConflict || this.draftAtRisk) this.fixed.add(inline);
      const offerCreate = (): void => {
        const query = this.filters.get(r) ?? '';
        inline.hidden = lockedRow || (query.trim() === '' && this.deals.length > 0);
        if (inline.hidden || mounted) return;
        mounted = true; let created = false;
        mountInlineDealCreate(inline, this.app, {
          getInitialName: () => this.filters.get(r) ?? '',
          disabled: () => this.busy || this.closed || lockedRow || this.draftConflict || this.draftAtRisk,
          onBusy: busy => { this.setBusy(busy, 'preview'); if (!busy && created && !this.closed) this.rowInputs.get(r)?.focus(); },
          onCreated: deal => {
            created = true; this.deals = [...this.deals, deal]; r.dealId = deal.id; delete r.engagementId; this.clearStage(r); this.filters.delete(r);
            this.plan = null; this.rev++; this.persistDraft(); if (!this.closed) this.draw('');
          },
        });
      };
      const fill = (): void => {
        deal.empty(); deal.createEl('option', { text: (this.filters.get(r) ?? '').trim() !== '' ? '选择公司(按输入筛选)…' : '选择公司…', value: '' });
        const hits = suggestDeals(this.deals, this.filters.get(r) ?? '');
        const shown = new Set<string>();
        for (const h of hits) {
          shown.add(h.deal.id);
          const base = labels[h.deal.id] ?? h.deal.name;
          deal.createEl('option', { text: h.via === 'alias' ? `${base}(别名:${h.alias})` : base, value: h.deal.id });
        }
        const picked = this.deals.find(d => d.id === r.dealId);
        if (picked && !shown.has(picked.id)) deal.createEl('option', { text: labels[picked.id] ?? picked.name, value: picked.id });
        deal.value = r.dealId;
        hint.setText(hits.length === 0 && (this.filters.get(r) ?? '') !== '' ? '没有项目叫这个名字或别名;可先用「新建项目」建一个。' : '');
        offerCreate();
      };
      const choose = (id: string): void => {
        if (this.busy) return;
        this.filters.delete(r); r.dealId = id; delete r.engagementId; this.clearStage(r);
        this.plan = null; this.rev++; this.draw('');
      };
      find.addEventListener('input', () => { if (this.busy) return; this.filters.set(r, find.value); fill(); });
      find.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key !== 'Enter' || e.isComposing || this.composing || e.keyCode === 229 || this.busy) return;
        const first = suggestDeals(this.deals, this.filters.get(r) ?? '')[0];
        if ((this.filters.get(r) ?? '').trim() !== '' && first) { e.preventDefault?.(); choose(first.deal.id); this.rowInputs.get(r)?.focus(); }
      });
      fill(); deal.addEventListener('change', () => choose(deal.value));
      const type = this.track(typeCell.createEl('select', { cls: 'type', attr: { 'aria-label': '类型' } }));
      for (const t of EVENT_TYPES) type.createEl('option', { text: t, value: t });
      type.value = r.type;
      type.addEventListener('change', () => {
        if (this.busy) return;
        const hadStageUi = r.type === '决策', hadTodoUi = r.type === '待办'; r.type = type.value as EventType;
        if (r.type !== '决策') this.clearStage(r);
        if (r.type !== '待办') delete r.plannedDay;
        if (hadStageUi || hadTodoUi || r.type === '决策' || r.type === '待办') { this.plan = null; this.rev++; this.draw(''); } else this.clearPlan();
      });
      const text = this.track(content.createEl('input', { type: 'text', cls: 'text', placeholder: '这条要记什么?', attr: { 'aria-label': '内容' } }));
      text.value = r.text; this.rowInputs.set(r, text); this.enterNext(text, r);
      text.addEventListener('input', () => { if (this.busy) return; r.text = text.value; this.clearPlan(); });
      const day = this.track(date.createEl('select', { cls: 'day', attr: { 'aria-label': '日期' } }));
      for (let k = 0; k < 7; k++) { const d = addDays(this.week, k); day.createEl('option', { text: d, value: d }); }
      day.value = r.day; day.addEventListener('change', () => { if (this.busy) return; r.day = day.value; this.clearPlan(); });
      const original = r.eventId ? this.loaded?.rows.find(row => row.eventId === r.eventId) : undefined;
      if (original?.type === '待办') this.fixed.add(day);
      const engSel = this.drawEngagementPicker(attribution, r);
      if (r.type === '待办') this.drawTodoPicker(stage, r);
      if (lockedRow) {
        for (const c of [find, deal, type, text, day]) this.fixed.add(c);
        if (engSel) this.fixed.add(engSel);
        stage.createDiv({ cls: 'df-note lock-note', text: `🔒 已记录${r.locked},不可删除或修改,只能用新事件更正` });
      } else this.drawStagePicker(stage, r);
      const move = (to: number): void => {
        if (this.busy || to < 0 || to >= this.rows.length) return;
        const [x] = this.rows.splice(i, 1); this.rows.splice(to, 0, x!);
        this.plan = null; this.rev++; this.draw('');
      };
      const up = this.track(actions.createEl('button', { text: '↑', cls: 'df-iconbtn up', attr: { 'aria-label': '上移这一行' } })); up.addEventListener('click', () => move(i - 1));
      const down = this.track(actions.createEl('button', { text: '↓', cls: 'df-iconbtn down', attr: { 'aria-label': '下移这一行' } })); down.addEventListener('click', () => move(i + 1));
      const ins = this.track(actions.createEl('button', { text: '＋', cls: 'df-iconbtn ins', attr: { 'aria-label': '在下方插入一行' } })); ins.addEventListener('click', () => this.appendRow(r));
      const again = this.track(actions.createEl('button', { text: '同项目再记', cls: 'df-btn same-project', attr: { 'aria-label': '同项目再记一条' } })); again.addEventListener('click', () => this.appendRow(r, true));
      if (!lockedRow) {
        const del = this.track(actions.createEl('button', { text: '✕', cls: 'df-iconbtn del', attr: { 'aria-label': '删除这一行' } }));
        del.addEventListener('click', () => { if (this.busy) return; this.rows.splice(i, 1); this.plan = null; this.rev++; this.draw(''); });
      }
      const note = line.createDiv({ cls: 'row-problems', attr: STATUS_ATTR }); this.rowNotes.set(r, note);
    });
    const add = this.track(body.createEl('button', { text: '＋ 添加一行', cls: 'df-add add' }));
    add.addEventListener('click', () => this.appendRow());
    const af = dialogField(body, '公司事务 · 不属于任何项目的议题,一行一条;不产生项目事件');
    const affairs = this.track(af.createEl('textarea', { cls: 'affairs', attr: { rows: 3, placeholder: '例如:行政:续签办公室租约' } }));
    affairs.value = this.affairs;
    affairs.addEventListener('input', () => { if (this.busy) return; this.affairs = affairs.value; this.clearPlan(); });
    body.createDiv({ cls: 'df-msg df-error deal-flow-msg', text: msg, attr: ALERT_ATTR });
    this.copyArea = body.createDiv({ cls: 'draft-copy-area' }); this.syncCopy();
    if (this.plan) {
      const p = body.createDiv({ cls: 'df-msg df-plan deal-flow-plan', attr: STATUS_ATTR });
      this.planEl = p;
      const lines = p.createDiv({ cls: 'plan-lines' }); // 圆点在左,几段说明在右边上下排
      const pl = this.plan;
      if (!this.loaded) lines.createDiv({ text: `将新增 ${pl.add.length} 条事件(每条一篇事件笔记,编号在保存时生成),并写入周报:${pl.files.join('、')}` });
      else if (pl.noop) lines.createDiv({ text: '没有任何改动,保存不会写入任何文件。' });
      else lines.createDiv({ text: `将新增 ${pl.add.length} 条、保留 ${pl.keep.length} 条(其中改动 ${pl.update?.length ?? 0} 条)、移除 ${pl.remove.length} 条事件;${pl.files.length ? `并更新周报:${pl.files.join('、')}` : '周报原文不变'}` });
      const itemText = (x: { dealName: string; type: string; day: string; text: string }): string => `${x.dealName} · ${x.type} · ${x.day} · ${x.text}`;
      if (pl.remove.length > 0) {
        const rm = lines.createDiv({ cls: 'plan-remove' });
        rm.createDiv({ text: `将移除(保存后这些事件笔记会被删除):` });
        for (const x of pl.remove) rm.createDiv({ cls: 'plan-remove-item', text: itemText(x) });
      }
      if (pl.update?.length) {
        const up = lines.createDiv({ cls: 'plan-update' });
        up.createDiv({ text: '将改动:' });
        for (const x of pl.update) up.createDiv({ cls: 'plan-update-item', text: itemText(x) });
      }
      if (pl.affairs) lines.createDiv({ cls: 'plan-affairs', text: `公司事务 ${pl.affairs} 条(写在周报里,不产生事件)` });
      if (this.plan.changes?.length) lines.createDiv({ cls: 'plan-changes', text: `并更新跟进的阶段:${this.plan.changes.join(';')}(这些决策事件写入后不可删除,只能用新事件更正)` });
    }
    const foot = contentEl.createDiv({ cls: 'df-foot' });
    foot.createEl('span', { cls: 'df-status df-hint', text: this.drafts ? '本机草稿自动暂存；保存周报才写入正式记录' : '保存前先预览:不点保存不会写任何文件' });
    this.validationNote = foot.createDiv({ cls: 'df-hint report-validation', attr: STATUS_ATTR });
    if (this.deals.length === 0) {
      const close = this.track(foot.createEl('button', { text: '关闭', cls: 'df-btn cancel' })); close.addEventListener('click', () => this.close());
    }
    const prev = this.track(foot.createEl('button', { text: '预览', cls: 'df-btn preview' }));
    prev.addEventListener('click', () => { void this.doPreview(); });
    const save = this.track(foot.createEl('button', { text: this.saveLabel(), cls: 'df-btn df-primary save' }));
    save.addEventListener('click', () => { void this.doSave(); });
    this.saveBtn = save;
    if (this.draftConflict) { this.fixed.add(prev); this.fixed.add(save); }
    this.applyBusy();
  }

  /**
   * 这一行归属哪条跟进:没有可归属的跟进只属于项目;只有一条自动归到它(仍可改成「仅项目」);
   * 有多条必须选其一或「仅项目」(没选时保存会被拒绝并写明第几行)。
   */
  private drawEngagementPicker(line: HTMLElement, r: Row): HTMLSelectElement | null {
    if (r.dealId === '') return null;
    const options = attributableEngagements(this.engagements, r.dealId);
    // 已存记录原来归属的跟进可能已经结束(不再可归属):仍然列出来,保持原归属
    const kept = r.eventId !== undefined && r.engagementId !== undefined && r.engagementId !== PROJECT_ONLY && !options.some(e => e.id === r.engagementId)
      ? this.engagements.find(e => e.id === r.engagementId) : undefined;
    if (options.length === 0 && !kept) { line.createDiv({ cls: 'df-note engagement-note', text: '仅属于项目(还没有可归属的跟进)' }); return null; }
    const labels = engagementLabels(kept ? [...options, kept] : options);
    const sel = this.track(line.createEl('select', { cls: 'engagement', attr: { 'aria-label': '跟进' } }));
    // 只有一条时,「自动归到」就是它,不再重复列一遍;多条时必须明确选。
    sel.createEl('option', { text: options.length === 1 ? `自动归到:${labels[options[0]!.id]}` : '选择跟进…', value: '' });
    if (options.length > 1) for (const e of options) sel.createEl('option', { text: labels[e.id] ?? e.id, value: e.id });
    if (kept) sel.createEl('option', { text: `原归属:${labels[kept.id] ?? kept.id}`, value: kept.id });
    sel.createEl('option', { text: '仅项目', value: PROJECT_ONLY });
    // 只有一条时没有单独的选项:已存记录正好归在它上面,就显示为「自动归到」那一项(值不变)
    sel.value = options.length === 1 && r.engagementId === options[0]!.id ? '' : r.engagementId ?? '';
    sel.addEventListener('change', () => {
      if (this.busy) return;
      if (sel.value === '') delete r.engagementId; else r.engagementId = sel.value;
      this.clearStage(r); // 阶段选项取决于所选跟进的当前阶段:换了跟进就清掉
      this.plan = null; this.rev++; this.draw('');
    });
    return sel;
  }

  private drawTodoPicker(line: HTMLElement, row: Row): void {
    const planned = this.track(line.createEl('input', {
      type: 'date', cls: 'planned-day', attr: { 'aria-label': '计划日期（可选）' },
    }));
    planned.value = row.plannedDay ?? '';
    planned.addEventListener('change', () => {
      if (this.busy) return;
      if (planned.value) row.plannedDay = planned.value;
      else delete row.plannedDay;
      this.clearPlan();
    });
    if (row.locked) this.fixed.add(planned);
    if (!row.eventId) return;
    const action = this.track(line.createEl('button', {
      text: row.locked ? '查看完成待办' : '安排/改期/完成', cls: 'df-btn edit-todo',
    }));
    this.secondaryWrites.push(action);
    action.addEventListener('click', () => { void this.editTodo(row); });
  }

  private async editTodo(row: Row): Promise<void> {
    if (this.busy || this.draftConflict || this.draftAtRisk || !row.eventId) return;
    if (this.hasDraftChanges()) {
      this.loadError = '请先保存当前表格编辑，再处理待办，当前输入仍保留。';
      this.drawLoadArea();
      return;
    }
    try {
      await openTodo(this.app, row.eventId, async () => {
        if (this.closed) return;
        if (this.hasDraftChanges()) {
          this.loadError = '待办已更新，当前草稿保留，请重新载入后再编辑。';
          this.drawLoadArea();
        } else await this.load(this.author, true);
      });
    } catch (error) { new Notice(String(error), 10000); }
  }

  private clearStage(r: Row): void { delete r.stage; this.stageChoices.delete(r); }

  /**
   * 决策可附阶段变化(WEEK-05):只在类型为「决策」且这一行已落到一条进行中的跟进时出现。
   * 选项只列合法的(推进只有下一步),回退与结局显示原因框(回退、放弃必填)。真正的校验仍在保存/预览时由核心再查一遍。
   */
  private drawStagePicker(line: HTMLElement, r: Row): void {
    // 行上带着阶段变化(例如 AI 工作台放进来的建议)但这里画不出可选的下拉时:说清楚并给出去掉它的按钮,不留看不见的状态(#99 M3)
    const orphan = (why: string): void => {
      if (!r.stage) return;
      const what = r.stage.toStage ? `阶段改为「${r.stage.toStage}」` : `结局「${r.stage.outcome ?? ''}」`;
      const box = line.createDiv({ cls: 'df-note stage-note stage-orphan', text: `这一行带着阶段建议(${what}),但${why},保存会被拒绝。` });
      const drop = this.track(box.createEl('button', { text: '去掉阶段建议', cls: 'df-btn drop-stage' }));
      drop.addEventListener('click', () => { if (this.busy) return; this.clearStage(r); this.plan = null; this.rev++; this.draw('已去掉这一行的阶段建议,请重新预览。'); });
    };
    if (r.type !== '决策' || r.dealId === '') { orphan(r.type !== '决策' ? '只有决策能附阶段变化' : '还没选公司'); return; }
    if (r.eventId !== undefined) { line.createDiv({ cls: 'df-note stage-note', text: '已保存的记录不能再附阶段变化;要记录阶段变化请新加一条决策' }); orphan('已保存的记录不能再附阶段变化'); return; }
    const a = resolveEngagement(this.engagements, r);
    if ('problem' in a) { line.createDiv({ cls: 'df-note stage-note', text: '先选跟进,才能附阶段变化' }); orphan('还没选跟进'); return; }
    if (a.id === null) { orphan('这家公司没有可归属的跟进(阶段变化必须指向一条跟进)'); return; } // 仅项目 / 没有跟进:不提供阶段变化
    const e = this.engagements.find(x => x.id === a.id);
    if (!e) { orphan('找不到这条跟进'); return; }
    const options = stageOptions(e);
    if (options.length === 0) { line.createDiv({ cls: 'df-note stage-note', text: '这条跟进已有结局,不能再改阶段' }); orphan('这条跟进已有结局'); return; }
    const want = this.stageChoices.get(r) ?? '';
    if (r.stage && !options.some(o => o.value === want)) { orphan(`它不在这条跟进(当前「${e.stage ?? '未知'}」)可选的阶段里`); return; }
    const bar = line.createDiv({ cls: 'df-row-stage' });
    const sel = this.track(bar.createEl('select', { cls: 'stage-choice', attr: { 'aria-label': '阶段变化' } }));
    sel.createEl('option', { text: '无阶段变化', value: '' });
    for (const o of options) sel.createEl('option', { text: o.label, value: o.value });
    sel.value = this.stageChoices.get(r) ?? '';
    const chosen = options.find(o => o.value === sel.value);
    if (chosen?.needsReason) {
      const reason = this.track(bar.createEl('input', { type: 'text', cls: 'stage-reason', placeholder: chosen.reasonRequired ? '必填:回退原因 / 放弃原因' : '选填:原因', attr: { 'aria-label': '原因' } }));
      reason.value = r.stage?.reason ?? '';
      this.enterNext(reason, r);
      reason.addEventListener('input', () => { if (this.busy) return; r.stage = parseStageChoice(sel.value, reason.value) ?? undefined; this.clearPlan(); });
    }
    sel.addEventListener('change', () => {
      if (this.busy) return;
      this.stageChoices.set(r, sel.value);
      const input = parseStageChoice(sel.value, '');
      if (input === null) this.clearStage(r); else r.stage = input;
      this.plan = null; this.rev++; this.draw('');
    });
  }

  /** 任何会让预览失效的编辑:移除已渲染的预览(不重绘,输入焦点不丢),并让进行中的预览作废。 */
  private clearPlan(): void {
    if (this.draftTa) this.draftTa.value = this.currentDraft(); // 留底的文字框跟着编辑同步(审计 r2 H4)
    this.rev++;
    this.plan = null;
    this.persistDraft(); this.drawDraftArea();
    this.planEl?.remove();
    this.planEl = null;
    if (!this.busy) this.saveBtn?.setText(this.saveLabel());
    this.refreshValidation(); this.drawCalendar();
    this.syncCopy();
    this.drawRecent();
    this.applyBusy();
  }

  private applyBusy(): void {
    for (const c of this.controls) c.disabled = this.busy || this.fixed.has(c);
    for (const group of this.secondaryWrites) group.disabled = this.busy || this.draftConflict || this.draftAtRisk;
    this.saveBtn?.setText(this.busy && this.busyKind === 'save' ? '保存中…' : this.saveLabel());
    this.refreshValidation();
  }

  /** 已看过当前预览、且有将移除的记录时,按钮本身写明这次会删除几条(不只靠上方的红字)。 */
  private saveLabel(): string {
    const n = this.removals().length;
    return this.plan && n > 0 ? `确认并保存(将删除 ${n} 条)` : '保存周报';
  }

  private setBusy(b: boolean, kind: 'preview' | 'save' = 'save'): void { this.busy = b; this.busyKind = b ? kind : null; this.applyBusy(); this.drawDraftArea(); this.drawRecent(); this.drawGuide(); this.drawCalendar(); this.syncCopy(); }

  private async doPreview(note = ''): Promise<void> {
    if (this.busy || this.draftConflict || this.writesPaused) return;
    const rev = this.rev;
    this.setBusy(true, 'preview');
    try {
      const plan = await this.preview(this.rows.map(r => ({ ...r })), this.author, { ...this.extra(), confirmedRemovals: undefined });
      this.setBusy(false);
      if (this.closed) return;
      if (rev !== this.rev) { this.plan = null; return; } // 期间内容变过:丢弃过期的预览
      this.plan = plan;
      this.draw(note);
    } catch (e) {
      this.setBusy(false);
      if (this.closed) return;
      this.plan = null;
      this.draw(e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * 整份草稿的纯文字与「复制完整草稿」按钮(审计 r1 H2)。文字框始终显示,剪贴板不可用时也能手动全选复制;
   * 按钮不受忙碌状态影响。文字按当前表格现算,改了草稿再复制拿到的是改过的。
   */
  /** 当前表格的完整草稿(纯文字):每次都按此刻的内容生成,不用绘制时的快照(审计 r2 H4)。 */
  private currentDraft(): string {
    return draftText({ author: this.author, week: this.week, rows: this.rows, affairs: this.affairs.split('\n') }, this.deals, this.engagements);
  }

  private drawDraftCopy(body: HTMLElement): void {
    const box = body.createDiv({ cls: 'df-draft-copy draft-copy' });
    const ta = box.createEl('textarea', { cls: 'draft-text', attr: { rows: 6, readonly: 'true', 'aria-label': '完整草稿(纯文字)' } });
    ta.value = this.currentDraft();
    this.draftTa = ta;
    const btn = box.createEl('button', { text: '复制完整草稿', cls: 'copy-draft' });
    const note = box.createDiv({ cls: 'df-note copy-note', attr: STATUS_ATTR });
    btn.addEventListener('click', () => {
      void (async () => {
        ta.value = this.currentDraft(); // 点的那一刻重新生成:出错之后又改过的内容也在里面
        try { await navigator.clipboard.writeText(ta.value); note.setText('已复制到剪贴板,可以粘贴到任意笔记里留底。'); }
        catch { note.setText('没能自动复制,请在上面的文字框里全选后手动复制。'); (ta as { select?: () => void }).select?.(); }
      })();
    });
  }

  /** 保存失败时弹窗保持打开、草稿保留,原因显示在弹窗里;成功才关闭。弹窗已被关掉时,失败改用提示告诉用户。 */
  private async doSave(): Promise<void> {
    if (this.busy || this.draftConflict || this.writesPaused || this.rowProblems().some(p => p.length > 0)) return;
    try { authorKey(this.author); } catch { return; }
    // 有将移除的记录:必须先看过当前的预览(列出将移除哪些)再保存
    if (this.removals().length > 0 && !this.plan) { await this.doPreview('下面列出了将移除的记录。确认无误后再点「确认并保存」。'); return; }
    this.signing = false;
    this.setBusy(true, 'save');
    try {
      await this.onSave(this.rows.map(r => ({ ...r })), this.author, this.extra());
      this.setBusy(false);
      this.draftFinished = true; // Formal write succeeded: never autosave these rows again.
      try { this.retireDraft(); }
      catch (e) { new Notice(`周报已保存，但本机草稿清理失败：${String(e)}。再次恢复时请先核对已存周报。`, 10000); }
      if (!this.closed) this.close();
    } catch (e) {
      this.setBusy(false);
      this.plan = null;
      const msg = e instanceof Error ? e.message : String(e);
      // 说清发生了什么、数据现在的状态、下一步(issue #11);表格或数据本身的问题(ReportError)原话已经说清楚,原样显示
      const kind = e instanceof ReportError ? 'invalid' : e instanceof CommitPendingError ? 'pending' : e instanceof WritesPausedError ? 'paused' : 'failed';
      if (this.closed) new Notice(`${e instanceof CommitPendingError ? '周报保存的结果待确认' : '周报没有保存成功'}:${msg}`, 10000);
      this.writesPaused ||= kind === 'pending' || kind === 'paused';
      this.draftAtRisk ||= this.writesPaused;
      if (!this.closed) this.draw(saveFailureText(kind, msg));
    }
  }

  override onClose(): void {
    this.persistDraft();
    this.closed = true;
    this.calendar?.destroy(); this.calendar = null; this.calendarHost = null; this.requestWeek = null;
    this.copyArea = null; this.draftTa = null; this.authorInput = null;
    this.draftArea = null; this.guideArea = null; this.recentArea = null; this.validationNote = null; this.rowNotes.clear();
    this.planEl = null;
    this.loadArea = null;
    this.weekDate = null;
    this.controls = []; this.secondaryWrites = [];
    this.saveBtn = null;
    this.contentEl.empty();
  }
}
