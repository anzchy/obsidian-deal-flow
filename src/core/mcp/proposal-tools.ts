/**
 * 写入提议工具:调用端只能「提出」,插件在 Obsidian 里弹出详情,由用户逐项确认或否决;调用端没有确认的手段。
 * 每个工具都可带 requestKey:同一次开启内重试时传同一个值,不会重复提出(同一个值配不同参数直接拒绝);关闭再开启或重启后不再去重。
 */
import type { JsonSchema, ToolDef } from './protocol';

const str = (description: string, maxLength = 100): JsonSchema => ({ type: 'string', description, minLength: 1, maxLength });
const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: 'object', properties: { ...properties, requestKey: { ...str('去重键:同一次开启内重试同一项写入时传同一个值,得到同一项提议、不会重复提出;Obsidian 里关闭再开启或重启后不再去重', 64) } }, required, additionalProperties: false,
});
const NOTE = '只是提出:插件会在 Obsidian 里弹出详情,用户确认后才写入;否决、超时(5 分钟)或 Obsidian 关闭都不会写。服务端最多等约 45 秒,仍未决定时返回 pending,之后用 deal_flow_proposal_status 查。';

export const STATUS_OF_PROPOSAL: ToolDef = {
  name: 'deal_flow_proposal_status', kind: 'proposal',
  description: '查一项写入提议的状态:pending(等用户确认)、writing、done(附读回结果)、failed、rejected、expired、cancelled。',
  inputSchema: { type: 'object', properties: { proposalId: { type: 'string', description: '提议 ID', minLength: 1, maxLength: 40 } }, required: ['proposalId'], additionalProperties: false },
};

export const PROJECT_PROPOSALS: readonly ToolDef[] = [
  {
    name: 'deal_flow_propose_init', kind: 'proposal',
    description: `在当前库里初始化 Deal Flow:补建缺少的目录、受管视图(.base)与基金列表;已有的视图与笔记不动,不另建数据库。全部已存在时直接返回 noop。${NOTE}`,
    inputSchema: obj({}),
  },
  {
    name: 'deal_flow_propose_new_deal', kind: 'proposal',
    description: `新建项目(一家公司)。先查重:正式名或别名与已有项目相同就拒绝,不会自动合并。${NOTE}`,
    inputSchema: obj({
      name: str('项目正式名', 80),
      aliases: { type: 'array', description: '别名(可省略)', maxItems: 10, items: str('别名', 80) },
      sector: str('赛道(一行文字,可省略)', 80),
    }, ['name']),
  },
  {
    name: 'deal_flow_propose_add_alias', kind: 'proposal',
    description: `给项目加一个别名(只改项目笔记的 aliases)。${NOTE}`,
    inputSchema: obj({ dealId: str('项目 ID', 40), alias: str('新别名', 80) }, ['dealId', 'alias']),
  },
  {
    name: 'deal_flow_propose_rename_deal', kind: 'proposal',
    description: `项目改名:项目 ID 不变,旧名自动成为别名;新名与其它项目的名字或别名相同时拒绝。${NOTE}`,
    inputSchema: obj({ dealId: str('项目 ID', 40), newName: str('新名字', 80) }, ['dealId', 'newName']),
  },
  {
    name: 'deal_flow_propose_engagement', kind: 'proposal',
    description: `为项目新建一条跟进(从「线索」开始);之前的跟进都已结束时就是重新跟进。基金必须在基金列表里。${NOTE}`,
    inputSchema: obj({ dealId: str('项目 ID', 40), fund: str('基金名(须在基金列表里)', 40) }, ['dealId', 'fund']),
  },
  {
    name: 'deal_flow_propose_stage_change', kind: 'proposal',
    description: `单独确认一次阶段变化或结局:推进只能前进一步,回退与放弃必须写原因;engagementId 必须属于 dealId。toStage 与 outcome 二选一。${NOTE}`,
    inputSchema: obj({
      dealId: str('项目 ID', 40), engagementId: str('跟进 ID', 40), author: str('记录人', 40),
      toStage: { type: 'string', description: '目标阶段', enum: ['线索', '初聊', '深入', '立项', '尽调', '投决'] },
      outcome: { type: 'string', description: '结局', enum: ['已投', '放弃', '观察池'] },
      reason: str('原因(回退、放弃必填)', 300),
      text: str('决策说明(可省略,默认写阶段变化本身)', 300),
    }, ['dealId', 'engagementId', 'author']),
  },
];

