# 本地 MCP(Claude Code、Codex 连接 Deal Flow)

让本机的 MCP 客户端(Claude Code、Codex)通过一个本地 stdio 进程查询 Deal Flow 的台账与周报。对应 issue #94(查询)、#95(初始化、项目与跟进)、#96(动态、周报与待办);账簿行 `MCP-01`、`MCP-02`、`MCP-03`。

> 本文所有名字、路径、对话都是虚构示例。

## 它是怎么连的

```
Claude Code / Codex ──stdio(JSON-RPC)──> deal-flow-mcp.cjs ──私有文件信箱──> Obsidian 里的 Deal Flow 插件 ──> 当前库
```

- **服务端进程不读库**:它只把工具调用转交给插件;所有校验、读取、写入都在 Obsidian 里的插件完成,复用插件已有的读取、保存锁与保存日志。
- **不开端口、不联网**:进程与插件之间只通过用户目录下的私有文件夹交换请求和回复——`~/.deal-flow/mcp/<通道名>/`(可用环境变量 `DEAL_FLOW_MCP_HOME` 改根目录)。目录权限 `0700`、文件 `0600`;服务端发现目录不属于当前用户或权限过宽就拒绝使用。插件源码不含任何网络 API(`tests/meta.test.ts` 照常检查)。
- **通道名由库的真实绝对路径算出**:服务端配置里的 `--vault` 就是「用户指定的唯一库」;只有在 Obsidian 里打开的正是这个库、并且在这个库里开启了本地 MCP,调用才会被处理。
- **默认关闭**:插件不保存开启状态,重启 Obsidian 或重新加载插件后回到关闭。
- **请求有时效**:每条请求带本次开启的会话 ID 与创建时间;旧会话的、超过 30 秒的、同一 ID 重放的请求一律不处理。插件每 2 秒写一次心跳,超过 10 秒没有心跳,服务端直接回答「Obsidian 没有响应」。

## 构建

```sh
npm install
npm run build:mcp      # 生成 mcp/dist/deal-flow-mcp.cjs(单文件,不依赖 node_modules)
```

需要 Node.js 18 或更高。产物不进 git(`mcp/.gitignore`)。

## 配置(项目级)

把下面的虚构路径换成你自己的:`<仓库>/mcp/dist/deal-flow-mcp.cjs` 的绝对路径,以及库的绝对路径。

**Claude Code**:在使用它的项目根目录放 `.mcp.json`(示例:[`mcp/examples/claude-code.mcp.json`](../mcp/examples/claude-code.mcp.json)),或运行

```sh
claude mcp add --scope project deal-flow -- node /Users/示例用户/code/obsidian-deal-flow/mcp/dist/deal-flow-mcp.cjs --vault "/Users/示例用户/Documents/示例库"
```

首次使用时 Claude Code 会询问是否信任项目里的 MCP 服务器。

**Codex**:在使用它的项目里放 `.codex/config.toml`(示例:[`mcp/examples/codex.config.toml`](../mcp/examples/codex.config.toml))。不要改用户全局的 `~/.codex/config.toml`,除非你确实想让所有项目都连这个库。

## 开启与关闭(在 Obsidian 里)

1. 在 Obsidian 里打开这个库,命令面板运行 **「开启本地 MCP(Claude Code、Codex)」**。弹窗写明只对当前库生效、隐私提醒,以及配置里应写的 `--vault` 路径。
2. 选 **「开启查询」**(只读);或 **「开启查询并允许提出写入」**(每一项写入仍需你在 Obsidian 里逐项确认)。
3. 不用时运行 **「关闭本地 MCP」**;关闭、退出 Obsidian 或停用插件都会删掉会话说明与未处理的请求,未确认的写入提议作废。
4. **「本地 MCP 状态与配置」** 显示当前是否开启、开放了什么,以及启动命令。

客户端那边:Claude Code 用 `/mcp` 查看与重连;Codex 在会话里列出工具。客户端退出时服务端进程随 stdin 关闭而退出。

**隐私提醒**:MCP 客户端会把查询结果交给它所用的模型,可能离开本机。只开放你愿意让客户端读到的能力,不需要时关闭。

## 工具

所有工具的参数都是封闭的对象(多余字段直接拒绝),不接受文件路径、脚本或「导出全部」。返回只含 ID、名称、类型、日期与截断到 300 字的正文,数量有上限,不返回文件路径。

| 工具 | 作用 | 上限 |
|---|---|---|
| `deal_flow_status` | 是否已开启、库名、开放了什么(不读笔记) | — |
| `deal_flow_search_deals` | 按正式名或别名搜项目(字面包含匹配) | 20 |
| `deal_flow_check_new_deal` | 新建项目前查重(正式名或别名相同) | 10 |
| `deal_flow_deal_timeline` | 某项目在日期范围内的跟进、事件与未完成待办 | 范围 ≤ 366 天,事件 ≤ 50 |
| `deal_flow_read_report` | 按作者与周读周报的记录与公司事务 | 一份 |
| `deal_flow_meeting_week` | 按周读例会汇总 | 记录 ≤ 100 |
| `deal_flow_overdue` | 计划日已过的未完成待办、超期未动的跟进 | 各 ≤ 50 |

### 写入提议(#95 起)

写入只能**提出**。插件在 Obsidian 里弹出「确认来自 MCP 客户端的写入」,列出将要发生的改动;你点「确认写入」才写,点「否决」或关掉弹窗就不写。信箱里没有「确认」这种请求,调用端无法替你确认。

