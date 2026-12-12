import type { VaultFiles } from './bases';
import { suggestDeals, type Deal } from './deals';
import { parseFrontmatter } from './frontmatter';
import { FOLDERS } from './paths';
import { EVENT_TYPES } from './reports';
import { isValidDate } from './weeks';

/** 空查询列出最近有事件的项目;筛选时搜索全部项目。日期相同按 ID、路径稳定排序。 */
export function captureCandidates(deals: readonly Deal[], files: VaultFiles, query: string): Deal[] {
  const unique = new Map<string, Deal>();
  for (const d of [...deals].sort((a, b) => a.path.localeCompare(b.path))) if (!unique.has(d.id)) unique.set(d.id, d);
  if (query.trim()) return suggestDeals([...unique.values()], query).map(s => s.deal);
  const last = new Map<string, string>();
  for (const [path, text] of files) {
    if (!path.startsWith(`${FOLDERS.events}/`) || !path.endsWith('.md')) continue;
    const { data } = parseFrontmatter(text);
    if (typeof data.event_id !== 'string' || !data.event_id.trim() || typeof data.deal_id !== 'string' || typeof data.day !== 'string' || !isValidDate(data.day) || !EVENT_TYPES.some(t => t === data.type)) continue;
    if (data.day > (last.get(data.deal_id) ?? '')) last.set(data.deal_id, data.day);
  }
  const recent = [...unique.values()].filter(d => last.has(d.id));
  return (recent.length ? recent : [...unique.values()]).sort((a, b) => (last.get(b.id) ?? '').localeCompare(last.get(a.id) ?? '') || a.id.localeCompare(b.id));
}
