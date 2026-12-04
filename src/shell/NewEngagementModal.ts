import { Modal, type App } from 'obsidian';
import { dealLabels, type Deal } from '../core/deals';

/** 新建跟进的小窗:选项目、选基金(只能从受控列表选)。 */
export class NewEngagementModal extends Modal {
  constructor(
    app: App,
    private readonly deals: readonly Deal[],
    private readonly funds: readonly string[],
    private readonly defaultDealId: string | null,
    private readonly onSubmit: (dealId: string, fund: string) => Promise<void>,
  ) { super(app); }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h3', { text: '新建跟进' });
    if (this.deals.length === 0) {
      contentEl.createDiv({ text: '还没有项目。请先用「新建项目」建一个。' });
      return;
    }
    contentEl.createDiv({ text: '项目' });
    const dealSelect = contentEl.createEl('select');
    const labels = dealLabels(this.deals);
    for (const d of this.deals) dealSelect.createEl('option', { text: labels[d.id] ?? d.name, value: d.id });
    dealSelect.value = this.defaultDealId ?? this.deals[0]!.id;
    contentEl.createDiv({ text: '基金(只能从列表选;在「设置/基金.md」里增删)' });
    const fundSelect = contentEl.createEl('select');
    for (const f of this.funds) fundSelect.createEl('option', { text: f, value: f });
    fundSelect.value = this.funds[0] ?? '';
    const error = contentEl.createDiv({ cls: 'deal-flow-error' });
    const button = contentEl.createEl('button', { text: '新建跟进', cls: 'mod-cta' });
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
