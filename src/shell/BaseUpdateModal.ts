import { Modal, Notice, type App } from 'obsidian';
import { formatBaseDiff, type BaseUpdate } from '../core/bases';

/**
 * 视图模板更新提示弹窗:
 * - 发现版本低于当前默认模板的 `.base` 时只提示、不自动改;
 * - 提供「更新」「保留我的版本」「查看差异」三个选择;
 * - 若用户手工改过该 `.base`,明确提示「你改过它」,更新前要求再次确认。
 */
export class BaseUpdateModal extends Modal {
  private index = 0;
  private showDiff = false;
  private confirmModified = false;
  private busy = false;
  private closed = false;
  private buttons: HTMLButtonElement[] = [];

  constructor(
    app: App,
    private readonly updates: readonly BaseUpdate[],
    private readonly onUpdate: (update: BaseUpdate) => Promise<{ backupPath: string }>,
    private readonly onKeep: (update: BaseUpdate) => Promise<void>,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.closed = false;
    this.draw('');
  }

  override onClose(): void {
    this.closed = true;
    this.buttons = [];
    this.contentEl.empty();
  }

  private current(): BaseUpdate | undefined {
    return this.updates[this.index];
  }

  private setBusy(b: boolean): void {
    this.busy = b;
    for (const btn of this.buttons) btn.disabled = b;
  }

  private advance(): void {
    this.index++;
    this.showDiff = false;
    this.confirmModified = false;
    if (this.index >= this.updates.length) this.close();
    else this.draw('');
  }

  private draw(msg: string): void {
    const u = this.current();
    if (!u) { this.close(); return; }
    const { contentEl } = this;
    contentEl.empty();
    this.buttons = [];

    const progress = this.updates.length > 1 ? ` (${this.index + 1}/${this.updates.length})` : '';
    contentEl.createEl('h3', { text: `视图模板有更新 · ${u.label}${progress}` });

    const verLabel = u.currentVersion === 0 ? 'v0(旧版无标记)' : `v${u.currentVersion}`;
    contentEl.createDiv({ cls: 'deal-flow-base-meta', text: `文件:${u.path} · 当前 ${verLabel} → 最新 v${u.latestVersion}` });
    contentEl.createDiv({ cls: 'deal-flow-base-whatsnew', text: `更新内容:${u.whatsNew}` });

    if (u.modified) {
      contentEl.createDiv({
        cls: 'deal-flow-warn',
        text: `你改过它:该文件与 ${verLabel} 默认模板不一致。更新前会先在同目录备份旧文件。`,
      });
    }
    if (this.confirmModified) {
      contentEl.createDiv({
        cls: 'deal-flow-confirm',
        text: '你改过它,请再次确认是否更新为新版模板(旧文件会先备份到同目录)。',
      });
    }
    if (this.showDiff) {
      contentEl.createEl('pre', { cls: 'deal-flow-diff', text: formatBaseDiff(u.currentContent, u.latestContent) });
    }
    if (msg) contentEl.createDiv({ cls: 'deal-flow-msg', text: msg });

    const actions = contentEl.createDiv({ cls: 'deal-flow-actions' });
    const updateBtn = actions.createEl('button', {
      text: this.confirmModified ? '确认更新' : '更新',
      cls: 'mod-cta update',
    });
    updateBtn.addEventListener('click', () => { void this.handleUpdate(u); });

    const keepBtn = actions.createEl('button', { text: '保留我的版本', cls: 'keep' });
    keepBtn.addEventListener('click', () => { void this.handleKeep(u); });

    const diffBtn = actions.createEl('button', { text: this.showDiff ? '收起差异' : '查看差异', cls: 'diff' });
    diffBtn.addEventListener('click', () => {
      if (this.busy) return;
      this.showDiff = !this.showDiff;
      this.draw('');
    });

    this.buttons = [updateBtn, keepBtn, diffBtn];
    this.setBusy(this.busy);
  }

  private async handleUpdate(u: BaseUpdate): Promise<void> {
    if (this.busy) return;
    if (u.modified && !this.confirmModified) {
      this.confirmModified = true;
      this.draw('');
      return;
    }
    this.setBusy(true);
    try {
      const { backupPath } = await this.onUpdate(u);
      this.setBusy(false);
      new Notice(`已更新「${u.label}」到 v${u.latestVersion},旧文件已备份为「${backupPath}」`);
      if (!this.closed) this.advance();
    } catch (e) {
      this.setBusy(false);
      const err = e instanceof Error ? e.message : String(e);
      if (this.closed) new Notice(`更新「${u.label}」失败:${err}`, 10000);
      else this.draw(err);
    }
  }

  private async handleKeep(u: BaseUpdate): Promise<void> {
    if (this.busy) return;
    this.setBusy(true);
    try {
      await this.onKeep(u);
      this.setBusy(false);
      if (!this.closed) this.advance();
    } catch (e) {
      this.setBusy(false);
      const err = e instanceof Error ? e.message : String(e);
      if (this.closed) new Notice(`保存选择失败:${err}`, 10000);
      else this.draw(err);
    }
  }
}
