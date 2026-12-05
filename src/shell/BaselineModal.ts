import { Modal, Notice, type App } from 'obsidian';
import type { BaselineCandidate } from '../core/stages';
import { ALERT_ATTR, dialogActions, dialogCloseOnly, dialogField, dialogHead, fieldHint, makeBusy, styleModal } from './dialog';

/**
 * 把跟进的当前状态记作起点:给以前手工改过阶段、没有事件记录的老数据一个出口。
 * 只列被一致性检查报出、且只是缺事件记录的跟进;可以选一条,也可以选「全部」。
 * 这是用户明确的确认动作:不产生决策事件,只在跟进笔记上记一行 `stage_baseline`。
 */
export class BaselineModal extends Modal {
  private closed = false;
  private busy = false;

  constructor(app: App, private readonly items: readonly BaselineCandidate[], private readonly onSubmit: (ids: string[]) => Promise<void>) {
    super(app); styleModal(this);
  }

  override onOpen(): void {
    this.closed = false;
    const { contentEl } = this;
    contentEl.empty();
    dialogHead(contentEl, '把跟进的当前状态记作起点');
    const body = contentEl.createDiv({ cls: 'df-body' });
    if (this.items.length === 0) {
      body.createDiv({ cls: 'df-hint', text: '没有需要记作起点的跟进:每条跟进的阶段都能由决策事件解释。' });
      dialogCloseOnly(contentEl, () => this.close());
      return;
    }
    const field = dialogField(body, '跟进');
    const sel = field.createEl('select', { cls: 'baseline-choice', attr: { 'aria-label': '跟进' } });
    sel.createEl('option', { text: `全部 ${this.items.length} 条`, value: '' });
    for (const i of this.items) sel.createEl('option', { text: i.label, value: i.engagement.id });
    const why = body.createDiv({ cls: 'df-hint baseline-why' });
    const showWhy = (): void => {
      const one = this.items.find(i => i.engagement.id === sel.value);
      why.setText(one ? one.problem : '这些跟进的阶段都没有决策事件记录(多半是以前手工改过属性)。');
    };
    sel.addEventListener('change', () => { if (!this.busy) { showWhy(); } });
    showWhy();
    fieldHint(field, '只在你确认当前状态本来就是对的时候使用。它不产生决策事件,只在跟进笔记上记一行 stage_baseline;之后的推进、回退、结局照常记录。');
    const error = body.createDiv({ cls: 'df-msg df-error deal-flow-error', attr: ALERT_ATTR });
    const { primary: button, cancel } = dialogActions(contentEl, '记作起点', () => this.close());
    const setBusy = makeBusy(button, '记作起点', [sel, cancel, button]);
    button.addEventListener('click', () => {
      if (this.busy) return;
      this.busy = true; setBusy(true); error.setText('');
      const ids = sel.value === '' ? this.items.map(i => i.engagement.id) : [sel.value];
      void this.onSubmit(ids).then(
        () => { this.busy = false; if (!this.closed) this.close(); },
        (e: unknown) => {
          this.busy = false;
          const msg = e instanceof Error ? e.message : String(e);
          if (this.closed) { new Notice(`没有记作起点:${msg}`, 10000); return; }
          setBusy(false); error.setText(msg);
        },
      );
    });
  }

  override onClose(): void { this.closed = true; this.contentEl.empty(); }
}
