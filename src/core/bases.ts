import { FOLDERS } from './paths';

export interface Write { path: string; content: string }
export type VaultFiles = ReadonlyMap<string, string>;

export const PROJECT_BASE_PATH = `${FOLDERS.views}/项目.base`;
export const EVENT_BASE_PATH = `${FOLDERS.views}/事件.base`;
export const ENGAGEMENT_BASE_PATH = `${FOLDERS.views}/跟进.base`;

// 与 S0 验证的写法一致:项目页内嵌事件.base,`this` 即内嵌它的项目笔记(docs/validation/S0-2026-12-03.md)。
const PROJECT_BASE = `filters:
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

const ENGAGEMENT_BASE = `filters:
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

const EVENT_BASE = `filters:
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

/** 返回需要创建的 .base 文件;已存在的(哪怕被用户改过)绝不覆盖。 */
export function ensureBaseFiles(vault: VaultFiles): Write[] {
  const out: Write[] = [];
  if (!vault.has(PROJECT_BASE_PATH)) out.push({ path: PROJECT_BASE_PATH, content: PROJECT_BASE });
  if (!vault.has(ENGAGEMENT_BASE_PATH)) out.push({ path: ENGAGEMENT_BASE_PATH, content: ENGAGEMENT_BASE });
  if (!vault.has(EVENT_BASE_PATH)) out.push({ path: EVENT_BASE_PATH, content: EVENT_BASE });
  return out;
}
