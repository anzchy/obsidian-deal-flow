---
name: delegator-listener
description: Before launching an implementor, auditor or real-device acceptance run, register a durable listener so its completion reaches the dispatcher even if the waiting session is killed. Use at every dispatch, when re-attaching to a run whose waiter died, when cleaning up old listener events, or when asked "结果有没有回来 / 监听器状态 / listener status".
---

# delegator 监听器

**先登记监听器,再启动被等待的那一方。** 等待不能绑在一个会被杀掉的进程上:监听器起一个已脱离的 worker,结果先写进事件目录,再按登记时选定的路线送达。
设计与状态机:`docs/design/delegator-listener.md`。脚本:`node .claude/skills/delegator-listener/scripts/listen-notify.mjs`(下称 `LN`)。

## 哪些验证过、哪些没有
| 组合 | 状态 |
|---|---|
| `--route exit-notify` + `--poll codex-rollout`(验收脚本自动登记) | 真机跑过两次(t09-diag-d1、t09-e1),是**第 1 轮修复之前**的版本;第 2 轮修复后的版本(1603da9)于 2026-12-06 真机跑通一次短任务(lsn-probe-1);长报告真机复验没做成;**第 3、4、5 轮改动没有真机复验** |
| `--route none` / `exit-notify` + `--poll report` | 只有离线测试;**还没在任何一次真实的实施或审计里用过**;纯文件,推荐用于实施与审计 |
| `--route orca-terminal` | **实验性**,真机未验证:要显式加 `--experimental` |
| `--poll orca-idle` | **实验性**,辅助信号:要显式加 `--experimental`;通知一律写「需要检查」;游标必须是非负整数,输出被截断时报 `interim-output-truncated` |

## 事故复盘(为什么有它)
T09 真机验收:Codex 窗格已出 `ALL PASS`(Run `acc-mxbeyr7c-8mf7`),但「等结果」的 device-tester 会话被中止,结果没人接收,调度者靠用户转告才知道。根因:唯一的等待者就是那个被杀的进程。现在 `run-acceptance.mjs` 在发任务之前就登记事件(事件 ID = Run ID),worker 独立等待;等待者死了,`LN status` 会以 `attention … why=no-waiter` 报出来,`LN wait --event <Run ID>` 立即取回。

## 顺序(派工时)
1. 定好回合 ID(如 `issue12-impl-r1`)与报告路径(登记前不存在),写进任务书:对方完成时**原子发布**报告(写 `<路径>.tmp` 再 `mv`),整份报告里**恰有一行** `Report-Task: <回合 ID>`。
2. 登记:`LN start --event <回合 ID> --task <回合 ID> --route none --poll report --report <路径> --interval 30 --max-minutes 600`。
3. 调度者用 `run_in_background` 跑 `LN wait --event <回合 ID> --appear-seconds 1800`:结果出来时它打印通知并以 0 退出,调度者被唤醒。
4. 然后才启动实施者/审计者。
真机验收:调度者先定 Run ID,后台跑 `LN wait --event <Run ID> --appear-seconds 1800`,再让 device-tester 以 `--run-id <Run ID>` 跑验收脚本。

