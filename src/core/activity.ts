import { parseFrontmatter, setFrontmatterKey, type Frontmatter, type Value } from './frontmatter';
import { FOLDERS } from './paths';
import { listDeals, type Deal } from './deals';
import { createEngagement, engagementLabels, listEngagements, type Engagement, type FieldPatch, type NewEngagementInput } from './engagements';
import { applyNoteEdit, type NoteEdit } from './stages';
import { addDays, isValidDate } from './weeks';
import type { VaultFiles } from './bases';

/**
 * 「最近一次」与「超期未动」(VIEW-04、VIEW-06、DEAL-04;GLOSSARY「超期未动」;ADR-0005)。
 *
 * 全部从事件算出来,是派生值:
 * - 一条跟进的「最近一次」= 归属于它(engagement_id 指向它)的**进展**或**决策**里最晚的 day;
 *   待办(不论有没有计划日期)、仅项目的事件、归属于别的跟进的事件都不算——它们是意图,或者不是这条跟进的动静。
 * - 一个项目的「最近一次」= 它名下全部进展与决策(含仅项目的)里最晚的 day,不含待办。
 * - 进行中的跟进从「最近一次」(没有就从起始日)起算,**超过 30 天**算超期:第 31 天起超期。
 *   超期依赖「今天」,所以不存成属性;笔记上只存「从哪一天起算超期」(stale_from),它只随事件变化,不随日期过时。
 *   判断是否超期只是拿 stale_from 与今天比较(Base 视图用 today(),核心由调用方注入今天,不读系统时钟)。
 * - 已有结局的跟进不判定超期(stale_from 为空)。
 */
export const STALE_DAYS = 30;
const ACTIVITY_TYPES = new Set(['进展', '决策']);

export interface EngagementActivity { lastActivity: string | null; staleFrom: string | null }
export interface DealActivity {
  lastActivity: string | null;
  /** 名下进行中的跟进里最早的超期起算日 */ staleFrom: string | null;
  /** 最早超期的那条跟进的显示名(「基金 · 阶段」) */ staleNext: string | null;
}
export interface Activity { engagements: Map<string, EngagementActivity>; deals: Map<string, DealActivity> }

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const later = (a: string | null, b: string): string => (a === null || b > a ? b : a);

interface Fact { dealId: string; engagementId: string | null; day: string }

