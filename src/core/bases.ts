import { FOLDERS, pathSet } from './paths';
import { groupByProperties, sameBaseMeaning } from './base-yaml';

export interface Write { path: string; content: string }
export type VaultFiles = ReadonlyMap<string, string>;

export const PROJECT_BASE_PATH = `${FOLDERS.views}/项目.base`;
export const EVENT_BASE_PATH = `${FOLDERS.views}/事件.base`;
export const ENGAGEMENT_BASE_PATH = `${FOLDERS.views}/跟进.base`;
export const BOARD_BASE_PATH = `${FOLDERS.views}/跟进看板.base`;
export const STALE_BASE_PATH = `${FOLDERS.views}/超期未动.base`;
export const REPORTS_BASE_PATH = `${FOLDERS.views}/周报.base`;
export const ENDED_BASE_PATH = `${FOLDERS.views}/已结束.base`;

/**
 * 版本标记采用 `.base` 文件首行的 YAML 注释(`# deal-flow-base-version: <整数>`)。
 * 理由:
 * 1) `.base` 本质是 YAML,首行 `#` 注释不影响 Obsidian Base 的解析与任何默认视图语义;
 * 2) 版本号随文件本身流转,不需要在 `视图/` 下维护额外元数据文件,避免不同步或污染视图目录;
 * 3) 没有该注释的旧文件(升级前生成)按版本 0 处理,走相同的安全提示与备份流程。
 * 4) 但 Obsidian 的 Bases 在打开、使用视图后会重写文件(真机验收 B9、#12 r3):丢掉这行注释,改引号风格,把列里的 `note.xxx` 写成 `xxx`。
 *    所以「是不是某一版模板」按语义比较(base-yaml.ts:忽略注释、引号、键顺序、空白),标记丢了时按语义认出是哪一版;
 *    认不出(用户改过)时,以插件数据里记录的版本为准,见 effectiveBaseVersion。打开看板/超期视图前的受管检查也按语义比较。
 */
const VERSION_LINE_RE = /^#\s*deal-flow-base-version:\s*(\d+)\s*$/;
const versionHeader = (v: number): string => `# deal-flow-base-version: ${v}\n`;

// 历史无标记模板(版本 0),用于判断用户是否手工改过旧版 `.base`。
const PROJECT_BASE_V0_INITIAL = `filters:
  and:
    - file.hasTag("deal")
views:
  - type: table
    name: 项目
    order:
      - file.name
      - note.deal_id
      - note.aliases
`;

// 与 S0 验证的写法一致:项目页内嵌事件.base,`this` 即内嵌它的项目笔记(docs/validation/S0-2026-12-03.md)。
const PROJECT_BASE_BODY = `filters:
  and:
    - file.hasTag("deal")
views:
  - type: table
    name: 项目
    order:
      - file.name
      - note.deal_id
      - note.aliases
      - note.engagement_summary
`;

// 第 2 版(#12):并行状态(没有跟进显示「未接触」)、最近一次、超期。第 2 版还没有发布过(#12 合并前),审计 M6 的加固直接改在第 2 版里,不再递增。
// 「最近一次」「stale_from」「stale_next」是插件按事件写的派生属性(src/core/activity.ts);超期依赖今天,所以只在视图里用 today() 比较,不存成属性。
const PROJECT_BASE_BODY_V2 = `filters:
  and:
    - file.hasTag("deal")
formulas:
  parallel_status: 'if(note.engagement_summary.isEmpty(), "未接触", note.engagement_summary)'
  stale: 'if(note.stale_from.isEmpty(), "", if(date(note.stale_from) <= today(), if(note.stale_next.isEmpty(), "超期", "超期:" + note.stale_next), ""))'
properties:
  formula.parallel_status:
    displayName: 并行状态
  note.last_activity:
    displayName: 最近一次
  formula.stale:
    displayName: 超期
views:
  - type: table
    name: 项目
    order:
      - file.name
      - note.deal_id
      - note.aliases
      - formula.parallel_status
      - note.last_activity
      - formula.stale
`;

const ENGAGEMENT_BASE_BODY = `filters:
  and:
    - file.inFolder("${FOLDERS.engagements}")
    - 'deal_id == this.deal_id'
views:
  - type: table
    name: 跟进
    order:
      - file.name
      - note.fund_id
      - note.stage
      - note.outcome
      - note.started
`;

