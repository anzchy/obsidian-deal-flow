# 设计:delegator 监听器(listener)

> 开发流程工具,不是插件代码。实现:`.claude/skills/delegator-listener/`。用法:该目录的 `SKILL.md`。

## 要解决的事
T09 真机验收:Codex 窗格已出 `ALL PASS`,但「等结果」的 device-tester 会话被中止,结果没人接收。根因是**等待绑在一个会被杀掉的进程上**。
监听器把「等待 + 送达」拆给一个**已脱离的 worker 进程**,结果先落盘,再按事先登记的路线送达;任何一个等待者被杀,结果都还在磁盘上,`status` 会把它报出来。

## 验证范围(如实)
| 组合 | 状态 |
|---|---|
| `exit-notify` + `codex-rollout` | 真机验证过两次(t09-diag-d1、t09-e1) |
| `none`/`exit-notify` + `report` | 只有离线测试(纯文件) |
| `orca-terminal` 路线 | **实验性**,真机未验证,默认拒绝,需 `--experimental` |
| `orca-idle` 轮询 | **实验性**,辅助信号,默认拒绝,需 `--experimental` |

## 事件目录
根目录默认 `~/.deal-flow/listeners/`(`--state-root` 覆盖,0700)。每个事件一个子目录 `<root>/<event>/`(0700,文件 0600):

| 文件 | 谁写 | 怎么写 | 内容 |
|---|---|---|---|
| `config.json` | `start`(只写一次) | 暂存目录里写全后整体 rename 发布 | 身份(`event`、`task`、`route`、`destination`、`poll`)、基线(窗格快照 / 输出游标 / 报告内容 sha256)、时限 |
| `status.json` | worker / 等待者 | 临时文件 + rename | 当前状态、`attention`、`source`、`interim`、`input`、`deferred_seconds` |
| `worker.lock` | worker | `link()` 独占创建 | 所有者:pid + 进程启动时间(`ps`)+ 随机令牌 |
| `spawned.json` | `start` | 临时文件 + rename | 刚拉起的 worker pid(锁拿到之前的 10 秒宽限) |
| `waiters/<令牌>.json` | 每个等待者各一个 | 临时文件 + rename | 等待者的所有者信息;退出时删掉 |
| `poll-result.json` | worker | 临时文件 + rename | `outcome`、`verdict`(在完整报告上算)、**完整** `message`、`source` |
| `notification.txt` | worker | 临时文件 + rename(追加「Send held」也是整份重写) | 完整通知;报告正文只展示前 20000 字符 |
| `send-attempt.json` | orca-terminal 送达 | `link()` 独占创建,发送之前 | 「可能已发送」的单向标记 |
| `receipt.json` | 送达方 | 临时文件 + rename | 只在观测到送达成功后写;不等于调度者已读 |
| `ack.json` / `cancel.json` | `ack` / `cancel` | 临时文件 + rename | 之后 `status` 不再列出 |
| `listener.log` | worker | 普通追加(只是日志) | 运行日志 |

`<root>/attention.log`:需要人看的情况一行;读-改-rename 写,多个进程同时写可能丢一行。`prune` 只保留期限内的行。
事件 ID 只允许 `[A-Za-z0-9][A-Za-z0-9._-]{0,127}`,令牌对 shell 无害。

**幂等**:身份字段与已登记的不同 → 退出 2;相同 → 复用(worker 活着就不再拉起,死了且未完成就续跑)。

**所有权**:多个 `start`/`wait` 可能各拉起一个 worker,但只有先用 `link()` 建好 `worker.lock` 的那个继续;其余**在任何副作用之前**退出。锁的所有者「活着」= pid 存在、同一用户、不是僵尸、启动时间与锁里记的相同;否则是陈旧锁。拆陈旧锁要先拿一个短锁 `worker.lock.break`,并确认锁里还是同一个陈旧令牌,避免删掉别人刚建的新锁。

## 完成信号(`--poll`)
都只读,都要求**新鲜**:
- `codex-rollout --run-id <ID>`:跟踪 `~/.codex/sessions/**/*.jsonl` 里登记后改过的文件,**按偏移量增量读**(不限于文件头)。只认用户消息里完整的 `Run ID: <ID>` 字段(前面是开头或空白,后面必须是空白或结尾);同一 ID 重发以最后一轮为准;多个候选取登记后最新的;选中的文件消失或出现更新的候选时重新定位。`parseRollout`/`verdictOf` 从 `run-acceptance.mjs` 搬来,在完整报告上算 verdict。
- `report --report <绝对路径>`:登记时记下报告内容的 sha256(或「不存在」);之后内容必须不同(`touch` 不算新),mtime 不早于登记所在的那一秒(兼容 1 秒精度的文件系统),整份报告**恰有一行** `Report-Task:` 且 ID 整行等于 task,内容连续两次读到不变。报告应由对方原子发布(写临时文件再 `mv`)。
- `orca-idle`(实验性):必须有 marker 和登记时的有效游标;marker 作为独立一行出现在登记之后的新输出里,`⎿`/`>` 开头的回显不算;之后连续两次 `tui-idle` 且期间无新输出;游标倒退(终端重启)时作废并报 interim。结果标 `auxiliary`,通知写「需要检查」。

