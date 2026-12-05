import { parseFrontmatter, setFrontmatterKey, type Frontmatter, type Value } from './frontmatter';
import { FOLDERS } from './paths';
import { summarize, type Engagement, type FieldPatch } from './engagements';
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

/** 已记录阶段变化或结局的事件:不可被删除,只能用新事件更正。 */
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
export interface NoteEdit { path: string; guards: Array<{ key: string; equals: Value }>; patches: Array<{ key: string; value: Value }> }

const normValue = (v: unknown): unknown => (typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : (v ?? null)); // 空串、空白与 null 视为同一个「空」,与 listEngagements 一致
const sameValue = (a: unknown, b: Value): boolean => normValue(a) === normValue(b);

/** 应用一次笔记修改:先核对 guards,再逐个改属性。guards 不成立时抛错(消息可直接给用户看)。 */
export function applyNoteEdit(content: string, edit: NoteEdit): string {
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

export interface StageViolation { engagementId: string; path: string; problems: string[] }

/**
 * 检查每条跟进:阶段与结局互斥、取值合法、放弃有原因,并且当前状态能被它的决策事件历史解释:
 * 没有任何带阶段变化/结局的事件时必须还是「线索」且没有结局;有事件时,必须是某条事件的结果(不比较日期:周报可补记本周任意一天)。
 * 插件拦不住用户在 Obsidian 里直接改属性,所以这里只负责发现并说清楚,不自动改回。
 */
export function findStageViolations(vault: VaultFiles): StageViolation[] {
  // 每条决策事件是图上的一条边:从 stage_from 到(stage_to 或「结局:X」)。
  const events = new Map<string, Array<{ from: string | null; to: string }>>();
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.events}/`) || !path.endsWith('.md')) continue;
    const { data } = parseFrontmatter(content);
    if (!isLockedEvent(data) || typeof data.engagement_id !== 'string' || data.engagement_id === '') continue;
    const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
    const list = events.get(data.engagement_id) ?? [];
    const out_ = str(data.outcome);
    list.push({ from: str(data.stage_from), to: out_ !== null ? `结局:${out_}` : str(data.stage_to)! });
    events.set(data.engagement_id, list);
  }
  const out: StageViolation[] = [];
  const dealIds = new Set(listDeals(vault).map(d => d.id));
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.engagements}/`) || !path.endsWith('.md')) continue;
    const { data } = parseFrontmatter(content);
    if (typeof data.engagement_id !== 'string' || data.engagement_id === '') continue;
    const s = typeof data.stage === 'string' && data.stage.trim() !== '' ? data.stage : null;
    const o = typeof data.outcome === 'string' && data.outcome.trim() !== '' ? data.outcome : null;
    const drop = typeof data.drop_reason === 'string' ? data.drop_reason.trim() : '';
    const p: string[] = [];
    if (s !== null && o !== null) p.push(`同时有阶段「${s}」和结局「${o}」(二者互斥)`);
    if (s === null && o === null) p.push('既没有阶段也没有结局');
    if (s !== null && stageIndex(s) === -1) p.push(`阶段「${s}」不在 ${STAGES.join('、')} 里`);
    if (o !== null && !isOutcome(o)) p.push(`结局「${o}」不在 ${OUTCOMES.join('、')} 里`);
    if (o === '放弃' && drop === '') p.push('放弃但没有放弃原因');
    if (typeof data.deal_id === 'string' && !dealIds.has(data.deal_id)) p.push('指向的项目不存在');
    const hist = events.get(data.engagement_id) ?? [];
    if (p.length === 0) {
      const now = o !== null ? `结局:${o}` : s!;
      if (hist.length === 0) {
        if (now !== '线索') p.push(`当前是「${o ?? s}」,但没有任何记录这次变化的决策事件`);
      } else if (!chainReaches(hist, now)) {
        p.push(`当前是「${o ?? s}」,但决策事件记录的变化链走不到这个状态(可能有事件被删除,或属性被手改过)`);
      }
    }
    if (p.length > 0) out.push({ engagementId: data.engagement_id, path, problems: p });
  }
  return out;
}

/**
 * 事件链能不能从最初的「线索」走到 now:每条事件是一条边(from → to)。周报可以补记本周任意一天,事件日期不能当先后顺序用,
 * 所以不按顺序走,而是看「流守恒」:一条从「线索」出发、到 now 结束的路径,经过的每条边各出一次、进一次,
 * 除起点(净出 1)和终点(净进 1)外每个节点进出相等;起点就是终点时全部相等。插件生成的任何合法操作序列都满足,
 * 手改状态、删事件、结局后复活、手改后再正常推进,都会破坏它。
 * 事件缺少 stage_from(不是插件写的)时无法这样核对,退而只要求 now 是某条事件的结果。
 */
function chainReaches(hist: ReadonlyArray<{ from: string | null; to: string }>, now: string): boolean {
  if (hist.some(e => e.from === null)) return hist.some(e => e.to === now);
  const net = new Map<string, number>();
  const bump = (k: string, d: number): void => { net.set(k, (net.get(k) ?? 0) + d); };
  for (const e of hist) { bump(e.from!, -1); bump(e.to, 1); }
  if (now !== '线索') { bump('线索', 1); bump(now, -1); } // 把期望的起终点补进去,之后每个节点都应为 0
  return [...net.values()].every(v => v === 0);
}
