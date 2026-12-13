import { completionProtected } from './todo-state';
import { frontmatterProblems, isSimplePropertyArea, parseFrontmatter, propertyLine, propertyValueKind, serializeFrontmatter, setFrontmatterKey, setNoteBody, UnsafePropertyError, type FormatProblem, type Frontmatter, type Value } from './frontmatter';
import { listDeals, type Deal } from './deals';
import { attributableEngagements, engagementLabels, listEngagements, type Engagement } from './engagements';
import { activityPlan, describeActivityProblems, type ActivityScope } from './activity';
import { applyNoteEdit, describeStageChange, isLockedEvent, isProtectedEvent, resolveStageChange, stageChangeEdits, stageEventFields, type NoteEdit, type StageChange, type StageChangeInput } from './stages';
import { EV_MARK, firstDifference, groupByDeal, oneLine, parseBody, renderBody, sourcePointsTo } from './report-format';
import { FOLDERS } from './paths';
import { addDays, authorKey, isoWeekKey, isValidDate, mondayOf, reportPath } from './weeks';
import type { VaultFiles, Write } from './bases';

export type EventType = '进展' | '决策' | '待办';
export const EVENT_TYPES: readonly EventType[] = ['进展', '决策', '待办'];

/** 「仅项目」:这条记录只属于项目,不归属任何跟进(哨兵值,不会与跟进 ID 重复)。 */
export const PROJECT_ONLY = 'project-only';

/**
 * 周报表格里的一行。engagementId 为空表示「没选」:项目恰有一条可归属跟进时自动归到它,
 * 没有时只属于项目,有多条时必须选;PROJECT_ONLY 表示明确选了「仅项目」。
 * eventId:载入的已存记录的永久 ID(新加的行没有);locked:已记录阶段变化或结局的记录的说明(只读,不可删除或修改)。
 */
export interface Row {
  dealId: string; type: EventType; text: string; day: string; engagementId?: string;
  /** 决策可附阶段变化(WEEK-05);必须指向一条跟进;只能加在新行上 */ stage?: StageChangeInput;
  eventId?: string; locked?: string; plannedDay?: string;
  /** 载入的记录确实记录过一次阶段变化或结局(isLockedEvent):算作这条跟进本周报里的那一次 */ stageEvent?: true;
}
/** 载入时的快照:周报与它的每篇事件笔记的路径与原文。保存时核对磁盘仍是这个样子,不拿旧快照覆盖别处的改动。 */
export interface ReportSnapshot { path: string; author: string; week: string; text: string; events: Array<{ id: string; path: string; text: string }> }
export interface ReportInput {
  author: string; week: string; rows: readonly Row[];
  /** 公司事务:一行一条,不产生事件 */ affairs?: readonly string[];
  /** 编辑已存周报时:载入时的快照 */ base?: ReportSnapshot;
  /** 预览里确认过的「将移除的事件 ID」;有移除时必须与保存时算出的完全一致 */ confirmedRemovals?: readonly string[];
}
export interface LoadedReport { snapshot: ReportSnapshot; rows: Row[]; affairs: string[] }

/** 预览里新增记录的 id 只是这次构建时随机生成的占位,保存时会重新生成;预览界面不应展示它。 */
export interface PlanItem { id: string; dealName: string; type: EventType; text: string; day: string }
/**
 * 保存预览:将新增 / 保留(其中改动)/ 移除的事件,公司事务条数,以及将写入的文件。
 * files 只列保存时**确定**会写入的周报路径(没有改动时为空);事件笔记的编号在每次构建时随机生成,预览里不承诺具体文件名。
 */
export interface SavePlan {
  add: PlanItem[]; keep: PlanItem[]; remove: PlanItem[]; files: string[];
  /** 将改动的跟进(有阶段变化时才出现),例如「示例项目甲 · 主基金:初聊 → 深入」 */ changes?: string[];
  /** 保留的记录里内容有改动的 */ update?: PlanItem[];
  affairs?: number; /** 周报路径(不论这次是否写它) */ report?: string; /** 没有任何要写的 */ noop?: boolean;
}
/** 整篇替换一篇已有的事件笔记或周报;before 是载入时的原文(写入时当前内容必须仍是它)。 */
export interface Replace { path: string; before: string; after: string }
/** 移除一篇事件笔记;before 是载入时的原文。 */
export interface Remove { path: string; before: string }
export interface BuiltSave {
  writes: Write[]; plan: SavePlan; edits: NoteEdit[]; replaces: Replace[]; removes: Remove[];
  /** 派生属性(「最近一次」等)里没能写的笔记或键,保存仍然进行,提示用户 */ warnings: string[];
  /** 这次保存会更新哪些项目与跟进的派生属性:外壳在提交前按它重新核对磁盘上的派生值(审计 M1) */ activityScope: ActivityScope | null;
}

export type ReportErrorCode = 'rows-invalid' | 'empty' | 'report-exists' | 'id-exhausted' | 'load-mismatch' | 'stale' | 'locked' | 'confirm-removal';
export class ReportError extends Error {
  constructor(public readonly code: ReportErrorCode, message: string) { super(message); this.name = 'ReportError'; }
}

/** 这份已存周报载入不了的原因(load-mismatch 的说明);能载入或不存在时为 null。其余错误照常抛出。 */
function unloadableReason(vault: VaultFiles, author: string, week: string): string | null {
  try { loadReport(vault, author, week); return null; }
  catch (e) { if (e instanceof ReportError && e.code === 'load-mismatch') return e.message; throw e; }
}

/**
 * 保存失败时弹窗里显示的话(issue #11):说清发生了什么、数据现在是什么状态、下一步做什么。
 * - invalid:表格或数据本身的问题(ReportError),原话已经说清楚了,原样显示;
 * - failed:保存失败,本次写入已撤回(保存日志的回滚);
 * - pending:提交状态无法确认,文件与保存日志都保留,等重启后的恢复收尾;
 * - paused:写入已暂停,本次保存没有开始。
 * 这几种情况下弹窗都保持打开,草稿还在。
 */
/**
 * 弹窗里的草稿写成纯文字(审计 r1 H2):保存结果待确认、需要重启时,草稿只在这个弹窗里,重启后若恢复是回滚就取不回来,
 * 所以先让用户整份复制留底。每行一条记录:「项目 · 类型 · 日期 · 跟进(或仅项目) · 阶段变化:内容」,最后是公司事务。
 * 只依赖传入的数据,不读盘、不联网。
 */