// 第 2 版(#12):项目页内嵌的跟进表加「最近一次」与「超期」两列,指出这个项目的哪条跟进超期。
// 公式用嵌套 if 而不是 &&(不确定 && 是否短路,避免对空的 stale_from 求 date());只列带 engagement_id 的笔记。
// 第 2 版尚未发布,这两处加固直接改在第 2 版里(审计 r2 M4,依 VIEW-12)。
const ENGAGEMENT_BASE_BODY_V2 = `filters:
  and:
    - file.inFolder("${FOLDERS.engagements}")
    - '!note.engagement_id.isEmpty()'
    - 'deal_id == this.deal_id'
formulas:
  stale: 'if(!note.outcome.isEmpty(), "", if(note.stale_from.isEmpty(), "", if(date(note.stale_from) <= today(), "超期", "")))'
properties:
  note.last_activity:
    displayName: 最近一次
  formula.stale:
    displayName: 超期
views:
  - type: table
    name: 跟进
    order:
      - file.name
      - note.fund_id
      - note.stage
      - note.outcome
      - note.started
      - note.last_activity
      - formula.stale
`;

// 跟进看板(VIEW-03):一张卡片一条进行中的跟进,按阶段分列。
// 必须按**公式**分组:S0 真机验证(C3a/C3b)按 stage 属性直接分组时拖动卡片会改写甚至删掉 stage,按公式分组则不能拖动。
// 列名前加序号,让列按阶段顺序而不是按字母排。阶段只能经「更改跟进阶段」或周报里的决策变化。
const BOARD_BASE_BODY = `filters:
  and:
    - file.inFolder("${FOLDERS.engagements}")
    - '!note.engagement_id.isEmpty()'
    - 'note.outcome.isEmpty()'
formulas:
  stage_column: 'if(note.stage == "线索", "1 线索", if(note.stage == "初聊", "2 初聊", if(note.stage == "深入", "3 深入", if(note.stage == "立项", "4 立项", if(note.stage == "尽调", "5 尽调", if(note.stage == "投决", "6 投决", "? 阶段无法识别"))))))'
  stale: 'if(note.stale_from.isEmpty(), "", if(date(note.stale_from) <= today(), "超期", ""))'
properties:
  note.deal:
    displayName: 项目
  note.fund_id:
    displayName: 基金
  note.last_activity:
    displayName: 最近一次
  formula.stale:
    displayName: 超期
views:
  - type: kanban
    name: 跟进看板
    groupBy:
      property: formula.stage_column
      direction: ASC
    order:
      - note.deal
      - note.fund_id
      - note.last_activity
      - formula.stale
`;

// 超期未动(VIEW-04):进行中、超期起算日已到的跟进,最久没动的在最前。起算日由插件按归属于该跟进的进展与决策算出(src/core/activity.ts)。
const STALE_BASE_BODY = `filters:
  and:
    - file.inFolder("${FOLDERS.engagements}")
    - '!note.engagement_id.isEmpty()'
    - 'note.outcome.isEmpty()'
    - '!note.stale_from.isEmpty()'
    - 'date(note.stale_from) <= today()'
properties:
  note.deal:
    displayName: 项目
  note.fund_id:
    displayName: 基金
  note.stage:
    displayName: 阶段
  note.last_activity:
    displayName: 最近一次
  note.stale_from:
    displayName: 超期起算日
views:
  - type: table
    name: 超期未动
    order:
      - note.deal
      - note.fund_id
      - note.stage
      - note.last_activity
      - note.stale_from
    sort:
      - property: note.stale_from
        direction: ASC
`;

// 历史无标记模板(版本 0):#26、#28 生成的时间线最后一列是 note.engagement_id;#36 起改为作者、来源两列。
// 两种都是插件生成过的原样文件,都不能被误判成「你改过它」。
const EVENT_BASE_V0_ENGAGEMENT_COLUMN = `filters:
  and:
    - file.inFolder("${FOLDERS.events}")
    - 'deal_id == this.deal_id'
views:
  - type: table
    name: 时间线
    order:
      - file.name
      - note.day
      - note.type
      - note.engagement_id
`;

const EVENT_BASE_BODY = `filters:
  and:
    - file.inFolder("${FOLDERS.events}")
    - 'deal_id == this.deal_id'
views:
  - type: table
    name: 时间线
    order:
      - file.name
      - note.day
      - note.type
      - note.author
      - note.source
`;

