/**
 * #96 的写入提议:周报(新增记录、按事件 ID 修改、追加公司事务)、待办的安排/改期与完成。
 * 预览用核心的同一套构建(buildSave、planReschedule、planComplete),保存走插件已有的周报事务(保存锁、保存日志、快照核对、启动恢复)。
 * 提出时载入的周报快照随提议保存;确认时由保存本身核对磁盘仍是这个快照,变了就拒绝(不按旧快照覆盖)。
 */
import { listDeals } from '../../core/deals';
import { engagementLabels, listEngagements, type Engagement } from '../../core/engagements';
import { buildSave, loadReport, normalizeAffairs, PROJECT_ONLY, resolveEngagement, type EventType, type ReportInput, type Row } from '../../core/reports';
import { oneLine } from '../../core/report-format';
import { planComplete, planReschedule, readTodos } from '../../core/todos';
import { isoWeekKey, mondayOf } from '../../core/weeks';
import { clip } from '../../core/mcp/protocol';
import { loadSavedReport, randomHex, saveReport } from '../actions';
import { completeTodo, rescheduleTodo } from '../todos';
import { readSettled } from './read';
import type { Planner } from './proposals';

type AddArg = { dealId: string; type: EventType; text: string; day: string; engagementId?: string; plannedDay?: string };
type EditArg = { eventId: string; type?: EventType; text?: string; day?: string; engagementId?: string; plannedDay?: string | null };

const eng = (v: string | undefined): string | undefined => (v === undefined ? undefined : v.trim() === 'project-only' ? PROJECT_ONLY : v.trim());

/** 一条记录实际会归到哪里,以及给人看的说法。与 buildSave 的口径一致:沿用原归属,或按 resolveEngagement 解析(没选时唯一可归属才自动)。 */
function attribution(es: readonly Engagement[], row: Row, orig?: Row): { id: string | null; label: string } {
  const labels = engagementLabels(es);
  const name = (id: string): string => `${labels[id] ?? '找不到的跟进'}(${id})`;
  const kept = orig !== undefined && orig.dealId === row.dealId && (orig.engagementId ?? '') === (row.engagementId ?? '');
  if (kept) {
    const id = orig.engagementId === undefined || orig.engagementId === PROJECT_ONLY || orig.engagementId === '' ? null : orig.engagementId;
    return { id, label: id === null ? '仅项目' : name(id) };
  }
  const r = resolveEngagement(es, row);
  if ('problem' in r) throw new Error(r.problem);
  const chosen = row.engagementId ?? '';
  if (r.id === null) return { id: null, label: chosen === PROJECT_ONLY ? '仅项目(明确选择)' : '仅项目(项目没有可归属的跟进)' };
  return { id: r.id, label: chosen === '' ? `${name(r.id)}— 自动:项目唯一可归属的跟进` : name(r.id) };
}

