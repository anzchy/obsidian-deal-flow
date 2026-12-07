import { parseFrontmatter, setFrontmatterKey, type Frontmatter, type Value } from './frontmatter';
import { FOLDERS } from './paths';
import { listEngagements, summarize, type Engagement, type FieldPatch } from './engagements';
import { dealSuggestionLabels, listDeals, type Deal } from './deals';
import type { VaultFiles } from './bases';

/** 阶段依次为:线索、初聊、深入、立项、尽调、投决(见 GLOSSARY)。 */
export const STAGES = ['线索', '初聊', '深入', '立项', '尽调', '投决'] as const;
export const OUTCOMES = ['已投', '放弃', '观察池'] as const;
export type Outcome = typeof OUTCOMES[number];

/** 用户想做的阶段变化:要么换到某个阶段(推进或回退),要么给出结局;二者只能有一个。reason 为回退原因或放弃原因。 */
export interface StageChangeInput { toStage?: string; outcome?: string; reason?: string }

export type StageChangeKind = 'advance' | 'regress' | 'outcome';
/** 校验通过后的阶段变化:from 是变化前的阶段。 */
export interface StageChange {
  kind: StageChangeKind; from: string; toStage: string | null; outcome: Outcome | null; reason: string;
}

const stageIndex = (s: string | null): number => (s === null ? -1 : (STAGES as readonly string[]).indexOf(s));
const isOutcome = (s: string): s is Outcome => (OUTCOMES as readonly string[]).includes(s);

/**
 * 校验一次阶段变化:返回通过后的变化,或还差什么。规则(GLOSSARY「阶段」「结局」):
 * 推进只能前进一步,跳级被拒;回退必须填原因;结局后不再有阶段、也不再变化;放弃必须填放弃原因。
 */
export function resolveStageChange(e: Pick<Engagement, 'stage' | 'outcome'>, input: StageChangeInput): { change: StageChange } | { problem: string } {
  if (e.outcome !== null) return { problem: `这条跟进已经有结局(${e.outcome}),不能再改阶段或结局;同一家公司再来请新开一条跟进` };
  const from = e.stage ?? '';
  if (stageIndex(from) === -1) return { problem: `这条跟进的当前阶段「${from || '空'}」无法识别,请先修好它` };
  const reason = (input.reason ?? '').trim().replace(/\s*\n\s*/g, ' ');
  const wantsOutcome = (input.outcome ?? '') !== '';
  const wantsStage = (input.toStage ?? '') !== '';
  if (wantsOutcome && wantsStage) return { problem: '阶段变化和结局不能同时选' };
  if (!wantsOutcome && !wantsStage) return { problem: '请选阶段变化或结局' };
  if (wantsOutcome) {
    const o = input.outcome!;
    if (!isOutcome(o)) return { problem: `结局「${o}」无效,只能是 ${OUTCOMES.join('、')}` };
    if (o === '放弃' && reason === '') return { problem: '放弃必须填放弃原因' };
    return { change: { kind: 'outcome', from, toStage: null, outcome: o, reason } };
  }
  const to = input.toStage!;
  const ti = stageIndex(to), fi = stageIndex(from);
  if (ti === -1) return { problem: `阶段「${to}」无效,只能是 ${STAGES.join('、')}` };
  if (ti === fi) return { problem: `已经在「${from}」,不需要变化` };
  if (ti === fi + 1) return { change: { kind: 'advance', from, toStage: to, outcome: null, reason } };
  if (ti > fi) return { problem: `不能跳级:「${from}」下一步只能到「${STAGES[fi + 1] ?? ''}」` };
  if (reason === '') return { problem: '回退必须填回退原因' };
  return { change: { kind: 'regress', from, toStage: to, outcome: null, reason } };
}

