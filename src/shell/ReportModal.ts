import { Modal, Notice, type App } from 'obsidian';
import { dealSuggestionLabels, suggestDeals, type Deal } from '../core/deals';
import { attributableEngagements, engagementLabels, type Engagement } from '../core/engagements';
import { EVENT_TYPES, PROJECT_ONLY, type EventType, type Row, type SavePlan } from '../core/reports';
import { addDays, isoWeekKey } from '../core/weeks';
import { ALERT_ATTR, STATUS_ATTR, dialogCloseOnly, dialogField, styleModal } from './dialog';

type Control = HTMLInputElement | HTMLSelectElement | HTMLButtonElement;
/**
 * 周报录入:一张可编辑表格,一行一条(公司 | 类型 | 内容 | 日期)。先预览,再保存。
 *
 * 状态约定(避免异步竞态):
 * - 预览/保存进行期间,所有控件都被禁用(setBusy),所以进行中不会有编辑;
 * - 仍然保留"编辑版本号":预览返回时如果期间内容变过,就丢弃它,绝不渲染过期的预览;
 * - 任何编辑都会立刻移除已渲染的预览(clearPlan),不重绘,所以输入焦点不丢;
 * - 弹窗关闭后返回的预览不再绘制;保存失败改用提示告诉用户,而不是画进看不见的弹窗。
 */
export class ReportModal extends Modal {
  private rows: Row[];
  private plan: SavePlan | null = null;
  private busy = false;
  private closed = false;
  private rev = 0;
  private planEl: HTMLElement | null = null;
  private controls: Control[] = [];
  /** 每一行「公司」筛选框里的文字(只是界面状态,不是草稿内容,改它不会让预览失效) */
  private filters = new WeakMap<Row, string>();
  private saveBtn: HTMLButtonElement | null = null;
  /** 忙碌的原因:只有保存时主按钮才写「保存中…」,预览时保持原样 */
  private busyKind: 'preview' | 'save' | null = null;

  constructor(
    app: App,
    private readonly deals: readonly Deal[],
    private readonly week: string,
    today: string,
    private author: string,
    private readonly preview: (rows: Row[], author: string) => Promise<SavePlan>,
    private readonly onSave: (rows: Row[], author: string) => Promise<void>,
    private readonly engagements: readonly Engagement[] = [],
  ) {
    super(app);
    styleModal(this, true);
    const day = today >= week && today <= addDays(week, 6) ? today : week;
    this.rows = [{ dealId: '', type: '进展', text: '', day }];
  }

  override onOpen(): void { this.closed = false; this.rev++; this.draw(''); }

  private track<T extends Control>(c: T): T { this.controls.push(c); return c; }

