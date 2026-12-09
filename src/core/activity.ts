import { frontmatterKeyState, parseFrontmatter, type Frontmatter, type Value } from './frontmatter';
import { FOLDERS } from './paths';
import { listDeals, type Deal } from './deals';
import { createEngagement, engagementLabels, listEngagements, summarize, type Engagement, type NewEngagementInput } from './engagements';
import { applyNoteEdit, type NoteEdit } from './stages';
import { addDays, isValidDate } from './weeks';
import type { VaultFiles, Write } from './bases';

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
 * - 事件的 deal_id 与它指向的跟进所属项目对不上时,不刷新该跟进的计时(仍算进事件自己所属项目的「最近一次」),并报告出来。
 * - 同一个 engagement_id 出现在几篇跟进笔记里(同步冲突副本)时,派生值按笔记路径各算各的,互不覆盖。
 */
export const STALE_DAYS = 30;
const ACTIVITY_TYPES = new Set(['进展', '决策']);

export interface EngagementActivity { lastActivity: string | null; staleFrom: string | null }
export interface DealActivity {
  lastActivity: string | null;
  /** 名下进行中的跟进里最早的超期起算日 */ staleFrom: string | null;
  /** 最早超期的那条跟进的显示名(「基金 · 阶段」) */ staleNext: string | null;
}
/** 事件指向一条跟进,但事件的 deal_id 与这条跟进所属的项目对不上:不刷新该跟进的计时。 */
export interface AttributionConflict { eventPath: string; engagementId: string; eventDealId: string; /** 这个 engagement_id 的跟进笔记所属的项目 */ engagementDealIds: string[] }
export interface Activity {
  /** 按跟进 ID(同 ID 有几篇笔记时取路径排序的第一篇;要逐篇看用 byPath) */ engagements: Map<string, EngagementActivity>;
  /** 按跟进笔记路径 */ byPath: Map<string, EngagementActivity>;
  deals: Map<string, DealActivity>;
  conflicts: AttributionConflict[];
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const later = (a: string | null, b: string): string => (a === null || b > a ? b : a);

interface Fact { path: string; dealId: string; engagementId: string | null; day: string }

/** 事件目录里的进展与决策(day 有效的才算;无效的日期不猜)。 */
function activityFacts(vault: VaultFiles): Fact[] {
  const out: Fact[] = [];
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.events}/`) || !path.endsWith('.md')) continue;
    const { data } = parseFrontmatter(content);
    const dealId = str(data.deal_id), type = str(data.type), day = str(data.day);
    if (dealId === null || type === null || !ACTIVITY_TYPES.has(type) || day === null || !isValidDate(day)) continue;
    out.push({ path, dealId, engagementId: str(data.engagement_id), day });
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
const byStart = (a: Engagement, b: Engagement): number => a.started.localeCompare(b.started) || a.id.localeCompare(b.id) || a.path.localeCompare(b.path);

function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const t of items) { const k = key(t); const list = m.get(k); if (list) list.push(t); else m.set(k, [t]); }
  return m;
}

/** 算出每条跟进(按笔记)与每个项目的「最近一次」和超期起算日。 */
export function deriveActivity(vault: VaultFiles): Activity {
  const facts = activityFacts(vault);
  const es = listEngagements(vault).sort((a, b) => a.path.localeCompare(b.path));
  const esById = groupBy(es, e => e.id);
  const engLast = new Map<string, string>(); // 笔记路径 → 最近一次
  const dealLast = new Map<string, string>();
  const conflicts: AttributionConflict[] = [];
  for (const f of facts) {
    dealLast.set(f.dealId, later(dealLast.get(f.dealId) ?? null, f.day));
    if (f.engagementId === null) continue;
    const targets = esById.get(f.engagementId) ?? [];
    const mine = targets.filter(e => e.dealId === f.dealId);
    if (targets.length > 0 && mine.length === 0) conflicts.push({ eventPath: f.path, engagementId: f.engagementId, eventDealId: f.dealId, engagementDealIds: [...new Set(targets.map(e => e.dealId))] });
    for (const e of mine) engLast.set(e.path, later(engLast.get(e.path) ?? null, f.day));
  }
  const byPath = new Map<string, EngagementActivity>();
  const engagements = new Map<string, EngagementActivity>();
  for (const e of es) {
    const lastActivity = engLast.get(e.path) ?? null;
    const x = { lastActivity, staleFrom: staleFromOf(e, lastActivity) };
    byPath.set(e.path, x);
    if (!engagements.has(e.id)) engagements.set(e.id, x);
  }
  const esByDeal = groupBy(es, e => e.dealId);
  const deals = new Map<string, DealActivity>();
  for (const d of listDeals(vault)) {
    const mine = [...(esByDeal.get(d.id) ?? [])].sort(byStart);
    const labels = engagementLabels(mine);
    let staleFrom: string | null = null;
    let staleNext: string | null = null;
    for (const e of mine) {
      const s = byPath.get(e.path)?.staleFrom ?? null;
      if (s !== null && (staleFrom === null || s < staleFrom)) { staleFrom = s; staleNext = labels[e.id] ?? engagementLabel(e); }
    }
    deals.set(d.id, { lastActivity: dealLast.get(d.id) ?? null, staleFrom, staleNext });
  }
  return { engagements, byPath, deals, conflicts };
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
    const x = a.byPath.get(e.path);
    if (!x || !isStale(x.staleFrom, today)) continue;
    const since = x.lastActivity ?? e.started;
    out.push({ engagement: e, lastActivity: x.lastActivity, staleFrom: x.staleFrom!, staleDays: daysBetween(since, today) });
  }
  return out.sort((p, q) => p.staleFrom.localeCompare(q.staleFrom) || p.engagement.id.localeCompare(q.engagement.id) || p.engagement.path.localeCompare(q.engagement.path));
}

export interface DealStatusItem { engagementId: string; label: string; stale: boolean; /** 超期的已多少天没动;不超期为 null */ staleDays: number | null }
export interface DealStatus { deal: Deal; lastActivity: string | null; items: DealStatusItem[]; /** 没有任何跟进:「未接触」 */ untouched: boolean }

/** 每个项目的并行状态:每条跟进一项(按开始日期),标出哪条超期;没有跟进的是「未接触」。 */
export function dealStatuses(vault: VaultFiles, today: string): DealStatus[] {
  const a = deriveActivity(vault);
  const esByDeal = groupBy(listEngagements(vault), e => e.dealId);
  return listDeals(vault).map(deal => {
    const mine = [...(esByDeal.get(deal.id) ?? [])].sort(byStart);
    const labels = engagementLabels(mine);
    const items = mine.map(e => {
      const x = a.byPath.get(e.path)!;
      const stale = isStale(x.staleFrom, today);
      return { engagementId: e.id, label: labels[e.id] ?? engagementLabel(e), stale, staleDays: stale ? daysBetween(x.lastActivity ?? e.started, today) : null };
    });
    return { deal, lastActivity: a.deals.get(deal.id)?.lastActivity ?? null, items, untouched: mine.length === 0 };
  });
}

// ───── 写到笔记上的派生属性(Base 视图要读它们;随时可由事件重建) ─────

/** 跟进笔记上的派生属性:所属项目的链接(看板卡片上显示项目名用)、最近一次、超期起算日。 */
export const ENGAGEMENT_DERIVED_KEYS = ['deal', 'last_activity', 'stale_from'] as const;
/** 项目笔记上的派生属性:并行摘要、最近一次、名下最早的超期起算日与那条跟进的显示名。 */
export const DEAL_DERIVED_KEYS = ['engagement_summary', 'last_activity', 'stale_from', 'stale_next'] as const;

const linkTo = (deal: Deal): string => `[[${deal.path.replace(/\.md$/, '')}]]`;

/**
 * 只处理一部分笔记:dealIds 里的项目笔记,engagementIds 里的跟进笔记(没给 engagementIds 时为这些项目名下的全部跟进)。
 * 不给 scope 就是全部(重建)。
 */
export interface ActivityScope { dealIds: ReadonlySet<string>; engagementIds?: ReadonlySet<string> }

/** 每篇笔记应有的派生属性值(路径 → 键 → 值)。 */
export function derivedFields(vault: VaultFiles, scope?: ActivityScope, a: Activity = deriveActivity(vault)): Map<string, Frontmatter> {
  const deals = listDeals(vault);
  const dealById = new Map(deals.map(d => [d.id, d] as const));
  const es = listEngagements(vault);
  const out = new Map<string, Frontmatter>();
  for (const e of es) {
    if (scope && (scope.engagementIds ? !scope.engagementIds.has(e.id) : !scope.dealIds.has(e.dealId))) continue;
    const d = dealById.get(e.dealId);
    const x = a.byPath.get(e.path)!;
    out.set(e.path, { deal: d ? linkTo(d) : null, last_activity: x.lastActivity, stale_from: x.staleFrom });
  }
  const esByDeal = groupBy(es, e => e.dealId);
  for (const d of deals) {
    if (scope && !scope.dealIds.has(d.id)) continue;
    const x = a.deals.get(d.id)!;
    out.set(d.path, { engagement_summary: summarize(esByDeal.get(d.id) ?? []), last_activity: x.lastActivity, stale_from: x.staleFrom, stale_next: x.staleNext });
  }
  return out;
}

// ───── 哪些已有的值算「插件写的」:只有它们可以被覆盖 ─────

const isEmptyValue = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
const isDateValue = (v: unknown): boolean => isEmptyValue(v) || (typeof v === 'string' && isValidDate(v.trim()));
/**
 * 已有值的格式符合插件写出的格式才算插件的,可以覆盖;否则这是用户自己的同名属性(或块写法 `key: |` 等),跳过该键并报告,不改文件。
 */
const PLUGIN_SHAPED: Record<string, (v: unknown) => boolean> = {
  last_activity: isDateValue,
  stale_from: isDateValue,
  deal: v => isEmptyValue(v) || (typeof v === 'string' && /^\[\[[^[\]\n]+\]\]$/.test(v.trim())),
  stale_next: v => isEmptyValue(v) || (typeof v === 'string' && v.includes(' · ') && !v.includes('\n')),
  engagement_summary: v => isEmptyValue(v) || (Array.isArray(v) && v.every(x => typeof x === 'string' && x.includes(' · '))),
};

/** `[[项目/甲]]`、`[[甲]]`、`[[项目/甲.md|甲]]` 都指向同一篇项目笔记:Obsidian 改名后可能改写成最短路径,不必反复回写。 */
function linkTarget(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = /^\[\[([^[\]\n]+)\]\]$/.exec(v.trim());
  if (!m) return null;
  return m[1]!.split('|')[0]!.split('#')[0]!.trim().replace(/\.md$/, '');
}
function sameLink(current: unknown, want: Value): boolean {
  const a = linkTarget(current), b = linkTarget(want);
  if (a === null || b === null) return isEmptyValue(current) && isEmptyValue(want);
  return a === b || a === b.replace(/^.*\//, '');
}

const normValue = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.length === 0 ? null : JSON.stringify(v);
  return typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : (v ?? null);
};
const sameDerived = (key: string, current: unknown, want: Value): boolean =>
  key === 'deal' ? sameLink(current, want) : normValue(current) === normValue(want);

/** 已有的同名属性不是插件写的、或写法无法安全定位:这个键跳过,不改文件。 */
export interface KeyConflict { path: string; key: string; reason: string }
export interface ActivityPlan {
  edits: NoteEdit[];
  /** 整篇无法安全修改的笔记(混用两种换行、frontmatter 没闭合),没改 */ skipped: string[];
  /** 单个键跳过 */ conflicts: KeyConflict[];
  /** 事件与跟进的项目对不上,没有刷新该跟进的计时 */ attribution: AttributionConflict[];
}

/**
 * 让笔记上的派生属性跟上事件:只列出值不同的键,只改这几个键,其余字节原样;每个被改的键都带守卫(值仍是这次看到的),
 * 期间被别处改过就整批取消。scope:只处理这些项目与跟进(保存时只动它涉及的);不给就处理全部(重建)。
 */
export function activityPlan(vault: VaultFiles, scope?: ActivityScope): ActivityPlan {
  const edits: NoteEdit[] = [];
  const skipped: string[] = [];
  const conflicts: KeyConflict[] = [];
  const a = deriveActivity(vault); // 只解析一次全库:派生值与归属冲突都取自它(审计 r2 M3)
  for (const [path, want] of derivedFields(vault, scope, a)) {
    const content = vault.get(path);
    if (content === undefined) continue;
    // 整篇不是简单属性区(isSimplePropertyArea,审计 r3)时任何键都不写
    if (frontmatterKeyState(content, '\u0000') === 'unsafe') {
      if (Object.entries(want).some(([k, v]) => !sameDerived(k, parseFrontmatter(content).data[k], v))) skipped.push(path);
      continue;
    }
    const { data } = parseFrontmatter(content);
    const patches: NoteEdit['patches'] = [];
    const guards: NoteEdit['guards'] = [];
    for (const [key, value] of Object.entries(want)) {
      if (sameDerived(key, data[key], value)) continue;
      if (frontmatterKeyState(content, key) === 'unsafe') { conflicts.push({ path, key, reason: '这个属性的写法插件无法安全定位(重复的键、冒号前有空格、写成多行的 [ … ] 等)' }); continue; }
      if (!(PLUGIN_SHAPED[key] ?? isEmptyValue)(data[key])) { conflicts.push({ path, key, reason: '已有同名属性,但它的值不是插件写的格式' }); continue; }
      patches.push({ key, value });
      guards.push({ key, equals: (data[key] ?? null) as Value });
    }
    if (patches.length === 0) continue;
    const edit: NoteEdit = { path, guards, patches };
    try { applyNoteEdit(content, edit); } catch { skipped.push(path); continue; }
    edits.push(edit);
  }
  // 给了 scope(保存时)只报涉及它的归属冲突:事件写的项目、跟进所属的项目或这条跟进在 scope 里;全库重建报全部(审计 r2 low)
  const inScope = (c: AttributionConflict): boolean => !scope
    || scope.dealIds.has(c.eventDealId) || c.engagementDealIds.some(d => scope.dealIds.has(d)) || (scope.engagementIds?.has(c.engagementId) ?? false);
  return { edits, skipped, conflicts, attribution: a.conflicts.filter(inScope) };
}

export const activityEdits = (vault: VaultFiles, scope?: ActivityScope): NoteEdit[] => activityPlan(vault, scope).edits;

/** 计划里需要告诉用户的事(跳过的笔记、跳过的键、对不上的归属),一条一句;没有就是空数组。 */
export function describeActivityProblems(p: Pick<ActivityPlan, 'skipped' | 'conflicts' | 'attribution'>, max = 3): string[] {
  const out: string[] = [];
  const list = (xs: string[]): string => xs.slice(0, max).join('、') + (xs.length > max ? ` 等 ${xs.length} 处` : '');
  if (p.skipped.length > 0) out.push(`有 ${p.skipped.length} 篇笔记的属性区写法插件不能安全修改(例如带注释或嵌套的属性、块文字、混用两种换行),「最近一次」等派生值没有更新:${list(p.skipped)};请在 Obsidian 里把属性区改成简单写法,或直接改这些属性。`);
  if (p.conflicts.length > 0) out.push(`有 ${p.conflicts.length} 个属性已被你自己使用或写法无法安全定位,插件没有改它们:${list(p.conflicts.map(c => `${c.path} 的 ${c.key}`))}。`);
  if (p.attribution.length > 0) out.push(`有 ${p.attribution.length} 条事件指向的跟进属于别的项目,没有计入该跟进的计时:${list(p.attribution.map(c => c.eventPath))}。`);
  return out;
}

/**
 * 新建跟进,并把派生属性一并算好:新跟进笔记直接带上项目链接与超期起算日(起始日 + 31 天),
 * 项目笔记的并行摘要与派生属性都由 activityPlan 生成:与重建同一套归属检查(用户自己的同名属性、无法安全定位的写法跳过并在
 * warnings 里说明,不写重复键),每个键带守卫——调用方用 applyNoteEdit 写,读与写之间被改过就不覆盖(审计 r2 M1)。
 * vault 必须包含事件目录,否则会把项目的「最近一次」算成空。
 */
export function createEngagementWithActivity(
  vault: VaultFiles, input: NewEngagementInput, random: () => string, today: string,
): { engagement: Engagement; writes: Write[]; edits: NoteEdit[]; dealPath: string; warnings: string[] } {
  const r = createEngagement(vault, input, random, today);
  const after = new Map(vault);
  for (const w of r.writes) after.set(w.path, w.content);
  const writes = r.writes.map(w => ({ ...w }));
  const edits: NoteEdit[] = [];
  const plan = activityPlan(after, { dealIds: new Set([r.engagement.dealId]), engagementIds: new Set([r.engagement.id]) });
  for (const e of plan.edits) {
    const w = writes.find(x => x.path === e.path);
    if (w) w.content = applyNoteEdit(w.content, e); else edits.push(e);
  }
  return { engagement: r.engagement, writes, edits, dealPath: r.patches[0]!.path, warnings: describeActivityProblems(plan) };
}
