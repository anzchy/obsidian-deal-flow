# 设计:delegator 监听器(listener)

> 开发流程工具,不是插件代码。实现:`.claude/skills/delegator-listener/`。用法:该目录的 `SKILL.md`。

## 要解决的事
T09 真机验收:Codex 窗格已出 `ALL PASS`,但「等结果」的 device-tester 会话被中止,结果没人接收。根因是**等待绑在一个会被杀掉的进程上**。
监听器把「等待 + 送达」拆给一个**已脱离的 worker 进程**,结果先落盘,再按事先登记的路线送达;任何一个等待者被杀,结果都还在磁盘上,`status` 会把它报出来。

## 验证范围(如实)
| 组合 | 状态 |
|---|---|
| `exit-notify` + `codex-rollout` | 真机跑过两次(t09-diag-d1、t09-e1),是**第 1 轮审计修复之前**的版本;第 2 轮修复后的版本(1603da9)于 2026-12-06 真机跑通一次短任务(lsn-probe-1,调度者执行);长报告真机复验没做成;第 3、4、5 轮改动没有真机复验 |
| `none`/`exit-notify` + `report` | 只有离线测试(纯文件);**从未在真实的实施或审计里用过** |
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
| `ack.json` / `cancel.json` | `ack` / `cancel` | 临时文件 + rename | ack 后 `status` 不再列出;取消的事件列为 `unacked cancelled`,直到 ack |
| `spawn.lock` | `start`/`wait` | `link()` 独占创建 | 「检查 → 拉起 worker → 写 spawned.json」的互斥,并发启动只拉起一个进程 |
| `listener.log` | worker | 普通追加(只是日志) | 运行日志 |

`<root>/attention.log`:需要人看的情况一行(事件根目录本身收紧权限失败也记在这里,不写到上一级;根目录权限不是 0700 时 `status` 报 attention `root-insecure` 并指向这个文件);读-改-rename 写,多个进程同时写可能丢一行。`prune` 只保留期限内的行。
事件 ID 只允许 `[A-Za-z0-9][A-Za-z0-9._-]{0,127}`,令牌对 shell 无害。

**幂等**:身份字段与已登记的不同 → 退出 2;相同 → 复用(worker 活着就不再拉起,死了且未完成就续跑)。

**所有权**:拉起 worker 在 `spawn.lock` 里做(锁内再查一次 worker 状态),并发的 `start` 实际只拉起一个进程;即使拉起了多个,也只有先用 `link()` 建好 `worker.lock` 的那个继续,其余**在任何副作用之前**退出。锁的所有者三态:`alive`(pid 存在、同一用户、不是僵尸、启动时间与锁里记的相同)、`dead`(不存在、僵尸、启动时间不符)、`foreign`(EPERM,别的用户的进程,判断不了)、`unknown`(进程在,但 `ps` 失败——任何非零退出、超时、被杀、stderr 有字、输出读不懂都算;只有「退出 1 且 stdout、stderr 都为空」才算进程不在;锁里没有启动时间的活 pid 也算)。只有 `dead` 才是陈旧锁;`foreign`/`unknown` 当作仍被持有。自己的启动时间只缓存**读成功**的值。拆陈旧锁的协议是**保守**的:先用 `link()` 独占拿短锁 `worker.lock.break`;拿到后**重新读锁**,令牌不再是刚才看到的陈旧令牌、或持有者不再判为 `dead`,就**什么也不移**(返回 changed);否则 rename 移开。持有短锁期间,令牌仍是陈旧令牌的锁只能由短锁持有者移走,所以不会移开别人的新锁。**短锁从不强拆**:它的持有者已死且超过 10 秒时,`status` 报 attention `lock-breaker-stuck`,由人核对后删掉;`spawn.lock` 的短锁 `spawn.lock.break` 同样处理,`status` 的原因写成 `lock-breaker-stuck:<卡住的文件>`。被杀的写入者留下的 `*.tmp-<pid>-*`,下一个 worker 在 pid 已死时删掉;已有的目录、文件在复用登记和 worker 启动时收紧到 0700/0600。

