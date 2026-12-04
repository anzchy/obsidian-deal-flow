import { Modal, type App } from 'obsidian';
import { dealLabels, type Deal } from '../core/deals';
import { dialogActions, dialogField, dialogHead, styleModal } from './dialog';

/** 新建跟进的小窗:选项目、选基金(只能从受控列表选)。 */
export class NewEngagementModal extends Modal {
  constructor(
    app: App,
    private readonly deals: readonly Deal[],
    private readonly funds: readonly string[],
    private readonly defaultDealId: string | null,
    private readonly onSubmit: (dealId: string, fund: string) => Promise<void>,
  ) { super(app); styleModal(this); }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    dialogHead(contentEl, '新建跟进');
    const body = contentEl.createDiv({ cls: 'df-body' });
    if (this.deals.length === 0) {
      body.createDiv({ cls: 'df-hint', text: '还没有项目。请先用「新建项目」建一个。' });
      return;
    }
    const dealSelect = dialogField(body, '项目').createEl('select');
    const labels = dealLabels(this.deals);
    for (const d of this.deals) dealSelect.createEl('option', { text: labels[d.id] ?? d.name, value: d.id });
    dealSelect.value = this.defaultDealId ?? this.deals[0]!.id;
    const fundSelect = dialogField(body, '基金 · 只能从列表选;在「设置/基金.md」里增删').createEl('select');
    for (const f of this.funds) fundSelect.createEl('option', { text: f, value: f });
    fundSelect.value = this.funds[0] ?? '';
    body.createDiv({ cls: 'df-hint', text: '新跟进从「线索」开始;阶段和结局之后只能经校验动作变化。' });
    const error = body.createDiv({ cls: 'df-msg df-error deal-flow-error' });
    const button = dialogActions(contentEl, '新建跟进', () => this.close());
    let busy = false;
    // 先执行,成功才关闭;失败时弹窗保持打开,原因显示在弹窗里。
    button.addEventListener('click', () => {
      if (busy) return;
      busy = true; error.setText('');
      void this.onSubmit(dealSelect.value, fundSelect.value).then(() => { busy = false; this.close(); }, (e: unknown) => { busy = false; error.setText(e instanceof Error ? e.message : String(e)); });
    });
  }

  override onClose(): void { this.contentEl.empty(); }
}
