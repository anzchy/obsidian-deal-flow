import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { reportDraftStore } from '../../src/shell/local-drafts';
let dir = '';
afterEach(() => { vi.unstubAllGlobals(); if (dir) rmSync(dir, { recursive: true, force: true }); });
it('uses localStorage and the full vault path so identically named vaults never share drafts', () => {
  dir = mkdtempSync(join(tmpdir(), 'odf-browser-local-'));
  vi.stubGlobal('localStorage', {
    get length() { return readdirSync(dir).length; },
    key: (i: number) => { const k = readdirSync(dir)[i]; return k ? decodeURIComponent(k) : null; },
    getItem: (k: string) => { try { return readFileSync(join(dir, encodeURIComponent(k)), 'utf8'); } catch { return null; } },
    setItem: (k: string, v: string) => writeFileSync(join(dir, encodeURIComponent(k)), v),
  });
  const app = (path: string) => ({ vault: { adapter: { getBasePath: () => path } } }) as never;
  const a = reportDraftStore(app('/fake/a/vault'))!; const b = reportDraftStore(app('/fake/b/vault'))!;
  const scope = { vault: a.vault, entry: 'report' as const, author: '作者甲', week: '2026-12-07' };
  a.store.write(scope, 'one', { rows: [], affairs: '尚未归属', loaded: null });
  expect(reportDraftStore(app('/fake/a/vault'))!.store.list(scope)).toHaveLength(1);
  expect(b.store.list({ ...scope, vault: b.vault })).toEqual([]);
});