export function draftText(
  draft: { author: string; week: string; rows: readonly Row[]; affairs: readonly string[] },
  deals: readonly Deal[], engagements: readonly Engagement[],
): string {
  const label = engagementLabels(engagements);
  const out = [`周报草稿 · ${draft.author.trim() || '(未填作者)'} · ${isValidDate(draft.week) ? `${isoWeekKey(draft.week)}(${mondayOf(draft.week)} 这一周)` : draft.week}`, ''];
  for (const r of draft.rows) {
    const deal = deals.find(d => d.id === r.dealId)?.name ?? '(未选公司)';
    const eng = r.engagementId === PROJECT_ONLY ? '仅项目' : r.engagementId ? (label[r.engagementId] ?? r.engagementId) : '';
    const st = r.stage && ((r.stage.toStage ?? '') !== '' || (r.stage.outcome ?? '') !== '')
      ? `阶段变化 ${r.stage.outcome ? `结局 ${r.stage.outcome}` : `→ ${r.stage.toStage}`}${(r.stage.reason ?? '').trim() ? `(原因:${oneLine(r.stage.reason!)})` : ''}` : '';
    out.push(`- ${[deal, r.type, r.day, eng, st].filter(x => x !== '').join(' · ')}:${oneLine(r.text)}`);
  }
  const affairs = draft.affairs.map(a => a.trim()).filter(a => a !== '');
  if (affairs.length > 0) out.push('', '公司事务:', ...affairs.map(a => `- ${a}`));
  return out.join('\n') + '\n';
}

export type SaveFailureKind = 'invalid' | 'failed' | 'pending' | 'paused';
export function saveFailureText(kind: SaveFailureKind, message: string): string {
  if (kind === 'invalid') return message;
  const m = message.trim().replace(/[。.]$/, '');
  if (kind === 'pending') return `周报保存的结果待确认:${m}。草稿只在这个弹窗里,重启后可能取不回来:请先点下面的「复制完整草稿」留底,再按上面的说明重启 Obsidian,恢复完成后打开「写周报」核对。`;
  if (kind === 'paused') return `${m}。草稿还在这里;如果要重启,请先点下面的「复制完整草稿」留底。`;
  return `周报没有保存:${m}。草稿还在这里,处理好后可以再点「保存周报」。`;
}

/** 一行记录归属到哪条跟进:返回跟进 ID(null 表示只属于项目),或还差什么。归属永远由人选择或唯一时自动,不做任何模糊匹配。 */
export function resolveEngagement(es: readonly Engagement[], row: Row): { id: string | null } | { problem: string } {
  const options = attributableEngagements(es, row.dealId);
  const chosen = row.engagementId ?? '';
  if (chosen === PROJECT_ONLY) return { id: null };
  if (chosen === '') {
    if (options.length > 1) return { problem: '请选跟进或「仅项目」' };
    return { id: options[0]?.id ?? null };
  }
  const hit = options.find(e => e.id === chosen);
  return hit ? { id: hit.id } : { problem: '这条跟进不属于这个项目或已结束' };
}

const hasStageChange = (r: Row): boolean => r.stage !== undefined && ((r.stage.toStage ?? '') !== '' || (r.stage.outcome ?? '') !== '' || (r.stage.reason ?? '').trim() !== '');

/** 保留的行没改项目和跟进:沿用它原来的归属(哪怕那条跟进现在已经结束),不再按「当前可归属」校验。 */
const keepsAttribution = (r: Row, orig: Row | undefined): orig is Row => orig !== undefined && orig.dealId === r.dealId && (orig.engagementId ?? '') === (r.engagementId ?? '');
const attrOf = (r: Row): string | null => (r.engagementId === undefined || r.engagementId === PROJECT_ONLY || r.engagementId === '' ? null : r.engagementId);

/** 一行附了阶段变化时还差什么:只有决策可以附;必须指向一条跟进;变化本身合法;同一条跟进一份周报只能变一次。 */
function stageProblems(r: Row, engagementId: string | null, es: readonly Engagement[], changed: Set<string>): string[] {
  if (r.type !== '决策') return ['只有「决策」可以附阶段变化'];
  if (engagementId === null) return ['阶段变化必须指向一条跟进(不能选「仅项目」或没有跟进)'];
  const e = es.find(x => x.id === engagementId);
  if (!e) return ['找不到这条跟进'];
  if (changed.has(engagementId)) return ['同一条跟进在一份周报里只能有一次阶段变化'];
  changed.add(engagementId);
  const res = resolveStageChange(e, r.stage ?? {});
  return 'problem' in res ? [res.problem] : [];
}

/**
 * 逐行校验,返回每行还差什么(空数组表示该行没问题)。originals:编辑已存周报时,载入的原记录(按事件 ID)。
 * 锁定的原记录不在这里校验(由 buildSave 核对它没被动过);它们的跟进算作本周报里已经变过一次。
 */
export function validateRows(vault: VaultFiles, rows: readonly Row[], week: string, originals?: ReadonlyMap<string, Row>): string[][] {
  return validateRowsWithEntities(listDeals(vault), listEngagements(vault), rows, week, originals);
}

/** Same validator for the editable table and final save; UI never invents a weaker rule. */
export function validateRowsWithEntities(deals: readonly Deal[], engagements: readonly Engagement[], rows: readonly Row[], week: string, originals?: ReadonlyMap<string, Row>): string[][] {
  const ids = new Set(deals.map(d => d.id));
  const days = isValidDate(week) ? new Set([0, 1, 2, 3, 4, 5, 6].map(k => addDays(week, k))) : new Set<string>();
  const changed = new Set<string>(); // 本份周报里已经有阶段变化的跟进:同一条跟进一份周报只能变一次
  // 只有真的记录过阶段变化的旧记录才占用「本周报一次」;只是受保护(不可删改)的不算
  for (const o of originals?.values() ?? []) { const e = attrOf(o); if (o.stageEvent && e !== null) changed.add(e); }
  return rows.map(r => {
    const orig = r.eventId ? originals?.get(r.eventId) : undefined;
    if (orig?.locked) return [];
    const p: string[] = [];
    if (!EVENT_TYPES.includes(r.type)) p.push('类型无效');
    if (r.dealId === '') p.push('请选公司');
    else if (!ids.has(r.dealId)) p.push('找不到这个项目');
    else if (orig && hasStageChange(r)) p.push('已保存的记录不能再附阶段变化,请新加一条决策');
    else if (!keepsAttribution(r, orig)) {
      const a = resolveEngagement(engagements, r);
      if ('problem' in a) p.push(a.problem);
      else if (hasStageChange(r)) p.push(...stageProblems(r, a.id, engagements, changed));
    }
    if (r.text.trim() === '') p.push('请写内容');
    else if (r.text.includes('<!--') && !(orig && orig.text === r.text.trim())) p.push('内容里不能有「<!--」');
    if (r.plannedDay && (r.type !== '待办' || !isValidDate(r.plannedDay))) p.push('计划日期仅能用于待办且必须有效');
    if (!isValidDate(r.day)) p.push('日期无效');
    else if (!days.has(r.day)) p.push('日期不在这一周');
    return p;
  });
}

