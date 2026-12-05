import { Modal, Notice, type App } from 'obsidian';
import type { BaselineCandidate } from '../core/stages';
import { CommitPendingError } from './journal';
import { ALERT_ATTR, dialogActions, dialogCloseOnly, dialogField, dialogHead, fieldHint, makeBusy, styleModal } from './dialog';

const ALL = '*';

/**
 * 把跟进的当前状态记作起点:给以前手工改过阶段、没有事件记录的老数据一个出口。
 * 只列被一致性检查报出、且只是缺事件记录的跟进。必须明确选一条或「全部」(默认不选,不会一不小心批量确认),
 * 并显示受影响的跟进数与将被视为「起点之前的历史」的现有决策事件数。
 * 提交的是弹窗里看到的那一份快照:保存时若任何一条已经变了,整批取消,绝不确认你没看到的状态。
 * 这是用户明确的确认动作:不产生决策事件,只在跟进笔记上记 `stage_baseline` 与已吸收的事件。
 */
export class BaselineModal extends Modal {
  private closed = false;
  private busy = false;

  constructor(app: App, private readonly items: readonly BaselineCandidate[], private readonly onSubmit: (shown: BaselineCandidate[]) => Promise<void>) {
    super(app); styleModal(this);
  }

  override onOpen(): void {
    this.closed = false;
    const { contentEl } = this;
    contentEl.empty();
    dialogHead(contentEl, '把跟进的当前状态记作起点');
    const body = contentEl.createDiv({ cls: 'df-body' });
    if (this.items.length === 0) {
      body.createDiv({ cls: 'df-hint', text: '没有可以记作起点的跟进。(若「检查跟进数据」仍报出问题,说明那些跟进的数据本身有问题,要先改正。)' });
      dialogCloseOnly(contentEl, () => this.close());
      return;
    }
    const field = dialogField(body, '跟进');
    const sel = field.createEl('select', { cls: 'baseline-choice', attr: { 'aria-label': '跟进' } });
    sel.createEl('option', { text: '请选择…', value: '' });
    sel.createEl('option', { text: `全部 ${this.items.length} 条`, value: ALL });
    for (const i of this.items) sel.createEl('option', { text: i.label, value: i.engagement.id + '|' + i.engagement.path });
    sel.value = '';
    const why = body.createDiv({ cls: 'df-hint baseline-why' });
    const chosen = (): BaselineCandidate[] => (sel.value === ALL ? [...this.items] : this.items.filter(i => i.engagement.id + '|' + i.engagement.path === sel.value));
    const showWhy = (): void => {
      const c = chosen();
      if (c.length === 0) { why.setText('选一条,或选「全部」。'); return; }
      const events = c.reduce((n, i) => n + i.absorbedEventIds.length, 0);
      why.setText(c.length === 1
        ? `${c[0]!.problem}。确认后,它已有的 ${events} 条决策事件会被视为起点之前的历史,不再参与核对。`
        : `将确认 ${c.length} 条跟进的当前状态;它们已有的 ${events} 条决策事件会被视为起点之前的历史,不再参与核对。`);
    };
    sel.addEventListener('change', () => { if (!this.busy) { error.setText(''); showWhy(); } });
    fieldHint(field, '只在你确认当前状态本来就是对的时候使用。它不产生决策事件,只在跟进笔记上记 stage_baseline;之后的推进、回退、结局照常记录。');
    const error = body.createDiv({ cls: 'df-msg df-error deal-flow-error', attr: ALERT_ATTR });
    showWhy();
    const { primary: button, cancel } = dialogActions(contentEl, '记作起点', () => this.close());
    const setBusy = makeBusy(button, '记作起点', [sel, cancel, button]);
    button.addEventListener('click', () => {
      if (this.busy) return;
      const shown = chosen();
      if (shown.length === 0) { error.setText('请先选一条跟进,或选「全部」'); return; }
      this.busy = true; setBusy(true); error.setText('');
      void this.onSubmit(shown).then(
        () => { this.busy = false; if (!this.closed) this.close(); },
        (e: unknown) => {
          this.busy = false;
          const msg = e instanceof Error ? e.message : String(e);
          if (this.closed) { new Notice(`${e instanceof CommitPendingError ? '记作起点的结果待确认' : '没有记作起点'}:${msg}`, 10000); return; }
          setBusy(false); error.setText(msg);
        },
      );
    });
  }

  override onClose(): void { this.closed = true; this.contentEl.empty(); }
}
