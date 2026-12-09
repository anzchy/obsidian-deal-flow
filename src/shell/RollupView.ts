import { ItemView, type WorkspaceLeaf } from 'obsidian';
import type { MeetingRollup } from '../core/rollup';
import { addDays, isoWeekKey, mondayOf } from '../core/weeks';

export const ROLLUP_VIEW_TYPE = 'deal-flow-rollup';

/** 视图从哪里取数据、怎么打开笔记、今天是哪天:外壳注入,测试替换。只读:没有任何写入口。 */
export interface RollupSource {
  load(week: string): Promise<{ rollup: MeetingRollup; weeks: string[] }>;
  open(path: string): void | Promise<void>;
  today(): string;
}

/**
 * 例会汇总的界面(VIEW-08):画在给定的元素里,不依赖视图本身,方便测试。
 * 打开、换周、点「刷新」时重新读 vault;不自动订阅 vault 变化(避免同步或保存进行到一半时把半批数据刷到会上)。
 * 连续换周时只显示最后一次请求的结果(先发出的请求后返回也不会盖掉它)。
 */
export class RollupPanel {
  private week: string | null = null;
  private seq = 0;

  constructor(private readonly el: HTMLElement, private readonly src: RollupSource) {}

  showToday(): Promise<void> { return this.show(this.src.today()); }

  async show(dateInWeek: string): Promise<void> {
    const week = mondayOf(dateInWeek);
    this.week = week;
    const mine = ++this.seq;
    let data: { rollup: MeetingRollup; weeks: string[] } | null = null;
    let error: string | null = null;
    try { data = await this.src.load(week); } catch (e) { error = e instanceof Error ? e.message : String(e); }
    if (mine !== this.seq) return; // 期间又换了周:这次的结果已经过时
    this.render(week, data, error);
  }

  private render(week: string, data: { rollup: MeetingRollup; weeks: string[] } | null, error: string | null): void {
    const el = this.el;
    el.empty();
    el.addClass('deal-flow-rollup');
    el.createDiv({ cls: 'deal-flow-rollup-title', text: `例会汇总 · ${isoWeekKey(week)}(${week} 那一周)` });

    const bar = el.createDiv({ cls: 'deal-flow-rollup-bar' });
    const nav = (cls: string, text: string, to: () => string): void => {
      bar.createEl('button', { cls, text }).addEventListener('click', () => { void this.show(to()); });
    };
    nav('prev', '上一周', () => addDays(week, -7));
    nav('this-week', '本周', () => this.src.today());
    nav('next', '下一周', () => addDays(week, 7));
    const picker = bar.createEl('select', { cls: 'deal-flow-rollup-weeks', attr: { 'aria-label': '选择周次' } });
    const weeks = [...new Set([week, ...(data?.weeks ?? [])])].sort().reverse();
    for (const w of weeks) picker.createEl('option', { text: `${isoWeekKey(w)}(${w})`, value: w });
    picker.value = week;
    picker.addEventListener('change', () => { void this.show(picker.value); });
    bar.createEl('button', { cls: 'refresh', text: '刷新' }).addEventListener('click', () => { void this.show(this.week ?? week); });

    el.createDiv({ cls: 'deal-flow-rollup-scope', text: '只汇总这一周的周报;用「更改跟进阶段」单独记录的决策不在这里。只读,不会改动任何笔记。' });

    if (error !== null || data === null) {
      el.createDiv({ cls: 'deal-flow-rollup-error', text: `读取失败:${(error ?? '未知错误').replace(/[。.]+$/, '')}。请点「刷新」重试。` });
      return;
    }
    const r = data.rollup;
    if (r.reports.length === 0) { el.createDiv({ cls: 'deal-flow-rollup-empty', text: '这一周还没有人写周报。' }); return; }

    const openButton = (parent: HTMLElement, cls: string, text: string, path: string): void => {
      parent.createEl('button', { cls: `deal-flow-rollup-link ${cls}`, text, type: 'button' })
        .addEventListener('click', () => { void this.src.open(path); });
    };

    const reports = el.createDiv({ cls: 'deal-flow-rollup-reports' });
    reports.createEl('span', { text: '已交周报:' });
    for (const rep of r.reports) {
      const a = reports.createEl('a', { cls: 'deal-flow-rollup-report', text: `${rep.author} · ${rep.records} 条记录 · ${rep.affairs} 条公司事务` });
      a.addEventListener('click', () => { void this.src.open(rep.path); });
    }

    if (r.problems.length > 0) {
      const box = el.createDiv({ cls: 'deal-flow-rollup-incomplete', text: `汇总不完整:有 ${r.problems.length} 处记录没有显示或需要检查,点一下打开对应笔记。` });
      const list = box.createEl('ul');
      for (const p of r.problems) list.createEl('li', { cls: 'deal-flow-rollup-problem', text: `${p.path}:${p.message}` }).addEventListener('click', () => { void this.src.open(p.path); });
    }

    if (r.projects.length === 0 && r.affairs.length === 0) { el.createDiv({ cls: 'deal-flow-rollup-empty', text: '这一周有周报,但没有可显示的记录。' }); return; }

    for (const project of r.projects) {
      const box = el.createDiv({ cls: `deal-flow-rollup-project${project.missing ? ' is-missing' : ''}` });
      box.createEl('h3', { cls: 'deal-flow-rollup-project-name', text: project.name });
      const list = box.createEl('ul');
      for (const i of project.items) {
        const tail = [i.author, i.day, i.fund, i.change, i.problem === null ? null : `⚠ ${i.problem}`].filter((x): x is string => x !== null).join(' · ');
        const li = list.createEl('li', { cls: `deal-flow-rollup-item${i.change ? ' has-change' : ''}`, text: `${i.type}:${i.text} — ${tail}` });
        openButton(li, 'deal-flow-rollup-event-link', '打开事件', i.eventPath);
        openButton(li, 'deal-flow-rollup-source-link', '原周报', i.reportPath);
      }
    }
    if (r.affairs.length > 0) {
      const box = el.createDiv({ cls: 'deal-flow-rollup-affairs' });
      box.createEl('h3', { cls: 'deal-flow-rollup-affairs-title', text: '公司事务' });
      const list = box.createEl('ul');
      for (const a of r.affairs) {
        const li = list.createEl('li', { cls: 'deal-flow-rollup-affair', text: `${a.text} — ${a.author}` });
        openButton(li, 'deal-flow-rollup-source-link', '原周报', a.reportPath);
      }
    }
  }
}

/** 例会汇总的标签页:只有一个(命令再次运行时聚焦它),打开时显示本周。 */
export class RollupView extends ItemView {
  private readonly panel: RollupPanel;
  constructor(leaf: WorkspaceLeaf, src: RollupSource) {
    super(leaf);
    this.panel = new RollupPanel(this.contentEl, src);
  }
  override getViewType(): string { return ROLLUP_VIEW_TYPE; }
  override getDisplayText(): string { return '例会汇总'; }
  override getIcon(): string { return 'calendar-range'; }
  override async onOpen(): Promise<void> { await this.panel.showToday(); }
  showWeek(dateInWeek: string): Promise<void> { return this.panel.show(dateInWeek); }
}