## 登记(`start`)
- 每个新事件都要显式选**路线**和**完成信号**;同一 ID 换了任务/目的地/轮询参数会被拒绝(退出 2),要换就用新 ID。`--task` 两端的空白会被去掉。
- 路线:`exit-notify`(`start` 自己留在前台当等待者;用 `run_in_background` 跑)、`none`(只写文件,配合 `wait`)、`orca-terminal`(实验性:`--terminal <handle> --cwd <worktreePath> --experimental`,两项从 `orca terminal list --json` **逐字**复制,窗格身份字段 `handle/tabId/leafId/incarnationId/worktreePath` 与 `connected/writable` 缺一个就不登记)。
- 完成信号:
  - `codex-rollout [--run-id <ID>]`:只认 Codex **用户消息**里完整的 `Run ID: <ID>` 字段(后面是空白、`|`、行尾,或「`.` 再接空白/行尾」,兼容旧提示词 `Run ID: acc-x. Read …`;`acc-1..z` 不算 `acc-1`),且这条消息的 `timestamp` 不早于登记;同一 ID 重发取最后一轮;只认**这条消息所在回合**(这条用户消息自带的 `turn_id`,不从前后的 `task_started` 推断)的 `task_complete`,别的回合的 `ALL PASS` 不算;「登记」的时刻取在登记时的 Orca 查询之后;多个会话都有这个 ID 时取那条消息最新的(不看文件 mtime),选中的文件与依据写进 `status.json` 的 `source`、`candidates`。
  - `report --report <绝对路径>`:报告相对登记时的内容**有变化**(旧报告被 `touch` 不算),整份报告**恰有一行** `Report-Task:` 且 ID 整行等于 `--task`,内容连续两次读到不变。
  - `orca-idle --watch <handle> --marker <行> --experimental`:必须有 marker 和登记时的输出游标;marker 作为独立一行出现在登记之后的新输出里(以 `⎿`/`>` 开头的回显不算),之后连续两次空闲且无新输出。它分不清「最终回报」与「碰巧打印了这一行」,只当辅助信号。

## 每一轮都要看 `status`
`LN status` 每个未 ack 的事件一行(已取消的列为 `unacked cancelled`,ack 后消失):`<level> <state> <event> task=… route=… [outcome=…] [input=…] [why=…] dir=…`。
- `level`:`pending`(还在等)、`unacked`(已送达、已就绪或已取消,等你核对)、`attention`(要你处理)。有 `attention` 时退出码 3。
- 常见 `why`:`lock-breaker-stuck:<文件>`(拆锁短锁 `worker.lock.break` 或 `spawn.lock.break` 的持有者已死且超过 10 秒,冒号后是卡住的那个文件;监听器**不自动拆**——确认没有进程在用后删掉它,再重跑 `start`);`root-insecure`(状态根目录权限不是 0700,收紧失败的细节在 `<state-root>/attention.log`);`no-waiter`(exit-notify 事件没有活着的等待者 → 后台跑 `LN wait --event <ID>`);`worker-stopped`(重跑同样的 `start` 续跑);`interim-stalled` / `interim-no-session`(Codex 可能在等授权弹窗 → 让用户去批准;worker 仍在等);`deferred`(窗格一直有人在输入,发送被保持);`delivery-failed`(什么也没发:窗格身份变了或 Orca 一直调不通);`delivery-uncertain`(令牌与 Enter **可能已经发出** → **不要重发**;`start`/`wait` 都会拒绝,退出 4;人工核对窗格后用新事件 ID)。
- `sending` 是送前的闸门读,不是警报。
- 需要人看的事也会追加到 `<state-root>/attention.log`(根目录本身的问题也写在这里)。

## 收到通知之后
1. 读事件目录里的 `notification.txt`(长报告只显示前 20000 字符)、`poll-result.json`(完整报告与 verdict)和来源文件。通知不是验收或审计结论。
2. 独立核对(读盘、看 SHA、看文件数)。
3. `LN ack --event <ID>`,它从 `status` 里消失。

## 清理
`LN prune --older-than <天>`:只删早于那么多天的**已 ack** 事件(按 ack 时间)和**已送达**事件(有合法回执、没有不确定的发送,按送达时间:`exit-notify` 取 `delivered_at`,`orca-terminal` 取 `sent_at`;orca-terminal 回执的终端与 `cwd` 都要与登记一致),以及超过一天的登记暂存目录;`attention.log` 只保留期限内的行。取消了但没 ack 的、`delivery-uncertain` 的、还在等的、已就绪未 ack 的一律不删。建议每周 `LN prune --older-than 14`。`--dry-run` 只列出不删。
`LN cancel --event <ID>`:还没尝试发送过的事件可以取消(验收脚本只在 orca **明确拒绝**发送时自动取消;发送超时等「不知道发没发」的情况不取消)。取消的事件也要 `LN ack` 才从 `status` 消失。

