# 设计:delegator 监听器(listener)

> 开发流程工具,不是插件代码。实现:`.claude/skills/delegator-listener/`。

## 要解决的事
T09 真机验收:Codex 窗格已出 `ALL PASS`,但「等结果」的 device-tester 会话被中止,结果没人接收。根因是**等待绑在一个会被杀掉的进程上**。
监听器把「等待 + 送达」拆给一个**已脱离的 worker 进程**,结果先落盘,再按事先登记的路线送达;任何一个等待者被杀,结果都还在磁盘上,`status` 会把它报出来。

## 事件目录
根目录默认 `~/.deal-flow/listeners/`(`--state-root` 覆盖)。每个事件一个子目录 `<root>/<event>/`:

| 文件 | 谁写 | 内容 |
|---|---|---|
| `config.json` | `start`(只写一次) | 事件身份:`event`、`task`、`route`、`destination`、`poll`;以及时限参数与 `created_at` |
| `status.json` | worker / 等待者 | 当前状态(见状态机)、`attention`、`input`、`deferred_seconds`、`interim` 等 |
| `worker.pid` / `waiter.pid` | worker / 等待者 | 存活检查用 |
| `poll-result.json` | worker | 完成信号的结果:`outcome`、`verdict`、`message`、`source` |
| `notification.txt` | worker | 完整通知(格式见 `references/notification-template.md`) |
| `receipt.json` | 送达方 | 只在观测到送达成功后写;不等于调度者已读 |
| `ack.json` | `ack` | 调度者核对后写;`status` 不再列出 |
| `listener.log` | worker | 运行日志 |

`<root>/attention.log`:每个需要人看的情况一行(UTC 时间、事件、原因、目录)。
所有 JSON / 文本都用「写临时文件 + rename」原子写入。事件 ID 只允许 `[A-Za-z0-9][A-Za-z0-9._-]{0,127}`,所以令牌对 shell 无害。

**幂等**:身份字段(`event`、`task`、`route`、`destination`、`poll`)与已登记的不同 → 报错退出 2;相同 → 复用(worker 活着就 `already-running`,死了且未完成就续跑)。

## 完成信号(`--poll`)
都是「只读」,且都要求**新鲜**:

- `codex-rollout --run-id <ID>`:在 `~/.codex/sessions/**/rollout-*.jsonl` 里找登记后出现、含 `Run ID: <ID>`(整词)的会话文件,等 `event_msg/task_complete`,`last_agent_message` 即报告。解析函数 `parseRollout` / `verdictOf` 从 `run-acceptance.mjs` **搬到** `scripts/rollout.mjs`,`run-acceptance.mjs` 原样再导出(没有重写)。
- `report --report <绝对路径>`:报告文件 mtime 不早于登记时间,且**恰有一行** `Report-Task: <task>`,整行 ID 完全相等(`r10` 不算 `r1`;两行算过期证据)。
- `orca-idle --watch <handle> [--marker <行>]`:登记时记下该终端输出的游标,只看之后的新输出;连续两次 `orca terminal wait --for tui-idle` 成功,且(若给了 marker)新输出里出现与 marker 完全相同的一行。

worker 有总时限 `--max-minutes`;到时写 `outcome: timeout`,照样通知「需要检查」。中途状况(找不到会话、会话停滞)写进 `status.json` 的 `interim` 并记 `attention.log`,**但 worker 继续等**:T09 的教训是「停滞」之后结果仍可能出来。

## 三条路线(`--route`,每个新事件必须显式给)
1. `exit-notify`:调度者用 `run_in_background` 跑 `start`;`start` 登记、拉起脱离的 worker,然后自己留在前台当**等待者**,等到 `notification.txt` 后打印到 stdout、写回执、退出 0,调度者因后台命令退出而被唤醒。等待者被杀不影响 worker;`status` 会把「没有活着的等待者」标成 attention;用 `wait --event <ID>`(同样后台)重新接上,会立刻打印。
2. `orca-terminal --terminal <handle> --cwd <绝对路径>`:交互式 Claude 窗格。登记时从 `orca terminal list --json` 取快照(`tabId`、`leafId`、`incarnationId`、`worktreePath` 必须等于 `--cwd`)。送达步骤:
   1. 身份预检(恰好一个终端匹配,快照字段全等,`connected`/`writable`);
   2. `orca terminal read --screen --json` 判断输入框:`empty` / `typing` / `dialog` / `unknown`(`draft` 非空也算 typing)。非 `empty` → 不发送、不清空、不编辑,状态 `waiting-user-typing`;超过 `--typing-defer-seconds` → `deferred-user-typing`(`retrying: true`,降频);超过 `--typing-give-up-seconds` → `retrying: false`,退出,不发送,通知保留;`dialog`/`unknown` 持续超过 `--attention-after-seconds` 记一次 attention;
   3. 先写 `delivery-uncertain`,再读一次输入框(闸门读),仍为空才 `orca terminal send --text ': DEAL_FLOW_LISTENER_EVENT_<event>' --enter`;
   4. 发送后再做一次身份检查,通过才写 `receipt.json` 和 `delivered`。发送报错或发送后身份变了 → 停在 `delivery-uncertain`,**不写回执、永不自动重放**(再次 `start` 会拒绝,退出 4)。预检时身份变了 → `delivery-failed`,什么也没发。
3. `none`:只写文件(测试、或者调度者自己轮询 `status`)。

## 状态机
```
registered → polling → notification-ready ─┬─ exit-notify: 等待者打印 → delivered
                                           ├─ orca-terminal: waiting-user-typing ⇄ (检查) → delivery-uncertain → delivered
                                           │                  └→ deferred-user-typing / delivery-failed / delivery-uncertain(停)
                                           └─ none: ready
任何状态 → ack 后从 status 里消失(ack 要求通知已写出)
worker 启动失败 → launch-failed
```
`status`:每个未 ack 的事件一行;下列情况行首为 `attention`,且退出码 3:`deferred-user-typing`、`delivery-uncertain`、`delivery-failed`、`launch-failed`、`status.json` 读不懂、worker 已死但事件未完成、`exit-notify` 事件没有活着的等待者、`attention: true`(含停滞/找不到会话的中途状况)。

## 与 `run-acceptance.mjs` 的关系
- 新增 `--run-id`(可预先指定,便于调度者提前 `wait`)与 `--notify-route/--notify-terminal/--notify-cwd`(默认 `exit-notify`:脚本自己就是等待者)、`--state-root`。
- 发送任务前一刻登记事件(事件 ID = Run ID,`--poll codex-rollout`),然后等事件目录里的结果,不再自己轮询会话文件。
- 退出码语义不变:0 ALL PASS、1 HAS FAILURES、2 超时、3 无 verdict、4 停滞、5 中断、6 配置错。2 和 4 时脚本退出,**worker 继续等**,结果之后仍会写入 `notification.txt`。
- 调用者(device-tester)被杀 → 脚本随之被杀 → worker 仍写出通知;`status` 显示「没有等待者」→ 调度者 `wait --event <Run ID>` 取回。

## 不做的事
监听器只读完成信号、只写自己的事件目录、只往目的地发一行令牌;不判定验收通过、不启动实施或审计、不合并。
Orca 的 `send` 没有「输入框为空才发送」的条件发送,闸门读到发送之间仍有毫秒级竞态,无法消除。
