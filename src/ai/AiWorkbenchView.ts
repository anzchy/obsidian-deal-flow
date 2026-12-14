import { ItemView, type App, type WorkspaceLeaf } from 'obsidian';
import type { Deal } from '../core/deals';
import { isValidDate, isoWeekKey, mondayOf } from '../core/weeks';
import { manualSeed } from './local';
import type { ReportSeed } from './seed';
import { WorkbenchStore, localWorkbenchStorage, type WorkbenchRecord, type WorkbenchScope, type WorkbenchStorage } from './store';

export const AI_WORKBENCH_VIEW = 'deal-flow-ai-workbench';

export interface WorkbenchOptions {
  getAuthor(): Promise<string>;
  /** 只读:当前的项目与别名(本机匹配公司用,不外发) */
  readDeals(): Promise<Deal[]>;
  /** 打开「写周报」并放入这批待核对内容;周报弹窗里照常核对、预览、确认保存 */
  openReport(author: string, week: string, seed: ReportSeed): void | Promise<void>;
  storage?: WorkbenchStorage;
  vault?: string;
  today?: () => string;
}

const localDay = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * 右侧 AI 工作台(#97):大文本框 + 系统听写引导 + 本机暂存。原文按「作者 · 目标周」各存一格,
 * 键入即存本机;本面板从不写 vault,也不产生项目事件——要成为记录,必须经「写周报」预览并确认保存。
 */
export class AiWorkbenchView extends ItemView {
  protected author = '';
  protected refDay: string;
  protected text = '';
  protected record: WorkbenchRecord | null = null;
  protected message = '';
  protected messageIsError = false;
  protected readonly store: WorkbenchStore | null;
  protected readonly vault: string;
  protected closed = true;
  protected deals: Deal[] = [];
  private textArea: HTMLTextAreaElement | null = null;
  private statusEl: HTMLElement | null = null;
  private dictationOpen = false;
  private confirmClear = false;

  constructor(leaf: WorkspaceLeaf, protected readonly options: WorkbenchOptions) {
    super(leaf);
    const storage = options.storage ?? localWorkbenchStorage();
    this.store = storage ? new WorkbenchStore(storage) : null;
    const adapter = (this.app as App | undefined)?.vault?.adapter as { getBasePath?: () => string } | undefined;
    this.vault = options.vault ?? adapter?.getBasePath?.() ?? '';
    this.refDay = this.today();
  }
  override getViewType(): string { return AI_WORKBENCH_VIEW; }
  override getDisplayText(): string { return 'AI 工作台 · Deal Flow'; }
  override getIcon(): string { return 'sparkles'; }

  protected today(): string { return this.options.today?.() ?? localDay(); }
  protected week(): string { return mondayOf(this.refDay); }
  protected slot(): WorkbenchScope { return { vault: this.vault, author: this.author, week: this.week() }; }

  override async onOpen(): Promise<void> {
    this.closed = false;
    this.author = (await this.options.getAuthor()).trim();
    if (this.closed) return;
    this.loadScope();
    this.draw();
  }

  override async onClose(): Promise<void> {
    this.save();
    this.closed = true;
    this.textArea = null; this.statusEl = null;
    this.contentEl.empty();
  }

  /** 读当前格;没有就从空白开始(参考日期保持当前选择)。损坏的格不覆盖。 */
  protected loadScope(useRecordDay = true): void {
    this.record = null; this.text = '';
    if (!this.store) { this.setMessage('本机暂存不可用:原文只在面板里,关闭面板即丢失,请先复制留底。', true); return; }
    try {
      this.record = this.store.read(this.slot());
      if (this.record) { this.text = this.record.text; if (useRecordDay && isValidDate(this.record.refDay) && mondayOf(this.record.refDay) === this.week()) this.refDay = this.record.refDay; }
      this.corrupt = false;
    } catch (e) {
      this.corrupt = true;
      this.setMessage(e instanceof Error ? e.message : String(e), true);
    }
  }
  protected corrupt = false;

  /** 同步写本机;没有存储或这一格损坏时不写(不覆盖损坏的原始内容)。 */
  protected save(extra: Partial<WorkbenchRecord> = {}): boolean {
    if (!this.store || this.corrupt) return false;
    try {
      const prev = this.record;
      const next = { text: this.text, refDay: this.refDay, items: prev?.items ?? null, handed: prev?.handed ?? [], ...extra };
      this.store.write(this.slot(), next);
      this.record = { ...next, updated: Date.now() };
      return true;
    } catch (e) {
      this.setMessage(`本机暂存失败:${e instanceof Error ? e.message : String(e)} 请先复制原文留底。`, true);
      return false;
    }
  }

  protected setMessage(text: string, error = false): void { this.message = text; this.messageIsError = error; }

  /**
   * 换作者或换周:先存当前格,再换到另一格,两格的文字互不混用。
   * 同一格内只改参考日期时不重新读盘。useRecordDay:从「本机还暂存着」切过去时用那一格自己的参考日期。
   */
  protected switchScope(author: string, refDay: string, useRecordDay = false): void {
    const a = author.trim();
    if (a === this.author && mondayOf(refDay) === this.week()) { this.refDay = refDay; this.save(); this.draw(); return; }
    this.save();
    this.author = a; this.refDay = refDay;
    this.setMessage('');
    this.confirmClear = false;
    this.onScopeChange();
    this.loadScope(useRecordDay);
    this.draw();
  }
  /** 子功能(整理结果)在换格时清掉自己的状态。 */
  protected onScopeChange(): void {}

  protected statusText(): string {
    const who = this.author || '(未填作者)';
    const base = `${who} · ${isoWeekKey(this.week())} · 参考日期 ${this.refDay}`;
    if (!this.store) return `${base} · 本机暂存不可用`;
    if (this.corrupt) return `${base} · 本机原文损坏,未覆盖`;
    return this.text ? `${base} · 已暂存本机(${this.text.length} 字)` : `${base} · 还没有原文`;
  }

  protected draw(): void {
    if (this.closed) return;
    const root = this.contentEl;
    root.empty(); root.addClass('df-ai');
    root.createEl('h3', { text: 'AI 工作台', cls: 'ai-title' });
    root.createDiv({ cls: 'ai-hint', text: '把这周的事一口气写下来或口述出来,再整理成待核对的周报记录。这里不会直接保存任何记录:放进「写周报」后,还要你预览并确认保存。' });

    const scope = root.createDiv({ cls: 'ai-scope' });
    const authorLabel = scope.createEl('label', { text: '作者' });
    const author = authorLabel.createEl('input', { type: 'text', cls: 'ai-author', placeholder: '你的名字' });
    author.value = this.author;
    author.addEventListener('change', () => { if (author.value.trim() !== this.author) this.switchScope(author.value, this.refDay); });
    const dayLabel = scope.createEl('label', { text: '参考日期(「昨天」「下周一」按它算)' });
    const day = dayLabel.createEl('input', { type: 'date', cls: 'ai-ref-day' });
    day.value = this.refDay;
    day.addEventListener('change', () => {
      if (!isValidDate(day.value)) { day.value = this.refDay; return; }
      if (day.value !== this.refDay) this.switchScope(this.author, day.value);
    });
    scope.createDiv({ cls: 'ai-week', text: `目标周 ${isoWeekKey(this.week())}(${this.week()} 起)` });

    const dictation = root.createDiv({ cls: 'ai-dictation' });
    const dictate = dictation.createEl('button', { text: '口述(系统听写)', cls: 'ai-dictate' });
    dictate.addEventListener('click', () => { this.dictationOpen = true; this.draw(); this.textArea?.focus(); });
    if (this.dictationOpen) {
      const guide = dictation.createDiv({ cls: 'ai-dictation-guide', attr: { role: 'note' } });
      guide.createDiv({ text: '光标已放进下面的文本框。按两下 Fn(🌐)键,或在菜单栏「编辑 › 开始听写」开始 macOS 听写;再按一次或按 Esc 结束。' });
      guide.createDiv({ text: '听写由 macOS 处理,插件不录音、不接收音频,也不显示录音状态——以系统的听写图标为准。音频是否发往 Apple 取决于系统设置(系统设置 › 键盘 › 听写)。' });
      guide.createDiv({ text: '没有开启听写或拒绝了麦克风权限也没关系:直接键入即可。' });
    }

    const ta = root.createEl('textarea', { cls: 'ai-input', attr: { 'aria-label': '工作台原文', rows: 10, placeholder: '例:周二和示例项目甲的创始人通了电话,对方下周一发补充材料。待办:周四前看完示例项目乙的财务模型。公司事务:内部分享会改到周五。' } });
    ta.value = this.text;
    if (this.corrupt) ta.disabled = true;
    this.textArea = ta;
    ta.addEventListener('input', () => {
      this.text = ta.value;
      this.save();
      this.onTextChange();
      this.statusEl?.setText(this.statusText());
    });
    ta.addEventListener('keydown', (ev: KeyboardEvent) => {
      if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault?.(); this.primaryAction(); }
    });
    this.statusEl = root.createDiv({ cls: 'ai-status', text: this.statusText(), attr: { 'aria-live': 'polite' } });

    const actions = root.createDiv({ cls: 'ai-actions' });
    this.drawActions(actions);
    const clear = actions.createEl('button', { text: this.confirmClear ? '确认清除(不可恢复)' : '清除这份原文', cls: this.confirmClear ? 'ai-clear mod-warning' : 'ai-clear' });
    clear.addEventListener('click', () => this.clearScope());

    if (this.message) root.createDiv({ cls: this.messageIsError ? 'ai-msg ai-error' : 'ai-msg', text: this.message, attr: { role: this.messageIsError ? 'alert' : 'status' } });
    this.drawBody(root);
    this.drawOthers(root);
  }

  /** 文字改了:子功能(整理结果、待确认的发送)据此失效。 */
  protected onTextChange(): void {}
  /** ⌘/Ctrl+Enter 的动作。 */
  protected primaryAction(): void { this.manual(); }
  protected drawActions(actions: HTMLElement): void {
    const manual = actions.createEl('button', { text: '按行整理到周报(离线)', cls: 'ai-manual' });
    manual.addEventListener('click', () => this.manual());
  }
  protected drawBody(_root: HTMLElement): void {}

  private clearScope(): void {
    if (!this.confirmClear) { this.confirmClear = true; this.draw(); return; }
    this.confirmClear = false;
    try { this.store?.clear(this.slot()); } catch (e) { this.setMessage(String(e), true); this.draw(); return; }
    this.text = ''; this.record = null; this.corrupt = false;
    this.onScopeChange();
    this.setMessage('已清除这份原文(只清本机暂存,不影响任何笔记)。');
    this.draw();
  }

  /** 本机还存着别的作者或别的周的原文:列出来,点一下切过去。 */
  private drawOthers(root: HTMLElement): void {
    if (!this.store) return;
    let others: Array<{ author: string; week: string; updated: number | null }> = [];
    try { others = this.store.list(this.vault).filter(o => !(o.author === this.author && o.week === this.week())); } catch { return; }
    if (!others.length) return;
    const box = root.createEl('details', { cls: 'ai-others' });
    box.createEl('summary', { text: `本机还暂存着 ${others.length} 份原文` });
    for (const o of others.slice(0, 20)) {
      const b = box.createEl('button', { text: `${o.author || '(未填作者)'} · ${isoWeekKey(o.week)}`, cls: 'ai-other' });
      b.addEventListener('click', () => this.switchScope(o.author, o.week, true));
    }
  }

  protected requireAuthor(): boolean {
    if (this.author) return true;
    this.setMessage('请先填写作者:周报一人一周一篇,原文也按作者分开暂存。', true);
    this.draw();
    return false;
  }

  /** 离线整理:一行一条,放进「写周报」核对。 */
  protected manual(): void {
    void this.run(async () => {
      if (!this.requireAuthor()) return;
      this.deals = await this.options.readDeals();
      const seed = manualSeed(this.text, this.refDay, this.deals);
      if (!seed.rows.length && !seed.affairs.length) { this.setMessage('原文是空的:先写几行,一行一条。', true); this.draw(); return; }
      await this.handOver(seed);
    });
  }

  /** 交给「写周报」。记下交过几次:再次交同一批时周报弹窗会跳过重复的行,这里也提醒。 */
  protected async handOver(seed: ReportSeed): Promise<void> {
    const times = this.record?.handed?.length ?? 0;
    await this.options.openReport(this.author, this.week(), seed);
    this.save({ handed: [...(this.record?.handed ?? []), Date.now()] });
    this.setMessage(times > 0
      ? `已再次放入「写周报」(这份原文第 ${times + 1} 次);与表格里已有内容相同的行会被跳过。请在周报里核对、预览、确认保存。`
      : '已放入「写周报」,请在周报里核对、预览、确认保存。没有保存前,不会写入任何文件。');
    this.draw();
  }

  protected async run(fn: () => Promise<void>): Promise<void> {
    try { await fn(); } catch (e) {
      if (this.closed) return;
      this.setMessage(e instanceof Error ? e.message : String(e), true);
      this.draw();
    }
  }
}

/** 在右侧边栏打开工作台;已经打开就复用并显示它,不新开第二个。 */
export async function openWorkbench(app: App): Promise<void> {
  const existing = app.workspace.getLeavesOfType(AI_WORKBENCH_VIEW)[0];
  const leaf = existing ?? app.workspace.getRightLeaf(false);
  if (!leaf) throw new Error('没能打开右侧边栏,请先展开右侧边栏再试。');
  if (!existing) await leaf.setViewState({ type: AI_WORKBENCH_VIEW, active: true });
  await app.workspace.revealLeaf(leaf);
}
