import { Modal, Notice, type App } from 'obsidian';
import { dealSuggestionLabels, type Deal } from '../core/deals';
import { displayPath, hasTrailingSpace } from '../core/folders';
import { ALERT_ATTR, dialogActions, dialogCloseOnly, dialogField, dialogHead, fieldHint, makeBusy, styleModal } from './dialog';

/** 登记默认材料夹:选项目,粘贴绝对路径(Finder 里右键 → 拷贝为路径名)。 */
export class FolderModal extends Modal {
  private closed = false;

  constructor(
    app: App,
    private readonly deals: readonly Deal[],
    private readonly defaultDealId: string | null,
    private readonly currentPath: (dealId: string) => string | null,
    private readonly onSubmit: (dealId: string, path: string) => Promise<void>,
    private readonly engagements: ReadonlyArray<{ dealId: string; started: string }> = [],
    /** 从「在 Finder 中打开」转过来重新选择时,说明为什么(例如路径不存在),打开时就显示在错误行里。 */
    private readonly initialError: string = '',
  ) { super(app); styleModal(this); this.modalEl.addClass('df-folder'); }

  override onOpen(): void {
    this.closed = false;
    const { contentEl } = this;
    contentEl.empty();
    dialogHead(contentEl, '登记材料夹');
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
    const pathField = dialogField(body, '材料夹的绝对路径 · 在 Finder 里右键文件夹 → 拷贝为路径名');
    const input = pathField.createEl('input', { type: 'text', placeholder: '/Users/你/Documents/…/示例项目甲' });
    const hint = fieldHint(pathField, '', 'deal-flow-hint df-path-text'); // 保留空白(Codex r2 M3)
    const error = body.createDiv({ cls: 'df-msg df-error deal-flow-error df-path-text', attr: ALERT_ATTR });
    const refresh = (): void => {
      const cur = this.currentPath(dealSelect.value);
      hint.setText(cur ? `当前已登记:${displayPath(cur)}(新路径会替换它;只记录路径,不会改动文件夹里的任何东西)` : '这个项目还没有登记材料夹。只记录路径,不会复制、移动或修改文件夹里的任何东西。');
      error.setText(''); // 切换项目时不留上一个项目的错误(审计 r1 M6)
      confirmedTrailing = null; // 在甲看到的「末尾有空白」确认不带到乙(Codex r2 low)
    };
    // 末尾有空白的路径按原样登记(可能是目录名的一部分),但先请用户确认一次(审计 r1 M1);项目或输入一变,确认就作废
    let confirmedTrailing: string | null = null;
    dealSelect.addEventListener('change', refresh);
    input.addEventListener('input', () => { confirmedTrailing = null; });
    // 单行输入框会在粘贴时悄悄去掉换行,含换行的剪贴板可能变成另一条能登记的路径:在 paste 事件里先看剪贴板原值(Codex r2 M2)
    input.addEventListener('paste', (e: ClipboardEvent) => {
      const raw = e.clipboardData?.getData('text/plain') ?? '';
      if (!/[\r\n\u0085\u2028\u2029]/.test(raw)) return;
      e.preventDefault();
      error.setText('剪贴板里的内容有换行(可能是多行或多个路径),没有粘贴。请在 Finder 里只拷贝一个文件夹的路径名再粘贴。');
    });
    refresh();
    error.setText(this.initialError);
    const { primary: button, cancel } = dialogActions(contentEl, '登记', () => this.close());
    const setBusy = makeBusy(button, '登记', [dealSelect, input, cancel, button]);
    let busy = false;
    // 先执行并校验,成功才关闭;失败时弹窗保持打开、输入保留,原因显示在弹窗里;弹窗已被关掉时改用通知。
    const submit = (): void => {
      if (busy) return;
      const value = input.value;
      if (hasTrailingSpace(value) && confirmedTrailing !== value) {
        confirmedTrailing = value;
        error.setText(`路径末尾有空白(⎵ 处),会按原样登记为「${displayPath(value)}」。如果是误粘贴,请删掉末尾的空白;确认无误请再点一次「登记」。`);
        return;
      }
      busy = true; setBusy(true); error.setText('');
      void this.onSubmit(dealSelect.value, value).then(
        () => { busy = false; this.close(); },
        (e: unknown) => {
          busy = false;
          const msg = e instanceof Error ? e.message : String(e);
          if (this.closed) { new Notice(`材料夹没有登记成功:${msg}`, 10000); return; }
          setBusy(false); error.setText(msg);
        },
      );
    };
    button.addEventListener('click', submit);
    input.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) submit(); });
  }

  override onClose(): void { this.closed = true; this.contentEl.empty(); }
}
