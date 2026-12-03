import { describe, it, expect } from 'vitest';
import { isoWeekKey, mondayOf, authorKey, reportPath } from '../../src/core/weeks';

describe('isoWeekKey / mondayOf', () => {
  it('maps a date to its ISO week and Monday', () => {
    expect(isoWeekKey('2026-12-03')).toBe('2026-W49');
    expect(mondayOf('2026-12-03')).toBe('2026-11-30');
    expect(mondayOf('2026-11-30')).toBe('2026-11-30');
    expect(mondayOf('2026-12-06')).toBe('2026-11-30');
  });
  it('handles year boundaries by ISO rules', () => {
    expect(isoWeekKey('2026-01-01')).toBe('2026-W01');
    expect(isoWeekKey('2027-01-01')).toBe('2026-W53');
    expect(isoWeekKey('2024-12-30')).toBe('2025-W01');
  });
});

describe('author and report path', () => {
  it('builds one stable file per author per week', () => {
    expect(reportPath('作者甲', '2026-12-03')).toBe('周报/2026-W49-作者甲.md');
    expect(reportPath('作者甲', '2026-11-30')).toBe('周报/2026-W49-作者甲.md');
  });
  it('two authors never share a file', () => {
    expect(reportPath('作者甲', '2026-12-03')).not.toBe(reportPath('作者乙', '2026-12-03'));
  });
  it('sanitizes characters that are not safe in file names', () => {
    expect(authorKey(' 张/三: ')).toBe('张三');
  });
  it('refuses an empty author', () => {
    expect(() => authorKey('  ')).toThrow();
  });
});