/** 下拉里供选择的选项(推进只给下一步;回退给所有更早的阶段;结局给三种)。value 配合 parseStageChoice 使用。 */
export interface StageOption { value: string; label: string; needsReason: boolean; reasonRequired: boolean }
export function stageOptions(e: Pick<Engagement, 'stage' | 'outcome'>): StageOption[] {
  if (e.outcome !== null) return [];
  const fi = stageIndex(e.stage);
  if (fi === -1) return [];
  const out: StageOption[] = [];
  const next = STAGES[fi + 1];
  if (next) out.push({ value: `to:${next}`, label: `推进到「${next}」`, needsReason: false, reasonRequired: false });
  for (let i = fi - 1; i >= 0; i--) out.push({ value: `to:${STAGES[i]}`, label: `回退到「${STAGES[i]}」`, needsReason: true, reasonRequired: true });
  for (const o of OUTCOMES) out.push({ value: `out:${o}`, label: `结局:${o}`, needsReason: true, reasonRequired: o === '放弃' });
  return out;
}

/** 把下拉的值与原因转成 StageChangeInput;值为空表示「无阶段变化」,返回 null。 */
export function parseStageChoice(value: string, reason: string): StageChangeInput | null {
  if (value.startsWith('to:')) return { toStage: value.slice(3), reason };
  if (value.startsWith('out:')) return { outcome: value.slice(4), reason };
  return null;
}

/**
 * 「更改跟进阶段」弹窗里的跟进选项:只列进行中的(没有结局的),显示「项目 · 基金 · 当前阶段」;
 * 同一项目同基金同阶段有几条时,追加开始日期与短 ID,保证任意两条的标签都不同。
 */
export function stageTargetLabels(deals: readonly Deal[], es: readonly Engagement[]): Array<{ engagement: Engagement; label: string }> {
  const dl = dealSuggestionLabels(deals, es);
  const live = es.filter(e => e.outcome === null && deals.some(d => d.id === e.dealId))
    .sort((a, b) => (dl[a.dealId] ?? '').localeCompare(dl[b.dealId] ?? '') || a.started.localeCompare(b.started) || a.id.localeCompare(b.id));
  const base = (e: Engagement): string => `${dl[e.dealId] ?? e.dealId} · ${e.fund} · ${e.stage ?? '?'}`;
  const count = new Map<string, number>();
  for (const e of live) count.set(base(e), (count.get(base(e)) ?? 0) + 1);
  return live.map(e => ({ engagement: e, label: (count.get(base(e)) ?? 0) > 1 ? `${base(e)} · ${e.started} · ${e.id.replace(/^eng-/, '')}` : base(e) }));
}

/** 决策事件上记录阶段变化的几个属性。只有带阶段变化或结局的事件才有这些键(普通事件的内容不变)。 */
export function stageEventFields(c: StageChange): Frontmatter {
  return { stage_from: c.from, stage_to: c.toStage, outcome: c.outcome, reason: c.reason === '' ? null : c.reason };
}

/** 事件正文的默认一句话(没有人写内容时用)。 */
export function describeStageChange(c: StageChange): string {
  const why = c.reason === '' ? '' : `(原因:${c.reason})`;
  if (c.kind === 'advance') return `阶段由「${c.from}」推进到「${c.toStage}」${why}`;
  if (c.kind === 'regress') return `阶段由「${c.from}」回退到「${c.toStage}」${why}`;
  return `结局:${c.outcome}${why}`;
}

/**
 * 编辑周报时**不可删除、不可修改**的事件(只表示这一点,不表示「这条事件发生过阶段变化」——那是 isLockedEvent)。
 * 规则:stage_from、stage_to、outcome、reason 四个键里任何一个有值就受保护。阶段变化决策写入时总会带这四个键;
 * 属性被手工改坏、只剩其中一两个的,也可能原本记录过阶段变化,宁可锁住,不在周报编辑里删除或改写它。
 * 「有值」:非空白的文字、非空的列表、布尔值 true(都不是插件会写的形状,说明被手改过,一律从严锁住);
 * null、缺失、空白文字、空列表、false 算没有值。普通记录不会带这四个键,所以只带 reason 的也锁(从严)。
 */
