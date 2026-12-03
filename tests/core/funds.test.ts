import { describe, it, expect } from 'vitest';
import { parseFunds, normalizeFund, ensureFundsFile, FUNDS_PATH, DEFAULT_FUNDS } from '../../src/core/funds';
import { EngagementError } from '../../src/core/engagements';

const files = (o: Record<string, string> = {}) => new Map(Object.entries(o));
const fundsNote = (list: string) => `---\nfunds: ${list}\n---\n# 基金列表\n`;

describe('funds list', () => {
  it('falls back to the default when the note is missing or empty', () => {
    expect(parseFunds(files())).toEqual(DEFAULT_FUNDS);
    expect(parseFunds(files({ [FUNDS_PATH]: fundsNote('[]') }))).toEqual(DEFAULT_FUNDS);
  });
  it('reads the list, trimming and de-duplicating', () => {
    expect(parseFunds(files({ [FUNDS_PATH]: fundsNote('[主基金, " 专项基金A ", 主基金, ""]') }))).toEqual(['主基金', '专项基金A']);
  });
  it('creates the list note only when it does not exist', () => {
    const w = ensureFundsFile(files());
    expect(w).toHaveLength(1);
    expect(w[0]!.path).toBe(FUNDS_PATH);
    expect(w[0]!.content).toContain('funds: [主基金]');
    expect(ensureFundsFile(files({ [FUNDS_PATH]: '用户改过' }))).toEqual([]);
  });
});

describe('parseFunds: unreadable list is an error, not a silent default (audit #5)', () => {
  it('reads zero-indent block lists and lists with a trailing comment', () => {
    expect(parseFunds(files({ [FUNDS_PATH]: '---\nfunds:\n- 主基金\n- 专项基金A\n---\n' }))).toEqual(['主基金', '专项基金A']);
    expect(parseFunds(files({ [FUNDS_PATH]: '---\nfunds: [主基金, 专项基金A] # 备注\n---\n' }))).toEqual(['主基金', '专项基金A']);
  });
  it('throws when funds is written but cannot be parsed into any fund', () => {
    expect(() => parseFunds(files({ [FUNDS_PATH]: '---\nfunds: 主基金 专项基金A\n---\n' }))).toThrow('没能解析出任何基金');
  });
  it('still falls back to the default for an empty list or a missing key', () => {
    expect(parseFunds(files({ [FUNDS_PATH]: '---\nfunds: []\n---\n' }))).toEqual(DEFAULT_FUNDS);
    expect(parseFunds(files({ [FUNDS_PATH]: '---\n其他: 1\n---\n' }))).toEqual(DEFAULT_FUNDS);
  });
});

describe('normalizeFund', () => {
  const list = ['主基金', '专项基金A'];
  it('returns the canonical spelling from the list', () => {
    expect(normalizeFund(' 专项基金a ', list)).toBe('专项基金A');
  });
  it('rejects anything not in the list so one fund is never split in two', () => {
    try { normalizeFund('专项 基金A', list); expect.unreachable(); }
    catch (e) { expect((e as EngagementError).code).toBe('fund-not-in-list'); }
  });
});

describe('parseFunds on valid but unusual input (re-audit #1)', () => {
  it('does not throw for an empty funds key, a list with a comment, or a body line starting with "funds:"', () => {
    expect(parseFunds(files({ [FUNDS_PATH]: '---\nfunds:\n---\n' }))).toEqual(DEFAULT_FUNDS);
    expect(parseFunds(files({ [FUNDS_PATH]: '---\nfunds: [] # 备注\n---\n' }))).toEqual(DEFAULT_FUNDS);
    expect(parseFunds(files({ [FUNDS_PATH]: '---\nfunds: [主基金]\n---\nfunds: 正文里的一行\n' }))).toEqual(['主基金']);
  });
});
