import type { LoadedReport, Row } from './reports';

/** Only a local, atomic single-key store; never vault files or plugin settings. */
export interface DraftStorage { keys(): string[]; get(key: string): string | null; set(key: string, value: string): void }
export interface DraftScope { vault: string; entry: 'report' | 'quick'; week: string; author: string }
export interface DraftContent {
  rows: Row[]; affairs: string; loaded: LoadedReport | null;
  /** Unassigned multiline source and stable ids already confirmed by a future splitter. */
  rawText?: string; confirmedLineIds?: string[];
  /** Ancestor slots retired with this restored draft after success or explicit discard. */
  sourceIds?: string[];
}
export interface LocalDraft { id: string; content: DraftContent; updated: number }
const PREFIX = 'deal-flow:drafts:v1:';

/** Each window owns a slot. No asynchronous autosave can overtake another write.
 * Tombstones are retained so a closed/saved slot can never be resurrected by its old owner.
 * Separate slots avoid a shared-index read/modify/write race across Obsidian windows.
 */
export class LocalDrafts {
  constructor(private readonly storage: DraftStorage) {}
  private prefix(s: DraftScope): string { return PREFIX + JSON.stringify([s.vault, s.entry, s.week, s.author]) + ':'; }
  private key(s: DraftScope, id: string): string { return this.prefix(s) + id; }
  private read(key: string): { retired: boolean; draft?: LocalDraft } | null {
    const text = this.storage.get(key);
    if (text === null) return null;
    try {
      const v = JSON.parse(text);
      if (v.version !== 1 || typeof v.retired !== 'boolean') throw new Error();
      if (v.retired) return { retired: true };
      const d = v.draft;
      if (typeof d?.id !== 'string' || typeof d.updated !== 'number' || !Array.isArray(d.content?.rows)
        || typeof d.content.affairs !== 'string' || !(d.content.loaded === null || (Array.isArray(d.content.loaded?.rows) && d.content.loaded?.snapshot))) throw new Error();
      for (const r of d.content.rows) if (typeof r.dealId !== 'string' || typeof r.text !== 'string' || typeof r.day !== 'string' || !['进展', '决策', '待办'].includes(r.type)) throw new Error();
      return { retired: false, draft: d };
    } catch { throw new Error('本机草稿损坏，原始内容已保留，请先复制当前文字留底。'); }
  }
  list(scope: DraftScope): LocalDraft[] {
    const prefix = this.prefix(scope);
    return this.storage.keys().filter(k => k.startsWith(prefix)).flatMap(k => {
      const d = this.read(k); return d?.draft ? [d.draft] : [];
    }).sort((a, b) => b.updated - a.updated);
  }
  write(scope: DraftScope, id: string, content: DraftContent): void {
    const key = this.key(scope, id);
    if (this.read(key)?.retired) throw new Error('这份本机草稿已结束，请复制文字后重新打开编辑。');
    this.storage.set(key, JSON.stringify({ version: 1, retired: false, draft: { id, content, updated: Date.now() } }));
  }
  retire(scope: DraftScope, id: string): void {
    this.storage.set(this.key(scope, id), JSON.stringify({ version: 1, retired: true }));
  }
}
