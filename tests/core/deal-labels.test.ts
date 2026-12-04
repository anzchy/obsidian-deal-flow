import { describe, it, expect } from 'vitest';
import { dealLabels } from '../../src/core/deals';

const d = (id: string, name: string, path: string) => ({ id, name, aliases: [], path });

describe('dealLabels: same-name projects must be distinguishable in pickers', () => {
  it('leaves a unique name as is', () => {
    expect(dealLabels([d('d-1', '甲', '项目/甲.md'), d('d-2', '乙', '项目/乙.md')])).toEqual({ 'd-1': '甲', 'd-2': '乙' });
  });
  it('adds the note name and a short id when two projects share a name', () => {
    const l = dealLabels([d('d-d01c8e87', '示例项目庚', '项目/示例项目庚.md'), d('d-4e443730', '示例项目庚', '项目/示例项目庚 (2).md')]);
    expect(l['d-d01c8e87']).not.toBe(l['d-4e443730']);
    expect(l['d-d01c8e87']).toContain('d01c8e87');
    expect(l['d-4e443730']).toContain('4e443730');
    expect(l['d-4e443730']).toContain('示例项目庚 (2)');
  });
  it('treats names that differ only by case or surrounding spaces as the same name (both get a disambiguating suffix)', () => {
    const l = dealLabels([d('d-aaaa1111', 'Abc', '项目/Abc.md'), d('d-bbbb2222', ' abc ', '项目/abc (2).md')]);
    expect(l['d-aaaa1111']).toContain('aaaa1111');
    expect(l['d-bbbb2222']).toContain('bbbb2222');
    expect(l['d-aaaa1111']).not.toBe(l['d-bbbb2222']);
  });
  it('treats names that differ only in internal spacing as the same name', () => {
    const l = dealLabels([d('d-aaaa1111', '示例  项目', '项目/一.md'), d('d-bbbb2222', '示例 项目', '项目/二.md')]);
    expect(l['d-aaaa1111']).toContain('aaaa1111');
    expect(l['d-bbbb2222']).toContain('bbbb2222');
  });
  it('does not add a suffix to a name that is unique even when others look similar', () => {
    const l = dealLabels([d('d-aaaa1111', '甲', '项目/甲.md'), d('d-bbbb2222', '甲乙', '项目/甲乙.md')]);
    expect(l).toEqual({ 'd-aaaa1111': '甲', 'd-bbbb2222': '甲乙' });
  });
  it('keeps every label unique for three projects sharing one name', () => {
    const l = dealLabels([d('d-aaaaaaaa', '甲', '项目/甲.md'), d('d-bbbbbbbb', '甲', '项目/甲 (2).md'), d('d-cccccccc', '甲', '项目/甲 (3).md')]);
    expect(new Set(Object.values(l)).size).toBe(3);
  });
  it('still tells apart two projects whose short ids start the same', () => {
    const l = dealLabels([d('d-12345678', '甲', '项目/甲.md'), d('d-12345679', '甲', '项目/甲.md')]);
    expect(l['d-12345678']).not.toBe(l['d-12345679']);
  });
});
