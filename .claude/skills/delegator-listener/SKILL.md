---
name: delegator-listener
description: After dispatching an implementor, auditor or real-device acceptance run, register a durable listener so its completion reaches the dispatcher even if the waiting session is killed. Use right after every dispatch, when re-attaching to a run whose waiter died, or when asked "结果有没有回来 / 监听器状态 / listener status".
---

# delegator 监听器

**每次派工之后,先登记监听器,再汇报。** 等待不能绑在一个会被杀掉的进程上:监听器起一个已脱离的 worker,结果先写进事件目录,再按登记时选定的路线送达。
设计与状态机:`docs/design/delegator-listener.md`。脚本:`node .claude/skills/delegator-listener/scripts/listen-notify.mjs`(下称 `LN`)。

## 事故复盘(为什么有它)
T09 真机验收:Codex 窗格已出 `ALL PASS`(Run `acc-mxbeyr7c-8mf7`),但「等结果」的 device-tester 会话被中止,结果没人接收,调度者靠用户转告才知道。根因:唯一的等待者就是那个被杀的进程。现在 `run-acceptance.mjs` 在发送任务前就登记事件(事件 ID = Run ID),worker 独立等待;等待者死了,`LN status` 会以 `attention … why=no-waiter` 报出来,`LN wait --event <Run ID>` 立即取回。

## 登记(`start`)
每个新事件都要显式选**路线**和**完成信号**;事件 ID 带上回合与唯一标记(如 `issue12-impl-r1`、Run ID)。同一 ID 换了任务/目的地/轮询参数会被拒绝(退出 2),要换就用新 ID。

路线怎么选:
| 调度者在哪 | 路线 | 命令要点 |
|---|---|---|
| 后台 job 会话,不在任何 Orca 窗格(收不到键入) | `exit-notify` | 用 `run_in_background` 跑 `LN start … --route exit-notify`;它留在前台,结果出来时打印并以 0 退出,你被唤醒 |
| 交互式 Claude 窗格 | `orca-terminal` | `--terminal <handle> --cwd <worktreePath>`,两项从 `orca terminal list --json` **逐字**复制;只发一行 `: DEAL_FLOW_LISTENER_EVENT_<event>` |
| 只要文件(测试、或你自己轮询 `status`) | `none` | — |

完成信号:
- `--poll codex-rollout [--run-id <ID>]`:Codex 会话文件里的 `task_complete`(验收脚本已自动登记,一般不用手写)。
- `--poll report --report <绝对路径>`:报告文件在登记后写出,且**恰有一行** `Report-Task: <task>`,整行等于 `--task`。派工时要求对方把这一行写进报告。
- `--poll orca-idle --watch <handle> [--marker 'Report-Task: <task>']`:窗格在登记后输出了这一行,且连续两次空闲。实施者在窗格里回报时用它。

例(后台调度者等一个实施者):
```bash
# run_in_background
node .claude/skills/delegator-listener/scripts/listen-notify.mjs start \
  --event issue12-impl-r1 --task issue12-impl-r1 --route exit-notify \
  --poll orca-idle --watch term_… --marker 'Report-Task: issue12-impl-r1' --interval 30 --max-minutes 600
```
试跑(不碰 Orca/Codex):`npm run test:skills`。

## 每一轮都要看 `status`
`LN status` 每个未 ack 的事件一行:`<level> <state> <event> task=… route=… [outcome=…] [input=…] [why=…] dir=…`。
- `level`:`pending`(还在等)、`unacked`(已送达或已就绪,等你核对)、`attention`(要你处理)。有 `attention` 时退出码 3。
- 常见 `why`:`no-waiter`(exit-notify 事件没有活着的等待者 → 后台跑 `LN wait --event <ID>`);`worker-stopped`(重跑同样的 `start` 续跑);`interim-stalled` / `interim-no-session`(Codex 可能在等授权弹窗 → 让用户去批准;worker 仍在等);`deferred` / `deferred-user-typing`(窗格一直有人在输入;发送被保持,看一眼窗格后重跑同样的 `start`);`delivery-failed`(窗格身份变了,什么也没发);`delivery-uncertain`(可能已经发过 → **不要重发**,人工核对窗格后用新事件 ID)。
- 需要人看的事也会追加到 `<state-root>/attention.log`。

## 收到通知之后
1. 读事件目录里的 `notification.txt`、`poll-result.json` 和报告来源。通知不是验收或审计结论。
2. 独立核对(读盘、看 SHA、看文件数)。
3. `LN ack --event <ID>`,它从 `status` 里消失。

## 输入保持(orca-terminal)
送达前后各核对一次窗格身份(`handle`、`tabId`、`leafId`、`incarnationId`、`worktreePath`)。输入框不是空的(在打字、选择对话框、读不懂、Orca 草稿非空)就**不发送、不清空、不编辑**:`waiting-user-typing` → 超过 `--typing-defer-seconds`(900)降频为 `deferred-user-typing` → 超过 `--typing-give-up-seconds`(14400)放弃,不发送,通知保留。Orca 的 `--screen` 读到的是纯文本,Claude 的灰色建议文字也会被当成「在打字」,只会多等,不会误发。

## 边界
- 只读完成信号、只写自己的事件目录、只往目的地发一行令牌;不替别人做决定,不启动实施或审计,不合并。
- 事件根目录默认 `~/.deal-flow/listeners/`,`--state-root` 覆盖。
- 闸门读与发送之间仍有毫秒级竞态(Orca 没有条件发送);`delivery-uncertain` 永不自动重放。
