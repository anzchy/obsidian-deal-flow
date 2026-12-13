import type { App } from 'obsidian';
import { LocalDrafts } from '../core/local-drafts';

export interface ReportDraftStore { store: LocalDrafts; vault: string }
/** Desktop-only plugin: the full vault path isolates same-named vaults on this machine. */
export function reportDraftStore(app: App): ReportDraftStore | undefined {
  const adapter = app.vault?.adapter as { getBasePath?: () => string } | undefined;
  if (!adapter?.getBasePath || typeof localStorage === 'undefined') return undefined;
  return {
    vault: adapter.getBasePath(),
    store: new LocalDrafts({
      keys: () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k): k is string => k !== null),
      get: key => localStorage.getItem(key),
      set: (key, value) => localStorage.setItem(key, value),
    }),
  };
}
