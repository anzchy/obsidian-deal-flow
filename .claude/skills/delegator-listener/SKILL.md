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
| `--route exit-notify` + `--poll codex-rollout`(验收脚本自动登记) | **真机验证过**(t09-diag-d1、t09-e1 两次验收) |
| `--route none` / `exit-notify` + `--poll report` | 只有离线测试;纯文件,推荐用于实施与审计 |
| `--route orca-terminal` | **实验性**,真机未验证:要显式加 `--experimental` |
| `--poll orca-idle` | **实验性**,辅助信号:要显式加 `--experimental`;通知一律写「需要检查」 |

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
  - `codex-rollout [--run-id <ID>]`:只认 Codex **用户消息**里完整的 `Run ID: <ID>` 字段(后面必须是空白或结尾);同一 ID 重发取最后一轮;多个会话都有这个 ID 时取登记后最新的,写进 `status.json` 的 `source`。
  - `report --report <绝对路径>`:报告相对登记时的内容**有变化**(旧报告被 `touch` 不算),整份报告**恰有一行** `Report-Task:` 且 ID 整行等于 `--task`,内容连续两次读到不变。
  - `orca-idle --watch <handle> --marker <行> --experimental`:必须有 marker 和登记时的输出游标;marker 作为独立一行出现在登记之后的新输出里(以 `⎿`/`>` 开头的回显不算),之后连续两次空闲且无新输出。它分不清「最终回报」与「碰巧打印了这一行」,只当辅助信号。

## 每一轮都要看 `status`
`LN status` 每个未 ack、未取消的事件一行:`<level> <state> <event> task=… route=… [outcome=…] [input=…] [why=…] dir=…`。
- `level`:`pending`(还在等)、`unacked`(已送达或已就绪,等你核对)、`attention`(要你处理)。有 `attention` 时退出码 3。
- 常见 `why`:`no-waiter`(exit-notify 事件没有活着的等待者 → 后台跑 `LN wait --event <ID>`);`worker-stopped`(重跑同样的 `start` 续跑);`interim-stalled` / `interim-no-session`(Codex 可能在等授权弹窗 → 让用户去批准;worker 仍在等);`deferred`(窗格一直有人在输入,发送被保持);`delivery-failed`(什么也没发:窗格身份变了或 Orca 一直调不通);`delivery-uncertain`(令牌与 Enter **可能已经发出** → **不要重发**;`start`/`wait` 都会拒绝,退出 4;人工核对窗格后用新事件 ID)。
- `sending` 是送前的闸门读,不是警报。
- 需要人看的事也会追加到 `<state-root>/attention.log`。

## 收到通知之后
1. 读事件目录里的 `notification.txt`(长报告只显示前 20000 字符)、`poll-result.json`(完整报告与 verdict)和来源文件。通知不是验收或审计结论。
2. 独立核对(读盘、看 SHA、看文件数)。
3. `LN ack --event <ID>`,它从 `status` 里消失。

## 清理
`LN prune --older-than <天>`:只删**已 ack 或已取消**、且早于那么多天的事件目录,以及超过一天的登记暂存目录;`attention.log` 只保留期限内的行。未 ack 的事件永远不删。建议每周 `LN prune --older-than 14`。`--dry-run` 只列出不删。
`LN cancel --event <ID>`:还没尝试发送过的事件可以取消(验收脚本发任务失败时会自动取消)。

## 送达保证与限制
- 事件目录在暂存目录里写全后整体 `rename` 发布;JSON 与 `notification.txt` 都是「临时文件 + rename」原子写;锁与「已尝试发送」标记用 `link()` 独占创建;目录 0700、文件 0600。`listener.log` 是普通追加的日志;`attention.log` 是读-改-rename,多个进程同时写可能丢一行。
- worker 在任何副作用之前独占取得 `worker.lock`(pid + 进程启动时间 + 随机令牌);pid 被复用、僵尸、别的用户的进程都不算活着。
- 「可能已发送」是单向的:发送前独占写 `send-attempt.json`,之后没有合法回执就永远是 `delivery-uncertain`,任何后续错误都改不回可发送状态。
- orca-terminal 输入保持:只有**正向证据**(最后两条横线之间恰好一行空的 `❯`,下边框之后只有少量缩进的状态行,Orca 草稿为空)才发送,其余一律保持,不清空、不编辑。闸门读到发送之间仍有毫秒级竞态(Orca 没有条件发送)。
- 只读完成信号、只写自己的事件目录、只往目的地发一行令牌;不替别人做决定,不启动实施或审计,不合并。
- 事件根目录默认 `~/.deal-flow/listeners/`,`--state-root` 覆盖。离线试跑:`npm run test:skills`。
