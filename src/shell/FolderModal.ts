import { Modal, type App } from 'obsidian';
import { dealLabels, type Deal } from '../core/deals';

/** 登记默认材料夹:选项目,粘贴绝对路径(Finder 里右键 → 拷贝为路径名)。 */
export class FolderModal extends Modal {
  constructor(
    app: App,
    private readonly deals: readonly Deal[],
    private readonly defaultDealId: string | null,
    private readonly currentPath: (dealId: string) => string | null,
    private readonly onSubmit: (dealId: string, path: string) => Promise<void>,
  ) { super(app); }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h3', { text: '登记材料夹' });
    if (this.deals.length === 0) { contentEl.createDiv({ text: '还没有项目。请先用「新建项目」建一个。' }); return; }
    contentEl.createDiv({ text: '项目' });
    const dealSelect = contentEl.createEl('select');
    const labels = dealLabels(this.deals);
    for (const d of this.deals) dealSelect.createEl('option', { text: labels[d.id] ?? d.name, value: d.id });
    dealSelect.value = this.defaultDealId ?? this.deals[0]!.id;
    contentEl.createDiv({ text: '材料夹的绝对路径(在 Finder 里右键文件夹 → 拷贝为路径名)' });
    const input = contentEl.createEl('input', { type: 'text', placeholder: '/Users/你/Documents/…/示例项目甲' });
    const hint = contentEl.createDiv({ cls: 'deal-flow-hint' });
    const error = contentEl.createDiv({ cls: 'deal-flow-error' });
    const refresh = (): void => {
      const cur = this.currentPath(dealSelect.value);
      hint.setText(cur ? `当前已登记:${cur}(新路径会替换它;只记录路径,不会改动文件夹里的任何东西)` : '这个项目还没有登记材料夹。只记录路径,不会复制、移动或修改文件夹里的任何东西。');
    };
    dealSelect.addEventListener('change', refresh);
    refresh();
    const button = contentEl.createEl('button', { text: '登记', cls: 'mod-cta' });
    let busy = false;
    // 先执行并校验,成功才关闭;失败时弹窗保持打开、输入保留,原因显示在弹窗里。
    const submit = (): void => {
      if (busy) return;
      busy = true; error.setText('');
      void this.onSubmit(dealSelect.value, input.value).then(() => { busy = false; this.close(); }, (e: unknown) => { busy = false; error.setText(e instanceof Error ? e.message : String(e)); });
    };
    button.addEventListener('click', submit);
    input.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter') submit(); });
  }

  override onClose(): void { this.contentEl.empty(); }
}
