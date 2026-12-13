import type { App } from 'obsidian';
import { type LoadedReport, type Row } from '../core/reports';
import { isValidDate, mondayOf } from '../core/weeks';
import { loadSavedReport, saveReport } from './actions';

/** 先完整读取目标周报,再经原保存链路追加;并发变化由周报快照校验拒绝,不覆盖。 */
export async function saveCapture(app: App, author: string, row: Row, expected?: LoadedReport | null, options: { openNote?: boolean } = {}): ReturnType<typeof saveReport> {
  if (!isValidDate(row.day)) throw new Error('请选择有效的记录日期。');
  const week = mondayOf(row.day);
  const saved = expected === undefined ? await loadSavedReport(app, author, week) : expected;
  // 快速记录只接受普通新记录,不让调用方带入旧 ID 或阶段变更。
  const next: Row = { dealId: row.dealId, type: row.type, text: row.text, day: row.day, ...(row.engagementId ? { engagementId: row.engagementId } : {}), ...(row.type === '待办' && row.plannedDay ? {plannedDay: row.plannedDay} : {}) };
  return saveReport(app, { author, week, rows: [...(saved?.rows ?? []), next], affairs: saved?.affairs ?? [], ...(saved ? { base: saved.snapshot } : {}) }, undefined, options);
}
