import { Modal, Notice, type App } from 'obsidian';
import { dealSuggestionLabels, type Deal } from '../core/deals';
import { ALERT_ATTR, dialogActions, dialogCloseOnly, dialogField, dialogHead, fieldHint, makeBusy, styleModal } from './dialog';

export type IdentityMode = 'alias' | 'rename';

const TEXT = {
  alias: { title: '为项目添加别名', field: '别名', placeholder: '例如简称、旧称、英文名', hint: '别名只用来在写周报时联想到这个项目,不会自动归属,也不会合并任何项目。', primary: '添加别名', fail: '别名没有添加成功' },
  rename: { title: '重命名项目', field: '新名字', placeholder: '新的项目名', hint: '旧名会自动保留为别名;项目 ID 不变,别处指向这篇笔记的链接仍然有效。', primary: '重命名', fail: '项目没有重命名成功' },
} as const;

/** 项目身份的两个小动作:加别名、改名。选项目 → 输入文字 → 确认;失败时弹窗保持打开、输入保留。 */
export class DealIdentityModal extends Modal {
  private closed = false;
  private busy = false;

  constructor(
    app: App,
    private readonly mode: IdentityMode,
    private readonly deals: readonly Deal[],
    private readonly defaultDealId: string | null,
    private readonly onSubmit: (dealId: string, text: string) => Promise<void>,
    private readonly engagements: ReadonlyArray<{ dealId: string; started: string }> = [],
  ) { super(app); styleModal(this); }

  override onOpen(): void {
    this.closed = false;
    const { contentEl } = this;
    const t = TEXT[this.mode];
    contentEl.empty();
    dialogHead(contentEl, t.title);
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
    const field = dialogField(body, t.field);
    const input = field.createEl('input', { type: 'text', placeholder: t.placeholder });
    fieldHint(field, t.hint);
    const error = body.createDiv({ cls: 'df-msg df-error deal-flow-error', attr: ALERT_ATTR });
    const { primary: button, cancel } = dialogActions(contentEl, t.primary, () => this.close());
    const setBusy = makeBusy(button, t.primary, [dealSelect, input, cancel, button]);
    const submit = async (): Promise<void> => {
      if (this.busy) return;
      const text = input.value.trim();
      if (text === '') { error.setText(this.mode === 'alias' ? '请输入别名' : '请输入新名字'); return; }
      this.busy = true; setBusy(true); error.setText('');
      try { await this.onSubmit(dealSelect.value, text); this.busy = false; if (!this.closed) this.close(); }
      catch (e) {
        this.busy = false;
        const msg = e instanceof Error ? e.message : String(e);
        if (this.closed) { new Notice(`${t.fail}:${msg}`, 10000); return; }
        setBusy(false); error.setText(msg);
      }
    };
    button.addEventListener('click', () => { void submit(); });
    input.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing) void submit(); });
  }

  override onClose(): void { this.closed = true; this.contentEl.empty(); }
}