export const reportPlanner: Planner = async (args, { app }) => {
  const author = String(args.author).trim();
  const week = mondayOf(String(args.week));
  const adds = (args.add ?? []) as AddArg[];
  const edits = (args.edit ?? []) as EditArg[];
  const newAffairs = ((args.affairs ?? []) as string[]).filter(a => a.trim() !== '');
  if (adds.length === 0 && edits.length === 0 && newAffairs.length === 0) throw new Error('没有要写的:add、edit、affairs 至少给一项。');
  const files = await readSettled(app, true);
  const loaded = loadReport(files, author, week);
  const rows: Row[] = (loaded?.rows ?? []).map(r => ({ ...r }));
  const before = new Map(rows.map(r => [r.eventId!, { ...r }]));
  const seen = new Set<string>();
  for (const e of edits) {
    if (seen.has(e.eventId)) throw new Error(`同一条记录(${e.eventId})在 edit 里出现了两次。`);
    seen.add(e.eventId);
    const row = rows.find(r => r.eventId === e.eventId);
    if (!row) throw new Error(`${isoWeekKey(week)}「${author}」的周报里没有这条记录(${e.eventId})。`);
    if (row.locked) throw new Error(`这条记录${row.locked.replace(/^🔒\s*/, '')};不可修改,只能用新事件更正。`);
    if (e.type !== undefined) row.type = e.type;
    if (e.text !== undefined) row.text = e.text;
    if (e.day !== undefined) row.day = e.day;
    if (e.engagementId !== undefined) row.engagementId = eng(e.engagementId)!;
    if (e.plannedDay === null) delete row.plannedDay;
    else if (e.plannedDay !== undefined) row.plannedDay = e.plannedDay;
  }
  for (const a of adds) {
    rows.push({
      dealId: a.dealId, type: a.type, text: a.text, day: a.day,
      ...(a.engagementId !== undefined ? { engagementId: eng(a.engagementId)! } : {}),
      ...(a.plannedDay !== undefined ? { plannedDay: a.plannedDay } : {}),
    });
  }
  // 归属在提出时定下来并写进要保存的行:确认之前别处新建或结束了跟进,也不会静默换成另一条(要么按看到的保存,要么保存校验失败)
  const engagements = listEngagements(files);
  const attrs = rows.map(r => attribution(engagements, r, r.eventId ? before.get(r.eventId) : undefined));
  rows.forEach((r, k) => { if (!r.eventId) r.engagementId = attrs[k]!.id ?? PROJECT_ONLY; });
  const addedAffairs = normalizeAffairs(newAffairs);
  const input: ReportInput = { author, week, rows, affairs: [...(loaded?.affairs ?? []), ...addedAffairs], ...(loaded ? { base: loaded.snapshot } : {}) };
  const { plan } = buildSave(files, input, randomHex, { preview: true });
  if (plan.remove.length > 0) throw new Error('这次改动会移除已有记录,本地 MCP 不支持删除记录;请在 Obsidian 里用「写周报」处理。');
  if (plan.noop) return { noop: { message: '内容与已存周报相同,没有要写的。', report: plan.report } };
  const names = new Map(listDeals(files).map(d => [d.id, d.name]));
  const changed = new Set((plan.update ?? []).map(u => u.id));
  // 给人看的就是要写进去的:全文(按保存时的单行写法)、项目、归属、类型、日期、计划日期;不截断
  const field = (label: string, a: string, b?: string): string => (b === undefined || a === b ? `${label}:${a}` : `${label}:${a} → ${b}`);
  const describe = (r: Row, k: number): string => {
    const orig = r.eventId ? before.get(r.eventId) : undefined;
    const at = attrs[k]!;
    if (!orig) {
      return ['新增记录', field('项目', `${names.get(r.dealId) ?? r.dealId}(${r.dealId})`), field('类型', r.type), field('日期', r.day),
        ...(r.type === '待办' ? [field('计划日期', r.plannedDay ?? '未安排')] : []), field('归属', at.label), field('正文', oneLine(r.text))].join('\n');
    }
    const was = attribution(engagements, orig, orig).label;
    return [`修改记录 · ${r.eventId}`, field('项目', `${names.get(r.dealId) ?? r.dealId}(${r.dealId})`), field('类型', orig.type, r.type), field('日期', orig.day, r.day),
      ...(orig.type === '待办' || r.type === '待办' ? [field('计划日期', orig.plannedDay ?? '未安排', r.type === '待办' ? (r.plannedDay ?? '未安排') : '无(不是待办)')] : []),
      field('归属', was, at.label.replace(/— 自动:项目唯一可归属的跟进$/, '')), field('正文', orig.text, oneLine(r.text))].join('\n');
  };
  const lines = [
    `作者:${author} · ${isoWeekKey(week)}(${week} 这一周)`,
    loaded ? `修改已存周报:${loaded.snapshot.path}` : `新建周报:${plan.report}`,
    ...rows.map((r, k) => (r.eventId && !changed.has(r.eventId) ? null : describe(r, k))).filter((x): x is string => x !== null),
    ...addedAffairs.map(a => `新增公司事务:${a}`),
    `其余 ${Math.max(0, before.size - changed.size)} 条已存记录保持不变;不会删除任何记录`,
  ];
  return {
    title: `${loaded ? '修改' : '新建'}周报:${author} · ${isoWeekKey(week)}`, lines,
    execute: async () => {
      // 与「写周报」同一条保存路径:快照不符(别处改过)、新建时周报已存在,都会拒绝且不写
      const saved = await saveReport(app, input, randomHex, { openNote: false });
      const back = await loadSavedReport(app, author, week);
      const ids = new Set([...saved.plan.add.map(i => i.id), ...changed]);
      return {
        report: saved.path,
        rows: (back?.rows ?? []).filter(r => ids.has(r.eventId!)).map(r => ({ eventId: r.eventId, dealId: r.dealId, type: r.type, day: r.day, text: clip(r.text), ...(r.plannedDay ? { plannedDay: r.plannedDay } : {}) })),
        totalRows: back?.rows.length ?? 0, affairs: back?.affairs.length ?? 0, warnings: saved.warnings,
      };
    },
  };
};