function newEventId(taken: Set<string>, takenPaths: Set<string>, random: () => string): string {
  for (let i = 0; i < 20; i++) {
    const id = `ev-${random()}`;
    const pathLow = `${FOLDERS.events}/${id}.md`.toLowerCase();
    if (!taken.has(id) && !takenPaths.has(pathLow)) {
      taken.add(id);
      takenPaths.add(pathLow);
      return id;
    }
  }
  throw new ReportError('id-exhausted', '无法生成不重复的事件 ID');
}

function existingEventIds(vault: VaultFiles): Set<string> {
  const out = new Set<string>();
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.events}/`)) continue;
    const id = parseFrontmatter(content).data.event_id;
    if (typeof id === 'string') out.add(id);
  }
  return out;
}

/** 解析周报正文里的记录:返回每条的永久 ID(公司事务小节里的行不算)。 */
export function parseReport(content: string): Array<{ id: string; type: string; text: string }> {
  const out: Array<{ id: string; type: string; text: string }> = [];
  const { body } = parseFrontmatter(content);
  const ids = new Set(parseBody(body).ids);
  for (const line of body.split('\n')) {
    const m = EV_MARK.exec(line);
    if (!m || !ids.has(m[1]!)) continue;
    const rest = line.replace(/^-\s*/, '').replace(EV_MARK, '').trim();
    const i = rest.indexOf(':');
    out.push({ id: m[1]!, type: i === -1 ? '' : rest.slice(0, i), text: i === -1 ? rest : rest.slice(i + 1) });
  }
  return out;
}

/** 公司事务:一行一条;去掉空行与首尾空白,其余原样(开头的 `- ` 也保留,这样存进去、读回来、再保存不会变);不允许 `<!--`(免得被当成记录标记)。 */
export function normalizeAffairs(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (const [i, raw] of lines.entries()) {
    const t = oneLine(raw);
    if (t === '') continue;
    if (t.includes('<!--')) throw new ReportError('rows-invalid', `公司事务第 ${i + 1} 条含有「<!--」,请去掉它。`);
    out.push(t);
  }
  return out;
}

const strOf = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const isBlank = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
/** 提示里显示一个属性值:列表写成 [甲, 乙],其余原样。 */
const show = (v: unknown): string => (Array.isArray(v) ? `[${v.map(x => String(x)).join(', ')}]` : String(v));
/** 插件从周报与事件笔记里读的属性:格式检查只管它们(审计 r1 H1:用户自己加的属性一律不管)。 */
const REPORT_KEYS = ['type', 'week', 'author'] as const;
const EVENT_KEYS = ['event_id', 'deal_id', 'engagement_id', 'type', 'week', 'day', 'author', 'source', 'stage_from', 'stage_to', 'outcome', 'reason'] as const;
/** 被手工改坏、插件不能编辑时,告诉用户下一步。 */
const FIX_TAIL = '插件不能在这里编辑它;请在 Obsidian 里按上面的位置改正,再打开「写周报」。';
/** 格式问题逐条写成「第 N 行:…」,最多 3 条,其余给数量。 */
function listProblems(ps: readonly FormatProblem[]): string {
  return ps.slice(0, 3).map(p => `第 ${p.line} 行:${p.message}`).join(';') + (ps.length > 3 ? `;另有 ${ps.length - 3} 处` : '');
}

/** 锁定事件的只读说明,如「推进:初聊 → 深入」「结局:放弃」。 */
function lockLabel(data: Record<string, unknown>): string {
  if (completionProtected(data)) return data.completed_todo_id ? '待办完成关联进展' : '待办完成';
  const outcome = strOf(data.outcome);
  if (outcome !== null) return `结局:${outcome}`;
  if (strOf(data.stage_to) === null) return '阶段变化(记录不完整)';
  return `阶段:${strOf(data.stage_from) ?? '?'} → ${strOf(data.stage_to)}`;
}

/** 大小写不敏感地找到这位作者这一周的周报在磁盘上的实际路径。 */
function findReportPath(vault: VaultFiles, author: string, week: string): string | null {
  const want = reportPath(author, week).toLowerCase();
  return [...vault.keys()].find(k => k.toLowerCase() === want) ?? null;
}

/**
 * 载入已存周报(WEEK-09):周报正文给出记录的顺序与永久 ID,记录内容以事件笔记为准。没有这篇周报返回 null。
 * 数据对不上就拒绝(ReportError 'load-mismatch')并写明哪里,不猜:
 * - 列出的 ID 找不到事件笔记、有几篇同 ID 的笔记、笔记的 source/author/week 不属于这篇周报;
 * - 有事件指向这篇周报却没被列出;事件的项目找不到、类型或日期无效;
 * - 正文与「按事件笔记重新生成的正文」不一致(选项 A:有表格之外的内容,或某行与事件笔记的正文不同)——重新保存会按表格重写正文,所以不让在插件里编辑。
 */
export function loadReport(vault: VaultFiles, authorInput: string, weekInput: string): LoadedReport | null {
  if (!isValidDate(weekInput)) throw new ReportError('rows-invalid', '周的日期无效。');
  const author = authorKey(authorInput);
  const week = mondayOf(weekInput);
  const path = findReportPath(vault, author, week);
  if (path === null) return null;
  const text = vault.get(path)!;
  const bad = (m: string): ReportError => new ReportError('load-mismatch', `「${path}」${m}`);
  // 两种换行混用的笔记,插件改它时会停下(与跟进笔记的口径一致);载入时就说清楚,而不是等到保存才报错
  const mixed = (t: string): boolean => t.includes('\r\n') && /(^|[^\r])\n/.test(t);
  if (mixed(text)) throw bad('里混用了两种换行符(Windows 与 Unix),插件不能在这里编辑它;请先在编辑器里统一换行,或直接在 Obsidian 里编辑。');
  // 属性区写坏(DATA-04):先按行报格式问题——此时属性读出来的值不可信,不能再拿它们去比对
  const fmBad = frontmatterProblems(text, REPORT_KEYS);
  if (fmBad.length > 0) throw bad(`${listProblems(fmBad)}。插件读不懂这份周报的属性,${FIX_TAIL}`);
  const { data, body } = parseFrontmatter(text);
  {
    const at = (key: string): string => { const n = propertyLine(text, key); return n === null ? '' : `第 ${n} 行:`; };
    // 没有这个属性与写了但留空分开说;留空的给出行号(审计 r2 L1)
    const missing = (key: string): string => (propertyLine(text, key) === null ? `缺少属性 ${key}` : `${at(key)}属性 ${key} 是空的`);
    const p: string[] = [];
    if (isBlank(data.type)) p.push(`${missing('type')}(应为 weekly)`);
    else if (data.type !== 'weekly') p.push(`${at('type')}属性 type 是「${show(data.type)}」,应为 weekly`);
    if (isBlank(data.week)) p.push(`${missing('week')}(应为 ${week},这一周的周一)`);
    else if (typeof data.week !== 'string' || !isValidDate(data.week)) p.push(`${at('week')}属性 week「${show(data.week)}」不是有效日期(应写成 ${week})`);
    else if (data.week !== week) {
      p.push(mondayOf(data.week) === week
        ? `${at('week')}属性 week 是 ${data.week},应写这一周的周一 ${week}`
        : `${at('week')}属性 week 是 ${data.week},与文件名里的周次 ${isoWeekKey(week)} 对不上(这一周的周一是 ${week})`);
    }
    if (isBlank(data.author)) p.push(`${missing('author')}(应为「${author}」)`);
    else if (data.author !== author) p.push(`${at('author')}属性 author 是「${show(data.author)}」,与文件名里的作者「${author}」对不上`);
    if (p.length > 0) throw bad(`${p.join(';')}。${FIX_TAIL}`);
  }
  const { ids, affairs, idLines } = parseBody(body);
  // 正文里的第 i 行(从 0 起)在整篇笔记里是第几行(与编辑器一致,从 1 起)
  const normText = text.replace(/\r\n/g, '\n'); // 与 parseFrontmatter 相同的规范化,正文是它的后缀
  const bodyStart = normText.slice(0, normText.length - body.length).split('\n').length;
  const fileLine = (i: number): number => bodyStart + i;
  {
    const dup = ids.findIndex((x, i) => ids.indexOf(x) !== i);
    if (dup !== -1) throw bad(`第 ${fileLine(idLines[ids.indexOf(ids[dup]!)]!)} 行和第 ${fileLine(idLines[dup]!)} 行是同一条记录(${ids[dup]}),请删掉其中一行。${FIX_TAIL}`);
  }

  const byId = new Map<string, Array<{ path: string; text: string; data: Frontmatter; body: string }>>();
  const owned: string[] = [];
  for (const [p, c] of vault) {
    if (!p.startsWith(`${FOLDERS.events}/`) || !p.endsWith('.md')) continue;
    const fm = parseFrontmatter(c);
    const id = strOf(fm.data.event_id);
    if (id === null) continue;
    byId.set(id, [...(byId.get(id) ?? []), { path: p, text: c, data: fm.data, body: fm.body }]);
    if (sourcePointsTo(fm.data.source, path)) owned.push(id);
  }
  const stray = owned.find(id => !ids.includes(id));
  if (stray) {
    // 正文里还有这条记录的痕迹:说出是哪一行、错在哪(标记写坏了,或记录跑到了项目小节之外)
    // 按标记的结构找(审计 r1 M2):只认写成 `<!-- ev:ID -->` 样子(允许空格与位置不对)的那一行;正文里只是提到这个 ID 的不算。
    // 恰好一行时才写行号,找不到或不止一行就不猜。
    const bl = body.split('\n');
    const markRe = new RegExp(`<!--\\s*ev\\s*:\\s*${stray.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*-->`);
    const hits = bl.map((l, i) => (markRe.test(l) ? i : -1)).filter(i => i !== -1);
    if (hits.length === 1) {
      const at = hits[0]!;
      const m = EV_MARK.exec(bl[at]!);
      throw bad(m && m[1] === stray
        ? `第 ${fileLine(at)} 行的记录 ${stray} 不在项目小节下(可能被移到了「公司事务」里,或上面的项目小节标题被改坏了);记录要写在「## [[项目]]」小节下面。${FIX_TAIL}`
        : `第 ${fileLine(at)} 行像是记录 ${stray},但行尾的记录标记写法不对(应为「<!-- ev:${stray} -->」,放在行尾)。${FIX_TAIL}`);
    }
    // 文件名是周报里列出的某条记录,只是 event_id 被改成了别的(审计 r1 M2):说出这篇笔记的实际位置
    for (const note of byId.get(stray) ?? []) {
      const base = note.path.replace(/^.*\//, '').replace(/\.md$/, '');
      const k = ids.indexOf(base);
      if (k === -1) continue;
      const n = propertyLine(note.text, 'event_id');
      throw bad(`第 ${fileLine(idLines[k]!)} 行列出的记录 ${base} 对应的事件笔记「${note.path}」${n === null ? '' : `第 ${n} 行:`}属性 event_id 是「${stray}」,应为 ${base}。${FIX_TAIL}`);
    }
    throw bad(`里没有列出事件 ${stray},但这篇事件笔记说它来自这份周报;插件不能在这里编辑它,请在 Obsidian 里检查。`);
  }
  const deals = listDeals(vault);
  const rows: Row[] = [];
  const events: ReportSnapshot['events'] = [];
  for (const [k, id] of ids.entries()) {
    const list = byId.get(id) ?? [];
    const listedAt = `第 ${fileLine(idLines[k]!)} 行列出的记录 ${id}`;
    if (list.length === 0) {
      // 读不出 event_id 的事件笔记:按文件名在事件目录(含子目录,如归档)里找,且它的归属(source)指向这份周报,
      // 或属性区写坏了读不出归属(审计 r2 M3)。恰好一篇时才说出位置;找不到或不止一篇就不猜。
      const named = [...vault.keys()].filter(p => p.startsWith(`${FOLDERS.events}/`) && p.toLowerCase().endsWith(`/${id}.md`.toLowerCase()));
      // 先排除明确归属别处的(source 读得出、却指向另一份周报),再看归属匹配或读不出归属的(审计 r3 M4)
      const cands = named.filter(p => {
        const src = parseFrontmatter(vault.get(p)!).data.source;
        if (sourcePointsTo(src, path)) return true;
        return typeof src !== 'string' || src.trim() === '';
      });
      if (named.length === 0) throw bad(`${listedAt} 找不到事件笔记,插件不能在这里编辑它。`);
      if (cands.length !== 1) throw bad(`${listedAt} 读不出来:它的事件笔记没找到或有多处${named.length > 1 ? `(${named.join('、')})` : ''},插件不能在这里编辑它。`);
      const conv = cands[0]!;
      const fp = frontmatterProblems(vault.get(conv)!, EVENT_KEYS);
      if (fp.length > 0) throw bad(`${listedAt} 读不出来:事件「${conv}」${listProblems(fp)}。${FIX_TAIL}`);
      // 文件还在,只是 event_id 被清空或改掉了(审计 r1 M2):说出实际位置,而不是「找不到事件笔记」
      const ct = vault.get(conv)!;
      const got = parseFrontmatter(ct).data.event_id;
      const n = propertyLine(ct, 'event_id');
      const where = n === null ? '缺少属性 event_id' : `第 ${n} 行:属性 event_id ${isBlank(got) ? '是空的' : `是「${show(got)}」`}`;
      throw bad(`${listedAt} 对应的事件笔记「${conv}」文件还在,但读不出 event_id:${where},应为 ${id}。${FIX_TAIL}`);
    }
    if (list.length > 1) throw bad(`${listedAt} 有 ${list.length} 篇事件笔记(${list.map(x => x.path).join('、')},可能是同步冲突的副本),插件不能在这里编辑它。`);
    const ev = list[0]!;
    if (mixed(ev.text)) throw bad(`里的事件「${ev.path}」混用了两种换行符(Windows 与 Unix),插件不能在这里编辑这份周报;请先统一换行。`);
    const evBad = frontmatterProblems(ev.text, EVENT_KEYS);
    if (evBad.length > 0) throw bad(`里的事件「${ev.path}」${listProblems(evBad)}。${FIX_TAIL}`);
    const evAt = (key: string): string => { const n = propertyLine(ev.text, key); return n === null ? '' : `第 ${n} 行:`; };
    const evMissing = (key: string): string => (propertyLine(ev.text, key) === null ? `缺少属性 ${key}` : `${evAt(key)}属性 ${key} 是空的`);
    { // 来源、作者、周分别点名(审计 r1 M2)
      const p: string[] = [];
      if (!sourcePointsTo(ev.data.source, path)) p.push(isBlank(ev.data.source) ? evMissing('source') : `${evAt('source')}来源(source)是「${show(ev.data.source)}」,应为「[[${path.replace(/\.md$/, '')}]]」`);
      if (ev.data.author !== author) p.push(isBlank(ev.data.author) ? evMissing('author') : `${evAt('author')}作者(author)是「${show(ev.data.author)}」,应为「${author}」`);
      if (ev.data.week !== week) p.push(isBlank(ev.data.week) ? evMissing('week') : `${evAt('week')}周(week)是 ${show(ev.data.week)},应为 ${week}`);
      if (p.length > 0) throw bad(`列出的记录 ${id} 的事件笔记「${ev.path}」不属于这份周报:${p.join(';')}。${FIX_TAIL}`);
    }
    const dealId = strOf(ev.data.deal_id);
    if (dealId === null) {
      // 留空与写成别的样子(列表、true/false)分开说(审计 r1 G5)
      throw bad(isBlank(ev.data.deal_id)
        ? `里的事件「${ev.path}」${evMissing('deal_id')}(它属于哪个项目)。${FIX_TAIL}`
        : `里的事件「${ev.path}」${evAt('deal_id')}项目(deal_id)「${show(ev.data.deal_id)}」不是一段文字,应写成 deal_id: d-xxxxxxxx 这样的一个 ID。${FIX_TAIL}`);
    }
    if (!deals.some(d => d.id === dealId)) throw bad(`里的事件「${ev.path}」${evAt('deal_id')}项目(deal_id)「${dealId}」找不到对应的项目笔记。${FIX_TAIL}`);
    const type = ev.data.type as EventType;
    if (isBlank(ev.data.type)) throw bad(`里的事件「${ev.path}」${evMissing('type')}(应为 ${EVENT_TYPES.join('、')} 之一)。${FIX_TAIL}`);
    if (!EVENT_TYPES.includes(type)) throw bad(`里的事件「${ev.path}」${evAt('type')}类型(type)是「${show(ev.data.type)}」,只能是 ${EVENT_TYPES.join('、')}。${FIX_TAIL}`);
    const day = strOf(ev.data.day) ?? '';
    if (isBlank(ev.data.day)) throw bad(`里的事件「${ev.path}」${evMissing('day')}(记在哪一天)。${FIX_TAIL}`);
    if (!isValidDate(day)) throw bad(`里的事件「${ev.path}」${evAt('day')}日期(day)「${show(ev.data.day)}」不是有效日期(应写成 ${addDays(week, 2)} 这样)。${FIX_TAIL}`);
    if (mondayOf(day) !== week) throw bad(`里的事件「${ev.path}」${evAt('day')}日期 ${day} 不在这一周(${week} 至 ${addDays(week, 6)})。${FIX_TAIL}`);
    // 跟进写成列表、true/false(含多行的 [ … ]):不能当成「仅项目」显示,否则重选跟进再保存会改写一个读不准的值(审计 r2 H1、M1)
    // 不加引号的 {…} 是映射,解析结果却是一段文字:按词法判断(审计 r3 M2)
    if ((!isBlank(ev.data.engagement_id) && typeof ev.data.engagement_id !== 'string') || propertyValueKind(ev.text, 'engagement_id') === 'map') {
      throw bad(`里的事件「${ev.path}」${evAt('engagement_id')}跟进(engagement_id)「${show(ev.data.engagement_id)}」不是一段文字,应写成一个跟进 ID,或留空表示仅项目。${FIX_TAIL}`);
    }
    const eng = strOf(ev.data.engagement_id);
    const row: Row = { dealId, type, text: oneLine(ev.body), day, engagementId: eng ?? PROJECT_ONLY, eventId: id };
    // 属性区不是简单属性区:解析结果不可信(转义键、显式键、合并键、锚点、单独的回车符…可能藏着或改写了 outcome/reason),
    // 失败即安全——按受保护处理,不可删除或修改;说明以「读不全」为准,不显示读错的值(审计 r3 H1、H2)
    const simple = isSimplePropertyArea(ev.text);
    if (!simple.ok) row.locked = `的内容插件读不全(事件笔记第 ${simple.line} 行:${simple.why}),按受保护处理`;
    else if (isProtectedEvent(ev.data) || completionProtected(ev.data)) row.locked = lockLabel(ev.data);
    if (type === '待办' && typeof ev.data.planned_day === 'string' && ev.data.planned_day.trim()) row.plannedDay = ev.data.planned_day.trim();
    if (isLockedEvent(ev.data)) row.stageEvent = true;
    rows.push(row);
    events.push({ id, path: ev.path, text: ev.text });
  }
  const groups = groupByDeal(rows).map(([dealId, list]) => ({ deal: deals.find(d => d.id === dealId)!, items: list.map(r => ({ id: r.eventId!, type: r.type, text: r.text })) }));
  const diff = firstDifference(body, renderBody(week, groups, affairs), deals);
  if (diff) {
    const line = fileLine(diff.index);
    const m = EV_MARK.exec(diff.expected) ?? EV_MARK.exec(diff.actual);
    const ev = m ? events.find(e => e.id === m[1]) : undefined;
    throw bad(ev
      ? `第 ${line} 行与事件笔记「${ev.path}」的内容不一致(周报里是「${diff.actual}」,按事件笔记应为「${diff.expected}」)。在插件里重新保存会按事件笔记重写这一行,为免丢掉你的改动,插件不能在这里编辑它;请先把两边改成一致,或直接在 Obsidian 里编辑。`
      : `第 ${line} 行有表格之外的内容或格式不同(「${diff.actual}」)。在插件里重新保存会按表格重写整篇正文,为免丢掉你的改动,插件不能在这里编辑它;请先移走这些内容,或直接在 Obsidian 里编辑。`);
  }
  return { snapshot: { path, author, week, text, events }, rows, affairs };
}

