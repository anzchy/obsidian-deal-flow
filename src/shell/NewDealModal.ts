import { Modal, type App } from 'obsidian';
import { checkNewDeal, dealLabels, listDeals } from '../core/deals';
import type { VaultFiles } from '../core/bases';
import { dialogActions, dialogField, dialogHead, styleModal } from './dialog';

/** 新建项目的小窗:输入公司名;遇到同名/同别名项目时先提示,再点一次才真正新建(绝不自动合并)。 */
export class NewDealModal extends Modal {
  private confirmedFor: string | null = null;
  private busy = false;

  constructor(app: App, private readonly files: VaultFiles, private readonly onSubmit: (name: string) => Promise<void>) {
    super(app);
    styleModal(this);
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    dialogHead(contentEl, '新建项目');
    const body = contentEl.createDiv({ cls: 'df-body' });
    const field = dialogField(body, '公司名称');
    const input = field.createEl('input', { type: 'text', placeholder: '公司名称' });
    field.createDiv({ cls: 'df-hint', text: '只建一个项目笔记,不会改动你的任何文件夹。' });
    const warning = body.createDiv({ cls: 'df-msg deal-flow-warning' });
    const button = dialogActions(contentEl, '新建', () => this.close());

    const submit = async (): Promise<void> => {
      const name = input.value.trim();
      if (name === '') { warning.setText('请输入公司名称'); return; }
      const dups = checkNewDeal(this.files, name);
      if (dups.length > 0 && this.confirmedFor !== name) {
        this.confirmedFor = name;
        const labels = dealLabels(listDeals(this.files));
        warning.setText(`已有相似项目:${dups.map(d => labels[d.id] ?? d.name).join('、')}。再点一次「仍然新建」会新建一个独立的项目,不会合并。`);
        button.setText('仍然新建');
        return;
      }
      if (this.busy) return;
      this.busy = true;
      try { await this.onSubmit(name); this.busy = false; this.close(); }
      catch (e) { this.busy = false; warning.setText(e instanceof Error ? e.message : String(e)); }
    };
    button.addEventListener('click', () => { void submit(); });
    input.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter') void submit(); });
  }

  override onClose(): void { this.contentEl.empty(); }
}
