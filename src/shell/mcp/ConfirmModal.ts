/** 确认来自本地 MCP 客户端的写入:列出将要发生的改动,用户确认或否决。关掉弹窗等于否决。 */
import { Modal, type App } from 'obsidian';
import { dialogActions, dialogHead, styleModal, ALERT_ATTR, STATUS_ATTR } from '../dialog';
import type { ConfirmUi, Proposal } from './proposals';

class ConfirmModal extends Modal {
  private decide: ((ok: boolean) => void) | null;
  private primary: HTMLButtonElement | null = null;
  private cancel: HTMLButtonElement | null = null;
  constructor(app: App, private readonly p: Proposal, decide: (ok: boolean) => void) { super(app); this.decide = decide; }
  override onOpen(): void {
    styleModal(this);
    const root = this.contentEl;
    root.empty();
    dialogHead(root, '确认来自 MCP 客户端的写入', this.p.title);
    const body = root.createDiv({ cls: 'df-body df-mcp' });
    body.createEl('p', { cls: 'df-hint', text: '这项写入由本机的 MCP 客户端(Claude Code、Codex 等)提出。确认后插件按下面的内容写入当前库;否决或关闭这个窗口就不会写。', attr: STATUS_ATTR });
    // 详情逐字显示将要写入的内容(纯文本,不解析 HTML/Markdown);换行保留,超长时在框内滚动
    const list = body.createEl('ul', { cls: 'mcp-lines', attr: { style: 'max-height: 55vh; overflow-y: auto; white-space: pre-wrap; overflow-wrap: anywhere;' } });
    for (const line of this.p.lines) list.createEl('li', { text: line });
    body.createEl('p', { cls: 'df-hint', text: `5 分钟内不确认自动作废(到 ${new Date(this.p.expiresAt).toLocaleTimeString()})。`, attr: ALERT_ATTR });
    const { primary, cancel } = dialogActions(root, '确认写入', () => this.answer(false));
    cancel.setText('否决');
    cancel.addClass('mcp-reject');
    primary.addClass('mcp-confirm');
    primary.addEventListener('click', () => this.answer(true));
    this.primary = primary; this.cancel = cancel;
  }
  setBusy(text: string): void {
    if (this.primary) { this.primary.setText(text); this.primary.disabled = true; }
    if (this.cancel) this.cancel.disabled = true;
  }
  private answer(ok: boolean): void {
    const d = this.decide;
    this.decide = null;
    d?.(ok);
  }
  override onClose(): void {
    this.contentEl.empty();
    this.answer(false); // 关掉弹窗 = 否决(已决定过的不再作数)
  }
}

export function modalConfirmUi(app: App): ConfirmUi {
  return {
    show(p, decide) {
      const m = new ConfirmModal(app, p, decide);
      m.open();
      return { close: () => m.close(), setBusy: text => m.setBusy(text) };
    },
  };
}
