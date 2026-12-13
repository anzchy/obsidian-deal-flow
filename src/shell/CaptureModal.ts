import { Modal, Notice, type App } from 'obsidian';
import type { DraftScope, LocalDraft } from '../core/local-drafts';
import { mondayOf, isValidDate } from '../core/weeks';
import { ActivityChangedError, loadSavedReport } from './actions';
import { reportDraftStore, type ReportDraftStore } from './local-drafts';
import { mountInlineDealCreate } from './inline-create';
import type { LoadedReport } from '../core/reports';
import type { VaultFiles } from '../core/bases';
import { captureCandidates } from '../core/capture';
import { dealSuggestionLabels, type Deal } from '../core/deals';
import { attributableEngagements, engagementLabels, type Engagement } from '../core/engagements';
import { EVENT_TYPES, PROJECT_ONLY, ReportError, draftText, type EventType, type Row } from '../core/reports';
import { CommitPendingError } from './journal';
import { WritesPausedError } from './lock';
import { ALERT_ATTR, dialogActions, dialogField, dialogHead, styleModal } from './dialog';

type Control = HTMLInputElement | HTMLSelectElement | HTMLButtonElement | HTMLTextAreaElement;
type QuickRow = Row & { sourceLineId?: string };
export class CaptureModal extends Modal {
  private rows: QuickRow[];
  private index = 0;
  private get row(): QuickRow { return this.rows[this.index]!; }
  private rawText = '';
  private confirmed: string[] = [];
  private loaded: LoadedReport | null = null;
  private scopeWeek: string;
  private draftId = this.newId();
  private draftWritten = false;
  private authorInput: HTMLInputElement | null = null;
  private restoredIds: string[] = [];
  private draftArea: HTMLElement | null = null;
  private draftMessage = '';
  private conflict = false;
  private inlineBusy = false;
  private requested: { author: string; day: string } | null = null;
  private loadSeq = 0;
  private ready: Promise<void> = Promise.resolve();
  private newId(): string { return `${Date.now()}-${Math.random().toString(36).slice(2)}`; }
  private draftScope(): DraftScope { return { vault: this.drafts!.vault, entry: 'quick', author: this.author.trim(), week: this.scopeWeek }; }
  private hasContent(): boolean { return this.rawText !== '' || this.rows.some(r => r.text !== '' || !!r.plannedDay); }
  private readCurrent(): Promise<LoadedReport | null> {
    return this.author.trim() ? loadSavedReport(this.app, this.author, this.scopeWeek) : Promise.resolve(null);
  }
  private scopeProblem(): string {
    const index = this.rows.findIndex(r => isValidDate(r.day) && mondayOf(r.day) !== this.scopeWeek);
    return index < 0 ? '' : `第${index + 1}条草稿的日期不在当前周；原文与快照保留，请复制后按周重新录入。`;
  }
  private sourceLines(): Array<{ text: string; id: string }> {
    const counts = new Map<string, number>();
    return this.rawText.split(/\r?\n/).map(t => t.trim()).filter(Boolean).map(text => {
      const occurrence = counts.get(text) ?? 0; counts.set(text, occurrence + 1);
      return { text, id: JSON.stringify([text, occurrence]) };
    });
  }
  private retireDrafts(ids: readonly string[], scope = this.draftScope()): void {
    for (const id of new Set(ids)) this.drafts!.store.retire(scope, id);
  }
  private persist(): boolean {
    if (!this.drafts || (!this.hasContent() && !this.draftWritten)) return true;
    try {
      this.drafts.store.write(this.draftScope(), this.draftId, { rows: this.rows, affairs: '', loaded: this.loaded, rawText: this.rawText, confirmedLineIds: this.confirmed, sourceIds: this.restoredIds });
      this.draftWritten = true; if (!this.conflict) this.draftMessage = '已暂存到本机；草稿不计入周报或时间线。'; return true;
    } catch (e) { this.draftMessage = `本机暂存失败,请复制留底:${String(e)}`; return false; }
  }
  private changed(): void { this.persist(); this.drawDrafts(); }
  private beginLoad(): void {
    const seq = ++this.loadSeq;
    const problem = this.scopeProblem();
    if (problem) { this.conflict = true; this.draftMessage = problem; this.ready = Promise.resolve(); this.drawDrafts(); this.applyDisabled(); return; }
    this.ready = (async () => {
      try {
        const current = await this.readCurrent();
        if (seq !== this.loadSeq || this.closed) return;
        this.loaded = current; this.conflict = false;
      } catch (e) { if (seq === this.loadSeq) { this.conflict = true; this.draftMessage = `目标周报无法读取,输入与原快照保留:${String(e)}`; } }
      if (seq === this.loadSeq && !this.closed) { if (!this.conflict) this.persist(); this.drawDrafts(); this.applyDisabled(); }
    })();
  }
  private async restore(draft: LocalDraft): Promise<void> {
    if (this.busy || this.inlineBusy || this.requested) return;
    if (this.hasContent() && !this.persist()) { this.drawDrafts(); return; }
    this.busy = true; this.applyDisabled(); ++this.loadSeq;
    let current: LoadedReport | null = null, error = '';
    try { current = await this.readCurrent(); } catch (e) { error = String(e); }
    if (this.closed) { this.busy = false; return; }
    const content = draft.content;
    this.rows = JSON.parse(JSON.stringify(content.rows)) as QuickRow[];
    if (!this.rows.length) this.rows = [{ dealId: '', day: this.scopeWeek, type: '进展', text: '' }];
    this.index = 0; this.rawText = content.rawText ?? ''; this.confirmed = [...(content.confirmedLineIds ?? [])]; this.loaded = content.loaded;
    this.restoredIds = [...new Set([draft.id, ...(content.sourceIds ?? [])])]; this.draftId = this.newId(); this.draftWritten = false;
    const problem = this.scopeProblem();
    this.conflict = problem !== '' || error !== '' || JSON.stringify(current?.snapshot ?? null) !== JSON.stringify(this.loaded?.snapshot ?? null);
    this.persist(); this.draftMessage = this.conflict ? problem || `目标周报已变化或无法读取；原快照与文字保留,请复制后核对。${error}` : '已恢复草稿,请选择每行归属后确认。';
    this.busy = false; this.draw();
  }
  private changeContext(author: string, day: string, force = false): void {
    if (!isValidDate(day)) { this.row.day = day; this.changed(); return; }
    author = author.trim();
    const week = mondayOf(day);
    if (author === this.author && week === this.scopeWeek) { this.row.day = day; this.changed(); return; }
    const changingAuthor = author !== this.author.trim();
    const protectedWeek = week !== this.scopeWeek && (this.rows.length > 1 || this.rawText.trim() !== '' || this.confirmed.length > 0);
    if (!force && this.hasContent() && ((changingAuthor && this.author.trim() !== '') || protectedWeek)) { this.requested = { author, day }; this.drawDrafts(); this.applyDisabled(); return; }
    if (force && this.hasContent() && (!this.drafts || !this.persist())) { this.draftMessage = '旧范围草稿未能安全暂存,当前输入保留；请先复制留底。'; this.drawDrafts(); return; }
    const oldScope = this.drafts ? this.draftScope() : null, oldIds = [this.draftId, ...this.restoredIds];
    this.persist();
    const carry = !force;
    this.author = author; this.scopeWeek = week; this.draftId = this.newId(); this.draftWritten = false; this.restoredIds = []; this.loaded = null; this.conflict = false; this.requested = null;
    if (carry) this.row.day = day; else { this.rows = [{ dealId: '', type: '进展', text: '', day }]; this.index = 0; this.rawText = ''; this.confirmed = []; }
    if (carry && this.persist() && oldScope && this.drafts) {
      try { this.retireDrafts(oldIds, oldScope); } catch (e) { this.draftMessage = `旧范围草稿清理失败,请核对:${String(e)}`; }
    }
    this.beginLoad(); this.draw();
  }
  private splitRaw(): void {
    if (this.busy || this.inlineBusy || this.conflict) return;
    const existing = new Set([...this.confirmed, ...this.rows.flatMap(r => r.sourceLineId ? [r.sourceLineId] : [])]);
    const added: QuickRow[] = [];
    for (const { text, id } of this.sourceLines()) {
      if (!existing.has(id)) added.push({ dealId: '', type: '进展', text, day: this.row.day, sourceLineId: id });
    }
    if (added.length) { this.rows = this.rows.filter(r => r.text !== '' || r.sourceLineId); this.rows.push(...added); this.index = Math.min(this.index, this.rows.length - 1); }
    this.changed(); this.draw();
  }
  private drawDrafts(): void {
    if (!this.draftArea) return; const area = this.draftArea; area.empty();
    area.createDiv({ cls: 'df-note draft-status', text: this.draftMessage || (this.drafts ? '本机自动暂存,选择恢复才替换输入。' : '本机存储不可用,请先复制留底。') });
    if (this.requested) {
      area.createDiv({ cls: 'df-note', text: '切换作者或周将进入独立草稿；当前多行输入会保留在原范围。' });
      area.createEl('button', { cls: 'df-btn keep-capture-context', text: '保留当前输入' }).addEventListener('click', () => { this.requested = null; this.draw(); });
      area.createEl('button', { cls: 'df-btn switch-capture-context', text: '保留旧范围草稿并切换' }).addEventListener('click', () => { const next = this.requested; if (next) this.changeContext(next.author, next.day, true); });
    }
    if (this.conflict && !this.paused) {
      const refresh = area.createEl('button', { cls: 'df-btn refresh-capture-target', text: '核对当前周报后继续追加(保留输入)' }); refresh.disabled = this.busy || this.inlineBusy;
      refresh.addEventListener('click', () => {
        if (this.busy || this.inlineBusy || !this.persist()) return;
        this.restoredIds = [...new Set([this.draftId, ...this.restoredIds])]; this.draftId = this.newId(); this.draftWritten = false; this.beginLoad(); this.draw();
      });
    }
    if (this.drafts) {
      try {
        for (const draft of this.drafts.store.list(this.draftScope()).filter(d => d.id !== this.draftId && !this.restoredIds.includes(d.id))) {
          const restore = area.createEl('button', { cls: 'df-btn restore-draft', text: `恢复本机草稿(${new Date(draft.updated).toLocaleString()})` }); restore.disabled = this.busy || this.inlineBusy;
          restore.addEventListener('click', () => { void this.restore(draft); });
          const discard = area.createEl('button', { cls: 'df-btn discard-stored-draft', text: '丢弃这份本机草稿', attr: { 'data-draft-id': draft.id } }); discard.disabled = this.busy || this.inlineBusy;
          discard.addEventListener('click', () => {
            if (this.busy || this.inlineBusy) return;
            try { this.retireDrafts([draft.id, ...(draft.content.sourceIds ?? [])]); }
            catch (e) { this.draftMessage = `丢弃失败:${String(e)}`; }
            this.drawDrafts();
          });
        }
      } catch (e) { area.createDiv({ cls: 'df-error', text: String(e) }); }
      const discard = area.createEl('button', { cls: 'df-btn discard-current-draft', text: '明确丢弃当前草稿' }); discard.disabled = this.busy || this.inlineBusy;
      discard.addEventListener('click', () => {
        try { this.retireDrafts([this.draftId, ...this.restoredIds]); }
        catch (e) { this.draftMessage = `丢弃失败:${String(e)}`; this.drawDrafts(); return; }
        this.rows = [{ dealId: '', day: this.row.day, text: '', type: '进展' }]; this.index = 0; this.rawText = ''; this.confirmed = []; this.restoredIds = []; this.draftId = this.newId(); this.draftWritten = false; this.conflict = false; this.beginLoad(); this.draw();
      });
    }
    const copyBox = area.createEl('details'); copyBox.createEl('summary', { text: '复制原文与待确认记录' });
    if (this.conflict || this.paused || this.draftMessage.includes('失败')) copyBox.setAttribute('open', '');
    const copy = copyBox.createEl('textarea', { cls: 'capture-copy', attr: { readonly: 'true', rows: 3, 'aria-label': '原文与待确认记录(可全选复制)' } });
    copy.value = [this.rawText, draftText({ author: this.author, week: this.scopeWeek, rows: this.rows, affairs: [] }, this.deals, this.engagements)].filter(Boolean).join('\n');
    if (this.conflict) { const original = area.createEl('textarea', { cls: 'capture-original', attr: { readonly: 'true', rows: 3, 'aria-label': '草稿原快照' } }); original.value = JSON.stringify(this.loaded, null, 2); }
  }
  private applyDisabled(): void {
    for (const c of this.controls) c.disabled = this.busy || this.inlineBusy;
    if (this.submit) {
      this.submit.disabled = this.busy || this.inlineBusy || this.paused || this.conflict || !!this.requested;
      this.submit.setText(this.busy ? '保存中…' : this.paused ? '保存已暂停' : '保存记录');
    }
  }
  private busy = false;
  private paused = false;
  private closed = false;
  private composing = false;
  private query = '';
  private controls: Control[] = [];
  private status: HTMLElement | null = null;
  private submit: HTMLButtonElement | null = null;
  private filterInput: HTMLInputElement | null = null;
  private textInput: HTMLInputElement | null = null;