## 送达保证与限制
- 事件目录在暂存目录里写全后整体 `rename` 发布;JSON 与 `notification.txt` 都是「临时文件 + rename」原子写;锁与「已尝试发送」标记用 `link()` 独占创建;目录 0700、文件 0600(复用登记与 worker 启动时会把已有的目录、文件收紧到这个权限;被杀的写入者留下的临时文件由下一个 worker 清掉)。`listener.log` 是普通追加的日志;`attention.log` 是读-改-rename,多个进程同时写可能丢一行。
- worker 在任何副作用之前独占取得 `worker.lock`(pid + 进程启动时间 + 随机令牌);pid 被复用、僵尸算死,只有死的锁才接管;别的用户的进程(EPERM)判断不了,**当作仍被持有**,`status` 报 `worker-foreign`。并发的 `start` 在 `spawn.lock` 里检查并拉起,实际只拉起一个 worker 进程。
- 「可能已发送」是单向的:发送前独占写 `send-attempt.json`,之后没有合法回执就永远是 `delivery-uncertain`,任何后续错误都改不回可发送状态。
- orca-terminal 输入保持:只有**正向证据**(最后两条横线之间恰好一行空的 `❯`,下边框之后每一行都是**认得的** Claude 状态行——模型/目录行、`Context` 用量条、`⏵⏵` 模式行、`? for shortcuts`——白名单之外的任何一行都算 `unknown`,Orca 草稿为空)才发送,其余一律保持,不清空、不编辑。闸门读到发送之间仍有毫秒级竞态(Orca 没有条件发送)。
- 只读完成信号、只写自己的事件目录、只往目的地发一行令牌;不替别人做决定,不启动实施或审计,不合并。
- **输入框白名单的可用性代价**:白名单只收本机见过的 Claude Code 状态行字样(两格缩进;`[Opus|Sonnet|Haiku|Fable 版本] │ 目录 git:(分支)`、10 格的 `Context` 用量条、`⏵⏵ auto mode on …` 及其已知小项、`? for shortcuts`)。Claude Code 改了状态行字样、换了模式名(如 `accept edits`)、或用户自定义了状态行时,正常的空输入框也会一直判为 `unknown`:**永远不发送**,10 分钟后 `status` 报 attention(`held-unknown`),到放弃时限后保留通知、不发。这是有意的(宁可不发,不误发);orca-terminal 本来就是实验性的,看到 `held-unknown` 就用 `wait` 取回,并把新的状态行字样补进 `orca.mjs` 的 `STATUS_LINES`。
- 回合归属:`codex-rollout` 的完成事件缺 `turn_id`、或那条用户消息没带 `turn_id` 时(不做推断),结果是 `outcome: unattributed`(不给 verdict,报告原样带上),`status` 报 attention `turn-unattributed`,由调度者对照会话文件核对。
- 锁:`ps` 的任何失败(非零退出且 stdout/stderr 有字、超时、读不懂;只有「退出 1、输出全空」才算进程不在)和锁里没有启动时间的活 pid 都算 `unknown`,与别的用户的进程(EPERM)一样不接管,`status` 报 `worker-unknown`/`worker-foreign`。拆陈旧锁是保守的:先独占拿短锁,拿到后重新核对令牌与持有者,有任何变化就什么也不动;短锁从不强拆(见 `lock-breaker-stuck`)。删锁先 `rename` 到自己独有的名字再核对令牌,令牌不对就放回;放回时原处已有新锁(极少见的竞态)会留下 `*.stolen-*` 文件供人工查看。
- 测试说明:EPERM 的用例用 pid 1(root 的进程)模拟别的用户的进程,以 root 身份跑测试时**跳过**。
- 事件根目录默认 `~/.deal-flow/listeners/`,`--state-root` 覆盖。离线试跑:`npm run test:skills`。