const sameRow = (a: Row, b: Row): boolean => a.dealId === b.dealId && a.type === b.type && a.text.trim() === b.text.trim() && a.day === b.day && attrOf(a) === attrOf(b);

/**
 * 把表格变成要写入的文件(WEEK-08/09/10):
 * - 首次保存:1 篇周报 + 每行 1 篇事件笔记,事件 ID 在这里创建,之后永不改变;该作者该周已有周报时拒绝(要先载入)。
 * - 编辑已存周报(input.base):先核对磁盘仍是载入时的样子;有 eventId 的行保留(只改变了的属性与正文),没有的新增,
 *   载入时有、现在没有的移除(必须与预览确认过的一致);锁定的记录不可删除或修改;周报只换正文,frontmatter 原样。
 * preview:只用于预览,不要求移除已确认。
 */
export function buildSave(vault: VaultFiles, input: ReportInput, random: () => string, opts: { preview?: boolean } = {}): BuiltSave {
  if (!isValidDate(input.week)) throw new ReportError('rows-invalid', '周的日期无效。');
  const week = mondayOf(input.week);
  const affairs = normalizeAffairs(input.affairs ?? []);
  let author: string;
  try { author = authorKey(input.author); } catch (e) {
    // 首次保存时先报行里的问题(与以前一致),再报作者
    if (!input.base) { const p = validateRows(vault, input.rows, week); const i = p.findIndex(x => x.length > 0); if (i !== -1) throw new ReportError('rows-invalid', `第 ${i + 1} 行${p[i]!.join('、')}。`); }
    throw e;
  }
  if (input.rows.length === 0 && affairs.length === 0) throw new ReportError('empty', '这份周报还没有任何记录或公司事务。');
  const rpath = reportPath(author, week);
  const existing = findReportPath(vault, author, week);

  let loaded: LoadedReport | null = null;
  if (input.base) {
    const b = input.base;
    const stale = (): ReportError => {
      // 改动之后它载入不了(被改坏了):把坏在哪里一并说出来,否则用户重新打开只会再看到一次失败
      const why = unloadableReason(vault, author, week);
      return new ReportError('stale', why === null
        ? `「${b.path}」或其中的事件在你载入之后被改动过(同步、别的编辑器都可能),为避免覆盖,已取消。请先留底草稿，再重新打开「写周报」并选择 ${isoWeekKey(week)}。`
        : `「${b.path}」或其中的事件在你载入之后被改动过,为避免覆盖,已取消(草稿还在)。它现在的格式有问题:${why}`);
    };
    if (b.author !== author || b.week !== week) throw new ReportError('stale', '这份草稿是从另一位作者或另一周的周报载入的,不能保存到这里。请重新载入。');
    if (existing !== b.path || vault.get(b.path) !== b.text) throw stale();
    for (const e of b.events) if (vault.get(e.path) !== e.text) throw stale();
    loaded = loadReport(vault, author, week); // 再查一遍归属(同步新增的同 ID 副本等)
    if (!loaded || JSON.stringify(loaded.snapshot.events.map(e => [e.id, e.path])) !== JSON.stringify(b.events.map(e => [e.id, e.path]))) throw stale();
  } else if (existing !== null) {
    // 已存周报被手工改坏、载入不了(DATA-04):绝不把它当成空周报覆盖,拒绝并说出坏在哪里
    const why = unloadableReason(vault, author, week);
    if (why !== null) throw new ReportError('report-exists', `这位作者在 ${isoWeekKey(week)} 已经有一篇周报,但插件载入不了它,所以这次没有保存(那篇周报没有被改动,草稿还在):${why}`);
    throw new ReportError('report-exists', `「${existing}」已存在。请先载入这位作者在 ${isoWeekKey(week)} 的周报再编辑。`);
  }

  const deals = listDeals(vault);
  const dealName = (id: string): string => deals.find(d => d.id === id)?.name ?? id;
  const originals = new Map((loaded?.rows ?? []).map(r => [r.eventId!, r]));
  const seen = new Set<string>();
  for (const [i, r] of input.rows.entries()) {
    if (r.eventId === undefined) continue;
    if (!originals.has(r.eventId)) throw new ReportError('rows-invalid', `第 ${i + 1} 行的记录不属于这份周报,请重新载入。`);
    if (seen.has(r.eventId)) throw new ReportError('rows-invalid', `第 ${i + 1} 行与前面某行是同一条记录,请重新载入。`);
    seen.add(r.eventId);
  }
  // 锁定:已记录阶段变化或结局的事件不可删除,也不可修改,只能用新事件更正
  for (const o of originals.values()) {
    if (!o.locked) continue;
    const label = `「${dealName(o.dealId)} · ${o.type} · ${o.day} · ${o.text}」`;
    const r = input.rows.find(x => x.eventId === o.eventId);
    if (!r) throw new ReportError('locked', `${label}已记录${o.locked},不可删除,只能用新事件更正。`);
    if (!sameRow(r, o) || hasStageChange(r)) throw new ReportError('locked', `${label}已记录${o.locked},不可修改,只能用新事件更正。`);
  }
  for (const row of input.rows) {
    const original = row.eventId ? originals.get(row.eventId) : undefined;
    if (original?.type === '待办' && row.day !== original.day) {
      throw new ReportError('rows-invalid', '待办的记录日不能修改，请调整计划日期。');
    }
  }
  const problems = validateRows(vault, input.rows, week, originals);
  const firstBad = problems.findIndex(p => p.length > 0);
  if (firstBad !== -1) throw new ReportError('rows-invalid', `第 ${firstBad + 1} 行${problems[firstBad]!.join('、')}。`);

  const taken = existingEventIds(vault);
  const lower = new Set([...vault.keys()].map(k => k.toLowerCase()));
  const sourcePath = (existing ?? rpath).replace(/\.md$/, '');
  const engagements = listEngagements(vault);
  const items = input.rows.map(r => {
    const orig = r.eventId ? originals.get(r.eventId) : undefined;
    let engagementId: string | null;
    if (orig && (orig.locked || keepsAttribution(r, orig))) engagementId = attrOf(orig);
    else engagementId = (resolveEngagement(engagements, r) as { id: string | null }).id; // 上面已校验过,不会是 problem
    const e = engagementId === null ? undefined : engagements.find(x => x.id === engagementId);
    const res = !orig && hasStageChange(r) && e ? resolveStageChange(e, r.stage ?? {}) : null;
    return {
      id: orig ? orig.eventId! : newEventId(taken, lower, random), orig, dealId: r.dealId, dealName: dealName(r.dealId),
      type: r.type, text: r.text.trim(), day: r.day, engagementId, plannedDay: r.type === '待办' ? (r.plannedDay?.trim() || null) : null,
      change: res && 'change' in res ? res.change : null as StageChange | null, // 已校验过,不会是 problem
    };
  });
  const writes: Write[] = [];
  const replaces: Replace[] = [];
  const updated: typeof items = [];
  const snapshotOf = (id: string) => input.base!.events.find(e => e.id === id)!;
  for (const i of items) {
    if (!i.orig) {
      writes.push({
        path: `${FOLDERS.events}/${i.id}.md`,
        content: serializeFrontmatter({
          event_id: i.id, deal_id: i.dealId, engagement_id: i.engagementId, type: i.type, week, day: i.day, author,
          source: `[[${sourcePath}]]`, // 带链接,时间线里点一下就能跳回周报原文
          ...(i.plannedDay ? { planned_day: i.plannedDay } : {}),
          ...(i.change ? stageEventFields(i.change) : {}), // 带阶段变化的决策:记下变化前后与原因,这样的事件不可删除
        }) + `${oneLine(i.text)}\n`,
      });
      continue;
    }
    if (i.orig.locked) continue; // 锁定事件的笔记永不重写
    const snap = snapshotOf(i.id);
    let c = snap.text;
    // 属性的写法读不准(多行的 [ … ]、重复…)时在写之前停下并说出位置,笔记不动(审计 r2 H1)
    const set = (text: string, key: string, value: Value): string => {
      try { return setFrontmatterKey(text, key, value); } catch (e) {
        if (e instanceof UnsafePropertyError) throw new ReportError('rows-invalid', `事件「${snap.path}」${e.message}`);
        throw e;
      }
    };
    if (i.dealId !== i.orig.dealId) c = set(c, 'deal_id', i.dealId);
    if (i.engagementId !== attrOf(i.orig)) c = set(c, 'engagement_id', i.engagementId);
    if (i.type !== i.orig.type) c = set(c, 'type', i.type);
    if (i.day !== i.orig.day) c = set(c, 'day', i.day);
    if (i.plannedDay !== (i.orig.plannedDay ?? null)) c = set(c, 'planned_day', i.plannedDay);
    if (oneLine(i.text) !== i.orig.text) c = setNoteBody(c, `${oneLine(i.text)}\n`);
    if (c !== snap.text) { replaces.push({ path: snap.path, before: snap.text, after: c }); updated.push(i); }
  }
  const kept = new Set(items.filter(i => i.orig).map(i => i.id));
  const removedRows = [...originals.values()].filter(o => !kept.has(o.eventId!));
  const removes: Remove[] = removedRows.map(o => { const s = snapshotOf(o.eventId!); return { path: s.path, before: s.text }; });
  if (!opts.preview && removes.length > 0) {
    const want = removedRows.map(o => o.eventId!).sort();
    const got = [...new Set(input.confirmedRemovals ?? [])].sort();
    if (JSON.stringify(want) !== JSON.stringify(got)) throw new ReportError('confirm-removal', `这次保存会移除 ${want.length} 条记录,请先点「预览」确认要移除哪些,再保存。`);
  }
  // 周报:新建时整篇写;已有时只换正文(frontmatter 原样),正文没变就不写
  const groups = groupByDeal(items).map(([dealId, list]) => ({ deal: deals.find(d => d.id === dealId)!, items: list.map(i => ({ id: i.id, type: i.type, text: i.text })) }));
  const body = renderBody(week, groups, affairs);
  const files: string[] = [];
  if (input.base) {
    const after = setNoteBody(input.base.text, body);
    // 只差空行或标题链接写法(项目改名后)时视为没变:不重写周报
    const same = firstDifference(parseFrontmatter(input.base.text).body, body, deals) === null;
    if (!same && after !== input.base.text) { replaces.push({ path: input.base.path, before: input.base.text, after }); files.push(input.base.path); }
  } else {
    writes.push({ path: rpath, content: serializeFrontmatter({ week, author, type: 'weekly' }) + body });
    files.push(rpath);
  }
  // 阶段变化:改跟进笔记与项目摘要(同一项目有多条变化时,摘要要把它们都算进去)
  const edits: NoteEdit[] = [];
  const changes: string[] = [];
  let working = engagements;
  for (const i of items) {
    if (!i.change || i.engagementId === null) continue;
    const e = working.find(x => x.id === i.engagementId)!;
    edits.push(...stageChangeEdits(e, i.change));
    changes.push(`${i.dealName} · ${e.fund}:${i.change.kind === 'outcome' ? `${i.change.from} → 结局「${i.change.outcome}」` : `${i.change.from} → ${i.change.toStage}`}`);
    working = working.map(x => (x.id === e.id ? { ...x, stage: i.change!.kind === 'outcome' ? null : i.change!.toStage, outcome: i.change!.kind === 'outcome' ? i.change!.outcome : null } : x));
  }
  const item = ({ id, dealName, type, text, day }: { id: string; dealName: string; type: EventType; text: string; day: string }): PlanItem => ({ id, dealName, type, text, day });
  const merged = mergeEdits(edits);
  const plan: SavePlan = {
    add: items.filter(i => !i.orig).map(item),
    keep: items.filter(i => i.orig).map(item),
    remove: removedRows.map(o => item({ id: o.eventId!, dealName: dealName(o.dealId), type: o.type, text: o.text, day: o.day })),
    files,
    ...(changes.length > 0 ? { changes } : {}),
    ...(updated.length > 0 ? { update: updated.map(item) } : {}),
    ...(affairs.length > 0 ? { affairs: affairs.length } : {}),
    report: existing ?? rpath,
    ...(writes.length + replaces.length + removes.length + merged.length === 0 ? { noop: true } : {}),
  };
  const act = withActivity(vault, writes, replaces, removes, merged);
  return { writes, plan, edits: act.edits, replaces, removes, warnings: act.warnings, activityScope: act.scope };
}

