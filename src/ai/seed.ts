import type { Row } from '../core/reports';

/**
 * 从 AI 工作台放进「写周报」的一批待核对内容。它只是草稿:周报弹窗把它加到表格与公司事务里,
 * 用户照常核对、预览、确认保存,不保存就不写任何文件。行不带事件 ID,永远是新行,不会改动已存记录。
 */
export interface ReportSeed {
  rows: Row[];
  /** 与 rows 一一对应:需要用户核对的提示(公司、日期;空串表示无) */ hints: string[];
  affairs: string[];
  /** 来源说明,显示在周报弹窗里:「手动整理」或「AI 整理」 */ source: string;
  /** 没有放入的内容(例如只有标记的行)及原因:必须告诉用户,不能无声丢弃 */ notes?: string[];
}

const same = (a: Row, b: Row) => a.dealId === b.dealId && a.type === b.type && a.text.trim() === b.text.trim() && a.day === b.day;

/**
 * 把一批放进现有表格:与表格里已有行(含载入的已存记录)完全相同的跳过,公司事务同理;
 * 表格只有一行没动过的空行时替换它。返回新表格、新公司事务与跳过的条数。不改动任何已有行。
 */
export function mergeSeed(current: readonly Row[], currentAffairs: string, seed: ReportSeed, pristineBlank: boolean)
  : { rows: Row[]; affairs: string; added: Row[]; addedHints: string[]; skipped: number } {
  const rows = pristineBlank ? [] : [...current];
  const added: Row[] = [], addedHints: string[] = [];
  let skipped = 0;
  seed.rows.forEach((r, i) => {
    if ([...rows].some(x => same(x, r))) { skipped++; return; }
    const copy: Row = { ...r };
    delete copy.eventId; delete copy.locked; delete copy.stageEvent;
    rows.push(copy); added.push(copy); addedHints.push(seed.hints[i] ?? '');
  });
  const lines = currentAffairs === '' ? [] : currentAffairs.split('\n');
  const have = new Set(lines.map(l => l.trim()));
  for (const a of seed.affairs) {
    if (have.has(a.trim())) { skipped++; continue; }
    lines.push(a); have.add(a.trim());
  }
  return { rows, affairs: lines.join('\n'), added, addedHints, skipped };
}
