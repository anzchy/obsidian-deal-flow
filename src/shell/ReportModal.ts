import { Modal, type App } from 'obsidian';
import { dealLabels, type Deal } from '../core/deals';
import { EVENT_TYPES, type EventType, type Row, type SavePlan } from '../core/reports';
import { addDays } from '../core/weeks';

/** 周报录入:一张可编辑表格,一行一条(公司 | 类型 | 内容 | 日期)。先预览,再保存。 */
export class ReportModal extends Modal {
  private rows: Row[];
  private plan: SavePlan | null = null;
  private busy = false;

  constructor(
    app: App,
    private readonly deals: readonly Deal[],
    private readonly week: string,
    private readonly today: string,
    private author: string,
    private readonly preview: (rows: Row[], author: string) => Promise<SavePlan>,
    private readonly onSave: (rows: Row[], author: string) => Promise<void>,
  ) {
    super(app);
    const day = today >= week && today <= addDays(week, 6) ? today : week;
    this.rows = [{ dealId: '', type: '进展', text: '', day }];
  }

  override onOpen(): void { this.draw(''); }

  private draw(msg: string): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h3', { text: `写周报 · ${this.week} 起` });
    const who = contentEl.createEl('input', { type: 'text', cls: 'author', placeholder: '你的名字(一人一周一篇,别人的周报不会被覆盖)' });
    who.value = this.author;
    who.addEventListener('input', () => { this.author = who.value; this.plan = null; });
    if (this.deals.length === 0) { contentEl.createDiv({ text: '还没有项目。请先用「新建项目」建一个。' }); return; }
    const labels = dealLabels(this.deals);
    const table = contentEl.createDiv({ cls: 'deal-flow-rows' });
    this.rows.forEach((r, i) => {
      const line = table.createDiv({ cls: 'deal-flow-row' });
      const deal = line.createEl('select', { cls: 'deal' });
      deal.createEl('option', { text: '选择公司…', value: '' });
      for (const d of this.deals) deal.createEl('option', { text: labels[d.id] ?? d.name, value: d.id });
      deal.value = r.dealId;
      deal.addEventListener('change', () => { r.dealId = deal.value; this.plan = null; });
      const type = line.createEl('select', { cls: 'type' });
      for (const t of EVENT_TYPES) type.createEl('option', { text: t, value: t });
      type.value = r.type;
      type.addEventListener('change', () => { r.type = type.value as EventType; this.plan = null; });
      const text = line.createEl('input', { type: 'text', cls: 'text', placeholder: '这条要记什么?(一句话)' });
      text.value = r.text;
      text.addEventListener('input', () => { r.text = text.value; this.plan = null; });
      const day = line.createEl('select', { cls: 'day' });
      for (let k = 0; k < 7; k++) { const d = addDays(this.week, k); day.createEl('option', { text: d, value: d }); }
      day.value = r.day;
      day.addEventListener('change', () => { r.day = day.value; this.plan = null; });
      const del = line.createEl('button', { text: '删除', cls: 'del' });
      del.addEventListener('click', () => { this.rows.splice(i, 1); this.plan = null; this.draw(''); });
    });
    const add = contentEl.createEl('button', { text: '＋ 再加一行', cls: 'add' });
    add.addEventListener('click', () => { this.rows.push({ dealId: '', type: '进展', text: '', day: this.rows.at(-1)?.day ?? this.week }); this.plan = null; this.draw(''); });
    contentEl.createDiv({ cls: 'deal-flow-msg', text: msg });
    if (this.plan) {
      const p = contentEl.createDiv({ cls: 'deal-flow-plan' });
      p.createDiv({ text: `将新增 ${this.plan.add.length} 条事件(每条一篇事件笔记,编号在保存时生成),并写入周报:${this.plan.files.join('、')}` });
    }
    const prev = contentEl.createEl('button', { text: '预览', cls: 'preview' });
    prev.addEventListener('click', () => { void this.doPreview(); });
    const save = contentEl.createEl('button', { text: '保存周报', cls: 'mod-cta save' });
    save.addEventListener('click', () => { void this.doSave(); });
    if (this.busy) { prev.disabled = true; save.disabled = true; }
  }

  private async doPreview(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try { this.plan = await this.preview(this.rows.map(r => ({ ...r })), this.author); this.busy = false; this.draw(''); }
    catch (e) { this.plan = null; this.busy = false; this.draw(e instanceof Error ? e.message : String(e)); }
  }

  /** 保存失败时弹窗保持打开、草稿保留,原因显示在弹窗里;成功才关闭。 */
  private async doSave(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try { await this.onSave(this.rows.map(r => ({ ...r })), this.author); this.busy = false; this.close(); }
    catch (e) { this.busy = false; this.draw(e instanceof Error ? e.message : String(e)); }
  }

  override onClose(): void { this.contentEl.empty(); }
}
