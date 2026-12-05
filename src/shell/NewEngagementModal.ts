import { Modal, Notice, type App } from 'obsidian';
import { dealSuggestionLabels, type Deal } from '../core/deals';
import { ALERT_ATTR, dialogActions, dialogCloseOnly, dialogField, dialogHead, makeBusy, styleModal } from './dialog';

/** 新建跟进的小窗:选项目、选基金(只能从受控列表选)。 */
export class NewEngagementModal extends Modal {
  private closed = false;

  constructor(
    app: App,
    private readonly deals: readonly Deal[],
    private readonly funds: readonly string[],
    private readonly defaultDealId: string | null,
    private readonly onSubmit: (dealId: string, fund: string) => Promise<void>,
    private readonly engagements: ReadonlyArray<{ dealId: string; started: string }> = [],
  ) { super(app); styleModal(this); }

  override onOpen(): void {
    this.closed = false;
    const { contentEl } = this;
    contentEl.empty();
    dialogHead(contentEl, '新建跟进');
    const body = contentEl.createDiv({ cls: 'df-body' });
    if (this.deals.length === 0) {
      body.createDiv({ cls: 'df-hint', text: '还没有项目。请先用「新建项目」建一个。' });
      dialogCloseOnly(contentEl, () => this.close());
      return;
    }
    const dealSelect = dialogField(body, '项目').createEl('select');
    const labels = dealSuggestionLabels(this.deals, this.engagements);
    for (const d of this.deals) dealSelect.createEl('option', { text: labels[d.id] ?? d.name, value: d.id });
    dealSelect.value = this.defaultDealId ?? this.deals[0]!.id;
    const fundSelect = dialogField(body, '基金 · 只能从列表选;在「设置/基金.md」里增删').createEl('select');
    for (const f of this.funds) fundSelect.createEl('option', { text: f, value: f });
    fundSelect.value = this.funds[0] ?? '';
    body.createDiv({ cls: 'df-hint', text: '新跟进从「线索」开始;阶段和结局之后只能经校验动作变化。' });
    const error = body.createDiv({ cls: 'df-msg df-error deal-flow-error', attr: ALERT_ATTR });
    const { primary: button, cancel } = dialogActions(contentEl, '新建跟进', () => this.close());
    const setBusy = makeBusy(button, '新建跟进', [dealSelect, fundSelect, cancel, button]);
    let busy = false;
    // 先执行,成功才关闭;失败时弹窗保持打开,原因显示在弹窗里;弹窗已被关掉时改用通知。
    button.addEventListener('click', () => {
      if (busy) return;
      busy = true; setBusy(true); error.setText('');
      void this.onSubmit(dealSelect.value, fundSelect.value).then(
        () => { busy = false; this.close(); },
        (e: unknown) => {
          busy = false;
          const msg = e instanceof Error ? e.message : String(e);
          if (this.closed) { new Notice(`跟进没有新建成功:${msg}`, 10000); return; }
          setBusy(false); error.setText(msg);
        },
      );
    });
  }

  override onClose(): void { this.closed = true; this.contentEl.empty(); }
}