// 第 2 版(#14):加「原因」列。阶段回退、结局(含放弃)的决策事件带 reason(src/core/stages.ts 的 stageEventFields),
// 这样 J5「公司再来了」在项目页的时间线里就能看到当时的放弃原因,不必打开那条事件或旧跟进。筛选不变,行不变。
const EVENT_BASE_BODY_V2 = `filters:
  and:
    - file.inFolder("${FOLDERS.events}")
    - 'deal_id == this.deal_id'
properties:
  note.reason:
    displayName: 原因
views:
  - type: table
    name: 时间线
    order:
      - file.name
      - note.day
      - note.type
      - note.author
      - note.source
      - note.reason
`;

// 周报列表(VIEW-07):所有周报,按周(新的在前)再按作者。周报的 week 是那一周的周一,文件名里有 ISO 周(如 2026-W49-作者甲)。
// 记录条数没有列:周报笔记上没有这个属性,事件是正文里的行,Base 读不到正文(见账簿 VIEW-07 的限制)。不分组,所以没有任何可拖动改写的东西。
const REPORTS_BASE_BODY = `filters:
  and:
    - file.inFolder("${FOLDERS.reports}")
    - 'note.type == "weekly"'
properties:
  note.week:
    displayName: 周(周一)
  note.author:
    displayName: 作者
views:
  - type: table
    name: 周报
    order:
      - file.name
      - note.week
      - note.author
    sort:
      - property: note.week
        direction: DESC
      - property: note.author
        direction: ASC
`;

// 已结束(VIEW-05):有结局的跟进,按公式分成「1 已投」「2 放弃」「3 观察池」三组(带序号让组按这个顺序排;S0 C3a:不按属性直接分组)。
// 放弃原因只对放弃显示;放弃却没有原因(手工改坏的数据)显示「(缺放弃原因)」而不是空白。组内最近有动静的在前。
// 跟进笔记上没有「结束日期」属性,所以不按结束日期排(见账簿 VIEW-05 的限制)。
const ENDED_BASE_BODY = `filters:
  and:
    - file.inFolder("${FOLDERS.engagements}")
    - '!note.engagement_id.isEmpty()'
    - '!note.outcome.isEmpty()'
formulas:
  outcome_group: 'if(note.outcome == "已投", "1 已投", if(note.outcome == "放弃", "2 放弃", if(note.outcome == "观察池", "3 观察池", "? 结局无法识别")))'
  reason: 'if(note.outcome == "放弃", if(note.drop_reason.isEmpty(), "(缺放弃原因)", note.drop_reason), "")'
properties:
  note.deal:
    displayName: 项目
  note.fund_id:
    displayName: 基金
  note.outcome:
    displayName: 结局
  formula.reason:
    displayName: 放弃原因
  note.started:
    displayName: 起始
  note.last_activity:
    displayName: 最近一次
views:
  - type: table
    name: 已结束
    groupBy:
      property: formula.outcome_group
      direction: ASC
    order:
      - note.deal
      - note.fund_id
      - note.outcome
      - formula.reason
      - note.started
      - note.last_activity
    sort:
      - property: note.last_activity
        direction: DESC
`;

export interface BaseSpec {
  readonly path: string;
  readonly label: string;
  readonly version: number;
  readonly content: string;
  readonly whatsNew: string;
  /** 各历史版本对应的原始未修改模板,用于检测用户是否手工改过。 */
  readonly historical: Readonly<Record<number, readonly string[]>>;
}