export function isProtectedEvent(data: Frontmatter): boolean {
  const has = (v: unknown): boolean =>
    (typeof v === 'string' && v.trim() !== '') || (Array.isArray(v) && v.length > 0) || v === true;
  return has(data.stage_from) || has(data.stage_to) || has(data.outcome) || has(data.reason);
}

/** 已记录阶段变化或结局的事件(有 stage_to 或 outcome):是阶段历史上的一条边;不可被删除,只能用新事件更正。 */
export function isLockedEvent(data: Frontmatter): boolean {
  const has = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';
  return has(data.stage_to) || has(data.outcome);
}

/** 要写进跟进笔记的属性改动(只改 stage、outcome、drop_reason 三个键;其余原样)。 */
export function engagementPatches(path: string, c: StageChange): FieldPatch[] {
  if (c.kind === 'outcome') {
    return [
      { path, key: 'stage', value: null },
      { path, key: 'outcome', value: c.outcome },
      { path, key: 'drop_reason', value: c.outcome === '放弃' ? c.reason : null },
    ];
  }
  return [{ path, key: 'stage', value: c.toStage }];
}

/** 应用这次变化后该项目的并行摘要(项目笔记上的 engagement_summary,派生数据)。 */
export function summaryAfter(all: readonly Engagement[], e: Engagement, c: StageChange): string[] {
  const updated: Engagement = { ...e, stage: c.kind === 'outcome' ? null : c.toStage, outcome: c.kind === 'outcome' ? c.outcome : null };
  return summarize(all.filter(x => x.dealId === e.dealId).map(x => (x.id === e.id ? updated : x)));
}

/**
 * 对一篇已有笔记的修改:只改 patches 里列出的属性,其余字节原样。guards 是修改前笔记上必须仍然成立的属性值
 * (例如跟进的阶段仍是构建时看到的那个),不成立说明期间被别处改过,整次保存取消,绝不拿旧快照覆盖。
 */
export interface NoteEdit {
  path: string; guards: Array<{ key: string; equals: Value }>; patches: Array<{ key: string; value: Value }>;
  /** 要求笔记此刻逐字节等于这份原文(用户确认时看到的那一份);比逐个字段的守卫更强,任何字段变了都会取消 */
  exact?: string;
  /**
   * 写入器在「写任何东西之前」('before-write')和「标记提交之前」('before-commit')各调用一次:重新验证这次修改所依据的整体前提
   * (写前:弹窗里看到的候选与现在完全一致;提交前:笔记就是写出来的样子、被吸收的事件集合没变、没有新增冲突副本),不成立就抛错、整批取消并回滚。只靠重读快照里的路径,发现不了同步新增的冲突副本,所以由调用方给出完整的重新验证。
   */
  revalidate?: (phase: 'before-write' | 'before-commit') => Promise<void>;
  /** 在写入提交标记的那次写入里(同步、最后一刻)再检查一次;抛错就取消并回滚 */
  lastCheck?: () => void;
  /** 写入器在调用 vault.process 写这篇笔记的前后各通知一次('start' / 'end'):监听器只在这一小段里把它的修改事件算作我们自己的 */
  onWrite?: (phase: 'start' | 'end') => void;
}

// 空串、空白与 null 视为同一个「空」,与 listEngagements 一致;列表按内容比较(空列表也算「空」),供派生属性(并行摘要)的守卫用
const normValue = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.length === 0 ? null : `\u0000list:${JSON.stringify(v)}`;
  return typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : (v ?? null);
};
const sameValue = (a: unknown, b: Value): boolean => normValue(a) === normValue(b);