/**
 * 在这次保存的修改之外,追加涉及的项目与其跟进上的派生属性(「最近一次」、超期起算日,VIEW-04/06):
 * 按「保存之后」的样子重新算(新建、替换、移除的事件与阶段变化都算进去),与它们在同一次原子写入里提交,
 * 所以事件与「最近一次」不会一个写进去、另一个没写。只动这次保存涉及的项目(事件改前或改后所属的项目)。
 */
function withActivity(vault: VaultFiles, writes: readonly Write[], replaces: readonly Replace[], removes: readonly Remove[], edits: readonly NoteEdit[]): { edits: NoteEdit[]; warnings: string[]; scope: ActivityScope | null } {
  const after = new Map(vault);
  const touched = new Set<string>();
  const engs = new Set<string>();
  const noteDeal = (text: string | undefined, path: string): void => {
    if (text === undefined || !path.startsWith(`${FOLDERS.events}/`)) return;
    const { data } = parseFrontmatter(text);
    const id = strOf(data.deal_id), eng = strOf(data.engagement_id);
    if (id !== null) touched.add(id);
    if (eng !== null) engs.add(eng);
  };
  for (const w of writes) { noteDeal(w.content, w.path); after.set(w.path, w.content); }
  for (const r of replaces) { noteDeal(r.before, r.path); noteDeal(r.after, r.path); after.set(r.path, r.after); }
  for (const r of removes) { noteDeal(r.before, r.path); after.delete(r.path); }
  for (const e of edits) {
    const c = after.get(e.path);
    if (c === undefined) continue;
    try { after.set(e.path, applyNoteEdit(c, e)); } catch (err) {
      // 属性区不是简单属性区:在写任何东西之前拒绝,说出是哪篇笔记(审计 r3)
      if (err instanceof UnsafePropertyError) throw new ReportError('rows-invalid', `「${e.path}」${err.message}`);
      throw err;
    }
  }
  // 阶段变化总伴随一条决策事件(新建或替换),所以它的项目已在 touched 里:并行摘要随派生属性一起由 activityPlan 重算(审计 r2 M1)
  if (touched.size === 0) return { edits: [...edits], warnings: [], scope: null };
  // 跟进只动这次事件指向(改前或改后)的那几条;同项目的其他跟进不碰(它们的派生值由启动时的重建维护)
  const scope: ActivityScope = { dealIds: touched, engagementIds: engs };
  const plan = activityPlan(after, scope);
  // 跳过的笔记与键不挡住保存,但要告诉用户(审计 M3);归属对不上的事件也在这里说
  return { edits: mergeEdits([...edits, ...plan.edits]), warnings: describeActivityProblems(plan), scope };
}

