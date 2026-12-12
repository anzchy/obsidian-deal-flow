import { expect, it } from 'vitest';
import { captureCandidates } from '../../src/core/capture';
const deals = ['a', 'b', 'c'].map(id => ({ id, name: `示例${id}`, aliases: [id === 'c' ? '别称' : ''], path: `项目/${id}.md` }));
const event = (id: string, day: string) => `---\nevent_id: e-${id}\ndeal_id: ${id}\ntype: 进展\nday: ${day}\n---\n`;
it('recent choices use actual event dates, deduplicate IDs, and tie-break stably independent of enumeration', () => {
  const files = new Map([['事件/z.md', event('b', '2026-12-09')], ['事件/a.md', event('a', '2026-12-09')], ['事件/old.md', event('b', '2025-01-01')], ['事件/bad.md', event('c', '2026-99-99')]]);
  expect(captureCandidates(deals, files, '').map(d => d.id)).toEqual(['a', 'b']);
  expect(captureCandidates(deals, new Map([...files].reverse()), '').map(d => d.id)).toEqual(['a', 'b']);
  expect(captureCandidates(deals, files, '别称').map(d => d.id)).toEqual(['c']);
  expect(captureCandidates(deals, new Map(), '').map(d => d.id)).toEqual(['a', 'b', 'c']);
});
