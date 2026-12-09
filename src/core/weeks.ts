import { FOLDERS, sanitizeFileName } from './paths';

const toUtc = (d: string): Date => new Date(`${d}T00:00:00Z`);

/** 严格的 YYYY-MM-DD:格式正确且是真实存在的日期(拒绝 2026-11-31、2026-12-00)。 */
export function isValidDate(d: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = toUtc(d);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
}
const fmt = (t: Date): string => t.toISOString().slice(0, 10);

/** 日期所在周的周一(YYYY-MM-DD)。 */
export function mondayOf(date: string): string {
  const t = toUtc(date);
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return fmt(t);
}

export function addDays(date: string, n: number): string {
  const t = toUtc(date);
  t.setUTCDate(t.getUTCDate() + n);
  return fmt(t);
}

/** ISO 周键,如 2026-W49(年份按 ISO 周所属年)。 */
export function isoWeekKey(date: string): string {
  const t = toUtc(date);
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const yearStart = new Date(t);
  yearStart.setUTCMonth(0, 1);
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${String(t.getUTCFullYear()).padStart(4, '0')}-W${String(week).padStart(2, '0')}`;
}

export function authorKey(author: string): string {
  const trimmed = author.trim();
  if (trimmed === '') throw new Error('作者不能为空。');
  if (/^[.\s]+$/.test(trimmed)) throw new Error('作者不能只由点号组成。');
  const k = sanitizeFileName(trimmed);
  if (k === '') throw new Error('作者名只包含文件名不支持的字符,请换一个名字。');
  return k;
}

/** 一人一周一篇:周报/<ISO周>-<作者>.md */
export function reportPath(author: string, dateInWeek: string): string {
  return `${FOLDERS.reports}/${isoWeekKey(dateInWeek)}-${authorKey(author)}.md`;
}