/** 同一篇笔记的多次修改合并成一次(同一项目有几条阶段变化时,项目笔记只改一次摘要,取最后一次算出的值;guards 保留第一次的)。 */
function mergeEdits(edits: readonly NoteEdit[]): NoteEdit[] {
  const byPath = new Map<string, NoteEdit>();
  for (const e of edits) {
    const prev = byPath.get(e.path);
    if (!prev) { byPath.set(e.path, { ...e, guards: [...e.guards], patches: [...e.patches] }); continue; }
    prev.guards.push(...e.guards);
    for (const p of e.patches) {
      const i = prev.patches.findIndex(x => x.key === p.key);
      if (i === -1) prev.patches.push(p); else prev.patches[i] = p;
    }
  }
  return [...byPath.values()];
}

export interface StageDecisionInput { engagementId: string; change: StageChangeInput; author: string; day: string; text?: string }

/**
 * 单独记录一次阶段变化(不经周报):一条「决策」事件 + 跟进笔记与项目摘要的修改。校验与周报里的阶段变化完全相同。
 * 事件没有 source(它不属于任何周报)。核心不读系统时钟,日期由调用方给。
 */
export function buildStageDecision(vault: VaultFiles, input: StageDecisionInput, random: () => string): { writes: Write[]; edits: NoteEdit[]; change: StageChange; summary: string; warnings: string[]; activityScope: ActivityScope | null } {
  if (!isValidDate(input.day)) throw new ReportError('rows-invalid', '日期无效。');
  const author = authorKey(input.author); // 空作者在这里抛错
  const engagements = listEngagements(vault);
  const e = engagements.find(x => x.id === input.engagementId);
  if (!e) throw new ReportError('rows-invalid', '找不到这条跟进,请重新选择。');
  const deal = listDeals(vault).find(d => d.id === e.dealId);
  if (!deal) throw new ReportError('rows-invalid', '这条跟进指向的项目不存在。');
  const res = resolveStageChange(e, input.change);
  if ('problem' in res) throw new ReportError('rows-invalid', res.problem);
  const week = mondayOf(input.day);
  const id = newEventId(existingEventIds(vault), new Set([...vault.keys()].map(k => k.toLowerCase())), random);
  const body = oneLine(input.text ?? '') || describeStageChange(res.change);
  const content = serializeFrontmatter({
    event_id: id, deal_id: e.dealId, engagement_id: e.id, type: '决策', week, day: input.day, author, ...stageEventFields(res.change),
  }) + `${body}\n`;
  const summary = res.change.kind === 'outcome' ? `${res.change.from} → 结局「${res.change.outcome}」` : `${res.change.from} → ${res.change.toStage}`;
  const writes: Write[] = [{ path: `${FOLDERS.events}/${id}.md`, content }];
  const act = withActivity(vault, writes, [], [], stageChangeEdits(e, res.change));
  return {
    writes,
    edits: act.edits,
    warnings: act.warnings,
    activityScope: act.scope,
    change: res.change,
    summary: `${deal.name} · ${e.fund}:${summary}`,
  };
}