- 一次只弹一个确认框,其余排队;等确认的最多 5 项;5 分钟内没有决定自动作废。
- 服务端最多等约 45 秒(`--wait-seconds` 可改,0–110),仍未决定时返回 `pending` 与 `proposalId`,之后用 `deal_flow_proposal_status` 查;结果为 `done` 时附带写入后从库里读回的内容。
- 每个提议工具都可以带 `requestKey`:重试时传同一个值,得到同一项提议,不会重复提出或重复创建;同一个值配不同参数直接拒绝。
- 确认的那一刻再读一次盘,核对提出时看到的内容没变;变了就失败、不写(例如别处同时建了同名项目、改了别名、阶段已被推进)。
- 写入一律走插件已有的动作:新建项目、添加别名、重命名、新建跟进、更改阶段与「把跟进的当前状态记作起点」用的是同一套保存锁、保存日志与快照核对。

| 工具 | 作用 |
|---|---|
| `deal_flow_proposal_status` | 查一项提议的状态 |
| `deal_flow_propose_init` | 补建缺少的目录、受管视图(.base)与基金列表;已有的不动;全部已有时直接返回 `noop` |
| `deal_flow_propose_new_deal` | 新建项目;正式名或别名与已有项目相同直接拒绝(不自动合并) |
| `deal_flow_propose_add_alias` | 加别名;与别的项目重名时拒绝 |
| `deal_flow_propose_rename_deal` | 改名,项目 ID 不变,旧名成为别名;与别的项目重名时拒绝 |
| `deal_flow_propose_engagement` | 新建跟进或重新跟进(之前的都已结束);基金须在基金列表里 |
| `deal_flow_propose_stage_change` | 单独确认一次阶段推进、回退或结局;跟进必须属于给定项目,回退与放弃必须写原因 |

错误都是一句中文说明,例如「这个库还没有在 Obsidian 里开启本地 MCP…」「参数不对:week 格式不对(应为 YYYY-MM-DD)」「找不到这个项目 ID…」。

## 虚构会话示例

> 用户:示例星云最近两周有什么进展?
>
> 客户端调用 `deal_flow_search_deals {"query":"星云"}` → `{"deals":[{"dealId":"d-00000001","name":"示例星云","aliases":["星云甲"],"matchedBy":"正式名"}]}`
>
> 客户端调用 `deal_flow_deal_timeline {"dealId":"d-00000001","from":"2026-11-30","to":"2026-12-13"}` → 跟进「主基金 · 线索」,事件「2026-12-02 待办:安排技术交流(计划 12-05)」「2026-12-01 进展:首次沟通,约定访谈」。
>
> 客户端:示例星云本周有一次首次沟通;待办「安排技术交流」计划 12 月 5 日,已逾期。

## 诊断

服务端的标准错误只写方法名与结果类别(例如 `tools/call deal_flow_overdue -> ok`),不写参数、笔记内容或任何密钥。插件不写日志。

## 手动验收清单(虚构库)

只在临时库、虚构数据上做。

1. `npm run build:mcp`;按上文写好项目级配置,`--vault` 指向临时库。
2. 不开启本地 MCP,在客户端调用 `deal_flow_status`:应答 `open: false`;调用任一查询:提示「还没有在 Obsidian 里开启本地 MCP」。
3. Obsidian 里运行「开启本地 MCP」→「开启查询」;`deal_flow_status` 显示库名与 `query: true`。
4. 分别调用搜索(用别名)、时间线、读周报、例会汇总、超期;核对结果与 Obsidian 里看到的一致,且没有文件路径。
5. 传错参(`week: "下周"`、多余字段 `path`):应得到清楚的错误;核对库里没有任何文件的修改时间变化。
6. 运行「关闭本地 MCP」:客户端再调用,提示未开启;`~/.deal-flow/mcp/<通道名>/` 下不再有 `session.json`。
7. 重启 Obsidian:本地 MCP 应为关闭。

### 写入(#95)

8. 开启时选「开启查询并允许提出写入」。
9. 客户端调用 `deal_flow_propose_init`:Obsidian 弹出确认,列出将新建的目录与视图;点「否决」→ 客户端得到 `rejected`,库里没有新文件。再提一次并确认 → 目录、受管视图、`设置/基金.md` 出现;先手改过的某个 `.base` 不变。第三次调用直接 `noop`。
10. `deal_flow_propose_new_deal` 用已有项目的别名作名字 → 立即拒绝,不弹窗;用新名字 → 弹窗确认后项目笔记出现;用同一个 `requestKey` 重试 → 不再弹窗、不出现第二篇。
11. 提出改名后、确认前,在 Obsidian 里手动给这个项目加一个别名,再点确认 → 客户端得到 `failed`,项目笔记保持你手改后的样子。
12. `deal_flow_propose_stage_change` 给一个不属于该项目的跟进 → 拒绝;`outcome: 放弃` 不写原因 → 拒绝;推进一步并确认 → 跟进阶段变化、多一条决策事件;结局另提一次、单独确认。
13. 不点任何按钮等 5 分钟 → 弹窗关闭,状态 `expired`,没有写入。有确认框时运行「关闭本地 MCP」→ 弹窗关闭,状态 `cancelled`。

## 已知限制

- 开启状态不保存:每次启动 Obsidian 都要重新开启。
- 只支持桌面版本地库(需要库在磁盘上的绝对路径)。
- 每个库同一时刻只应有一个会话:在两个 Obsidian 窗口打开同一个库并都开启时,后开启的覆盖会话说明,先开启的那个会把收到的请求当作旧会话拒绝;请只在一个窗口开启。
- 确认弹窗没有专门的样式(用插件通用弹窗样式),真机外观未看。
- 确认时的快照核对与写入动作自身的读盘之间有很短的间隔;写入动作本身仍有各自的改动检查(别名、改名、阶段的读-改-写核对)。
- 服务端只在 macOS 上用测试跑过;Windows 的目录权限检查不适用(只在有 `getuid` 的系统上检查属主)。