## 完成信号(`--poll`)
都只读,都要求**新鲜**:
- `codex-rollout --run-id <ID>`:跟踪 `~/.codex/sessions/**/*.jsonl` 里登记后改过的文件,**按偏移量增量读**(不限于文件头)。只认用户消息里完整的 `Run ID: <ID>` 字段(前面是开头或空白;后面是空白、`|`、行尾,或「`.` 再接空白/行尾」——兼容旧提示词 `Run ID: acc-x. Read …`,`acc-1..z`、`acc-1.z` 不算 `acc-1`),且该消息的 `timestamp` 不早于登记(没有 timestamp 的不算;「登记」的时刻取在登记时同步的 Orca 查询**之后**、事件发布之前,与调用方给的 `--since-ms` 取较晚者);同一 ID 重发以最后一轮为准;**结论归属**:只认 `turn_id` 与那条用户消息所在回合相同的 `task_complete`/`turn_aborted`(字段按本机真实会话文件核对,交互式 Codex 窗格的会话文件也已在真机上核对:`event_msg/task_started{turn_id}`、用户消息的 `internal_chat_message_metadata_passthrough.turn_id`、`event_msg/task_complete{turn_id}`);本回合 ID **只**取自那条用户消息自带的 `turn_id`,不从前后的 `task_started` 推断;**归属无法确认**——结束事件缺 `turn_id`,或那条用户消息没带 `turn_id`——时不给结论:`outcome: unattributed`,verdict 为空,报告原样带上,status 报 attention `turn-unattributed`;多个候选取那条用户消息最新的(不看文件 mtime),选择写进 status 的 `source`/`candidates`;选中的文件消失或出现更新的候选时重新定位。`parseRollout`/`verdictOf` 从 `run-acceptance.mjs` 搬来,在完整报告上算 verdict。
- `report --report <绝对路径>`:登记时记下报告内容的 sha256(或「不存在」);之后内容必须不同(`touch` 不算新),mtime 不早于登记所在的那一秒(兼容 1 秒精度的文件系统),整份报告**恰有一行** `Report-Task:` 且 ID 整行等于 task,内容连续两次读到不变。报告应由对方原子发布(写临时文件再 `mv`)。
- `orca-idle`(实验性):必须有 marker 和登记时的有效游标;marker 作为独立一行出现在登记之后的新输出里,`⎿`/`>` 开头的回显不算;之后连续两次 `tui-idle` 且期间无新输出;游标倒退(终端重启)时作废并报 interim;游标必须是非负整数(空白、负数、小数在登记时拒绝,轮询中报 `cursor-invalid`);输出被截断(`truncated`)时空闲重新计数并报 `output-truncated`。结果标 `auxiliary`,通知写「需要检查」。

worker 有总时限 `--max-minutes`;到时写 `outcome: timeout`,照样通知「需要检查」。中途状况(找不到会话、会话停滞、报告里 Report-Task 行不对)写进 `status.json` 的 `interim` 并记 `attention.log`,**worker 继续等**。

## 三条路线(`--route`,每个新事件必须显式给)
1. `exit-notify`:`start` 登记、拉起 worker,然后自己留在前台当等待者(调度者用 `run_in_background` 跑),通知出现后打印到 stdout(等 stdout 写完再退出)、写回执、退出 0。等待者被杀不影响 worker;`status` 把「没有活着的等待者」标成 attention;`wait --event <ID>` 重新接上。
2. `none`:只写文件;调度者用后台 `wait --event <ID> --appear-seconds N` 被唤醒(可以在登记之前就挂上)。
3. `orca-terminal`(实验性):登记时窗格身份字段必须完整(`handle`、`tabId`、`leafId`、`incarnationId`、`worktreePath`,且 `connected`/`writable` 为 true)。送达:
   1. 身份预检;Orca 调不通按退避重试有限次,之后 `delivery-failed`(什么也没发);身份变了直接 `delivery-failed`。
   2. 读屏判断输入框,只有**正向证据**才是 `empty`(白名单:下边框之后每一行都必须是认得的 Claude 状态行,任何认不出的行——授权提示、换了措辞的对话框——都是 `unknown`);`typing`/`dialog`/`unknown` → 保持(`waiting-user-typing` → `deferred-user-typing` → 放弃,通知保留)。
   3. 状态 `sending`,闸门读;仍为空才继续,否则回到保持。
   4. `link()` 独占写 `send-attempt.json`,状态 `delivery-uncertain`,发送 `: DEAL_FLOW_LISTENER_EVENT_<event>` + Enter。
   5. 发送后身份检查通过才写 `receipt.json` → `delivered`。发送报错、发送后身份变了、写回执失败 → 停在 `delivery-uncertain`,状态里写明「令牌与 Enter 已发出 / 可能已发出」。