/** 应用一次笔记修改:先核对 guards,再逐个改属性。guards 不成立时抛错(消息可直接给用户看)。 */
export function applyNoteEdit(content: string, edit: NoteEdit): string {
  if (edit.exact !== undefined && content !== edit.exact) throw new Error(`「${edit.path}」在你确认之后被改动过(内容和你看到的不一样),为避免覆盖,已取消。请重新打开后再试。`);
  const { data } = parseFrontmatter(content);
  for (const g of edit.guards) {
    if (!sameValue(data[g.key], g.equals)) throw new Error(`「${edit.path}」在你操作期间被改动过(${g.key} 已经不是「${String(g.equals ?? '空')}」),为避免覆盖,已取消。请重新打开后再试。`);
  }
  return edit.patches.reduce((c, p) => setFrontmatterKey(c, p.key, p.value), content);
}

/** 一次阶段变化需要改的两篇笔记:跟进(阶段/结局/放弃原因)与项目(并行摘要,派生数据)。guards 保证跟进仍是构建时看到的状态。 */
export function stageChangeEdits(all: readonly Engagement[], e: Engagement, c: StageChange, dealPath: string): NoteEdit[] {
  return [
    {
      path: e.path,
      guards: [{ key: 'stage', equals: e.stage }, { key: 'outcome', equals: e.outcome }],
      patches: engagementPatches(e.path, c).map(({ key, value }) => ({ key, value })),
    },
    { path: dealPath, guards: [], patches: [{ key: 'engagement_summary', value: summaryAfter(all, e, c) }] },
  ];
}

// ───── 一致性检查:发现绕过校验的手工改动 ─────

/** baselinable:问题只是「事件历史解释不了当前状态」(可以由用户确认现状作为起点);数据本身非法(互斥、未知取值、项目不存在…)时为 false */
export interface StageViolation { engagementId: string; path: string; problems: string[]; baselinable: boolean }

/** 状态的统一写法:进行中是阶段名,有结局是「结局:X」。`stage_baseline` 也用这种写法。 */
export const stateLabel = (stage: string | null, outcome: string | null): string => (outcome !== null ? `结局:${outcome}` : stage ?? '');
const validState = (s: string): boolean => stageIndex(s) !== -1 || (s.startsWith('结局:') && isOutcome(s.slice(3)));

const strOf = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

/** 整个事件目录里出现不止一次的 event_id。 */
function duplicatedEventIds(vault: VaultFiles): Set<string> {
  const count = new Map<string, number>();
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.events}/`) || !path.endsWith('.md')) continue;
    const id = strOf(parseFrontmatter(content).data.event_id);
    if (id !== null) count.set(id, (count.get(id) ?? 0) + 1);
  }
  return new Set([...count].filter(([, n]) => n > 1).map(([id]) => id));
}

/** 一条跟进关联的决策事件(带阶段变化或结局的)的 [路径, 原文](按路径排序),以及其中有没有与别的事件重复的 ID。 */
export function relatedEventsOf(vault: VaultFiles, engagementId: string): { texts: Array<[string, string]>; duplicated: boolean } {
  const mine = lockedEvents(vault).get(engagementId) ?? [];
  const dup = duplicatedEventIds(vault);
  const ids = mine.map(e => e.id);
  return {
    texts: mine.map(e => [e.path, vault.get(e.path) ?? ''] as [string, string]).sort((a, b) => a[0].localeCompare(b[0])),
    duplicated: new Set(ids).size !== ids.length || ids.some(id => dup.has(id)),
  };
}

/** 每条跟进的决策事件(带阶段变化或结局的):每条是图上的一条边,从 stage_from 到(stage_to 或「结局:X」)。 */
function lockedEvents(vault: VaultFiles): Map<string, Array<{ id: string; path: string; from: string | null; to: string }>> {
  const events = new Map<string, Array<{ id: string; path: string; from: string | null; to: string }>>();
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.events}/`) || !path.endsWith('.md')) continue;
    const { data } = parseFrontmatter(content);
    if (!isLockedEvent(data) || typeof data.engagement_id !== 'string' || data.engagement_id === '') continue;
    const list = events.get(data.engagement_id) ?? [];
    const outcome = strOf(data.outcome);
    list.push({ id: strOf(data.event_id) ?? path, path, from: strOf(data.stage_from), to: outcome !== null ? `结局:${outcome}` : strOf(data.stage_to)! });
    events.set(data.engagement_id, list);
  }
  return events;
}