  private draw(msg: string): void {
    const { contentEl } = this;
    contentEl.empty();
    this.planEl = null;
    this.controls = [];
    this.saveBtn = null;
    // 结构:头 / 体 / 尾(尾固定在底部,提示条紧贴它上方,所以保存被拒时一定看得见)。样式见 styles.css 与 DESIGN.md §10。
    const head = contentEl.createDiv({ cls: 'df-head' });
    head.createEl('h3', { cls: 'df-title', text: '写周报' });
    head.createDiv({ cls: 'df-sub', text: `${isoWeekKey(this.week)} · ${this.week.slice(5)} 起` });
    const body = contentEl.createDiv({ cls: 'df-body' });
    if (this.deals.length === 0) {
      body.createDiv({ cls: 'df-hint', text: '还没有项目。请先用「新建项目」建一个。' });
      dialogCloseOnly(contentEl, () => this.close());
      return;
    }
    const field = dialogField(body, '作者 · 一人一周一篇,别人的周报不会被覆盖');
    const who = this.track(field.createEl('input', { type: 'text', cls: 'author', placeholder: '你的名字' }));
    who.value = this.author;
    who.addEventListener('input', () => { if (this.busy) return; this.author = who.value; this.clearPlan(); });
    const labels = dealSuggestionLabels(this.deals, this.engagements);
    const table = body.createDiv({ cls: 'df-rows deal-flow-rows' });
    this.rows.forEach((r, i) => {
      const line = table.createDiv({ cls: 'df-row deal-flow-row' });
      const top = line.createDiv({ cls: 'df-row-top' });
      const bot = line.createDiv({ cls: 'df-row-bot' });
      const find = this.track(top.createEl('input', { type: 'text', cls: 'deal-filter', placeholder: '输入名字或别名…', attr: { 'aria-label': '按名字或别名筛选公司' } }));
      find.value = this.filters.get(r) ?? '';
      const deal = this.track(top.createEl('select', { cls: 'deal', attr: { 'aria-label': '公司' } }));
      /** 按筛选框重建下拉:列出匹配的项目(别名命中的注明是哪个别名);已选中的项目始终保留,免得筛选把它挤掉 */
      const fill = (): void => {
        deal.empty();
        deal.createEl('option', { text: (this.filters.get(r) ?? '').trim() !== '' ? '选择公司(按输入筛选)…' : '选择公司…', value: '' });
        const hits = suggestDeals(this.deals, this.filters.get(r) ?? '');
        const shown = new Set<string>();
        for (const h of hits) {
          shown.add(h.deal.id);
          const base = labels[h.deal.id] ?? h.deal.name;
          deal.createEl('option', { text: h.via === 'alias' ? `${base}(别名:${h.alias})` : base, value: h.deal.id });
        }
        const picked = this.deals.find(d => d.id === r.dealId);
        if (picked && !shown.has(picked.id)) deal.createEl('option', { text: labels[picked.id] ?? picked.name, value: picked.id });
        deal.value = r.dealId;
        if (hits.length === 0 && (this.filters.get(r) ?? '') !== '') hint.setText('没有项目叫这个名字或别名;可先用「新建项目」建一个。'); else hint.setText('');
      };
      const hint = line.createDiv({ cls: 'df-note filter-note', attr: STATUS_ATTR });
      const choose = (id: string): void => {
        if (this.busy) return;
        this.filters.delete(r);
        r.dealId = id; delete r.engagementId; // 换项目就清掉旧选择,不会带到别家公司的跟进上
        this.plan = null; this.rev++; this.draw('');
      };
      find.addEventListener('input', () => { if (this.busy) return; this.filters.set(r, find.value); fill(); });
      // 回车 = 人明确选了当前第一个匹配项(没有匹配或输入为空时什么都不做;系统从不替人挑)
      find.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        const first = suggestDeals(this.deals, this.filters.get(r) ?? '')[0];
        if ((this.filters.get(r) ?? '').trim() !== '' && first) choose(first.deal.id);
      });
      fill();
      deal.addEventListener('change', () => choose(deal.value));
      this.drawEngagementPicker(top, r);
      const del = this.track(top.createEl('button', { text: '✕', cls: 'df-iconbtn del', attr: { 'aria-label': '删除这一行', title: '删除这一行' } }));
      del.addEventListener('click', () => { if (this.busy) return; this.rows.splice(i, 1); this.plan = null; this.rev++; this.draw(''); });
      const type = this.track(bot.createEl('select', { cls: 'type', attr: { 'aria-label': '类型' } }));
      for (const t of EVENT_TYPES) type.createEl('option', { text: t, value: t });
      type.value = r.type;
      type.addEventListener('change', () => { if (this.busy) return; r.type = type.value as EventType; this.clearPlan(); });
      const text = this.track(bot.createEl('input', { type: 'text', cls: 'text', placeholder: '这条要记什么?(一句话)', attr: { 'aria-label': '内容' } }));
      text.value = r.text;
      text.addEventListener('input', () => { if (this.busy) return; r.text = text.value; this.clearPlan(); });
      const day = this.track(bot.createEl('select', { cls: 'day', attr: { 'aria-label': '日期' } }));
      for (let k = 0; k < 7; k++) { const d = addDays(this.week, k); day.createEl('option', { text: d, value: d }); }
      day.value = r.day;
      day.addEventListener('change', () => { if (this.busy) return; r.day = day.value; this.clearPlan(); });
    });
    const add = this.track(body.createEl('button', { text: '＋ 添加一行', cls: 'df-add add' }));
    add.addEventListener('click', () => { if (this.busy) return; this.rows.push({ dealId: '', type: '进展', text: '', day: this.rows.at(-1)?.day ?? this.week }); this.plan = null; this.rev++; this.draw(''); });
    body.createDiv({ cls: 'df-msg df-error deal-flow-msg', text: msg, attr: ALERT_ATTR });
    if (this.plan) {
      const p = body.createDiv({ cls: 'df-msg df-plan deal-flow-plan', attr: STATUS_ATTR });
      this.planEl = p;
      p.createDiv({ text: `将新增 ${this.plan.add.length} 条事件(每条一篇事件笔记,编号在保存时生成),并写入周报:${this.plan.files.join('、')}` });
    }
    const foot = contentEl.createDiv({ cls: 'df-foot' });
    foot.createEl('span', { cls: 'df-status df-hint', text: '保存前先预览:不点保存不会写任何文件' });
    const prev = this.track(foot.createEl('button', { text: '预览', cls: 'df-btn preview' }));
    prev.addEventListener('click', () => { void this.doPreview(); });
    const save = this.track(foot.createEl('button', { text: '保存周报', cls: 'df-btn df-primary save' }));
    save.addEventListener('click', () => { void this.doSave(); });
    this.saveBtn = save;
    this.applyBusy();
  }

  /**
   * 这一行归属哪条跟进:没有可归属的跟进只属于项目;只有一条自动归到它(仍可改成「仅项目」);
   * 有多条必须选其一或「仅项目」(没选时保存会被拒绝并写明第几行)。
   */
  private drawEngagementPicker(line: HTMLElement, r: Row): void {
    if (r.dealId === '') return;
    const options = attributableEngagements(this.engagements, r.dealId);
    if (options.length === 0) { line.createDiv({ cls: 'df-note engagement-note', text: '仅属于项目(还没有可归属的跟进)' }); return; }
    const labels = engagementLabels(options);
    const sel = this.track(line.createEl('select', { cls: 'engagement', attr: { 'aria-label': '跟进' } }));
    // 只有一条时,「自动归到」就是它,不再重复列一遍;多条时必须明确选。
    sel.createEl('option', { text: options.length === 1 ? `自动归到:${labels[options[0]!.id]}` : '选择跟进…', value: '' });
    if (options.length > 1) for (const e of options) sel.createEl('option', { text: labels[e.id] ?? e.id, value: e.id });
    sel.createEl('option', { text: '仅项目', value: PROJECT_ONLY });
    sel.value = r.engagementId ?? '';
    sel.addEventListener('change', () => {
      if (this.busy) return;
      if (sel.value === '') delete r.engagementId; else r.engagementId = sel.value;
      this.clearPlan();
    });
  }

  /** 任何会让预览失效的编辑:移除已渲染的预览(不重绘,输入焦点不丢),并让进行中的预览作废。 */
  private clearPlan(): void {
    this.rev++;
    this.plan = null;
    this.planEl?.remove();
    this.planEl = null;
  }

  private applyBusy(): void {
    for (const c of this.controls) c.disabled = this.busy;
    this.saveBtn?.setText(this.busy && this.busyKind === 'save' ? '保存中…' : '保存周报');
  }

  private setBusy(b: boolean, kind: 'preview' | 'save' = 'save'): void { this.busy = b; this.busyKind = b ? kind : null; this.applyBusy(); }

  private async doPreview(): Promise<void> {
    if (this.busy) return;
    const rev = this.rev;
    this.setBusy(true, 'preview');
    try {
      const plan = await this.preview(this.rows.map(r => ({ ...r })), this.author);
      this.setBusy(false);
      if (this.closed) return;
      if (rev !== this.rev) { this.plan = null; return; } // 期间内容变过:丢弃过期的预览
      this.plan = plan;
      this.draw('');
    } catch (e) {
      this.setBusy(false);
      if (this.closed) return;
      this.plan = null;
      this.draw(e instanceof Error ? e.message : String(e));
    }
  }

  /** 保存失败时弹窗保持打开、草稿保留,原因显示在弹窗里;成功才关闭。弹窗已被关掉时,失败改用提示告诉用户。 */
  private async doSave(): Promise<void> {
    if (this.busy) return;
    this.setBusy(true, 'save');
    try {
      await this.onSave(this.rows.map(r => ({ ...r })), this.author);
      this.setBusy(false);
      if (!this.closed) this.close();
    } catch (e) {
      this.setBusy(false);
      this.plan = null;
      const msg = e instanceof Error ? e.message : String(e);
      if (this.closed) new Notice(`周报没有保存成功:${msg}`, 10000);
      else this.draw(msg);
    }
  }

  override onClose(): void {
    this.closed = true;
    this.planEl = null;
    this.controls = [];
    this.saveBtn = null;
    this.contentEl.empty();
  }
}