/** 事件目录里的进展与决策(day 有效的才算;无效的日期不猜)。 */
function activityFacts(vault: VaultFiles): Fact[] {
  const out: Fact[] = [];
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.events}/`) || !path.endsWith('.md')) continue;
    const { data } = parseFrontmatter(content);
    const dealId = str(data.deal_id), type = str(data.type), day = str(data.day);
    if (dealId === null || type === null || !ACTIVITY_TYPES.has(type) || day === null || !isValidDate(day)) continue;
    out.push({ dealId, engagementId: str(data.engagement_id), day });
  }
  return out;
}

/** 从「最近一次」(没有就用起始日)推出超期起算日:第 STALE_DAYS + 1 天。起始日也无效时无法判断,返回 null。 */
function staleFromOf(e: Engagement, last: string | null): string | null {
  if (e.outcome !== null) return null;
  const from = last ?? (isValidDate(e.started) ? e.started : null);
  return from === null ? null : addDays(from, STALE_DAYS + 1);
}

const engagementLabel = (e: Engagement): string => `${e.fund} · ${e.outcome ?? e.stage ?? '线索'}`;
const byStart = (a: Engagement, b: Engagement): number => a.started.localeCompare(b.started) || a.id.localeCompare(b.id);

/** 算出每条跟进与每个项目的「最近一次」和超期起算日。 */
export function deriveActivity(vault: VaultFiles): Activity {
  const facts = activityFacts(vault);
  const es = listEngagements(vault);
  const engLast = new Map<string, string>();
  const dealLast = new Map<string, string>();
  for (const f of facts) {
    dealLast.set(f.dealId, later(dealLast.get(f.dealId) ?? null, f.day));
    if (f.engagementId !== null) engLast.set(f.engagementId, later(engLast.get(f.engagementId) ?? null, f.day));
  }
  const engagements = new Map<string, EngagementActivity>();
  for (const e of es) {
    const lastActivity = engLast.get(e.id) ?? null;
    engagements.set(e.id, { lastActivity, staleFrom: staleFromOf(e, lastActivity) });
  }
  const deals = new Map<string, DealActivity>();
  for (const d of listDeals(vault)) {
    const mine = es.filter(e => e.dealId === d.id);
    const labels = engagementLabels(mine);
    let staleFrom: string | null = null;
    let staleNext: string | null = null;
    for (const e of [...mine].sort(byStart)) {
      const s = engagements.get(e.id)?.staleFrom ?? null;
      if (s !== null && (staleFrom === null || s < staleFrom)) { staleFrom = s; staleNext = labels[e.id] ?? engagementLabel(e); }
    }
    deals.set(d.id, { lastActivity: dealLast.get(d.id) ?? null, staleFrom, staleNext });
  }
  return { engagements, deals };
}

/** 超期起算日已到(含当天)即超期。today 由调用方给(本地日历的 YYYY-MM-DD)。 */
export const isStale = (staleFrom: string | null, today: string): boolean => staleFrom !== null && staleFrom <= today;

const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export interface StaleEngagement { engagement: Engagement; lastActivity: string | null; staleFrom: string; staleDays: number }

/** 超期未动的跟进,最久没动的排最前。 */
export function staleEngagements(vault: VaultFiles, today: string): StaleEngagement[] {
  const a = deriveActivity(vault);
  const out: StaleEngagement[] = [];
  for (const e of listEngagements(vault)) {
    const x = a.engagements.get(e.id);
    if (!x || !isStale(x.staleFrom, today)) continue;
    const since = x.lastActivity ?? e.started;
    out.push({ engagement: e, lastActivity: x.lastActivity, staleFrom: x.staleFrom!, staleDays: daysBetween(since, today) });
  }
  return out.sort((p, q) => p.staleFrom.localeCompare(q.staleFrom) || p.engagement.id.localeCompare(q.engagement.id));
}

export interface DealStatusItem { engagementId: string; label: string; stale: boolean; /** 超期的已多少天没动;不超期为 null */ staleDays: number | null }
export interface DealStatus { deal: Deal; lastActivity: string | null; items: DealStatusItem[]; /** 没有任何跟进:「未接触」 */ untouched: boolean }

/** 每个项目的并行状态:每条跟进一项(按开始日期),标出哪条超期;没有跟进的是「未接触」。 */
export function dealStatuses(vault: VaultFiles, today: string): DealStatus[] {
  const a = deriveActivity(vault);
  const es = listEngagements(vault);
  return listDeals(vault).map(deal => {
    const mine = es.filter(e => e.dealId === deal.id).sort(byStart);
    const labels = engagementLabels(mine);
    const items = mine.map(e => {
      const x = a.engagements.get(e.id)!;
      const stale = isStale(x.staleFrom, today);
      return { engagementId: e.id, label: labels[e.id] ?? engagementLabel(e), stale, staleDays: stale ? daysBetween(x.lastActivity ?? e.started, today) : null };
    });
    return { deal, lastActivity: a.deals.get(deal.id)?.lastActivity ?? null, items, untouched: mine.length === 0 };
  });
}

// ───── 写到笔记上的派生属性(Base 视图要读它们;随时可由事件重建) ─────

/** 跟进笔记上的派生属性:所属项目的链接(看板卡片上显示项目名用)、最近一次、超期起算日。 */
export const ENGAGEMENT_DERIVED_KEYS = ['deal', 'last_activity', 'stale_from'] as const;
/** 项目笔记上的派生属性:最近一次、名下最早的超期起算日与那条跟进的显示名。 */
export const DEAL_DERIVED_KEYS = ['last_activity', 'stale_from', 'stale_next'] as const;

const linkTo = (deal: Deal): string => `[[${deal.path.replace(/\.md$/, '')}]]`;

/**
 * 只处理一部分笔记:dealIds 里的项目笔记,engagementIds 里的跟进笔记(没给 engagementIds 时为这些项目名下的全部跟进)。
 * 不给 scope 就是全部(重建)。
 */
export interface ActivityScope { dealIds: ReadonlySet<string>; engagementIds?: ReadonlySet<string> }

/** 每篇笔记应有的派生属性值(路径 → 键 → 值)。 */
export function derivedFields(vault: VaultFiles, scope?: ActivityScope): Map<string, Frontmatter> {
  const a = deriveActivity(vault);
  const deals = listDeals(vault);
  const out = new Map<string, Frontmatter>();
  for (const e of listEngagements(vault)) {
    if (scope && (scope.engagementIds ? !scope.engagementIds.has(e.id) : !scope.dealIds.has(e.dealId))) continue;
    const d = deals.find(x => x.id === e.dealId);
    const x = a.engagements.get(e.id)!;
    out.set(e.path, { deal: d ? linkTo(d) : null, last_activity: x.lastActivity, stale_from: x.staleFrom });
  }
  for (const d of deals) {
    if (scope && !scope.dealIds.has(d.id)) continue;
    const x = a.deals.get(d.id)!;
    out.set(d.path, { last_activity: x.lastActivity, stale_from: x.staleFrom, stale_next: x.staleNext });
  }
  return out;
}

const normValue = (v: unknown): unknown => (typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : (v ?? null));

export interface ActivityPlan { edits: NoteEdit[]; /** 无法安全修改的笔记(如混用两种换行),没改,留给用户处理 */ skipped: string[] }

/**
 * 让笔记上的派生属性跟上事件:只列出值不同的键,只改这几个键,其余字节原样。
 * scope:只处理这些项目与跟进(保存周报时只动它涉及的);不给就处理全部(重建)。
 * 改不了的笔记(混用换行、frontmatter 没闭合)跳过并报告,不让一篇坏笔记挡住整批。
 */
export function activityPlan(vault: VaultFiles, scope?: ActivityScope): ActivityPlan {
  const edits: NoteEdit[] = [];
  const skipped: string[] = [];
  for (const [path, want] of derivedFields(vault, scope)) {
    const content = vault.get(path);
    if (content === undefined) continue;
    const { data } = parseFrontmatter(content);
    const patches = Object.entries(want)
      .filter(([k, v]) => normValue(data[k]) !== normValue(v))
      .map(([key, value]) => ({ key, value: value as Value }));
    if (patches.length === 0) continue;
    const edit: NoteEdit = { path, guards: [], patches };
    try { applyNoteEdit(content, edit); } catch { skipped.push(path); continue; }
    edits.push(edit);
  }
  return { edits, skipped };
}

export const activityEdits = (vault: VaultFiles, scope?: ActivityScope): NoteEdit[] => activityPlan(vault, scope).edits;

/**
 * 新建跟进,并把派生属性一并算好:新跟进笔记直接带上项目链接与超期起算日(起始日 + 31 天),
 * 项目笔记除了并行摘要再补上它的派生属性。仍然只改项目笔记上列出的那几个键。
 */
export function createEngagementWithActivity(
  vault: VaultFiles, input: NewEngagementInput, random: () => string, today: string,
): ReturnType<typeof createEngagement> {
  const r = createEngagement(vault, input, random, today);
  const after = new Map(vault);
  for (const w of r.writes) after.set(w.path, w.content);
  for (const p of r.patches) after.set(p.path, setFrontmatterKey(after.get(p.path) ?? '', p.key, p.value));
  const writes = r.writes.map(w => ({ ...w }));
  const patches: FieldPatch[] = [...r.patches];
  for (const e of activityPlan(after, { dealIds: new Set([r.engagement.dealId]), engagementIds: new Set([r.engagement.id]) }).edits) {
    const w = writes.find(x => x.path === e.path);
    if (w) { w.content = applyNoteEdit(w.content, e); continue; }
    for (const p of e.patches) patches.push({ path: e.path, key: p.key, value: p.value });
  }
  return { engagement: r.engagement, writes, patches };
}