## 状态机
```
registered → polling → notification-ready ─┬─ exit-notify: 等待者打印 → delivered
                                           ├─ orca-terminal: (waiting-user-typing ⇄ deferred-user-typing) → sending → delivery-uncertain → delivered
                                           │                  └→ delivery-failed(未发送)/ deferred-user-typing(放弃,未发送)
                                           └─ none: ready
任何状态 → cancel(未尝试发送时)→ cancelled(status 里列为 unacked)→ ack 后消失;通知已写出后 ack 也会让它消失
worker 启动失败 → launch-failed;worker 内部异常 → worker-error
```
**单向**:`send-attempt.json` 存在而没有合法回执时,任何写状态的调用都被改写成 `delivery-uncertain`;`start`、`wait`、再次拉起的 worker 都拒绝继续(退出 4),永不重放。

`status`:每个未 ack 的事件一行(取消的列为 `unacked`);下列情况为 `attention`(退出码 3):`deferred-user-typing`、`delivery-uncertain`、`delivery-failed`、`launch-failed`、`worker-error`、`status.json`/`config.json` 读不懂、需要 worker 时 worker 不在、`exit-notify` 事件没有活着的等待者、`attention: true`(含 interim)。`sending` 不是警报。

## 清理
`prune --older-than <天>`:只删早于期限的**已 ack**(按 ack 时间)与**已送达**(合法回执、没有不确定的发送,按送达时间:`exit-notify` 取 `delivered_at`,`orca-terminal` 取 `sent_at`)事件目录。合法回执:路线与登记一致;`exit-notify` 要正整数 `waiter_pid` 与合法的 `delivered_at`;`orca-terminal` 要 `terminal`、`cwd` 都与登记的目的地一致、令牌对、`sent_at` 合法,以及超过一天的暂存目录;`attention.log` 只保留期限内的行。取消但没 ack 的、`delivery-uncertain` 的、还在等的、已就绪未 ack 的都不删。

