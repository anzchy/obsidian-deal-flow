import { parseFrontmatter, serializeFrontmatter, type Value } from './frontmatter';
import { FOLDERS, pathSet } from './paths';
import { listDeals } from './deals';
import { normalizeFund, parseFunds } from './funds';
import { EngagementError } from './engagement-error';
import type { VaultFiles, Write } from './bases';

export { EngagementError } from './engagement-error';

export interface Engagement {
  id: string; dealId: string; fund: string;
  stage: string | null; outcome: string | null; started: string; path: string;
}
export interface NewEngagementInput { dealId: string; fund: string }
/** 对一篇已有笔记的单个属性的修改;由外壳用原子的读-改-写应用,避免覆盖期间发生的其它改动。 */
export interface FieldPatch { path: string; key: string; value: Value }

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** 跟进目录下带 engagement_id 的笔记即跟进。 */
export function listEngagements(vault: VaultFiles): Engagement[] {
  const out: Engagement[] = [];
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.engagements}/`) || !path.endsWith('.md')) continue;
    const { data } = parseFrontmatter(content);
    const id = str(data.engagement_id), dealId = str(data.deal_id);
    if (id === null || dealId === null) continue;
    out.push({ id, dealId, fund: str(data.fund_id) ?? '', stage: str(data.stage), outcome: str(data.outcome), started: str(data.started) ?? '', path });
  }
  return out;
}

/** 可归属:进行中(没有结局),或结局为「已投」的投后跟进。放弃、观察池的不再接收新记录。 */
export const isAttributable = (e: Engagement): boolean => e.outcome === null || e.outcome === '已投';

/** 某个项目当前可接收事件的跟进。 */
export function attributableEngagements(es: readonly Engagement[], dealId: string): Engagement[] {
  return es.filter(e => e.dealId === dealId && isAttributable(e));
}

/** 项目行上显示的并行摘要:每条跟进一项,已结束的显示结局,按开始日期排序。派生数据,可由跟进笔记重建。 */
export function summarize(es: readonly Engagement[]): string[] {
  return [...es]
    .sort((a, b) => (a.started === b.started ? a.id.localeCompare(b.id) : a.started.localeCompare(b.started)))
    .map(e => `${e.fund} · ${e.outcome ?? e.stage ?? '线索'}`);
}

function newEngagementId(taken: Set<string>, pathTaken: (p: string) => boolean, random: () => string): string {
  for (let i = 0; i < 20; i++) {
    const id = `eng-${random()}`;
    if (!taken.has(id) && !pathTaken(`${FOLDERS.engagements}/${id}.md`)) return id;
  }
  throw new EngagementError('id-exhausted', '无法生成不重复的跟进 ID');
}

/**
 * 为项目新建一条「线索」跟进。返回要新建的跟进笔记(writes)和要更新的项目笔记(patches)。
 * 项目笔记只改 engagement_summary 这一行。核心不读系统时钟,日期由调用方给。
 */
export function createEngagement(
  vault: VaultFiles, input: NewEngagementInput, random: () => string, today: string,
): { engagement: Engagement; writes: Write[]; patches: FieldPatch[] } {
  const deal = listDeals(vault).find(d => d.id === input.dealId);
  if (!deal) throw new EngagementError('deal-not-found', '找不到这个项目,请重新选择。');
  const fund = normalizeFund(input.fund, parseFunds(vault));
  const existing = listEngagements(vault);
  const id = newEngagementId(new Set(existing.map(e => e.id)), pathSet(vault.keys()), random);
  const path = `${FOLDERS.engagements}/${id}.md`;
  const engagement: Engagement = { id, dealId: deal.id, fund, stage: '线索', outcome: null, started: today, path };
  const content = serializeFrontmatter({
    engagement_id: id, deal_id: deal.id, fund_id: fund, stage: '线索', outcome: null, drop_reason: null, started: today,
  }) + `跟进(项目:[[${deal.path.replace(/\.md$/, '')}]],基金:${fund})\n\n这是一条跟进笔记,阶段和结局由插件维护。\n`;
  const summary = summarize([...existing.filter(e => e.dealId === deal.id), engagement]);
  return {
    engagement,
    writes: [{ path, content }],
    patches: [{ path: deal.path, key: 'engagement_summary', value: summary }],
  };
}
