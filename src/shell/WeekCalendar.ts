import type { LoadedReport, Row } from '../core/reports';
import { calendarDays, calendarWeeks, dayItems, shiftCalendarMonth, type CalendarMode } from '../core/week-calendar';
import { addDays, isoWeekKey, isValidDate, mondayOf } from '../core/weeks';

export interface WeekCalendarState { author: string; selectedDay: string; rows: readonly Row[]; refresh?: boolean; disabled?: boolean }
export interface WeekCalendarOptions extends WeekCalendarState {
  memory?: WeekCalendarMemory;
  loadWeeks?: (author: string, weeks: readonly string[]) => Promise<ReadonlyMap<string, LoadedReport | null | Error>>;
  loadWeek: (author: string, week: string) => Promise<LoadedReport | null>;
  onSelectDay: (day: string) => void | Promise<void>;
}
export interface WeekCalendarHandle { update(state: WeekCalendarState): void; destroy(): void }
type Coverage = { kind: 'saved'; rows: readonly Row[] } | { kind: 'empty' } | { kind: 'error'; message: string } | { kind: 'loading' };


export interface WeekCalendarMemory { expanded: boolean; anchor: string; selectedDay: string; mode: CalendarMode; cache: Map<string, Coverage> }
export const calendarMemory = (day: string): WeekCalendarMemory => ({ expanded: false, anchor: day, selectedDay: day, mode: 'week', cache: new Map() });

