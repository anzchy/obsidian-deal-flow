import { Modal, Notice, type App } from 'obsidian';
import { formatBaseDiff, type BaseUpdate } from '../core/bases';
import { ALERT_ATTR, dialogHead, styleModal } from './dialog';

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
  private primaryBtn: HTMLButtonElement | null = null;
  private primaryIdle = '更新';
  private updating = false;

  constructor(
    app: App,
    private readonly updates: readonly BaseUpdate[],
    private readonly onUpdate: (update: BaseUpdate) => Promise<{ backupPath: string }>,
    private readonly onKeep: (update: BaseUpdate) => Promise<void>,
    /** 弹窗关闭时(任何方式:稍后、Esc、关闭按钮、处理完最后一项)调用,供调用方允许再次检查。 */
    private readonly onClosed: () => void = () => undefined,
  ) {
    super(app);
    styleModal(this);
  }

  override onOpen(): void {
    this.closed = false;
    this.draw('');
  }

  override onClose(): void {
    this.closed = true;
    this.buttons = [];
    this.primaryBtn = null;
    this.contentEl.empty();
    this.onClosed();
  }

  private current(): BaseUpdate | undefined {
    return this.updates[this.index];
  }

  private setBusy(b: boolean): void {
    this.busy = b;
    for (const btn of this.buttons) btn.disabled = b;
    this.primaryBtn?.setText(b && this.updating ? '更新中…' : this.primaryIdle);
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
    dialogHead(contentEl, `视图有新版本${progress}`, 'Deal Flow 升级后,下面的视图模板比你 vault 里的新。只提示,不会自动改。');
    const body = contentEl.createDiv({ cls: 'df-body' });
    const item = body.createDiv({ cls: 'df-item' });

    const verLabel = u.currentVersion === 0 ? 'v0(旧版无标记)' : `v${u.currentVersion}`;
    const itemHead = item.createDiv({ cls: 'df-item-head' });
    itemHead.createEl('b', { text: u.label });
    itemHead.createEl('span', { cls: 'df-pill', text: `版本 ${u.currentVersion} → ${u.latestVersion}` });
    if (u.modified) itemHead.createEl('span', { cls: 'df-pill df-warn', text: '你改过它' });
    item.createDiv({ cls: 'df-hint deal-flow-base-meta', text: `文件:${u.path} · 当前 ${verLabel} → 最新 v${u.latestVersion}` });
    item.createDiv({ cls: 'df-hint deal-flow-base-whatsnew', text: `更新内容:${u.whatsNew}` });

    if (u.modified) {
      item.createDiv({
        cls: 'df-msg deal-flow-warn',
        text: `你改过它:该文件与 ${verLabel} 默认模板不一致。更新前会先在同目录备份旧文件。`,
      });
    }
    if (this.confirmModified) {
      item.createDiv({
        cls: 'df-msg df-error deal-flow-confirm', attr: ALERT_ATTR,
        text: '你改过它,请再次确认是否更新为新版模板(旧文件会先备份到同目录)。',
      });
    }
    if (this.showDiff) {
      // 逐行一个元素,新增行与删除行各自上色;文本内容与 formatBaseDiff 一致
      const pre = item.createEl('pre', { cls: 'df-diff deal-flow-diff' });
      for (const line of formatBaseDiff(u.currentContent, u.latestContent).split('\n')) {
        pre.createDiv({ cls: line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : '', text: line });
      }
    }
    if (msg) item.createDiv({ cls: 'df-msg df-error deal-flow-msg', attr: ALERT_ATTR, text: msg });

    const actions = item.createDiv({ cls: 'df-item-actions deal-flow-actions' });
    const updateBtn = actions.createEl('button', {
      text: this.confirmModified ? '确认更新' : '更新',
      cls: 'df-btn df-primary update',
    });
    updateBtn.addEventListener('click', () => { void this.handleUpdate(u); });

    const keepBtn = actions.createEl('button', { text: '保留我的版本', cls: 'df-btn keep' });
    keepBtn.addEventListener('click', () => { void this.handleKeep(u); });

    const diffBtn = actions.createEl('button', { text: this.showDiff ? '收起差异' : '查看差异', cls: 'df-btn df-ghost diff' });
    diffBtn.addEventListener('click', () => {
      if (this.busy) return;
      this.showDiff = !this.showDiff;
      this.draw('');
    });

    // 底部:「稍后」只是关闭,不记录任何选择(下次启动还会提示);「保留我的版本」才会让同一版本不再提示
    const foot = contentEl.createDiv({ cls: 'df-foot' });
    foot.createEl('span', { cls: 'df-status df-hint', text: '「保留我的版本」后,同一版本不再提示' });
    const laterBtn = foot.createEl('button', { text: '稍后', cls: 'df-btn later' });
    laterBtn.addEventListener('click', () => { if (!this.busy) this.close(); });

    this.buttons = [updateBtn, keepBtn, diffBtn, laterBtn];
    this.primaryBtn = updateBtn;
    this.primaryIdle = this.confirmModified ? '确认更新' : '更新';
    this.setBusy(this.busy);
  }

  private async handleUpdate(u: BaseUpdate): Promise<void> {
    if (this.busy) return;
    if (u.modified && !this.confirmModified) {
      this.confirmModified = true;
      this.draw('');
      return;
    }
    this.updating = true;
    this.setBusy(true);
    try {
      const { backupPath } = await this.onUpdate(u);
      this.updating = false;
      this.setBusy(false);
      new Notice(`已更新「${u.label}」到 v${u.latestVersion},旧文件已备份为「${backupPath}」`);
      if (!this.closed) this.advance();
    } catch (e) {
      this.updating = false;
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