export const BASE_SPECS: readonly BaseSpec[] = [
  {
    path: PROJECT_BASE_PATH,
    label: '项目.base',
    version: 2,
    content: versionHeader(2) + PROJECT_BASE_BODY_V2,
    whatsNew: '新增「并行状态」(每条跟进的阶段或结局,没有跟进显示「未接触」)、「最近一次」「超期」三列;第 1 版加入的跟进汇总(engagement_summary)现在显示在「并行状态」里',
    historical: { 0: [PROJECT_BASE_V0_INITIAL, PROJECT_BASE_BODY], 1: [versionHeader(1) + PROJECT_BASE_BODY] },
  },
  {
    path: ENGAGEMENT_BASE_PATH,
    label: '跟进.base',
    version: 2,
    content: versionHeader(2) + ENGAGEMENT_BASE_BODY_V2,
    whatsNew: '项目页的跟进表新增「最近一次」「超期」两列,指出哪条跟进超期未动',
    historical: { 0: [ENGAGEMENT_BASE_BODY], 1: [versionHeader(1) + ENGAGEMENT_BASE_BODY] },
  },
  {
    path: BOARD_BASE_PATH,
    label: '跟进看板.base',
    version: 1,
    content: versionHeader(1) + BOARD_BASE_BODY,
    whatsNew: '跟进看板:按阶段分列,一张卡片一条进行中的跟进(按公式分组,不能拖动)',
    historical: {},
  },
  {
    path: STALE_BASE_PATH,
    label: '超期未动.base',
    version: 1,
    content: versionHeader(1) + STALE_BASE_BODY,
    whatsNew: '超期未动:距归属于它的最近一条进展或决策超过 30 天的进行中跟进',
    historical: {},
  },
  {
    path: EVENT_BASE_PATH,
    label: '事件.base',
    version: 2,
    content: versionHeader(2) + EVENT_BASE_BODY_V2,
    whatsNew: '时间线新增「原因」列:阶段回退与结局(含放弃)的原因直接显示在项目页里;第 1 版起时间线显示「作者」「来源」两列(来源可点击跳回周报原文)',
    historical: { 0: [EVENT_BASE_V0_ENGAGEMENT_COLUMN, EVENT_BASE_BODY], 1: [versionHeader(1) + EVENT_BASE_BODY] },
  },
  {
    path: REPORTS_BASE_PATH,
    label: '周报.base',
    version: 1,
    content: versionHeader(1) + REPORTS_BASE_BODY,
    whatsNew: '周报列表:所有周报按周(新的在前)与作者列出',
    historical: {},
  },
  {
    path: ENDED_BASE_PATH,
    label: '已结束.base',
    version: 1,
    content: versionHeader(1) + ENDED_BASE_BODY,
    whatsNew: '已结束:已投、放弃、观察池的跟进分三组列出,放弃的显示放弃原因',
    historical: {},
  },
];

export interface BaseUpdate {
  readonly path: string;
  readonly label: string;
  readonly currentVersion: number;
  readonly latestVersion: number;
  readonly whatsNew: string;
  readonly modified: boolean;
  readonly currentContent: string;
  readonly latestContent: string;
}

export type DismissedVersions = Readonly<Record<string, number>>;

const normalizeText = (s: string): string => s.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\n+$/, '');

/** 读取 `.base` 文件里的模板版本号;没有版本标记或格式无效时按版本 0 处理。 */
export function parseBaseVersion(content: string): number {
  // 只认**首行**:文件中间或末尾出现同样的文字(用户的注释、多行字符串)不算版本标记,不能被它欺骗
  const firstLine = content.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  const m = VERSION_LINE_RE.exec(firstLine);
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/**
 * 内容与模板是否「同一个视图」:逐字相同(忽略换行风格与末尾空行),或语义相同——Obsidian 的 Bases 打开视图后会重写文件
 * (丢注释与版本标记、改引号、`note.xxx` 写成 `xxx`),这些不算用户改过(真机验收 r3,见 base-yaml.ts)。
 */
function sameTemplate(content: string, template: string): boolean {
  return normalizeText(content) === normalizeText(template) || sameBaseMeaning(content, template);
}

/** 判断用户是否手工改过该 `.base`(与它所记录版本的原始模板含义不同)。 */
export function isBaseModified(spec: BaseSpec, content: string, version: number): boolean {
  const originals = version === spec.version ? [spec.content] : (spec.historical[version] ?? []);
  return !originals.some(t => sameTemplate(content, t));
}

/** 没有版本标记时,内容与哪一版模板含义相同(取最高的一版);都不同返回 null。 */
function semanticVersion(spec: BaseSpec, content: string): number | null {
  const versions: Array<[number, readonly string[]]> = [[spec.version, [spec.content]], ...Object.entries(spec.historical).map(([v, ts]) => [Number(v), ts] as [number, readonly string[]])];
  versions.sort((a, b) => b[0] - a[0]);
  for (const [v, ts] of versions) if (ts.some(t => sameBaseMeaning(content, t))) return v;
  return null;
}

/** 从插件持久化数据中安全读取「保留我的版本」记录。 */
export function readDismissedBaseVersions(data: unknown): DismissedVersions {
  return readVersionMap(data, 'dismissedBaseVersions');
}

/** 插件数据里记的「这个视图文件当前是哪一版」:路径 → 版本号。 */
export type RecordedVersions = Readonly<Record<string, number>>;

/**
 * 从插件持久化数据里读出各视图的已记录版本。
 * 为什么要记:版本标记写在文件首行,但 Obsidian 自带的 Bases 编辑器重写文件时会把首行注释丢掉
 * (真机验收 B9 复现:隐藏一列后标记没了,重启被误判成版本 0 +「你改过它」)。所以插件在自己的数据里也记一份。
 */
export function readRecordedBaseVersions(data: unknown): RecordedVersions {
  return readVersionMap(data, 'baseVersions');
}

function readVersionMap(data: unknown, key: string): Record<string, number> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const raw = (data as Record<string, unknown>)[key];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) out[k] = v;
  }
  return out;
}