/** Read-only view. Table keystrokes update local rows; only display-scope changes fetch coverage. */
export function mountWeekCalendar(parent: HTMLElement, options: WeekCalendarOptions): WeekCalendarHandle {
  const root = parent.createDiv({ cls: 'df-week-calendar' });
  const memory = options.memory ?? calendarMemory(options.selectedDay);
  let state: WeekCalendarState = options, anchor = memory.selectedDay === options.selectedDay ? memory.anchor : options.selectedDay, mode: CalendarMode = memory.mode;
  let expanded = memory.expanded, destroyed = false, generation = 0, selecting = false, selectionError = '';
  const cache = memory.cache;
  const key = (author: string, week: string): string => JSON.stringify([author, week]);
  const coverage = (week: string): Coverage | undefined => cache.get(key(state.author, week));
  const status = (week: string): string => {
    if (!state.author.trim()) return '请填写作者';
    const c = coverage(week);
    return !c || c.kind === 'loading' ? '加载中…' : c.kind === 'empty' ? '未写' : c.kind === 'error' ? '读取失败' : `已写 ${c.rows.length} 条`;
  };
  const select = async (day: string): Promise<void> => {
    if (selecting || destroyed || state.disabled) return;
    selecting = true; selectionError = ''; draw();
    try { await options.onSelectDay(day); }
    catch (e) { selectionError = `未切换日期:${e instanceof Error ? e.message : String(e)}`; }
    finally { selecting = false; if (!destroyed) draw(); }
  };
  const load = async (refresh = false): Promise<void> => {
    const epoch = ++generation, author = state.author;
    const needed = calendarWeeks(anchor, mode).filter(week => refresh || !cache.has(key(author, week)) || cache.get(key(author, week))?.kind === 'loading');
    if (!expanded || !author.trim()) { draw(); return; }
    for (const week of needed) cache.set(key(author, week), { kind: 'loading' });
    draw();
    let batch: ReadonlyMap<string, LoadedReport | null | Error> | undefined;
    if (needed.length && options.loadWeeks) {
      try { batch = await options.loadWeeks(author, needed); }
      catch (e) { batch = new Map(needed.map(week => [week, e instanceof Error ? e : new Error(String(e))])); }
    }
    await Promise.all(needed.map(async week => {
      let result: Coverage;
      try {
        const report = batch ? batch.get(week) : await options.loadWeek(author, week);
        if (report instanceof Error) throw report;
        result = report ? { kind: 'saved', rows: report.rows } : { kind: 'empty' };
      } catch (e) { result = { kind: 'error', message: e instanceof Error ? e.message : String(e) }; }
      if (destroyed || epoch !== generation) return;
      cache.set(key(author, week), result); draw();
    }));
  };
  const draw = (): void => {
    if (destroyed) return;
    Object.assign(memory, { expanded, anchor, mode, selectedDay: state.selectedDay });
    root.empty();
    const head = root.createDiv({ cls: 'calendar-head' });
    const toggle = head.createEl('button', { text: isValidDate(state.selectedDay) ? `${isoWeekKey(state.selectedDay)} · 日历${expanded ? '收起' : '展开'}` : '请选择有效日期', cls: 'df-btn calendar-toggle', attr: { 'aria-expanded': String(expanded) } });
    toggle.disabled = !!state.disabled;
    toggle.addEventListener('click', () => { expanded = !expanded; if (expanded) void load(); else { ++generation; draw(); } });
    if (!expanded || !isValidDate(anchor)) return;
    for (const [value, label] of [['week', '周历'], ['month', '月历']] as const) {
      const button = head.createEl('button', { text: label, cls: `df-btn calendar-${value}`, attr: { 'aria-pressed': String(mode === value) } });
      button.disabled = !!state.disabled;
      button.addEventListener('click', () => { if (mode !== value) { mode = value; void load(); } });
    }
    const nav = root.createDiv({ cls: 'calendar-nav' });
    const prev = nav.createEl('button', { text: '上一页', cls: 'df-btn calendar-prev' });
    nav.createEl('span', { text: mode === 'month' ? anchor.slice(0, 7) : isoWeekKey(anchor) });
    const next = nav.createEl('button', { text: '下一页', cls: 'df-btn calendar-next' });
    prev.disabled = next.disabled = !!state.disabled;
    const move = (delta: number): void => { anchor = mode === 'month' ? shiftCalendarMonth(anchor, delta) : addDays(anchor, delta * 7); void load(); };
    prev.addEventListener('click', () => move(-1)); next.addEventListener('click', () => move(1));
    const grid = root.createDiv({ cls: 'calendar-grid' });
    for (const label of ['周一','周二','周三','周四','周五','周六','周日']) grid.createDiv({ cls: 'calendar-weekday', text: label });
    for (const week of calendarWeeks(anchor, mode)) {
      const line = grid.createDiv({ cls: 'calendar-week' });
      const c = coverage(week);
      line.createDiv({ cls: 'calendar-coverage', text: `${isoWeekKey(week)} · ${status(week)}`, attr: c?.kind === 'error' ? { title: c.message, role: 'status' } : { role: 'status' } });
      for (const day of calendarDays(week)) {
        const cell = line.createDiv({ cls: 'calendar-cell' });
        const button = cell.createEl('button', { text: day.slice(5), cls: 'df-btn calendar-day', attr: { 'aria-label': day, 'data-day': day, 'aria-pressed': String(day === state.selectedDay) } });
        button.disabled = selecting || !!state.disabled; button.addEventListener('click', () => { void select(day); });
        if (mode === 'week') {
          const saved = c?.kind === 'saved' ? c.rows : [];
          const editing = week === mondayOf(state.selectedDay) ? state.rows : [];
          for (const item of dayItems(day, saved, editing)) cell.createDiv({ cls: item.draft ? 'calendar-item calendar-draft' : 'calendar-item calendar-saved', text: `${item.draft ? '未保存' : '已存'} · ${item.row.type} · ${item.row.text}` });
        }
      }
    }
    if (selectionError) root.createDiv({ cls: 'df-error', text: selectionError, attr: { role: 'alert' } });
  };
  if (expanded) void load(); else draw();
  return {
    update(next): void {
      if (destroyed) return;
      const previousWeeks = calendarWeeks(anchor, mode).join(','), authorChanged = next.author !== state.author;
      if (next.selectedDay !== state.selectedDay) anchor = next.selectedDay;
      state = next;
      if (expanded && (authorChanged || next.refresh || previousWeeks !== calendarWeeks(anchor, mode).join(','))) void load(!!next.refresh);
      else draw();
    },
    destroy(): void { destroyed = true; ++generation; root.remove(); },
  };
}