worker 有总时限 `--max-minutes`;到时写 `outcome: timeout`,照样通知「需要检查」。中途状况(找不到会话、会话停滞、报告里 Report-Task 行不对)写进 `status.json` 的 `interim` 并记 `attention.log`,**worker 继续等**。

## 三条路线(`--route`,每个新事件必须显式给)
1. `exit-notify`:`start` 登记、拉起 worker,然后自己留在前台当等待者(调度者用 `run_in_background` 跑),通知出现后打印到 stdout(等 stdout 写完再退出)、写回执、退出 0。等待者被杀不影响 worker;`status` 把「没有活着的等待者」标成 attention;`wait --event <ID>` 重新接上。
2. `none`:只写文件;调度者用后台 `wait --event <ID> --appear-seconds N` 被唤醒(可以在登记之前就挂上)。
3. `orca-terminal`(实验性):登记时窗格身份字段必须完整(`handle`、`tabId`、`leafId`、`incarnationId`、`worktreePath`,且 `connected`/`writable` 为 true)。送达:
   1. 身份预检;Orca 调不通按退避重试有限次,之后 `delivery-failed`(什么也没发);身份变了直接 `delivery-failed`。
   2. 读屏判断输入框,只有**正向证据**才是 `empty`;`typing`/`dialog`/`unknown` → 保持(`waiting-user-typing` → `deferred-user-typing` → 放弃,通知保留)。
   3. 状态 `sending`,闸门读;仍为空才继续,否则回到保持。
   4. `link()` 独占写 `send-attempt.json`,状态 `delivery-uncertain`,发送 `: DEAL_FLOW_LISTENER_EVENT_<event>` + Enter。
   5. 发送后身份检查通过才写 `receipt.json` → `delivered`。发送报错、发送后身份变了、写回执失败 → 停在 `delivery-uncertain`,状态里写明「令牌与 Enter 已发出 / 可能已发出」。

## 状态机
```
registered → polling → notification-ready ─┬─ exit-notify: 等待者打印 → delivered
                                           ├─ orca-terminal: (waiting-user-typing ⇄ deferred-user-typing) → sending → delivery-uncertain → delivered
                                           │                  └→ delivery-failed(未发送)/ deferred-user-typing(放弃,未发送)
                                           └─ none: ready
任何状态 → ack(通知已写出时)或 cancel(未尝试发送时)后从 status 里消失
worker 启动失败 → launch-failed;worker 内部异常 → worker-error
```
**单向**:`send-attempt.json` 存在而没有合法回执时,任何写状态的调用都被改写成 `delivery-uncertain`;`start`、`wait`、再次拉起的 worker 都拒绝继续(退出 4),永不重放。

`status`:每个未 ack、未取消的事件一行;下列情况为 `attention`(退出码 3):`deferred-user-typing`、`delivery-uncertain`、`delivery-failed`、`launch-failed`、`worker-error`、`status.json`/`config.json` 读不懂、需要 worker 时 worker 不在、`exit-notify` 事件没有活着的等待者、`attention: true`(含 interim)。`sending` 不是警报。

## 清理
`prune --older-than <天>`:删已 ack 或已取消、且早于期限的事件目录,超过一天的暂存目录;`attention.log` 只保留期限内的行。未 ack 的事件不删。

## 与 `run-acceptance.mjs` 的关系
- 顺序:校验监听参数(纯函数)→ 检查窗格 → `/clear`(失败退出 6,此时还没登记)→ 登记事件(ID = Run ID)并拉起 worker → 发任务(失败则取消事件、退出 6)→ 用共用的 `awaitEvent` 等结果。
- 新参数:`--run-id`、`--notify-route/--notify-terminal/--notify-cwd/--notify-experimental`(默认 `exit-notify`:脚本自己就是等待者)、`--state-root`、`--locate-s`、`--poll-s`、`--listen-max-min`。任务提示改为 `Run ID: <ID> | Read the file …`(ID 后是空白)。
- 退出码语义不变:0 ALL PASS、1 HAS FAILURES、2 超时、3 无 verdict、4 停滞、5 中断、6 配置错。超时与停滞同时到期时超时优先(2);到超时还没找到会话算 6(与原版一致)。2 和 4 时脚本退出,**worker 继续等**,结果之后仍会写入。
- `.result.md` 与 stdout 是完整报告,verdict 在完整报告上算。

## 不做的事
监听器只读完成信号、只写自己的事件目录、只往目的地发一行令牌;不判定验收通过、不启动实施或审计、不合并。Orca 的 `send` 没有「输入框为空才发送」的条件发送,闸门读到发送之间仍有毫秒级竞态,无法消除。