/** 内容与某个已知的「版本 0」历史模板逐字相同(忽略换行风格与末尾空行):这就是原样的旧模板。 */
function isPristineOldTemplate(spec: BaseSpec, content: string): boolean {
  const norm = normalizeText(content);
  return (spec.historical[0] ?? []).some(t => normalizeText(t) === norm);
}

/**
 * 一个视图文件现在是哪一版。优先级:
 * 1) 文件首行有版本标记 → 以标记为准;
 * 2) 没有标记,但内容是原样的旧模板 → 版本 0(防止把从备份恢复的真旧文件按记录当成新版);
 * 3) 没有标记,但与某一版模板含义相同(被 Obsidian 的 Bases 重写过:丢了注释、改了引号)→ 就是那一版(几版含义相同时取最高的一版);
 *    这样即使插件数据里没有记录(视图是会话中途新建的、或数据被重置),也不会被当成版本 0 反复提示更新、误报「你改过它」(真机验收 r3);
 * 4) 都不是(被用户改过)→ 用插件数据里记录的版本,没有记录才算 0。
 */
export function effectiveBaseVersion(spec: BaseSpec, content: string, recorded: RecordedVersions = {}): number {
  const marked = parseBaseVersion(content);
  if (marked > 0) return marked;
  if (isPristineOldTemplate(spec, content)) return 0;
  return semanticVersion(spec, content) ?? recorded[spec.path] ?? 0;
}

export interface RecordChanges { readonly set: Record<string, number>; readonly clear: string[] }

/**
 * 启动时让记录跟上磁盘上**能确认**的事实:
 * - 文件首行有版本标记 → 标记就是真值,记录与它不同(没记、更旧、或更新)就同步成标记(所以可以降级:用户换回了旧版备份);
 * - 没有标记,但内容是原样的旧模板 → 它确实是版本 0,记录里若还留着更新的版本就清除(否则之后在 Bases 界面改动这份旧文件、
 *   标记与原样都没了,残留的记录会把它误判成新版,用户就再也收不到该有的更新提示);
 * - 没有标记、也不是原样旧模板(例如被 Bases 编辑器重写过)→ 不动记录:这正是记录存在的意义。
 */
export function reconcileRecordedVersions(vault: VaultFiles, recorded: RecordedVersions = {}, specs: readonly BaseSpec[] = BASE_SPECS): RecordChanges {
  const set: Record<string, number> = {};
  const clear: string[] = [];
  for (const spec of specs) {
    const content = vault.get(spec.path);
    if (content === undefined) continue;
    const marked = parseBaseVersion(content);
    const rec = recorded[spec.path] ?? 0;
    if (marked > 0) { if (marked !== rec) set[spec.path] = marked; }
    else if (rec > 0 && isPristineOldTemplate(spec, content)) clear.push(spec.path);
  }
  return { set, clear };
}

/** 把变更应用到记录上(纯函数,返回新对象)。 */
export function applyRecordChanges(recorded: RecordedVersions, changes: RecordChanges): Record<string, number> {
  const out: Record<string, number> = { ...recorded, ...changes.set };
  for (const p of changes.clear) delete out[p];
  return out;
}

/**
 * 找出 vault 中版本低于默认模板且未被用户针对该版本忽略的 `.base` 文件。
 * 纯只读检查,绝不修改任何文件。
 */
export function findOutdatedBases(
  vault: VaultFiles,
  dismissed: DismissedVersions = {},
  specs: readonly BaseSpec[] = BASE_SPECS,
  recorded: RecordedVersions = {},
): BaseUpdate[] {
  const out: BaseUpdate[] = [];
  for (const spec of specs) {
    const content = vault.get(spec.path);
    if (content === undefined) continue;
    const currentVersion = effectiveBaseVersion(spec, content, recorded);
    if (currentVersion >= spec.version) continue;
    if ((dismissed[spec.path] ?? 0) >= spec.version) continue;
    out.push({
      path: spec.path,
      label: spec.label,
      currentVersion,
      latestVersion: spec.version,
      whatsNew: spec.whatsNew,
      modified: isBaseModified(spec, content, currentVersion),
      currentContent: content,
      latestContent: spec.content,
    });
  }
  return out;
}

