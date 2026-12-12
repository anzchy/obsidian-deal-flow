import type { Row } from './reports';
import { addDays, isValidDate, mondayOf } from './weeks';
export type CalendarMode = 'week' | 'month';
export const calendarDays = (week: string): string[] => Array.from({ length: 7 }, (_, i) => addDays(mondayOf(week), i));
export function shiftCalendarMonth(day: string, delta: number): string {
  const date = new Date(`${day.slice(0, 7)}-01T00:00:00Z`); date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 10);
}
/** Complete Monday-first rows, including the previous/next month's boundary days. */
export function calendarWeeks(day: string, mode: CalendarMode): string[] {
  if (!isValidDate(day)) return [];
  if (mode === 'week') return [mondayOf(day)];
  const start = mondayOf(`${day.slice(0, 7)}-01`), last = mondayOf(addDays(shiftCalendarMonth(day, 1), -1));
  const weeks: string[] = [];
  for (let week = start; week <= last; week = addDays(week, 7)) weeks.push(week);
  return weeks;
}
export interface CalendarItem { row: Row; draft: boolean }
const contentKey = (r: Row): string => JSON.stringify([r.dealId, r.type, r.text, r.day, r.engagementId ?? '', r.stage ?? null]);
/** Saved rows stay saved until the official write; only new/changed input is dashed. */
export function dayItems(day: string, saved: readonly Row[], editing: readonly Row[]): CalendarItem[] {
  const originals = new Map(saved.filter(r => r.eventId).map(r => [r.eventId!, r]));
  const drafts = editing.filter(r => r.text.trim() && (!r.eventId || (originals.has(r.eventId) && contentKey(r) !== contentKey(originals.get(r.eventId)!))));
  return [...saved.map(row => ({ row, draft: false })), ...drafts.map(row => ({ row, draft: true }))].filter(x => x.row.day === day);
}
