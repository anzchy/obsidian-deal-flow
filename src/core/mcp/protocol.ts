/**
 * 本地 MCP 的共享协议(插件与独立的 stdio 进程共用):工具清单、参数校验、信箱里的请求与回复格式、库的通道名。
 * 纯数据与纯函数:不 import `obsidian`、不碰 Node 模块、没有任何网络能力。两端各自校验同一份参数规则,插件那一端是最终口径。
 */

export const MCP_PROTOCOL = 1;
/** 本机 stdio 进程与插件之间的一条请求在多久之后作废(毫秒):过期的请求不处理,防止重放旧请求。 */
export const REQUEST_TTL_MS = 30_000;
/** 插件写心跳的间隔与「插件已不在」的判定阈值(毫秒)。 */
export const HEARTBEAT_MS = 2_000;
export const HEARTBEAT_STALE_MS = 10_000;
/** 返回给客户端的单条正文最多多少字。 */
export const MAX_TEXT = 300;

export type JsonSchema = {
  type: 'object' | 'string' | 'integer' | 'boolean' | 'array' | Array<'string' | 'null'>;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: false;
  items?: JsonSchema;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
};

export type ToolKind = 'query' | 'proposal' | 'status';
export interface ToolDef { name: string; kind: ToolKind; description: string; inputSchema: JsonSchema }

const DATE = '^\\d{4}-\\d{2}-\\d{2}$';
const str = (description: string, maxLength = 100, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: 'string', description, minLength: 1, maxLength, ...extra });
const date = (description: string): JsonSchema => ({ type: 'string', description, pattern: DATE });
const limit = (max: number, def: number): JsonSchema => ({ type: 'integer', description: `最多返回几条(默认 ${def},上限 ${max})`, minimum: 1, maximum: max });
const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: 'object', properties, required, additionalProperties: false });

const PRIVACY = '结果会交给调用它的 MCP 客户端,客户端可能把它发给自己的模型。';

export const QUERY_TOOLS: readonly ToolDef[] = [
  {
    name: 'deal_flow_search_deals', kind: 'query',
    description: `按正式名或别名搜索项目(只做字面包含匹配,不做模糊猜测)。返回项目 ID、名称、别名、赛道。${PRIVACY}`,
    inputSchema: obj({ query: str('名称或别名里的一段文字', 50), limit: limit(20, 10) }, ['query']),
  },
  {
    name: 'deal_flow_deal_timeline', kind: 'query',
    description: `按项目 ID 与日期范围查这个项目的跟进、事件(进展/决策/待办)与未完成待办。日期范围最长 366 天,默认最近 90 天。${PRIVACY}`,
    inputSchema: obj({
      dealId: str('项目 ID(先用 deal_flow_search_deals 查到)', 40),
      from: date('起始日 YYYY-MM-DD(含)'), to: date('结束日 YYYY-MM-DD(含)'),
      limit: limit(50, 20),
    }, ['dealId']),
  },
  {
    name: 'deal_flow_read_report', kind: 'query',
    description: `按作者与周读一份周报的记录与公司事务。week 可以是这一周里的任意一天。${PRIVACY}`,
    inputSchema: obj({ author: str('周报作者', 40), week: date('这一周里的任意一天 YYYY-MM-DD') }, ['author', 'week']),
  },
  {
    name: 'deal_flow_meeting_week', kind: 'query',
    description: `按周读例会汇总:这一周所有人的周报按项目合并(只读)。${PRIVACY}`,
    inputSchema: obj({ week: date('这一周里的任意一天 YYYY-MM-DD'), limit: limit(100, 50) }, ['week']),
  },
  {
    name: 'deal_flow_overdue', kind: 'query',
    description: `查超期:计划日期已过仍未完成的待办,以及超期未动的进行中跟进。${PRIVACY}`,
    inputSchema: obj({ author: str('只看这位作者的待办(可省略)', 40), limit: limit(50, 20) }),
  },
  {
    name: 'deal_flow_check_new_deal', kind: 'query',
    description: '新建项目前查重:列出正式名或别名与给定名字相同的已有项目。',
    inputSchema: obj({ name: str('打算新建的项目名', 80) }, ['name']),
  },
];

export const STATUS_TOOL: ToolDef = {
  name: 'deal_flow_status', kind: 'status',
  description: '查看本地 MCP 是否已在 Obsidian 里开启、连的是哪个库、开放了哪些能力。不返回任何笔记内容。',
  inputSchema: obj({}),
};

export function allTools(proposals: readonly ToolDef[] = []): ToolDef[] {
  return [STATUS_TOOL, ...QUERY_TOOLS, ...proposals];
}

// ───── 参数校验 ─────

