import { expect, it } from 'vitest';
import { calendarWeeks, calendarDays, shiftCalendarMonth, dayItems } from '../../src/core/week-calendar';
import type { Row } from '../../src/core/reports';
it('starts each week on Monday and preserves ISO-year boundary in month coverage', () => {
  expect(calendarWeeks('2027-01-01', 'week')).toEqual(['2026-12-28']);
  expect(calendarDays('2026-12-28')).toEqual(['2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02','2027-01-03']);
  expect(calendarWeeks('2027-01-01', 'month')).toEqual(['2026-12-28','2027-01-04','2027-01-11','2027-01-18','2027-01-25']);
  expect(shiftCalendarMonth('2027-01-31', 1)).toBe('2027-02-01');
});
it('counts only new or changed rows as drafts; empty rows do not create activity', () => {
  const saved: Row = { dealId: 'd1', type: '进展', text: '已有活动', day: '2026-12-08', eventId: 'ev1' };
  const fresh: Row = { dealId: '', type: '进展', text: '未归属草稿', day: '2026-12-08' };
  const rows = [saved, fresh, { ...fresh, text: '' }];
  expect(dayItems('2026-12-08', [saved], rows).map(x => [x.row.text,x.draft])).toEqual([['已有活动',false],['未归属草稿',true]]);
  expect(dayItems('2026-12-08', [saved], [{...saved,text:'尚未保存的修改'}]).map(x => x.draft)).toEqual([false,true]);
  expect(dayItems('2026-12-09', [saved], rows)).toEqual([]);
});
