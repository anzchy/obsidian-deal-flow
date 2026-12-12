import { Modal, Notice, type App } from 'obsidian';
import type { VaultFiles } from '../core/bases';
import { captureCandidates } from '../core/capture';
import { dealSuggestionLabels, type Deal } from '../core/deals';
import { attributableEngagements, engagementLabels, type Engagement } from '../core/engagements';
import { EVENT_TYPES, PROJECT_ONLY, type EventType, type Row } from '../core/reports';
import { CommitPendingError } from './journal';
import { WritesPausedError } from './lock';
import { ALERT_ATTR, dialogActions, dialogField, dialogHead, styleModal } from './dialog';

type Control = HTMLInputElement | HTMLSelectElement | HTMLButtonElement;
export class CaptureModal extends Modal {
  private row: Row;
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

  constructor(app: App, private readonly deals: readonly Deal[], private readonly engagements: readonly Engagement[], private readonly files: VaultFiles,
    selected: string | null, today: string, private author: string,
    private readonly save: (row: Row, author: string) => Promise<void>) {
    super(app);
    this.row = { dealId: selected ?? '', day: today, type: '进展', text: '' };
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
    this.draw();
    (this.row.dealId ? this.textInput : this.filterInput)?.focus();
  }

  private track<T extends Control>(c: T): T { this.controls.push(c); return c; }
  private draw(): void {
    this.contentEl.empty(); this.controls = [];
    dialogHead(this.contentEl, '快速记录', '确认公司与一句话,保存到记录日期所在周的个人周报');
    const body = this.contentEl.createDiv({ cls: 'df-body' });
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
      if (first) { this.row.dealId = first.id; delete this.row.engagementId; this.draw(); this.textInput?.focus(); }
    });
    deal.addEventListener('change', () => { if (this.busy) return; this.row.dealId = deal.value; delete this.row.engagementId; this.draw(); });
    fill();
    const options = attributableEngagements(this.engagements, this.row.dealId);
    if (options.length) {
      const es = this.track(dialogField(body, '跟进').createEl('select', { cls: 'engagement' }));
      const names = engagementLabels(options);
      es.createEl('option', { value: '', text: options.length === 1 ? `自动归到:${names[options[0]!.id]}` : '选择跟进…' });
      if (options.length > 1) for (const e of options) es.createEl('option', { value: e.id, text: names[e.id] ?? e.id });
      es.createEl('option', { value: PROJECT_ONLY, text: '仅项目' }); es.value = this.row.engagementId ?? '';
      es.addEventListener('change', () => { if (!this.busy) { if (es.value) this.row.engagementId = es.value; else delete this.row.engagementId; } });
    } else if (this.row.dealId) body.createDiv({ cls: 'df-hint', text: '仅属于项目(没有可归属的跟进)' });
    const text = this.track(dialogField(body, '内容').createEl('input', { type: 'text', cls: 'text', placeholder: '一句话记下这次活动' }));
    this.textInput = text; text.value = this.row.text;
    text.addEventListener('input', () => { if (!this.busy) this.row.text = text.value; });
    const meta = body.createDiv({ cls: 'df-capture-meta' });
    const day = this.track(dialogField(meta, '日期').createEl('input', { type: 'date', cls: 'day' })); day.value = this.row.day;
    day.addEventListener('change', () => { if (!this.busy) this.row.day = day.value; });
    const type = this.track(dialogField(meta, '类型').createEl('select', { cls: 'type' }));
    for (const t of EVENT_TYPES) type.createEl('option', { value: t, text: t }); type.value = this.row.type;
    type.addEventListener('change', () => { if (!this.busy) this.row.type = type.value as EventType; });
    const who = this.track(dialogField(meta, '作者').createEl('input', { type: 'text', cls: 'author' })); who.value = this.author;
    who.addEventListener('input', () => { if (!this.busy) this.author = who.value; });
    body.createDiv({ cls: 'df-hint', text: '阶段变更请用「更改跟进阶段」;这里不会自动改变阶段。' });
    this.status = body.createDiv({ cls: 'df-msg df-error capture-message', attr: ALERT_ATTR });
    const actions = dialogActions(this.contentEl, '保存记录', () => { if (!this.busy) this.close(); }, 'Cmd/Ctrl+Enter 保存;保存后可继续记录');
    this.submit = this.track(actions.primary); this.track(actions.cancel);
    this.submit.addEventListener('click', () => { void this.doSave(); });
  }

  private async doSave(): Promise<void> {
    if (this.busy || this.closed || this.paused || this.composing) return;
    this.busy = true;
    for (const c of this.controls) c.disabled = true;
    this.submit?.setText('保存中…');
    try {
      await this.save({ ...this.row }, this.author);
      this.row.text = '';
      if (!this.closed) { this.draw(); this.status?.setText('已保存,可以继续记录。'); this.textInput?.focus(); }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.paused = e instanceof CommitPendingError || e instanceof WritesPausedError;
      const text = this.paused ? `保存结果待确认,请保留输入并先复制到笔记留底,重启后检查周报再操作:${message}` : `没有保存成功,输入已保留,处理后可重试:${message}`;
      if (this.closed) new Notice(text, 15000); else this.status?.setText(text);
    } finally {
      this.busy = false;
      for (const c of this.controls) c.disabled = false;
      if (this.submit) { this.submit.disabled = this.paused; this.submit.setText(this.paused ? '保存已暂停' : '保存记录'); }
    }
  }

  override onClose(): void { this.closed = true; this.contentEl.empty(); }
}
