import { Notice } from 'obsidian';
import { DealError } from '../core/deals';
import { EngagementError } from '../core/engagement-error';
import { FolderError } from '../core/folders';

/** 统一的错误出口:给用户一句看得懂的话,绝不静默。 */
export async function reportErrors(run: () => Promise<unknown>): Promise<void> {
  try { await run(); }
  catch (e) {
    const msg = e instanceof DealError || e instanceof EngagementError || e instanceof FolderError ? e.message : `操作失败:${e instanceof Error ? e.message : String(e)}`;
    new Notice(msg, 8000);
  }
}