/**
 * 检查每条跟进:阶段与结局互斥、取值合法、放弃有原因,并且当前状态能被它的决策事件历史解释:
 * 没有任何带阶段变化/结局的事件时必须还是「线索」且没有结局;有事件时,必须是某条事件的结果(不比较日期:周报可补记本周任意一天)。
 * 插件拦不住用户在 Obsidian 里直接改属性,所以这里只负责发现并说清楚,不自动改回。
 */
export function findStageViolations(vault: VaultFiles): StageViolation[] {
  // 每条决策事件是图上的一条边:从 stage_from 到(stage_to 或「结局:X」)。
  const events = lockedEvents(vault);
  const out: StageViolation[] = [];
  const dealIds = new Set(listDeals(vault).map(d => d.id));
  const idCount = new Map<string, number>();
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.engagements}/`) || !path.endsWith('.md')) continue;
    const id = parseFrontmatter(content).data.engagement_id;
    if (typeof id === 'string' && id !== '') idCount.set(id, (idCount.get(id) ?? 0) + 1);
  }
  const dupIds = new Set([...idCount].filter(([, n]) => n > 1).map(([id]) => id));
  const dupEventIds = duplicatedEventIds(vault); // 整个事件目录里重复的事件 ID
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.engagements}/`) || !path.endsWith('.md')) continue;
    const { data } = parseFrontmatter(content);
    if (typeof data.engagement_id !== 'string' || data.engagement_id === '') continue;
    const s = typeof data.stage === 'string' && data.stage.trim() !== '' ? data.stage : null;
    const o = typeof data.outcome === 'string' && data.outcome.trim() !== '' ? data.outcome : null;
    const drop = typeof data.drop_reason === 'string' ? data.drop_reason.trim() : '';
    const p: string[] = [];
    // 起点记录:没写或写空视为没有;写了就必须是合法状态(布尔值、列表等一律算无效,不能被当成「没有」而被覆盖)
    const rawBaseVal: unknown = data.stage_baseline;
    const hasBase = !(rawBaseVal === undefined || rawBaseVal === null || (typeof rawBaseVal === 'string' && rawBaseVal.trim() === ''));
    const rawBase = hasBase ? (typeof rawBaseVal === 'string' ? rawBaseVal.trim() : String(rawBaseVal)) : null;
    const baseOk = rawBase !== null && typeof rawBaseVal === 'string' && validState(rawBase);
    if (hasBase && !baseOk) p.push(`起点记录「${rawBase}」无效`);
    const start = baseOk ? rawBase! : '线索'; // 用户确认过的起点,没有就是新建时的「线索」
    if (dupIds.has(data.engagement_id)) p.push(`跟进 ID「${data.engagement_id}」在多篇笔记里重复,无法确定记录属于哪一篇`);
    if (typeof data.deal_id !== 'string' || data.deal_id.trim() === '') p.push('缺少项目 ID');
    { // 决策事件共用一个 ID(同一条跟进下,或与别的事件重复):无法确定「已吸收」指的是哪一条,不允许确认
      const mine = (events.get(data.engagement_id) ?? []).map(e => e.id);
      if (new Set(mine).size !== mine.length || mine.some(id => dupEventIds.has(id))) p.push('这条跟进的决策事件里有重复的事件 ID,无法确定哪些属于起点之前');
    }
    if (s !== null && o !== null) p.push(`同时有阶段「${s}」和结局「${o}」(二者互斥)`);
    if (s === null && o === null) p.push('既没有阶段也没有结局');
    if (s !== null && stageIndex(s) === -1) p.push(`阶段「${s}」不在 ${STAGES.join('、')} 里`);
    if (o !== null && !isOutcome(o)) p.push(`结局「${o}」不在 ${OUTCOMES.join('、')} 里`);
    if (o === '放弃' && drop === '') p.push('放弃但没有放弃原因');
    if (typeof data.deal_id === 'string' && !dealIds.has(data.deal_id)) p.push('指向的项目不存在');
    // 记作起点时已经吸收的旧事件不再参与:起点之前的历史,就是用户确认过的那个状态
    // (只在起点记录有效时才应用;无效或没有起点时,残留的吸收列表不能让后来的事件被忽略)
    const absorbed = new Set(baseOk && Array.isArray(data.stage_baseline_events) ? data.stage_baseline_events.filter((x): x is string => typeof x === 'string') : []);
    const hist = (events.get(data.engagement_id) ?? []).filter(e => !absorbed.has(e.id));
    let baselinable = false;
    if (p.length === 0) {
      const now = stateLabel(s, o);
      if (hist.length === 0) {
        if (now !== start) { p.push(`当前是「${o ?? s}」,但没有任何记录这次变化的决策事件`); baselinable = true; }
      } else if (!chainReaches(hist, start, now)) {
        p.push(`当前是「${o ?? s}」,但决策事件记录的变化链走不到这个状态(可能有事件被删除,或属性被手改过)`);
        baselinable = true;
      }
    }
    if (p.length > 0) out.push({ engagementId: data.engagement_id, path, problems: p, baselinable });
  }
  return out;
}

