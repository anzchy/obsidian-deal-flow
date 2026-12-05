import { Modal, Notice, type App } from 'obsidian';
import { checkNewDeal, dealSuggestionLabels, listDeals } from '../core/deals';
import { listEngagements } from '../core/engagements';
import type { VaultFiles } from '../core/bases';
import { dialogActions, dialogField, dialogHead, fieldHint, makeBusy, styleModal } from './dialog';

/** 新建项目的小窗:输入公司名;遇到同名/同别名项目时先提示,再点一次才真正新建(绝不自动合并)。 */
export class NewDealModal extends Modal {
  private confirmedFor: string | null = null;
  private busy = false;
  private closed = false;

  constructor(app: App, private readonly files: VaultFiles, private readonly onSubmit: (name: string, sector: string) => Promise<void>) {
    super(app);
    styleModal(this);
  }

  override onOpen(): void {
    this.closed = false;
    const { contentEl } = this;
    contentEl.empty();
    dialogHead(contentEl, '新建项目');
    const body = contentEl.createDiv({ cls: 'df-body' });
    const field = dialogField(body, '公司名称');
    const input = field.createEl('input', { type: 'text', placeholder: '公司名称' });
    fieldHint(field, '只建一个项目笔记,不会改动你的任何文件夹。');
    const sectorField = dialogField(body, '赛道(可选)· 写周报联想时用来区分同名公司');
    const sector = sectorField.createEl('input', { type: 'text', placeholder: '例如 固态电池', attr: { 'aria-label': '赛道' } });
    // 同名提示是说明(灰条),空名与保存失败是错误(红条)
    const warning = body.createDiv({ cls: 'df-msg deal-flow-warning' });
    const { primary: button, cancel } = dialogActions(contentEl, '新建', () => this.close());
    const setBusy = makeBusy(button, button.textContent || '新建', [input, sector, cancel, button]);
    const note = (text: string, error: boolean): void => {
      warning.setText(text);
      if (error) warning.addClass('df-error'); else warning.removeClass('df-error');
      // 只有错误才按 alert 立即播报;同名提示是说明,礼貌播报即可
      warning.setAttribute('role', error ? 'alert' : 'status');
    };

    const submit = async (): Promise<void> => {
      if (this.busy) return;
      const name = input.value.trim();
      if (name === '') { note('请输入公司名称', true); return; }
      const dups = checkNewDeal(this.files, name);
      if (dups.length > 0 && this.confirmedFor !== name) {
        this.confirmedFor = name;
        const labels = dealSuggestionLabels(listDeals(this.files), listEngagements(this.files));
        note(`已有相似项目:${dups.map(d => labels[d.id] ?? d.name).join('、')}。再点一次「仍然新建」会新建一个独立的项目,不会合并。`, false);
        button.setText('仍然新建');
        return;
      }
      this.busy = true; setBusy(true);
      try { await this.onSubmit(name, sector.value.trim()); this.busy = false; this.close(); }
      catch (e) {
        this.busy = false;
        const msg = e instanceof Error ? e.message : String(e);
        // 提交进行中弹窗被关掉了(Esc):错误不能写进已清空的界面,改用通知告诉用户
        if (this.closed) { new Notice(`项目没有新建成功:${msg}`, 10000); return; }
        setBusy(false); button.setText(this.confirmedFor === name ? '仍然新建' : '新建'); note(msg, true);
      }
    };
    button.addEventListener('click', () => { void submit(); });
    for (const el of [input, sector]) el.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing) void submit(); });
  }

  override onClose(): void { this.closed = true; this.contentEl.empty(); }
}