function todoBrief(files: ReadonlyMap<string, string>, id: string) {
  const t = readTodos(files).todos.find(x => x.id === id);
  return t ? { todoId: t.id, text: clip(t.text), day: t.day, plannedDay: t.plannedDay, completedDay: t.completedDay, completionEventId: t.completionEventId } : null;
}

function findTodo(files: ReadonlyMap<string, string>, id: string) {
  const read = readTodos(files);
  const t = read.todos.find(x => x.id === id);
  if (!t) {
    const why = read.problems.find(p => p.path.endsWith(`/${id}.md`));
    throw new Error(why ? `这条待办的数据有问题:${why.message}` : '找不到这条待办(todoId 应是待办的事件 ID)。');
  }
  return t;
}

export const reschedulePlanner: Planner = async (args, { app }) => {
  const id = String(args.todoId).trim();
  const planned = args.plannedDay === null ? null : String(args.plannedDay);
  const files = await readSettled(app, true);
  const t = findTodo(files, id);
  if (t.completedDay) throw new Error('待办已经完成,不能改期或重开。');
  if (t.plannedDay === planned) return { noop: { message: '计划日期没有变化。', todo: todoBrief(files, id) } };
  planReschedule(files, id, planned); // 预检:与保存时同一套规则
  const expected = files.get(t.path)!;
  const name = listDeals(files).find(d => d.id === t.dealId)?.name ?? t.dealId;
  return {
    title: `${planned ? '安排' : '取消安排'}待办:${clip(t.text, 40)}`,
    lines: [`项目:${name}(${t.dealId})`, `待办:${t.id},记录于 ${t.day}`, `正文:${t.text}`, `计划日期:${t.plannedDay ?? '未安排'} → ${planned ?? '未安排'}`, '保留原事件 ID,不新建副本;不算实际动静,不重置超期计时'],
    execute: async () => {
      await rescheduleTodo(app, id, planned, expected); // 待办笔记在确认前被改过就拒绝
      return { todo: todoBrief(await readSettled(app, true), id) };
    },
  };
};

export const completePlanner: Planner = async (args, { app }) => {
  const id = String(args.todoId).trim();
  const day = String(args.completedDay);
  const projectOnly = args.projectOnly === true;
  const files = await readSettled(app, true);
  const t = findTodo(files, id);
  if (t.completedDay) return { noop: { message: `这条待办已于 ${t.completedDay} 完成,不会重复完成。`, todo: todoBrief(files, id) } };
  // 预检并取出将新增的那条关联进展:确认框里显示的正文、日期、归属、周报就是保存时同一套构建出来的
  const built = planComplete(files, id, day, { projectOnly }, randomHex);
  const progress = built.input.rows.at(-1)!;
  const engId = progress.engagementId === PROJECT_ONLY || !progress.engagementId ? null : progress.engagementId;
  const label = engId === null ? '仅项目' : `${engagementLabels(listEngagements(files))[engId] ?? engId}(${engId})`;
  const expected = files.get(t.path)!;
  const name = listDeals(files).find(d => d.id === t.dealId)?.name ?? t.dealId;
  return {
    title: `完成待办:${clip(t.text, 40)}`,
    lines: [
      `项目:${name}(${t.dealId})`, `待办:${t.id}`, `待办正文:${t.text}`, `完成日:${day}`,
      [`新增关联进展 · 写入「${t.author}」${isoWeekKey(day)} 的周报(${built.built.plan.report})`, `类型:进展`, `日期:${progress.day}`, `归属:${label}`, `正文:${oneLine(progress.text)}`].join('\n'),
      '待办与这条进展一起写入(全有或全无);完成后两者都锁定',
    ],
    execute: async () => {
      await completeTodo(app, id, day, { projectOnly, expectedText: expected });
      return { todo: todoBrief(await readSettled(app, true), id) };
    },
  };
};

export const REPORT_PLANNERS: Record<string, Planner> = {
  deal_flow_propose_report: reportPlanner,
  deal_flow_propose_todo_reschedule: reschedulePlanner,
  deal_flow_propose_todo_complete: completePlanner,
};