/**
 * 事件链能不能从起点(新建时的「线索」,或用户确认过的 `stage_baseline`)走到 now:每条事件是一条边(from → to)。周报可以补记本周任意一天,事件日期不能当先后顺序用,
 * 所以不按顺序走,而是看「流守恒」:一条从「线索」出发、到 now 结束的路径,经过的每条边各出一次、进一次,
 * 除起点(净出 1)和终点(净进 1)外每个节点进出相等;起点就是终点时全部相等。插件生成的任何合法操作序列都满足,
 * 手改状态、删事件、结局后复活、手改后再正常推进,都会破坏它。
 * 事件缺少 stage_from(不是插件写的)时无法这样核对,退而只要求 now 是某条事件的结果。
 */
function chainReaches(hist: ReadonlyArray<{ from: string | null; to: string }>, start: string, now: string): boolean {
  if (hist.some(e => e.from === null)) return hist.some(e => e.to === now);
  const net = new Map<string, number>();
  const bump = (k: string, d: number): void => { net.set(k, (net.get(k) ?? 0) + d); };
  for (const e of hist) { bump(e.from!, -1); bump(e.to, 1); }
  if (now !== start) { bump(start, 1); bump(now, -1); } // 把期望的起终点补进去,之后每个节点都应为 0
  return [...net.values()].every(v => v === 0);
}

// ───── 把现状记作起点(处理以前手工改过阶段、没有事件记录的老数据) ─────

/**
 * 记作起点:在跟进笔记上写 `stage_baseline`(状态的统一写法),并把此刻已有的决策事件 ID 记进 `stage_baseline_events`
 * (它们描述的是起点之前的历史,之后的检查不再计入;事件没有可靠的先后顺序,所以不能按时间切)。
 * 守卫保证写的是用户看到的那个状态。不产生事件,不影响「最近一次」「超期未动」。
 */
