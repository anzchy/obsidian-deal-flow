import { Modal, Notice, type App } from 'obsidian';
import { dealSuggestionLabels, type Deal } from '../core/deals';
import { ALERT_ATTR, dialogActions, dialogCloseOnly, dialogField, dialogHead, fieldHint, makeBusy, styleModal } from './dialog';

/**
 * 在 Finder 中打开:选项目(当前打开的项目页会被预先选中),打开它登记的默认材料夹。
 * `onSubmit` 成功后弹窗关闭;它可以返回一个后续动作(例如打开「登记材料夹」重新选择),在本弹窗关闭之后才执行。
 * 失败时弹窗保持打开,原因显示在弹窗里。
 */
export class OpenFolderModal extends Modal {
  private closed = false;

  constructor(
    app: App,
    private readonly deals: readonly Deal[],
    private readonly defaultDealId: string | null,
    private readonly currentPath: (dealId: string) => string | null,
    private readonly onSubmit: (dealId: string) => Promise<void | (() => void)>,
    private readonly engagements: ReadonlyArray<{ dealId: string; started: string }> = [],
  ) { super(app); styleModal(this); }

  override onOpen(): void {
    this.closed = false;
    const { contentEl } = this;
    contentEl.empty();
    dialogHead(contentEl, '在 Finder 中打开');
    const body = contentEl.createDiv({ cls: 'df-body' });
    if (this.deals.length === 0) {
      body.createDiv({ cls: 'df-hint', text: '还没有项目。请先用「新建项目」建一个。' });
      dialogCloseOnly(contentEl, () => this.close());
      return;
    }
    const field = dialogField(body, '项目');
    const dealSelect = field.createEl('select');
    const labels = dealSuggestionLabels(this.deals, this.engagements);
    for (const d of this.deals) dealSelect.createEl('option', { text: labels[d.id] ?? d.name, value: d.id });
    dealSelect.value = this.defaultDealId && this.deals.some(d => d.id === this.defaultDealId) ? this.defaultDealId : this.deals[0]!.id;
    const hint = fieldHint(field, '', 'deal-flow-hint');
    const error = body.createDiv({ cls: 'df-msg df-error deal-flow-error', attr: ALERT_ATTR });
    const refresh = (): void => {
      const cur = this.currentPath(dealSelect.value);
      hint.setText(cur ? `材料夹:${cur}(只打开,不会改动里面的任何东西)` : '这个项目还没有登记材料夹;点「打开」会先请你登记。');
      error.setText('');
    };
    dealSelect.addEventListener('change', refresh);
    refresh();
    const { primary: button, cancel } = dialogActions(contentEl, '打开', () => this.close());
    const setBusy = makeBusy(button, '打开', [dealSelect, cancel, button]);
    let busy = false;
    button.addEventListener('click', () => {
      if (busy) return;
      busy = true; setBusy(true); error.setText('');
      void this.onSubmit(dealSelect.value).then(
        next => { busy = false; this.close(); if (typeof next === 'function') next(); },
        (e: unknown) => {
          busy = false;
          const msg = e instanceof Error ? e.message : String(e);
          if (this.closed) { new Notice(msg, 10000); return; }
          setBusy(false); error.setText(msg);
        },
      );
    });
  }

  override onClose(): void { this.closed = true; this.contentEl.empty(); }
}