/** 按上面那几种写法校验参数;返回第一处问题(中文、只含字段名,不回显参数值),没有问题返回 null。 */
export function validateArgs(schema: JsonSchema, value: unknown, at = '参数'): string | null {
  const types: readonly string[] = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (value === null) return types.includes('null') ? null : `${at} 不能为空`;
  if (types.includes('string') && typeof value === 'string') {
    if (schema.minLength !== undefined && value.trim().length < schema.minLength) return `${at} 不能为空`;
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${at} 太长(最多 ${schema.maxLength} 字)`;
    if (schema.enum && !schema.enum.includes(value)) return `${at} 只能是 ${schema.enum.join('、')} 之一`;
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return `${at} 格式不对(应为 YYYY-MM-DD)`;
    return null;
  }
  if (types.includes('integer') && typeof value === 'number') {
    if (!Number.isInteger(value)) return `${at} 应为整数`;
    if (schema.minimum !== undefined && value < schema.minimum) return `${at} 不能小于 ${schema.minimum}`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${at} 不能大于 ${schema.maximum}`;
    return null;
  }
  if (types.includes('boolean') && typeof value === 'boolean') return null;
  if (types.includes('array') && Array.isArray(value)) {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${at} 最多 ${schema.maxItems} 项`;
    for (let i = 0; i < value.length; i++) {
      const p = validateArgs(schema.items!, value[i], `${at}[${i}]`);
      if (p) return p;
    }
    return null;
  }
  if (types.includes('object') && typeof value === 'object' && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      if (!schema.properties?.[key]) return `${at} 里有不认识的字段「${key.slice(0, 40)}」`;
    }
    for (const key of schema.required ?? []) if (rec[key] === undefined) return `缺少 ${key}`;
    for (const [key, sub] of Object.entries(schema.properties ?? {})) {
      if (rec[key] === undefined) continue;
      const p = validateArgs(sub, rec[key], key);
      if (p) return p;
    }
    return null;
  }
  return `${at} 类型不对`;
}

// ───── 信箱格式 ─────

export interface McpRequest { v: typeof MCP_PROTOCOL; id: string; session: string; tool: string; args: Record<string, unknown>; createdAt: number }
export type McpErrorCode = 'invalid-args' | 'unknown-tool' | 'not-allowed' | 'expired' | 'session' | 'failed' | 'busy';
export type McpResponse =
  | { v: typeof MCP_PROTOCOL; id: string; ok: true; result: unknown }
  | { v: typeof MCP_PROTOCOL; id: string; ok: false; error: { code: McpErrorCode; message: string } };
/** 插件开启时写在通道目录里的会话说明;不含任何笔记内容。 */
export interface McpSession {
  v: typeof MCP_PROTOCOL; session: string; vaultName: string; pid: number; startedAt: number; heartbeatAt: number;
  allow: { query: boolean; propose: boolean };
}

export const REQUEST_ID = /^r-[0-9a-f]{16}$/;
export const SESSION_ID = /^s-[0-9a-f]{16}$/;

/** 解析信箱里的一条请求;形状不对返回 null(不抛,也不回显内容)。 */
export function parseRequest(text: string): McpRequest | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== MCP_PROTOCOL || typeof r.id !== 'string' || !REQUEST_ID.test(r.id)) return null;
  if (typeof r.session !== 'string' || typeof r.tool !== 'string' || r.tool.length > 64) return null;
  if (typeof r.createdAt !== 'number' || !Number.isFinite(r.createdAt)) return null;
  if (!r.args || typeof r.args !== 'object' || Array.isArray(r.args)) return null;
  return { v: MCP_PROTOCOL, id: r.id, session: r.session, tool: r.tool, args: r.args as Record<string, unknown>, createdAt: r.createdAt };
}

/** 一条请求是否已过期或来自未来(时钟回拨等):超出 TTL 一律拒绝。 */
export function requestExpired(createdAt: number, now: number): boolean {
  return now - createdAt > REQUEST_TTL_MS || createdAt - now > 5_000;
}

// ───── 通道名 ─────

/** 库路径规范化:统一 Unicode 组合形式、去掉末尾分隔符。两端都对 realpath 之后的绝对路径调用它。 */
export function normalizeVaultPath(path: string): string {
  const p = path.normalize('NFC').replace(/[\\/]+$/, '');
  return p === '' ? '/' : p;
}

/** 由库的绝对路径得到通道目录名(FNV-1a 64 位,十六进制):只是一个稳定的名字,不是密钥。 */
export function channelName(vaultPath: string): string {
  let h = 0xcbf29ce484222325n;
  const bytes = new TextEncoder().encode(normalizeVaultPath(vaultPath));
  for (const b of bytes) { h ^= BigInt(b); h = (h * 0x100000001b3n) & 0xffffffffffffffffn; }
  return `v-${h.toString(16).padStart(16, '0')}`;
}

/** 截断给客户端的正文:合并成一行,超出 MAX_TEXT 字截断并加省略号。 */
export function clip(text: string, max = MAX_TEXT): string {
  const one = text.trim().replace(/\s*\n\s*/g, ' ');
  return one.length > max ? `${one.slice(0, max)}…` : one;
}