export function baselineEdit(c: BaselineCandidate): NoteEdit {
  const e = c.engagement;
  return {
    path: e.path,
    // 写前守卫覆盖:这是哪一条跟进(ID)、属于哪个项目、现在的阶段/结局/放弃原因、以及将被覆盖的旧起点——任何一项变了就取消
    guards: [
      { key: 'engagement_id', equals: e.id }, { key: 'deal_id', equals: c.dealId },
      { key: 'stage', equals: e.stage }, { key: 'outcome', equals: e.outcome },
      { key: 'drop_reason', equals: c.dropReason }, { key: 'stage_baseline', equals: c.baseline },
    ],
    exact: c.noteText, // 兜底:整篇笔记逐字节等于用户看到的那份(基金、开始日期、旧吸收列表……任何字段变了都会取消,不必逐个枚举)
    patches: [
      { key: 'stage_baseline', value: stateLabel(e.stage, e.outcome) },
      { key: 'stage_baseline_events', value: [...c.absorbedEventIds] }, // 每次确认都写出完整列表(含空列表),旧的残留不能保留
    ],
  };
}

export interface BaselineCandidate {
  engagement: Engagement; label: string; problem: string;
  /** 记作起点时一并吸收的现有决策事件 ID(没有重复,已排序) */ absorbedEventIds: string[];
  /** 下面三项是弹窗打开时看到的值,用于锁内核对与写前守卫:项目归属、放弃原因、将被覆盖的旧起点与旧吸收列表 */
  dealId: string; dropReason: string | null; baseline: string | null; baselineEvents: string[] | null;
  /** 弹窗打开时跟进笔记的完整原文,与它关联的决策事件的 [路径, 原文](按路径排序):确认的就是这份,任何一个字节变了就整批取消 */
  noteText: string; eventTexts: Array<[string, string]>;
}

/**
 * 用户在弹窗里看到的那一份,写成结构化的数据再序列化(不用分隔符拼接,不会因为字段里含分隔符而碰撞):
 * 提交时在锁内逐项核对,任何一项变了就整批取消。
 */
export const candidateKey = (c: BaselineCandidate): string => JSON.stringify([
  c.engagement.path, c.engagement.id, c.dealId, c.engagement.stage, c.engagement.outcome, c.dropReason, c.baseline, c.baselineEvents, c.absorbedEventIds, c.noteText, c.eventTexts,
]);

/** 可以记作起点的跟进:被一致性检查报出、且只是缺事件记录的(数据本身非法的不在其中,不能靠它掩盖)。 */
export function baselineCandidates(vault: VaultFiles): BaselineCandidate[] {
  const bad = new Map(findStageViolations(vault).filter(v => v.baselinable).map(v => [v.path, v])); // 按笔记路径绑定:重复的 ID 不能让别的笔记沾光
  if (bad.size === 0) return [];
  const deals = listDeals(vault);
  const es = listEngagements(vault);
  const dl = dealSuggestionLabels(deals, es);
  const events = lockedEvents(vault);
  const raw = (path: string): Record<string, unknown> => parseFrontmatter(vault.get(path) ?? '').data;
  return es.filter(e => bad.has(e.path)).map(engagement => {
    const d = raw(engagement.path);
    const list = Array.isArray(d.stage_baseline_events) ? d.stage_baseline_events.filter((x): x is string => typeof x === 'string') : null;
    return {
    engagement,
    dealId: engagement.dealId, // (与 engagement.dealId 相同,留作快照里显式的一项)
    dropReason: strOf(d.drop_reason),
    baseline: strOf(d.stage_baseline),
    baselineEvents: list,
    absorbedEventIds: (events.get(engagement.id) ?? []).map(x => x.id).sort(), // 重复 ID 的跟进不会走到这里(它们不可确认)
    noteText: vault.get(engagement.path) ?? '',
    eventTexts: relatedEventsOf(vault, engagement.id).texts,
    label: `${dl[engagement.dealId] ?? engagement.dealId} · ${engagement.fund} · 当前「${engagement.outcome ?? engagement.stage ?? '?'}」${engagement.started ? ` · ${engagement.started}` : ''} · ${engagement.id.replace(/^eng-/, '')}`,
    problem: bad.get(engagement.path)!.problems[0]!,
    }; }).sort((a, b) => a.label.localeCompare(b.label));
}