  constructor(app: App, private deals: readonly Deal[], private readonly engagements: readonly Engagement[], private readonly files: VaultFiles,
    selected: string | null, today: string, private author: string,
    private readonly save: (row: Row, author: string, base?: LoadedReport | null) => Promise<void>,
    private readonly drafts: ReportDraftStore | undefined = reportDraftStore(app)) {
    super(app);
    this.rows = [{ dealId: selected ?? '', day: today, type: '进展', text: '' }]; this.scopeWeek = mondayOf(today);
  }

  override onOpen(): void {
    styleModal(this);
    this.contentEl.addClass('df-capture');
    this.contentEl.addEventListener('compositionstart', () => { this.composing = true; });
    this.contentEl.addEventListener('compositionend', () => { this.composing = false; });
    this.contentEl.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.isComposing || this.composing || e.keyCode === 229) return;
      e.preventDefault(); void this.doSave();
    });
    this.beginLoad(); this.draw();
    (this.row.dealId ? this.textInput : this.filterInput)?.focus();
  }

  private track<T extends Control>(c: T): T { this.controls.push(c); return c; }
  private draw(): void {
    this.contentEl.empty(); this.controls = [];
    dialogHead(this.contentEl, '快速记录', '确认公司与一句话,保存到记录日期所在周的个人周报');
    const body = this.contentEl.createDiv({ cls: 'df-body' });
    const rawBox = body.createEl('details', { cls: 'capture-raw-box' }); rawBox.createEl('summary', { text: '粘贴多行原文并拆分' });
    if (this.rawText) rawBox.setAttribute('open', '');
    const raw = this.track(dialogField(rawBox, '原文(可暂存多行,拆分后逐条确认)').createEl('textarea', { cls: 'capture-raw', attr: { rows: 3 } })); raw.value = this.rawText;
    raw.addEventListener('input', () => { if (!this.busy && !this.inlineBusy) { this.rawText = raw.value; this.changed(); } });
    const split = this.track(rawBox.createEl('button', { text: '按行拆出待确认记录', cls: 'df-btn split-raw' })); split.addEventListener('click', () => this.splitRaw());
    const rowPicker = this.track(dialogField(body, '待确认记录').createEl('select', { cls: 'capture-select-row' }));
    this.rows.forEach((r, i) => rowPicker.createEl('option', { value: String(i), text: `${i + 1}. ${r.text || '(空白)'}` })); rowPicker.value = String(this.index); rowPicker.parentElement!.parentElement!.hidden = this.rows.length < 2;
    rowPicker.addEventListener('change', () => { if (!this.busy && !this.inlineBusy) { this.index = Number(rowPicker.value); this.draw(); } });
    const labels = dealSuggestionLabels(this.deals, this.engagements);
    const find = this.track(dialogField(body, '筛选公司').createEl('input', { type: 'text', cls: 'deal-filter', placeholder: '输入名称或别名搜索全部项目' }));
    this.filterInput = find; find.value = this.query;
    const deal = this.track(dialogField(body, '公司').createEl('select', { cls: 'deal' }));
    const fill = (): void => {
      deal.empty(); deal.createEl('option', { text: this.query.trim() ? '选择匹配公司…' : '选择最近项目…', value: '' });
      const candidates = captureCandidates(this.deals, this.files, this.query);
      const selected = this.deals.find(d => d.id === this.row.dealId);
      if (selected && !candidates.some(d => d.id === selected.id)) candidates.push(selected);
      for (const d of candidates) deal.createEl('option', { text: labels[d.id] ?? d.name, value: d.id });
      deal.value = this.row.dealId;
    };
    find.addEventListener('input', () => { if (this.busy) return; this.query = find.value; fill(); });
    find.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.isComposing || this.composing || this.busy || !this.query.trim()) return;
      const first = captureCandidates(this.deals, this.files, this.query)[0];
      if (first) { this.row.dealId = first.id; delete this.row.engagementId; this.changed(); this.draw(); this.textInput?.focus(); }
    });
    deal.addEventListener('change', () => { if (this.busy) return; this.row.dealId = deal.value; delete this.row.engagementId; this.changed(); this.draw(); });
    fill();
    mountInlineDealCreate(body, this.app, { getInitialName: () => this.query, disabled: () => this.busy || this.conflict || this.paused,
      onBusy: b => { this.inlineBusy = b; this.applyDisabled(); },
      onCreated: d => { this.deals = [...this.deals, d]; this.row.dealId = d.id; delete this.row.engagementId; this.query = ''; this.changed(); this.draw(); },
    });
    const options = attributableEngagements(this.engagements, this.row.dealId);
    if (options.length) {
      const es = this.track(dialogField(body, '跟进').createEl('select', { cls: 'engagement' }));
      const names = engagementLabels(options);
      es.createEl('option', { value: '', text: options.length === 1 ? `自动归到:${names[options[0]!.id]}` : '选择跟进…' });
      if (options.length > 1) for (const e of options) es.createEl('option', { value: e.id, text: names[e.id] ?? e.id });
      es.createEl('option', { value: PROJECT_ONLY, text: '仅项目' }); es.value = this.row.engagementId ?? '';
      es.addEventListener('change', () => { if (!this.busy) { if (es.value) this.row.engagementId = es.value; else delete this.row.engagementId; this.changed(); } });
    } else if (this.row.dealId) body.createDiv({ cls: 'df-hint', text: '仅属于项目(没有可归属的跟进)' });
    const text = this.track(dialogField(body, '内容').createEl('input', { type: 'text', cls: 'text', placeholder: '一句话记下这次活动' }));
    this.textInput = text; text.value = this.row.text;
    text.addEventListener('input', () => { if (!this.busy) { this.row.text = text.value; this.changed(); } });
    const meta = body.createDiv({ cls: 'df-capture-meta' });
    const day = this.track(dialogField(meta, '日期').createEl('input', { type: 'date', cls: 'day' })); day.value = this.row.day;
    day.addEventListener('change', () => { if (!this.busy) this.changeContext(this.author, day.value); });
    const type = this.track(dialogField(meta, '类型').createEl('select', { cls: 'type' }));
    for (const t of EVENT_TYPES) type.createEl('option', { value: t, text: t }); type.value = this.row.type;
    type.addEventListener('change', () => {
      if (this.busy) return;
      this.row.type = type.value as EventType;
      if (this.row.type !== '待办') delete this.row.plannedDay;
      this.changed();
      this.draw();
    });
    if (this.row.type === '待办') {
      const planned = this.track(dialogField(meta, '计划日期（可选）').createEl('input', { type: 'date', cls: 'planned-day' }));
      planned.value = this.row.plannedDay ?? '';
      planned.addEventListener('change', () => {
        if (this.busy) return;
        if (planned.value) this.row.plannedDay = planned.value;
        else delete this.row.plannedDay;
        this.changed();
      });
    }
    const who = this.track(dialogField(meta, '作者').createEl('input', { type: 'text', cls: 'author' })); who.value = this.author; this.authorInput = who;
    who.addEventListener('change', () => { if (!this.busy) this.changeContext(who.value, this.row.day); });
    body.createDiv({ cls: 'df-hint', text: '阶段变更请用「更改跟进阶段」;这里不会自动改变阶段。' });
    this.draftArea = body.createDiv({ cls: 'capture-draft-area' }); this.drawDrafts();
    this.status = body.createDiv({ cls: 'df-msg df-error capture-message', attr: ALERT_ATTR });
    const actions = dialogActions(this.contentEl, '保存记录', () => { if (!this.busy) this.close(); }, 'Cmd/Ctrl+Enter 保存;保存后可继续记录');
    this.submit = this.track(actions.primary); this.track(actions.cancel);
    this.submit.addEventListener('click', () => { if (who.value !== this.author) this.changeContext(who.value, this.row.day); void this.doSave(); });
    this.applyDisabled();
  }

  private async doSave(): Promise<void> {
    if (this.busy || this.inlineBusy || this.closed || this.paused || this.composing) return;
    if (this.authorInput && this.authorInput.value !== this.author) this.changeContext(this.authorInput.value, this.row.day);
    const problem = this.scopeProblem();
    if (problem) { this.conflict = true; this.draftMessage = problem; this.drawDrafts(); this.applyDisabled(); return; }
    if (this.conflict || this.requested) return;
    this.busy = true;
    for (const c of this.controls) c.disabled = true;
    this.submit?.setText('保存中…');
    try {
      await this.ready;
      if (this.conflict) throw new Error('目标周报无法读取,请复制后核对。');
      const savedRow = { ...this.row };
      await this.save(savedRow, this.author, this.loaded);
      if (savedRow.sourceLineId) this.confirmed.push(savedRow.sourceLineId);
      this.rows.splice(this.index, 1);
      if (!this.rows.some(r => r.text.trim() !== '') && this.sourceLines().every(line => this.confirmed.includes(line.id))) { this.rawText = ''; this.confirmed = []; }
      if (!this.rows.length) this.rows.push({ dealId: savedRow.dealId, day: savedRow.day, type: '进展', text: '' });
      this.index = Math.min(this.index, this.rows.length - 1);
      const ancestors = [this.draftId, ...this.restoredIds]; this.draftId = this.newId(); this.draftWritten = false; this.restoredIds = ancestors;
      try { this.loaded = await this.readCurrent(); }
      catch (e) { this.conflict = true; this.draftMessage = `记录已保存,重新读取失败:${String(e)}`; }
      if (this.persist() && this.drafts) {
        try { this.retireDrafts(ancestors); this.restoredIds = []; }
        catch (e) { this.draftMessage = `记录已保存,草稿清理失败:${String(e)}`; }
      }
      if (!this.closed) { this.draw(); this.status?.setText('已保存,可以继续记录。'); this.status?.removeClass('df-error'); this.textInput?.focus(); }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.conflict ||= e instanceof ActivityChangedError || e instanceof ReportError && (e.code === 'stale' || e.code === 'load-mismatch' || e.code === 'report-exists');
      this.paused = e instanceof CommitPendingError || e instanceof WritesPausedError;
      const text = this.paused ? `保存结果待确认,请保留输入并先复制到笔记留底,重启后检查周报再操作:${message}` : `没有保存成功,输入已保留,处理后可重试:${message}`;
      this.persist(); this.drawDrafts();
      if (this.closed) new Notice(text, 15000); else this.status?.setText(text);
    } finally {
      this.busy = false;
      this.drawDrafts(); this.applyDisabled();
      if (this.submit) { this.submit.setText(this.paused ? '保存已暂停' : '保存记录'); }
    }
  }

  override onClose(): void { if (!this.busy && this.authorInput && this.authorInput.value !== this.author) this.changeContext(this.authorInput.value, this.row.day); this.persist(); this.closed = true; ++this.loadSeq; this.contentEl.empty(); }
}
