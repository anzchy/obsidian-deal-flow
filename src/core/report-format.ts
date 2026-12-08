import type { Deal } from './deals';
import { isoWeekKey } from './weeks';

/** 周报正文的格式:生成、解析、与「按事件重新生成的正文」比对。只处理正文(frontmatter 由调用方管)。 */

export const AFFAIRS_HEADING = '## 公司事务';
/** 记录标记只认行尾那一个(正文里即使出现像标记的文字也不会被当成 ID)。 */
export const EV_MARK = /<!-- ev:(ev-[0-9A-Za-z]+) -->\s*$/;

export const oneLine = (s: string): string => s.trim().replace(/\s*\n\s*/g, ' ');

export interface BodyItem { id: string; type: string; text: string }
export interface BodyGroup { deal: Deal; items: BodyItem[] }

const dealLink = (d: Deal): string => `[[${d.path.replace(/\.md$/, '')}|${d.name}]]`;

/** 周报正文:标题,按项目分小节(小节顺序 = 传入顺序),最后是公司事务(没有就不写)。 */
export function renderBody(week: string, groups: readonly BodyGroup[], affairs: readonly string[]): string {
  const blocks = groups.map(g => `## ${dealLink(g.deal)}\n${g.items.map(i => `- ${i.type}:${oneLine(i.text)} <!-- ev:${i.id} -->`).join('\n')}\n`);
  if (affairs.length > 0) blocks.push(`${AFFAIRS_HEADING}\n${affairs.map(a => `- ${a}`).join('\n')}\n`);
  return `# ${isoWeekKey(week)} 周报\n\n${blocks.join('\n')}`;
}

/** 按行在表格里出现的顺序分组:项目第一次出现的顺序决定小节顺序,小节内保持表格顺序。 */
export function groupByDeal<T extends { dealId: string }>(items: readonly T[]): Array<[string, T[]]> {
  const m = new Map<string, T[]>();
  for (const it of items) m.set(it.dealId, [...(m.get(it.dealId) ?? []), it]);
  return [...m];
}

/**
 * 从正文里读出:项目小节里的记录 ID(按出现顺序)与公司事务的条目。公司事务小节里的标记不算记录。
 * idLines:每个 ID 所在的行(相对正文,从 0 起),与 ids 一一对应——用来在提示里写出行号。
 */
export function parseBody(body: string): { ids: string[]; affairs: string[]; idLines: number[] } {
  const ids: string[] = [];
  const idLines: number[] = [];
  const affairs: string[] = [];
  let mode: 'none' | 'project' | 'affairs' = 'none';
  for (const [i, raw] of normLines(body).entries()) {
    if (raw.startsWith('## ')) { mode = raw === AFFAIRS_HEADING ? 'affairs' : 'project'; continue; }
    if (raw.startsWith('# ')) { mode = 'none'; continue; }
    if (mode === 'affairs') { if (raw.startsWith('- ')) affairs.push(raw.slice(2).trim()); continue; }
    if (mode !== 'project') continue;
    const m = EV_MARK.exec(raw);
    if (m) { ids.push(m[1]!); idLines.push(i); }
  }
  return { ids, affairs, idLines };
}

/** 比对用的行:去 BOM,CRLF 视同 LF,行尾空白与文末空行忽略。 */
export function normLines(text: string): string[] {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n').map(l => l.trimEnd());
  while (lines.length > 0 && lines.at(-1) === '') lines.pop();
  return lines;
}

/** 标题里的链接:目标(笔记路径不含 `]` 与 `|`)之后的显示文字可以含任何字符,包括 `]`。 */
const HEADING_LINK = /^## \[\[([^\]|]+)(?:\|.*)?\]\]$/;

/** 小节标题里的链接指向哪个项目:按项目笔记路径(带不带 .md)或文件名;找不到返回 null。 */
export function headingDeal(line: string, deals: readonly Deal[]): string | null {
  const m = HEADING_LINK.exec(line);
  if (!m) return null;
  const t = m[1]!.trim().replace(/\.md$/, '').toLowerCase();
  const hit = deals.find(d => d.path.replace(/\.md$/, '').toLowerCase() === t)
    ?? deals.find(d => d.path.replace(/^.*\//, '').replace(/\.md$/, '').toLowerCase() === t);
  return hit?.id ?? null;
}

/**
 * 实际正文与期望正文的第一处不同(行号从 0 起,相对正文;空行不算);相同返回 null。
 * 项目小节标题只要链接指向同一个项目就算相同(改名后链接或显示文字变了不算改动)。
 */
export function firstDifference(actual: string, expected: string, deals: readonly Deal[]): { index: number; actual: string; expected: string } | null {
  // 空行不参与比较(多一个少一个空行不是内容改动);index 指向实际正文里的行
  const a = normLines(actual).map((line, index) => ({ line, index })).filter(x => x.line !== '');
  const e = normLines(expected).filter(l => l !== '');
  for (let i = 0; i < Math.max(a.length, e.length); i++) {
    const x = a[i]?.line, y = e[i];
    if (x === y) continue;
    if (x !== undefined && y !== undefined && y.startsWith('## [[')) {
      const want = headingDeal(y, deals);
      if (want !== null && headingDeal(x, deals) === want) continue;
    }
    return { index: a[i]?.index ?? normLines(actual).length, actual: x ?? '', expected: y ?? '' };
  }
  return null;
}

/** 事件的 source 是否指向这篇周报(接受 `[[路径]]`、`[[路径|…]]`、裸路径,带不带 .md,不区分大小写)。 */
export function sourcePointsTo(source: unknown, reportPath: string): boolean {
  if (typeof source !== 'string') return false;
  const s = source.trim().replace(/^\[\[/, '').replace(/\]\]$/, '').replace(/\|.*$/, '').replace(/\.md$/, '').trim().toLowerCase();
  return s !== '' && s === reportPath.replace(/\.md$/, '').toLowerCase();
}