/** 在同目录生成不冲突的备份路径(大小写不敏感):优先 `<path>.bak`,已存在则 `<path>.bak.2`、`.bak.3`…。 */
export function nextBackupPath(basePath: string, existingPaths: Iterable<string>): string {
  const taken = pathSet(existingPaths);
  const first = `${basePath}.bak`;
  if (!taken(first)) return first;
  for (let n = 2; ; n++) {
    const candidate = `${basePath}.bak.${n}`;
    if (!taken(candidate)) return candidate;
  }
}

/** 生成简洁的逐行差异文本(LCS),供「查看差异」展示。 */
/** 差异最多对比这么多行;更长的文件只比较开头并提示被省略(普通 .base 只有几十行)。 */
export const MAX_DIFF_LINES = 400;

export function formatBaseDiff(currentContent: string, latestContent: string): string {
  const allA = normalizeText(currentContent).split('\n');
  const allB = normalizeText(latestContent).split('\n');
  const omitted = Math.max(0, allA.length - MAX_DIFF_LINES) + Math.max(0, allB.length - MAX_DIFF_LINES);
  const a = allA.slice(0, MAX_DIFF_LINES);
  const b = allB.slice(0, MAX_DIFF_LINES);
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const lines: string[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { lines.push(`  ${a[i]}`); i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) { lines.push(`- ${a[i]}`); i++; }
    else { lines.push(`+ ${b[j]}`); j++; }
  }
  while (i < m) lines.push(`- ${a[i++]}`);
  while (j < n) lines.push(`+ ${b[j++]}`);
  if (omitted > 0) lines.push(`… 文件很长,只对比了前 ${MAX_DIFF_LINES} 行,已省略 ${omitted} 行`);
  return lines.join('\n');
}

/** 返回需要创建的 .base 文件;已存在的(哪怕被用户改过)绝不覆盖。 */
export function ensureBaseFiles(vault: VaultFiles): Write[] {
  const out: Write[] = [];
  for (const spec of BASE_SPECS) {
    if (!vault.has(spec.path)) out.push({ path: spec.path, content: spec.content });
  }
  return out;
}

/**
 * 打开插件的看板或超期视图之前的检查(审计 M2):用户 vault 里同名的文件不一定还是插件的受管模板。
 * - 有视图按属性直接分组(不是 formula.*):在看板里拖动卡片会直接改写该属性,绕过阶段校验——最要紧的提示;
 * - 内容与任何一版插件模板含义都不同(手工改过):筛选口径可能与插件不同。只是被 Bases 重写过(丢注释、改引号、键的顺序)不算,按语义比较。
 * 返回要提示的话;是受管模板时返回 null。只读,不改文件。
 */
export function managedBaseWarning(spec: BaseSpec, content: string, recorded: RecordedVersions = {}): string | null {
  // 按解析出的结构取分组属性(引号已去掉);解析不了时退回按行查找,并去掉引号
  const grouped = groupByProperties(content) ?? [...content.matchAll(/groupBy:\s*\n\s+property:\s*(\S+)/g)].map(m => m[1]!.replace(/^['"]|['"]$/g, ''));
  const byProperty = grouped.filter(p => !p.startsWith('formula.'));
  if (byProperty.length > 0) {
    return `「${spec.label}」不是插件的受管版本:它按属性「${byProperty.join('、')}」直接分组,在看板里拖动卡片会直接改写这个属性(阶段、结局这类数据就不经校验地变了)。请不要拖动卡片;要恢复插件的版本,可以把这个文件改名备份后重启 Obsidian,插件会重新生成。`;
  }
  const v = effectiveBaseVersion(spec, content, recorded);
  if (v > 0 && v <= spec.version && !isBaseModified(spec, content, v)) return null;
  if (v === 0 && !isBaseModified(spec, content, 0) && (spec.historical[0] ?? []).length > 0) return null;
  return `「${spec.label}」不是插件的受管版本(内容被改过),显示的内容和筛选口径可能与插件不同${spec.path.endsWith('看板.base') ? ',拖拽也可能改变阶段' : ''}。要恢复插件的版本,可以把这个文件改名备份后重启 Obsidian,插件会重新生成。`;
}
