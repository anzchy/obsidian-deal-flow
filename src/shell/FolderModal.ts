import { Modal, type App } from 'obsidian';
import type { Deal } from '../core/deals';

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
    for (const d of this.deals) dealSelect.createEl('option', { text: d.name, value: d.id });
    dealSelect.value = this.defaultDealId ?? this.deals[0]!.id;
    contentEl.createDiv({ text: '材料夹的绝对路径(在 Finder 里右键文件夹 → 拷贝为路径名)' });
    const input = contentEl.createEl('input', { type: 'text', placeholder: '/Users/你/Documents/…/示例项目甲' });
    const hint = contentEl.createDiv({ cls: 'deal-flow-hint' });
    const refresh = (): void => {
      const cur = this.currentPath(dealSelect.value);
      hint.setText(cur ? `当前已登记:${cur}(新路径会替换它;只记录路径,不会改动文件夹里的任何东西)` : '只记录路径,不会复制、移动或修改文件夹里的任何东西。');
    };
    dealSelect.addEventListener('change', refresh);
    refresh();
    const button = contentEl.createEl('button', { text: '登记', cls: 'mod-cta' });
    const submit = (): void => { this.close(); void this.onSubmit(dealSelect.value, input.value); };
    button.addEventListener('click', submit);
    input.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter') submit(); });
  }

  override onClose(): void { this.contentEl.empty(); }
}
