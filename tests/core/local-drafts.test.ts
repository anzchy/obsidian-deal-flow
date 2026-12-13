import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { LocalDrafts, type DraftStorage, type DraftScope } from '../../src/core/local-drafts';

const dirs: string[] = [];
function disk(): DraftStorage {
  const dir = mkdtempSync(join(tmpdir(), 'odf-drafts-')); dirs.push(dir);
  return {
    keys: () => readdirSync(dir).map(decodeURIComponent),
    get: k => { try { return readFileSync(join(dir, encodeURIComponent(k)), 'utf8'); } catch { return null; } },
    set: (k, v) => { writeFileSync(join(dir, encodeURIComponent(k)), v); },
  };
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const scope: DraftScope = { vault: '/fake/vault', entry: 'report', week: '2026-12-07', author: '作者甲' };
const content = (rawText = '未归属\n第二行') => ({ rows: [{ dealId: '', type: '进展' as const, text: rawText, day: '2026-12-07' }], affairs: '', rawText, confirmedLineIds: ['line-1'], loaded: null });
it('persists incomplete multiline text and confirmed line ids across store recreation, isolated by all four dimensions', () => {
  const io = disk(); new LocalDrafts(io).write(scope, 'window-a', content());
  const reopened = new LocalDrafts(io);
  expect(reopened.list(scope)[0]?.content).toEqual(content());
  for (const change of [{ vault: '/another' }, { entry: 'quick' as const }, { week: '2026-11-30' }, { author: '作者乙' }]) expect(reopened.list({ ...scope, ...change })).toEqual([]);
});
it('keeps double-window writes in separate slots and synchronous writes cannot finish out of order', () => {
  const io = disk(); const a = new LocalDrafts(io); const b = new LocalDrafts(io);
  a.write(scope, 'a', content('第一版')); b.write(scope, 'b', content('另一窗口')); a.write(scope, 'a', content('最新版'));
  expect(new LocalDrafts(io).list(scope).map(d => d.content.rawText).sort()).toEqual(['另一窗口', '最新版'].sort());
});
it('retirement is persistent and rejects a stale window trying to revive a saved or discarded slot', () => {
  const io = disk(); const old = new LocalDrafts(io); old.write(scope, 'a', content());
  new LocalDrafts(io).retire(scope, 'a');
  expect(() => old.write(scope, 'a', content('迟到写入'))).toThrow('已结束');
  expect(new LocalDrafts(io).list(scope)).toEqual([]);
});
it('reports a corrupt slot without overwriting its bytes', () => {
  const io = disk(); const store = new LocalDrafts(io); store.write(scope, 'a', content());
  const key = io.keys()[0]!; io.set(key, '{broken');
  expect(() => store.list(scope)).toThrow('损坏'); expect(io.get(key)).toBe('{broken');
});
