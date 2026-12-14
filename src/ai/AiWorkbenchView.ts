import { ItemView, type App, type WorkspaceLeaf } from 'obsidian';
import type { Deal } from '../core/deals';
import { isValidDate, isoWeekKey, mondayOf } from '../core/weeks';
import { manualSeed } from './local';
import type { ReportSeed } from './seed';
import { AiError, prepareRequest, sameRequest, sendPrepared, type PreparedRequest, type Transport } from './client';
import { ITEM_KINDS, itemFlags, itemsToSeed, parseItems, reviveItems, type DraftItem, type ItemKind } from './organize';
import { KeyVault, type SecretStorageLike } from './secrets';
import { DEFAULT_AI, DEFAULT_MODELS, PROVIDERS, endpointFor, normalizeAiSettings, secretIdFor, type AiSettings, type ProviderId } from './settings';
import { COMPATIBLE_EXAMPLE, PROVIDER_BASES, postJson } from './transport';
import { WorkbenchStore, localWorkbenchStorage, memoryWorkbenchStorage, type WorkbenchRecord, type WorkbenchScope, type WorkbenchStorage } from './store';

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
  /** AI 设置(插件数据的 `ai` 键,不含 key);不传则用默认值(关闭) */
  loadAi?(): Promise<AiSettings>;
  saveAi?(settings: AiSettings): Promise<void>;
  /** Obsidian 安全存储;不可用时只能手动整理,没有明文回退 */
  secrets?: SecretStorageLike;
  /** 网络出口;默认是唯一的网络模块 transport.ts,测试注入替身 */
  transport?: Transport;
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
  protected readonly store: WorkbenchStore;
  /** 本机暂存(localStorage)不可用:改用只在面板里的内存存储,关闭面板即丢失,并如实提示 */
  protected readonly volatile: boolean;
  /** F1:换格后,上一格的原文没有带过来(目标格已有内容,或换的是有名字的作者)——给一个显式的「移到这里」 */
  protected moveOffer: WorkbenchScope | null = null;
  /** M4:整理、离线整理、放入周报、同意发送的第一步正在进行;连点不重复进入 */
  protected busy = false;
  protected readonly vault: string;
  protected closed = true;
  protected deals: Deal[] = [];
  private textArea: HTMLTextAreaElement | null = null;
  private statusEl: HTMLElement | null = null;
  private dictationOpen = false;
  private confirmClear = false;
  private bodyEl: HTMLElement | null = null;
  protected settings: AiSettings = { ...DEFAULT_AI };
  protected readonly keys: KeyVault;
  /** 等待用户逐字确认的请求 */
  protected consent: PreparedRequest | null = null;
  /** 正在发送的请求;token 变了(撤销、换格、改原文、关闭)就丢弃它的结果 */
  protected pending: PreparedRequest | null = null;
  protected token = 0;
  private settingsOpen = false;
  /** #99:待核对的整理条目(只是草稿,随原文暂存本机) */
  protected items: DraftItem[] = [];

  constructor(leaf: WorkspaceLeaf, protected readonly options: WorkbenchOptions) {
    super(leaf);
    const storage = options.storage ?? localWorkbenchStorage();
    this.volatile = !storage;
    this.store = new WorkbenchStore(storage ?? memoryWorkbenchStorage());
    const adapter = (this.app as App | undefined)?.vault?.adapter as { getBasePath?: () => string } | undefined;
    this.vault = options.vault ?? adapter?.getBasePath?.() ?? '';
    this.refDay = this.today();
    this.keys = new KeyVault(options.secrets);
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
    try { this.settings = normalizeAiSettings(this.options.loadAi ? await this.options.loadAi() : DEFAULT_AI); } catch { this.settings = { ...DEFAULT_AI }; }
    try { this.deals = await this.options.readDeals(); } catch { this.deals = []; }
    if (this.closed) return;
    this.loadScope();
    this.offerUnsigned();
    this.draw();
  }

  /** 重开面板时:当前作者这一周之外,还有一份「未署名」的原文——提示可以移过来(不自动合并)。 */
  private offerUnsigned(): void {
    if (!this.author || this.corrupt) return;
    const unsigned = { vault: this.vault, author: '', week: this.week() };
    try { const r = this.store.read(unsigned); if (r && (r.text || r.items?.length)) this.moveOffer = unsigned; } catch { /* 损坏的格在「本机还暂存着」里可见 */ }
  }

  override async onClose(): Promise<void> {
    this.save();
    this.closed = true; this.token++; this.pending = null; this.consent = null;
    this.textArea = null; this.statusEl = null; this.bodyEl = null;
    this.contentEl.empty();
  }

  /** 读当前格;没有就从空白开始(参考日期保持当前选择)。损坏的格不覆盖。 */
  protected loadScope(useRecordDay = true): void {
    this.record = null; this.text = '';
    if (this.volatile) this.setMessage('本机暂存不可用:原文只在面板开着时保留,关闭面板即丢失,请先复制留底。', true);
    try {
      this.record = this.store.read(this.slot());
      this.items = reviveItems(this.record?.items);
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
    const next = { text: this.text, refDay: this.refDay, items: this.items.length ? this.items : null, handed: this.record?.handed ?? [], ...extra };
    // 内存里的记录总是更新(本机暂存不可用时,面板开着期间仍能提醒重复放入);磁盘只在可用且未损坏时写
    if (this.corrupt) { this.record = { ...next, updated: Date.now() }; return false; }
    try {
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
   * 换作者或换周:先存当前格(存不进就不换,原文留在面板里),再换到另一格。
   * F1:从「未署名」换到空的格时,原文与条目一起带过去(用户先写后署名的普通路径);
   * 目标格已有内容、或从有名字的作者换走时不合并,两份都保留,并给出显式的「移到这里」。
   * 同一格内只改参考日期时不重新读盘,但在途与待确认的请求作废(M5)。
   * useRecordDay:从「本机还暂存着」切过去时用那一格自己的参考日期。
   */
  protected switchScope(author: string, refDay: string, useRecordDay = false): void {
    const a = author.trim();
    if (a === this.author && mondayOf(refDay) === this.week()) {
      if (refDay !== this.refDay) this.invalidate('参考日期改了:待确认或进行中的整理已作废,请按新日期重新整理。');
      this.refDay = refDay; this.save(); this.draw(); return;
    }
    const from = this.slot();
    const carry = !this.corrupt && (this.text !== '' || this.items.length > 0);
    if (!this.corrupt && !this.save()) { this.draw(); return; }
    this.author = a; this.refDay = refDay;
    this.setMessage('');
    this.confirmClear = false;
    this.moveOffer = null;
    this.onScopeChange();
    this.loadScope(useRecordDay);
    if (carry && !this.corrupt) {
      if (from.author === '' && this.text === '' && this.items.length === 0) this.moveFrom(from, true);
      else this.moveOffer = from;
    } else if (!carry) this.offerUnsigned();
    this.draw();
  }

  /** 把另一格的原文与条目移到当前格:当前格为空时整体移入,否则追加在末尾;先写目标、再清来源,写不进就什么都不清。 */
  protected moveFrom(src: WorkbenchScope, auto: boolean): void {
    let rec: WorkbenchRecord | null;
    try { rec = this.store.read(src); } catch (e) { this.setMessage(e instanceof Error ? e.message : String(e), true); return; }
    const label = `${src.author || '(未填作者)'} · ${isoWeekKey(src.week)}`;
    if (!rec || (!rec.text && !rec.items?.length)) { this.moveOffer = null; this.setMessage(`「${label}」那一格已经没有原文了。`); return; }
    const empty = this.text === '' && this.items.length === 0;
    const before = { text: this.text, items: this.items, refDay: this.refDay };
    this.text = empty ? rec.text : `${this.text}\n${rec.text}`;
    this.items = [...this.items, ...reviveItems(rec.items)];
    if (empty && isValidDate(rec.refDay) && mondayOf(rec.refDay) === this.week()) this.refDay = rec.refDay;
    if (!this.save()) {
      this.text = before.text; this.items = before.items; this.refDay = before.refDay;
      this.moveOffer = src;
      this.setMessage(`没能把「${label}」的原文移过来(本机暂存写入失败),两份都原样保留,请先复制留底。`, true);
      return;
    }
    let cleared = true;
    try { this.store.clear(src); } catch { cleared = false; }
    this.moveOffer = null;
    this.invalidate('');
    const here = `${this.author || '(未填作者)'} · ${isoWeekKey(this.week())}`;
    this.setMessage(`${auto ? '你署名前写的原文已带到' : `已把「${label}」的原文${empty ? '移到' : '追加到'}`}「${here}」${cleared ? '' : ';原来那一格没能清除,两处都有一份'}。`);
  }

  /** 在途与待确认的请求作废(结果不会使用);message 为空时不改提示。 */
  protected invalidate(message: string): void {
    const had = this.pending !== null || this.consent !== null;
    this.token++; this.pending = null; this.consent = null;
    if (had && message) this.setMessage(message, true);
  }

  /** 换格:待确认与在途的请求、上一格的整理结果都作废。 */
  protected onScopeChange(): void { this.token++; this.pending = null; this.consent = null; this.items = []; }

  protected statusText(): string {
    const who = this.author || '(未填作者)';
    const base = `${who} · ${isoWeekKey(this.week())} · 参考日期 ${this.refDay}`;
    if (this.volatile) return `${base} · 本机暂存不可用(只在面板里)`;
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

    if (this.moveOffer) this.drawMoveOffer(root, this.moveOffer);
    const today = this.today();
    if (this.refDay !== today) {
      const warn = root.createDiv({ cls: 'ai-refday-warn ai-flag', attr: { role: 'note' } });
      warn.createEl('span', { text: `参考日期是 ${this.refDay},不是今天(${today}):「今天」「昨天」「下周一」都按 ${this.refDay} 计算,记录会归到 ${isoWeekKey(this.week())}。` });
      const fix = warn.createEl('button', { text: '改为今天', cls: 'ai-refday-today' });
      fix.addEventListener('click', () => this.switchScope(this.author, today));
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

    this.bodyEl = root.createDiv({ cls: 'ai-body' });
    this.redrawBody();
    this.drawOthers(root);
    this.drawSettings(root);
  }

  /** 只重画文本框以下的部分:输入焦点与输入法状态不受影响。 */
  protected redrawBody(): void {
    const body = this.bodyEl;
    if (!body || this.closed) return;
    body.empty();
    const actions = body.createDiv({ cls: 'ai-actions' });
    this.drawActions(actions);
    const clear = actions.createEl('button', { text: this.confirmClear ? '确认清除(不可恢复)' : '清除这份原文', cls: this.confirmClear ? 'ai-clear mod-warning' : 'ai-clear' });
    clear.addEventListener('click', () => this.clearScope());
    if (this.message) body.createDiv({ cls: this.messageIsError ? 'ai-msg ai-error' : 'ai-msg', text: this.message, attr: { role: this.messageIsError ? 'alert' : 'status' } });
    this.drawConsent(body);
    this.drawBody(body);
  }

  /** 文字改了:待确认的请求作废(确认的是旧正文),在途请求的结果也作废。 */
  protected onTextChange(): void {
    if (!this.consent && !this.pending) return;
    if (this.pending) this.setMessage('原文改了,正在进行的整理已作废,它的结果不会使用。');
    this.consent = null; this.pending = null; this.token++;
    this.redrawBody();
  }
  /** ⌘/Ctrl+Enter:AI 开启时先出发送预览(不会直接发送),否则离线整理。 */
  protected primaryAction(): void { if (this.settings.enabled) this.organize(); else this.manual(); }
  protected drawActions(actions: HTMLElement): void {
    const ai = actions.createEl('button', { text: this.settings.enabled ? 'AI 整理(先预览将发送的内容)' : 'AI 整理(未开启)', cls: 'ai-organize ai-primary' });
    ai.disabled = !this.settings.enabled || this.pending !== null || this.corrupt || this.busy;
    ai.addEventListener('click', () => this.organize());
    const manual = actions.createEl('button', { text: '按行整理到周报(离线)', cls: 'ai-manual' });
    manual.disabled = this.corrupt || this.busy;
    manual.addEventListener('click', () => this.manual());
  }
  /** #99:逐条核对整理结果,改好后放进「写周报」。 */
  protected drawBody(body: HTMLElement): void {
    if (!this.items.length) return;
    const box = body.createDiv({ cls: 'ai-items', attr: { role: 'group', 'aria-label': '待核对的整理结果' } });
    const kept = this.items.filter(i => i.include).length;
    box.createEl('h4', { text: `待核对 ${this.items.length} 条(留下 ${kept} 条)` });
    box.createDiv({ cls: 'ai-meta', text: '这是模型给的草稿,可能有错:逐条核对公司、类型、内容与日期,不需要的取消勾选。公司只在本机匹配,没对上的不会自动建档;阶段建议默认不采用。' });
    const ctx = { refDay: this.refDay, deals: this.deals };
    this.items.forEach((item, i) => this.drawItem(box, item, i, itemFlags(item, this.items, ctx)));
    const row = box.createDiv({ cls: 'ai-actions' });
    const hand = row.createEl('button', { text: `放入周报核对保存(${kept} 条)`, cls: 'ai-handover ai-primary' });
    hand.disabled = kept === 0 || this.pending !== null;
    hand.disabled ||= this.busy;
    hand.addEventListener('click', () => {
      this.exclusive(async () => {
        if (!this.requireAuthor()) return;
        this.deals = await this.options.readDeals();
        await this.handOver(itemsToSeed(this.items, this.deals));
      });
    });
    const drop = row.createEl('button', { text: '清空整理结果', cls: 'ai-discard-items' });
    drop.addEventListener('click', () => { this.items = []; this.save(); this.setMessage('已清空整理结果,原文保留。'); this.redrawBody(); });
  }

  private drawItem(box: HTMLElement, item: DraftItem, i: number, flags: string[]): void {
    const el = box.createDiv({ cls: item.include ? 'ai-item' : 'ai-item ai-excluded', attr: { 'data-item': item.id } });
    const changed = () => { this.save(); this.redrawBody(); };
    const head = el.createDiv({ cls: 'ai-item-head' });
    const keepLabel = head.createEl('label', { cls: 'ai-check', text: `第 ${i + 1} 条` });
    const keep = keepLabel.createEl('input', { type: 'checkbox', cls: 'ai-include' });
    keep.checked = item.include;
    keep.addEventListener('change', () => { item.include = keep.checked; changed(); });
    const kind = head.createEl('select', { cls: 'ai-kind', attr: { 'aria-label': `第 ${i + 1} 条类型` } });
    for (const k of ITEM_KINDS) { const o = kind.createEl('option', { text: k, value: k }); if (k === item.kind) o.selected = true; }
    kind.value = item.kind;
    kind.addEventListener('change', () => {
      item.kind = kind.value as ItemKind;
      if (item.kind === '公司事务') item.dealId = '';
      if (item.kind !== '决策') item.acceptStage = false;
      if (item.kind !== '待办') item.plannedDay = '';
      changed();
    });
    if (item.kind !== '公司事务') {
      const company = head.createEl('select', { cls: 'ai-company', attr: { 'aria-label': `第 ${i + 1} 条公司` } });
      company.createEl('option', { text: item.company ? `(未选:${item.company})` : '(未选公司)', value: '' });
      const ordered = [...this.deals].sort((a, b) => Number(item.candidates.includes(b.id)) - Number(item.candidates.includes(a.id)));
      for (const d of ordered) { const o = company.createEl('option', { text: item.candidates.includes(d.id) ? `${d.name}(候选)` : d.name, value: d.id }); if (d.id === item.dealId) o.selected = true; }
      company.value = item.dealId;
      company.addEventListener('change', () => { item.dealId = company.value; changed(); });
    }
    const text = el.createEl('textarea', { cls: 'ai-text', attr: { rows: 2, 'aria-label': `第 ${i + 1} 条内容` } });
    text.value = item.text;
    text.addEventListener('change', () => { item.text = text.value.trim() || item.text; changed(); });
    const dates = el.createDiv({ cls: 'ai-dates' });
    const dayLabel = dates.createEl('label', { text: item.kind === '待办' ? '记录日' : '日期' });
    const day = dayLabel.createEl('input', { type: 'date', cls: 'ai-day' });
    day.value = item.day;
    day.addEventListener('change', () => { item.day = day.value; changed(); });
    if (item.kind === '待办') {
      const pl = dates.createEl('label', { text: '计划日期(可空)' });
      const planned = pl.createEl('input', { type: 'date', cls: 'ai-planned' });
      planned.value = item.plannedDay;
      planned.addEventListener('change', () => { item.plannedDay = planned.value; changed(); });
    }
    if (item.stage) {
      const what = item.stage.toStage ? `阶段改为「${item.stage.toStage}」` : `结局「${item.stage.outcome}」${item.stage.reason ? `(原因:${item.stage.reason})` : ''}`;
      const sl = el.createEl('label', { cls: 'ai-check', text: `采用阶段建议:${what}(保存时仍按跟进的合法阶段校验)` });
      const accept = sl.createEl('input', { type: 'checkbox', cls: 'ai-accept-stage' });
      accept.checked = item.acceptStage;
      accept.disabled = item.kind !== '决策';
      accept.addEventListener('change', () => { item.acceptStage = accept.checked && item.kind === '决策'; changed(); });
    }
    if (item.quote) el.createDiv({ cls: 'ai-meta ai-quote', text: `原文:${item.quote}` });
    for (const f of flags) el.createDiv({ cls: 'ai-flag', text: `⚠ ${f}` });
  }

  // ---- #98:发送预览与同意 ----

  /** 第一步:组装请求并逐字展示;不发送。 */
  protected organize(): void {
    if (this.pending || this.corrupt) return;
    this.exclusive(async () => {
      if (!this.requireAuthor()) return;
      const p = await this.prepare();
      if (!p) return;
      this.consent = p; this.setMessage('');
      this.redrawBody();
    });
  }

  private async prepare(): Promise<PreparedRequest | null> {
    this.deals = await this.options.readDeals();
    const p = prepareRequest(this.settings, this.text, this.refDay, this.deals, PROVIDER_BASES);
    const fail = (m: string) => { this.consent = null; this.setMessage(m, true); this.redrawBody(); return null; };
    if ('error' in p) return fail(p.error);
    if (!this.keys.available()) return fail('Obsidian 的安全存储不可用,不能使用 key,所以 AI 整理不可用。可以用「按行整理到周报(离线)」。');
    if (!this.keys.has(p.secretId)) return fail(`还没有为「${p.providerLabel}」的这个地址保存 key(改过服务或地址也要重新填写)。请在下方「AI 设置」里填写,或用离线整理。`);
    return p;
  }

  private drawConsent(body: HTMLElement): void {
    if (this.pending) {
      const box = body.createDiv({ cls: 'ai-consent ai-pending', attr: { role: 'status' } });
      box.createDiv({ text: `正在请 ${this.pending.providerLabel}(${this.pending.model})整理…` });
      const cancel = box.createEl('button', { text: '撤销', cls: 'ai-cancel' });
      cancel.addEventListener('click', () => {
        this.token++; this.pending = null;
        this.setMessage('已撤销。服务若之后才返回,结果也不会使用。');
        this.redrawBody();
      });
      return;
    }
    const p = this.consent;
    if (!p) return;
    const box = body.createDiv({ cls: 'ai-consent', attr: { role: 'group', 'aria-label': '发送前确认' } });
    box.createEl('h4', { text: '发送前确认:以下内容将离开本机' });
    box.createDiv({ cls: 'ai-meta', text: `服务:${p.providerLabel} · 模型:${p.model}` });
    box.createDiv({ cls: 'ai-meta ai-consent-day', text: `参考日期 ${this.refDay}(相对日期按它换算,记录归到 ${isoWeekKey(this.week())})` });
    box.createDiv({ cls: 'ai-meta ai-target', text: `目标地址:${p.url}` });
    const red = p.redaction;
    box.createDiv({ cls: red ? 'ai-meta ai-redaction' : 'ai-flag ai-redaction', text: !red
      ? '未脱敏:设置里关闭了脱敏,公司名将原样发送。'
      : red.codes.length
        ? `已脱敏:${red.codes.length} 个公司名或别名换成了代号(${red.codes.map(c => `${c.code}=${c.name}`).join(';')})。对照表只在本机,不会发送。`
        : '已开启脱敏:原文里没有认出已知公司名,没有替换。未登记的公司名会原样发送,请自行检查。' });
    box.createDiv({ cls: 'ai-meta', text: '将发送的原文(逐字):' });
    const user = box.createEl('textarea', { cls: 'ai-outgoing', attr: { readonly: 'true', rows: 6, 'aria-label': '将发送的原文' } });
    user.value = p.user;
    const more = box.createEl('details', { cls: 'ai-request' });
    more.createEl('summary', { text: '固定的整理说明与完整请求正文(不含 key)' });
    const sys = more.createEl('textarea', { cls: 'ai-system', attr: { readonly: 'true', rows: 8, 'aria-label': '整理说明' } }); sys.value = p.system;
    const full = more.createEl('textarea', { cls: 'ai-body-json', attr: { readonly: 'true', rows: 8, 'aria-label': '完整请求正文' } }); full.value = p.body;
    box.createDiv({ cls: 'ai-meta', text: '只发送上面的内容,不附带 vault 里的项目清单、别名表或其他笔记;发出后由服务商按其条款处理与留存。' });
    const row = box.createDiv({ cls: 'ai-actions' });
    const send = row.createEl('button', { text: '同意并发送', cls: 'ai-send ai-primary' });
    send.disabled = this.busy;
    send.addEventListener('click', () => this.send(p));
    const cancel = row.createEl('button', { text: '不发送', cls: 'ai-decline' });
    cancel.addEventListener('click', () => { this.consent = null; this.setMessage('没有发送任何内容。'); this.redrawBody(); });
  }

  /** 第二步:用户点了同意。重新组装并逐字比对,一致才发送。 */
  private send(agreed: PreparedRequest): void {
    // M4:在第一个 await 之前就占住,连点两下只发一次;重新组装结束就释放,之后由 pending 挡住重复发送
    if (this.busy || this.pending || this.consent !== agreed) return;
    this.busy = true;
    void this.run(async () => {
      let now: PreparedRequest | null;
      try { now = await this.prepare(); } finally { this.busy = false; }
      if (!now) return;
      if (!sameRequest(agreed, now)) {
        this.consent = now;
        this.setMessage('将发送的内容或设置有变化,没有发送。请重新核对下面的内容。', true);
        this.redrawBody();
        return;
      }
      const token = ++this.token;
      const slot = JSON.stringify(this.slot()), text = this.text, refDay = this.refDay;
      this.consent = null; this.pending = agreed; this.setMessage('');
      this.redrawBody();
      const current = () => token === this.token && !this.closed && JSON.stringify(this.slot()) === slot && this.text === text && this.refDay === refDay;
      try {
        const content = await sendPrepared(agreed, this.keys.get(agreed.secretId), this.options.transport ?? postJson, { timeoutMs: this.settings.timeoutSec * 1000, isCurrent: current });
        if (!current()) return;
        this.pending = null;
        this.onAiContent(content, agreed);
      } catch (e) {
        if (!current()) return;
        this.pending = null;
        this.setMessage(e instanceof AiError ? e.message : `整理失败:${e instanceof Error ? e.message : String(e)}`, true);
      }
      this.redrawBody();
    });
  }

  /** 模型返回了文字:在本机解析成待核对条目;格式不对就不生成任何条目。重新整理会替换上一次的结果。 */
  protected onAiContent(content: string, p: PreparedRequest): void {
    let parsed: { items: DraftItem[]; dropped: number };
    try { parsed = parseItems(content, { redaction: p.redaction, deals: this.deals, refDay: this.refDay, original: this.text }); }
    catch (e) { this.setMessage(e instanceof Error ? e.message : String(e), true); return; }
    const replaced = this.items.length > 0;
    this.items = parsed.items;
    this.save();
    const dropped = parsed.dropped ? `,另有 ${parsed.dropped} 条格式无效已丢弃` : '';
    this.setMessage(parsed.items.length
      ? `整理出 ${parsed.items.length} 条待核对记录${dropped}${replaced ? '(已替换上一次的整理结果)' : ''}。请逐条核对,再放入周报。`
      : `模型没有整理出任何记录${dropped}。可以改写原文后重新整理,或用离线整理。`, parsed.items.length === 0);
  }

  // ---- #98:设置 ----

  protected async updateSettings(patch: Partial<AiSettings>): Promise<void> {
    this.settings = normalizeAiSettings({ ...this.settings, ...patch });
    this.consent = null;
    if (!this.settings.enabled && this.pending) { this.token++; this.pending = null; this.setMessage('AI 整理已关闭,正在进行的整理已作废。'); }
    try { await this.options.saveAi?.(this.settings); } catch (e) { this.setMessage(`设置没能保存:${e instanceof Error ? e.message : String(e)}`, true); }
    this.draw();
  }

  private drawSettings(root: HTMLElement): void {
    const box = root.createEl('details', { cls: 'ai-settings', attr: this.settingsOpen ? { open: true } : {} });
    box.addEventListener('toggle', () => { this.settingsOpen = (box as unknown as { open: boolean }).open; });
    box.createEl('summary', { text: `AI 设置 · ${this.settings.enabled ? '已开启' : '已关闭'}` });
    box.createDiv({ cls: 'ai-meta', text: '使用你自己的 API key,费用走你的账户。插件不自带 key,不读取 Codex 或任何本机登录凭据,没有遥测。关闭时不发送任何内容。' });
    const enabled = box.createEl('label', { cls: 'ai-check', text: '开启 AI 整理(每次发送前都要逐字确认)' });
    const on = enabled.createEl('input', { type: 'checkbox', cls: 'ai-enabled' });
    on.checked = this.settings.enabled;
    on.addEventListener('change', () => { void this.updateSettings({ enabled: on.checked }); });

    const providerLabel = box.createEl('label', { text: '服务' });
    const provider = providerLabel.createEl('select', { cls: 'ai-provider' });
    for (const p of PROVIDERS) { const o = provider.createEl('option', { text: p.label, value: p.id }); if (p.id === this.settings.provider) o.selected = true; }
    provider.value = this.settings.provider;
    provider.addEventListener('change', () => { void this.updateSettings({ provider: provider.value as ProviderId, baseUrl: '', model: '' }); });

    const modelLabel = box.createEl('label', { text: '模型' });
    const model = modelLabel.createEl('input', { type: 'text', cls: 'ai-model', placeholder: DEFAULT_MODELS[this.settings.provider] || '必填,例如服务商文档里的模型名' });
    model.value = this.settings.model;
    model.addEventListener('change', () => { void this.updateSettings({ model: model.value }); });

    const urlLabel = box.createEl('label', { text: this.settings.provider === 'compatible' ? '服务地址(必填)' : '服务地址(留空用官方地址)' });
    const url = urlLabel.createEl('input', { type: 'text', cls: 'ai-base-url', placeholder: this.settings.provider === 'compatible' ? COMPATIBLE_EXAMPLE : PROVIDER_BASES[this.settings.provider] });
    url.value = this.settings.baseUrl;
    url.addEventListener('change', () => { void this.updateSettings({ baseUrl: url.value }); });

    const ep = endpointFor(this.settings, PROVIDER_BASES);
    const keyBox = box.createDiv({ cls: 'ai-key' });
    if ('error' in ep) keyBox.createDiv({ cls: 'ai-flag', text: ep.error });
    else {
      const id = secretIdFor(this.settings.provider, ep.url);
      keyBox.createDiv({ cls: 'ai-meta ai-endpoint', text: `请求地址:${ep.url}` });
      if (!this.keys.available()) keyBox.createDiv({ cls: 'ai-flag ai-key-status', text: 'Obsidian 的安全存储不可用:不能保存 key(不会改存成明文),AI 整理不可用,请用离线整理。' });
      else {
        keyBox.createDiv({ cls: 'ai-meta ai-key-status', text: this.keys.has(id) ? 'API key:已保存在 Obsidian 安全存储(只用于这个服务和地址)' : 'API key:未保存。改了服务或地址后需要重新填写。' });
        const keyInput = keyBox.createEl('input', { type: 'password', cls: 'ai-key-input', placeholder: '粘贴你的 API key', attr: { autocomplete: 'off', 'aria-label': 'API key' } });
        const save = keyBox.createEl('button', { text: '保存 key', cls: 'ai-key-save' });
        save.addEventListener('click', () => {
          try { this.keys.set(id, keyInput.value); keyInput.value = ''; this.setMessage('key 已保存到 Obsidian 安全存储。'); }
          catch (e) { keyInput.value = ''; this.setMessage(e instanceof Error ? e.message : String(e), true); }
          this.consent = null; this.draw();
        });
        const clear = keyBox.createEl('button', { text: '清除 key', cls: 'ai-key-clear' });
        clear.addEventListener('click', () => {
          try { this.keys.clear(id); this.setMessage('已清除这个服务与地址的 key。'); } catch (e) { this.setMessage(String(e), true); }
          this.consent = null; this.draw();
        });
      }
    }
    const redactLabel = box.createEl('label', { cls: 'ai-check', text: '发送前把已知公司名与别名换成代号(推荐)' });
    const red = redactLabel.createEl('input', { type: 'checkbox', cls: 'ai-redact' });
    red.checked = this.settings.redact;
    red.addEventListener('change', () => { void this.updateSettings({ redact: red.checked }); });
    const prefLabel = box.createEl('label', { text: '整理偏好(可选,会随请求发送)' });
    const pref = prefLabel.createEl('textarea', { cls: 'ai-preferences', attr: { rows: 2, placeholder: '例:电话沟通记为进展;不确定的日期留空' } });
    pref.value = this.settings.preferences;
    pref.addEventListener('change', () => { void this.updateSettings({ preferences: pref.value }); });
  }

  private clearScope(): void {
    if (!this.confirmClear) { this.confirmClear = true; this.draw(); return; }
    this.confirmClear = false;
    try { this.store.clear(this.slot()); } catch (e) { this.setMessage(String(e), true); this.draw(); return; }
    this.text = ''; this.record = null; this.corrupt = false;
    this.onScopeChange();
    this.setMessage('已清除这份原文(只清本机暂存,不影响任何笔记)。');
    this.draw();
  }

  private drawMoveOffer(root: HTMLElement, src: WorkbenchScope): void {
    const label = `${src.author || '(未填作者)'} · ${isoWeekKey(src.week)}`;
    const box = root.createDiv({ cls: 'ai-move ai-flag', attr: { role: 'note' } });
    box.createDiv({ text: `「${label}」还存着一份原文,没有带到这里${this.text || this.items.length ? '(这一格已有内容,不自动合并)' : ''}。两份都原样保留。` });
    const move = box.createEl('button', { text: this.text || this.items.length ? '追加到这一格末尾' : '移到这一格', cls: 'ai-move-here' });
    move.disabled = this.busy || this.pending !== null;
    move.addEventListener('click', () => { if (this.busy || this.pending) return; this.moveFrom(src, false); this.draw(); });
    const look = box.createEl('button', { text: '去那一格查看', cls: 'ai-move-view' });
    look.addEventListener('click', () => this.switchScope(src.author, src.week, true));
    const keep = box.createEl('button', { text: '保持分开', cls: 'ai-move-keep' });
    keep.addEventListener('click', () => { this.moveOffer = null; this.draw(); });
  }

  /** 本机还存着别的作者或别的周的原文:列出来,点一下切过去。 */
  private drawOthers(root: HTMLElement): void {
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
    this.exclusive(async () => {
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
    const skipped = seed.notes?.length ? `\n${seed.notes.join(';')}。` : '';
    this.setMessage((times > 0
      ? `已再次放入「写周报」(这份原文第 ${times + 1} 次);与表格里已有内容相同的行会被跳过。请在周报里核对、预览、确认保存。`
      : '已放入「写周报」,请在周报里核对、预览、确认保存。没有保存前,不会写入任何文件。') + skipped);
    this.draw();
  }

  /** M4:同一时刻只做一件(整理预览、离线整理、放入周报);第一个 await 之前就占住,结束(含失败)后释放并恢复按钮。 */
  protected exclusive(fn: () => Promise<void>): void {
    if (this.busy) return;
    this.busy = true;
    void this.run(fn).finally(() => { this.busy = false; if (!this.closed) this.redrawBody(); });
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
let opening: Promise<void> | null = null;
export function openWorkbench(app: App): Promise<void> {
  // M4 同类:连点入口时共用同一次打开,不会在右侧叠出两个工作台
  opening ??= openOnce(app).finally(() => { opening = null; });
  return opening;
}
async function openOnce(app: App): Promise<void> {
  const existing = app.workspace.getLeavesOfType(AI_WORKBENCH_VIEW)[0];
  const leaf = existing ?? app.workspace.getRightLeaf(false);
  if (!leaf) throw new Error('没能打开右侧边栏,请先展开右侧边栏再试。');
  if (!existing) await leaf.setViewState({ type: AI_WORKBENCH_VIEW, active: true });
  await app.workspace.revealLeaf(leaf);
}
