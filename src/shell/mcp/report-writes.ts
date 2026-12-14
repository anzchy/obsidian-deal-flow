/**
 * #96 的写入提议:周报(新增记录、按事件 ID 修改、追加公司事务)、待办的安排/改期与完成。
 * 预览用核心的同一套构建(buildSave、planReschedule、planComplete),保存走插件已有的周报事务(保存锁、保存日志、快照核对、启动恢复)。
 * 提出时载入的周报快照随提议保存;确认时由保存本身核对磁盘仍是这个快照,变了就拒绝(不按旧快照覆盖)。
 */
import { listDeals } from '../../core/deals';
import { buildSave, loadReport, PROJECT_ONLY, type EventType, type ReportInput, type Row } from '../../core/reports';
import { planComplete, planReschedule, readTodos } from '../../core/todos';
import { isoWeekKey, mondayOf } from '../../core/weeks';
import { clip } from '../../core/mcp/protocol';
import { loadSavedReport, randomHex, saveReport } from '../actions';
import { completeTodo, rescheduleTodo } from '../todos';
import { readVaultFiles } from '../vault-port';
import type { Planner } from './proposals';

type AddArg = { dealId: string; type: EventType; text: string; day: string; engagementId?: string; plannedDay?: string };
type EditArg = { eventId: string; type?: EventType; text?: string; day?: string; engagementId?: string; plannedDay?: string | null };

const eng = (v: string | undefined): string | undefined => (v === undefined ? undefined : v.trim() === 'project-only' ? PROJECT_ONLY : v.trim());

export const reportPlanner: Planner = async (args, { app }) => {
  const author = String(args.author).trim();
  const week = mondayOf(String(args.week));
  const adds = (args.add ?? []) as AddArg[];
  const edits = (args.edit ?? []) as EditArg[];
  const newAffairs = ((args.affairs ?? []) as string[]).map(a => a.trim()).filter(a => a !== '');
  if (adds.length === 0 && edits.length === 0 && newAffairs.length === 0) throw new Error('没有要写的:add、edit、affairs 至少给一项。');
  const files = await readVaultFiles(app, true);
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
  const input: ReportInput = { author, week, rows, affairs: [...(loaded?.affairs ?? []), ...newAffairs], ...(loaded ? { base: loaded.snapshot } : {}) };
  const { plan } = buildSave(files, input, randomHex, { preview: true });
  if (plan.remove.length > 0) throw new Error('这次改动会移除已有记录,本地 MCP 不支持删除记录;请在 Obsidian 里用「写周报」处理。');
  if (plan.noop) return { noop: { message: '内容与已存周报相同,没有要写的。', report: plan.report } };
  const names = new Map(listDeals(files).map(d => [d.id, d.name]));
  const show = (r: Row): string => `${names.get(r.dealId) ?? r.dealId} · ${r.type} · ${r.day}${r.plannedDay ? ` · 计划 ${r.plannedDay}` : ''}:${clip(r.text, 120)}`;
  const changed = (plan.update ?? []).map(u => u.id);
  const lines = [
    `作者:${author} · ${isoWeekKey(week)}(${week} 这一周)`,
    loaded ? `修改已存周报:${loaded.snapshot.path}` : `新建周报:${plan.report}`,
    ...rows.slice(before.size).map(r => `新增 · ${show(r)}`),
    ...changed.map(id => `修改 · ${show(before.get(id)!)} → ${show(rows.find(r => r.eventId === id)!)}`),
    ...newAffairs.map(a => `新增公司事务:${clip(a, 120)}`),
    `其余 ${Math.max(0, before.size - changed.length)} 条已存记录保持不变;不会删除任何记录`,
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
  const files = await readVaultFiles(app, true);
  const t = findTodo(files, id);
  if (t.completedDay) throw new Error('待办已经完成,不能改期或重开。');
  if (t.plannedDay === planned) return { noop: { message: '计划日期没有变化。', todo: todoBrief(files, id) } };
  planReschedule(files, id, planned); // 预检:与保存时同一套规则
  const expected = files.get(t.path)!;
  const name = listDeals(files).find(d => d.id === t.dealId)?.name ?? t.dealId;
  return {
    title: `${planned ? '安排' : '取消安排'}待办:${clip(t.text, 40)}`,
    lines: [`项目:${name}`, `待办:${clip(t.text, 120)}(${t.id},记录于 ${t.day})`, `计划日期:${t.plannedDay ?? '未安排'} → ${planned ?? '未安排'}`, '保留原事件 ID,不新建副本;不算实际动静,不重置超期计时'],
    execute: async () => {
      await rescheduleTodo(app, id, planned, expected); // 待办笔记在确认前被改过就拒绝
      return { todo: todoBrief(await readVaultFiles(app, true), id) };
    },
  };
};

export const completePlanner: Planner = async (args, { app }) => {
  const id = String(args.todoId).trim();
  const day = String(args.completedDay);
  const projectOnly = args.projectOnly === true;
  const files = await readVaultFiles(app, true);
  const t = findTodo(files, id);
  if (t.completedDay) return { noop: { message: `这条待办已于 ${t.completedDay} 完成,不会重复完成。`, todo: todoBrief(files, id) } };
  planComplete(files, id, day, { projectOnly }, randomHex); // 预检:完成日、原跟进是否已结束等
  const expected = files.get(t.path)!;
  const name = listDeals(files).find(d => d.id === t.dealId)?.name ?? t.dealId;
  return {
    title: `完成待办:${clip(t.text, 40)}`,
    lines: [
      `项目:${name}`, `待办:${clip(t.text, 120)}(${t.id})`, `完成日:${day}`,
      `将新增一条关联进展「完成待办:${clip(t.text, 60)}」到「${t.author}」${isoWeekKey(day)} 的周报${projectOnly || !t.engagementId ? '(只归属项目)' : ''}`,
      '待办与这条进展一起写入(全有或全无);完成后两者都锁定',
    ],
    execute: async () => {
      await completeTodo(app, id, day, { projectOnly, expectedText: expected });
      return { todo: todoBrief(await readVaultFiles(app, true), id) };
    },
  };
};

export const REPORT_PLANNERS: Record<string, Planner> = {
  deal_flow_propose_report: reportPlanner,
  deal_flow_propose_todo_reschedule: reschedulePlanner,
  deal_flow_propose_todo_complete: completePlanner,
};