## 与 `run-acceptance.mjs` 的关系
- 顺序:校验监听参数(纯函数)→ 检查窗格 → **登记事件**(ID = Run ID;登记不了就什么也不发,连 `/clear` 也不发)→ `/clear`(失败则取消事件、退出 6,任务还没发)→ 拉起 worker → 发任务 → 用共用的 `awaitEvent` 等结果。
- 发任务的结果(`orca.mjs` 的 `sendFailure`/`sendOutcome`,依据本机 Orca CLI 源码 `terminals/terminal-send.js`、`terminal-format.js`、`connection/terminal-prompt-mutation-recovery.js`):
  - **Orca 自己标了送达未知**——JSON 顶层、顶层的 `data`、`error` 或 `error.data` 里有 `deliveryOutcome:'unknown'` 或 `retrySafe:false`——**一律算不知道**,优先于下面的错误码白名单与 `requestSent:false`(Orca 的恢复逻辑会保留原错误码,例如 `terminal_handle_stale`,再加这两个标记)。
  - 退出码 0 的成功回应看 `result.send`:`accepted:true` 且 `prompt.stages` 含 `turn_started` → 回合已开始;只到 `input_accepted`(`--wait-submit` 超时,Orca 说「未证实」不是「失败」)→ **不取消、照常等**,`prompt.requestId` 记进 `task-send.json` 并出现在之后的取回提示里(`unsupported-old-host` 占位符不算;观察结果是 `incarnation_replaced` 时**不**提示用这个 ID 重放——Orca 的 `terminal-format.js` 说这种情况不要重试——改为提示「窗格已换代,先人工核对」);`accepted` 不是 true、没有阶段、观察结果是 `permission`/`incarnation_replaced`、读不懂 → 不知道。
  - 发送出错时:**能证明没送达**——退出码非 0、输出 `{ok:false}`,没有送达未知标记,且错误码是 `terminal_handle_stale`/`terminal_not_found`/`runtime_source_unverifiable`/`runtime_source_mismatch`,或错误数据里 `requestSent:false`/`effectsApplied:false`(依据本机 orca CLI 的帮助与源码;调度者实测失效句柄返回退出 1 + `terminal_handle_stale`),或 orca 起不来 → 取消事件、退出 6;**其余一切**(退出码 0 的 `ok:false`、`runtime_timeout`/`runtime_unavailable`/`operation_unknown` 这类 orca 自己说「可能已被接受」的、`terminal_gone`、未知错误码、超时、信号、读不懂)→ 不取消,worker 继续等,退出 6 并打印「事件 <ID> 仍在等待,取回命令:…」(shell 引用过);orca 给的请求 ID 记进事件目录 `task-send.json`,提示里写明只有确认 Codex 没收到时才用 `orca terminal send … --retry-request <ID>` 重放。曾经真实发生过:发送超时,但 Codex 已经收到了提示词。
- 输出顺序:完整报告先写 `<spec>.result.md`(事件目录里 worker 已写 `poll-result.json`)→ 写 stdout 并等它写完 → 才写送达回执。stdout 被提前关掉时不写回执、退出 6,报告仍在两个文件里,`wait` 能取回。
- 新参数:`--run-id`、`--notify-route/--notify-terminal/--notify-cwd/--notify-experimental`(默认 `exit-notify`:脚本自己就是等待者)、`--state-root`、`--locate-s`、`--poll-s`、`--listen-max-min`、`--send-timeout-s`。任务提示改为 `Run ID: <ID> | Read the file …`;旧格式 `Run ID: <ID>. Read …` 仍然认得。
- 退出码语义不变:0 ALL PASS、1 HAS FAILURES、2 超时、3 无 verdict、4 停滞、5 中断、6 配置错。超时与停滞同时到期时超时优先(2);到超时还没找到会话算 6(与原版一致);监听器总时限先到、一直没找到会话也算 6。2 和 4 时脚本退出,**worker 继续等**,结果之后仍会写入。
- `.result.md` 与 stdout 是完整报告,verdict 在完整报告上算。

## 不做的事
监听器只读完成信号、只写自己的事件目录、只往目的地发一行令牌;不判定验收通过、不启动实施或审计、不合并。Orca 的 `send` 没有「输入框为空才发送」的条件发送,闸门读到发送之间仍有毫秒级竞态,无法消除。

## 已知限制
第 5 轮复核留下的 medium,决定不改代码,记在这里:
- `task-send.json` 里可能没有 `requestId`:Orca 标了送达未知时,它的恢复逻辑会删掉错误里的 `orchestrationRequestId`;而且这个文件是尽力写的,写失败时整份记录都没有(只留在提示里)。
- 候选时间下限取在 Orca 查询之后、暂存目录原子发布之前,两者之间还有毫秒级空隙,这段时间里写下的用户消息仍可能被当成候选。
- 三方争锁测试是按顺序摆出竞态的各个状态,不是真正的并发进程;并发下的安全性靠协议推理(短锁独占 + 短锁下重新核对)。
- `registerEvent` 约 41 行,超过通常的函数长度建议;拆开会把「查询 → 定时间下限 → 发布」的顺序分散到几处,所以保留。
- 测试用的 SIGKILL 注入开关(`DEAL_FLOW_LISTENER_TEST_CRASH_BEFORE_RENAME`)留在生产代码的 `atomicWrite` 里;只在设了这个环境变量时生效,正常运行不设。