const DATE = '^\\d{4}-\\d{2}-\\d{2}$';
const date = (description: string): JsonSchema => ({ type: 'string', description, pattern: DATE });
const TYPES = ['进展', '决策', '待办'];

export const REPORT_PROPOSALS: readonly ToolDef[] = [
  {
    name: 'deal_flow_propose_report', kind: 'proposal',
    description: `按作者与周新建、追加或修改周报:新增进展/决策/待办记录、修改已有记录(按事件 ID,其他记录原样保留)、追加公司事务。不能删除记录,不能附阶段变化(阶段与结局用 deal_flow_propose_stage_change 单独确认)。已记录阶段变化或结局、已完成的待办不可修改。项目有多条可归属跟进时必须给 engagementId 或 "project-only"。${NOTE}`,
    inputSchema: obj({
      author: str('周报作者', 40),
      week: date('这一周里的任意一天 YYYY-MM-DD'),
      add: {
        type: 'array', description: '新增的记录', maxItems: 20,
        items: {
          type: 'object', additionalProperties: false, required: ['dealId', 'type', 'text', 'day'],
          properties: {
            dealId: str('项目 ID', 40), type: { type: 'string', description: '类型', enum: TYPES },
            text: str('内容(一行)', 500), day: date('记录日(在这一周里)'),
            engagementId: str('跟进 ID,或 "project-only" 表示只属于项目', 40),
            plannedDay: date('计划日期(仅待办)'),
          },
        },
      },
      edit: {
        type: 'array', description: '修改已有记录(按事件 ID;只给要改的字段)', maxItems: 20,
        items: {
          type: 'object', additionalProperties: false, required: ['eventId'],
          properties: {
            eventId: str('事件 ID', 40), type: { type: 'string', description: '类型', enum: TYPES },
            text: str('新内容', 500), day: date('新记录日(在这一周里;待办的记录日不能改)'),
            engagementId: str('跟进 ID 或 "project-only"', 40),
            plannedDay: { type: ['string', 'null'], description: '计划日期(仅待办;null 表示清空)', pattern: DATE },
          },
        },
      },
      affairs: { type: 'array', description: '追加的公司事务(一行一条)', maxItems: 10, items: str('公司事务', 300) },
    }, ['author', 'week']),
  },
  {
    name: 'deal_flow_propose_todo_reschedule', kind: 'proposal',
    description: `给未完成的待办安排或改计划日期(保留原事件 ID,不新建副本,不算实际动静);plannedDay 为 null 表示取消安排。${NOTE}`,
    inputSchema: obj({ todoId: str('待办的事件 ID', 40), plannedDay: { type: ['string', 'null'], description: '新的计划日期,或 null', pattern: DATE } }, ['todoId', 'plannedDay']),
  },
  {
    name: 'deal_flow_propose_todo_complete', kind: 'proposal',
    description: `完成一条待办:关闭它并新增恰好一条关联进展(写入原作者在完成日所在周的周报);原跟进已结束时必须给 projectOnly: true。已完成的不会重复完成。${NOTE}`,
    inputSchema: obj({ todoId: str('待办的事件 ID', 40), completedDay: date('完成日 YYYY-MM-DD'), projectOnly: { type: 'boolean', description: '完成进展只归属项目' } }, ['todoId', 'completedDay']),
  },
];

export const PROPOSAL_TOOLS: readonly ToolDef[] = [STATUS_OF_PROPOSAL, ...PROJECT_PROPOSALS, ...REPORT_PROPOSALS];
