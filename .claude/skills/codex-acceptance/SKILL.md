---
name: codex-acceptance
description: Run a real-device acceptance test by driving a fixed Codex pane (Orca terminal) that uses computer use on the real Obsidian app, and get Codex's final report back automatically. Use when the user asks to have Codex verify/accept an Obsidian plugin feature, retest a PR on a real device, or says "让 Codex 验收/真机测试/computer use 测试".
---

# Codex 真机验收(固定窗格 + 自动回传)

实现者(你)和验证者(Codex)分开:Codex 通过 Computer Use 操作真实 Obsidian,你只读文件做独立核对。

## 固定规则
- **复用同一个 Codex 窗格**,不要新开窗口。每次先 `/clear` 再发任务(脚本已内置)。
- 窗格句柄放在 `pane.local.txt`(本机文件,已被 `.gitignore` 的 `*.local.*` 忽略)、环境变量 `CODEX_ACCEPT_PANE` 或 `--pane`。用 `orca terminal list --json` 找标题含 Obsidian/电脑使用测试的那个。
- 不要在 Codex 还在跑时发送。脚本会先等 `tui-idle`,超时只告警;你应自己确认上一轮已出 `task_complete`。
- 你不合并 PR;验证记录写 `docs/validation/`,账簿只在有真机证据时升级,且未覆盖的部分保持 Partial。

## 流程
1. **准备构建**:`npm run build`,把 `main.js`、`manifest.json`、`styles.css`(若有)复制进临时 vault 的 `.obsidian/plugins/deal-flow/`。验收用**临时 vault + 虚构数据**,绝不碰真实 vault。
2. **写清单**:复制 `templates/acceptance-spec.md`,放在 vault 目录之外(如 `obsidian-deal-flow-spike/`)。每轮用**新的虚构名字**(如新作者名),避免与上次文件冲突。清单必须含:安全规则、只读 shell、逐步预期、逐字记录界面文本、最后一行 `ALL PASS`/`HAS FAILURES`。
3. **后台运行脚本**(必须用 `run_in_background`,脚本退出时你会被自动唤醒,这就是结果回传):
   ```bash
   node .claude/skills/codex-acceptance/scripts/run-acceptance.mjs --spec <清单绝对路径> [--pane <handle>] [--timeout-s 3600] [--stall-s 900] [--run-id <ID>]
   ```
   脚本在发送任务**之前**就登记一个 delegator 监听事件(事件 ID = Run ID,见 `.claude/skills/delegator-listener/SKILL.md`),由已脱离的 worker 等结果。默认路线 `exit-notify`:脚本自己就是等待者;(实验性、真机未验证)调度者在交互式 Claude 窗格里时,可加 `--notify-route orca-terminal --notify-terminal <handle> --notify-cwd <worktreePath> --notify-experimental`,结果另外送一行令牌到那个窗格。想让调度者**提前**挂上自己的等待者,就由调度者定好 `--run-id`,自己后台跑 `listen-notify.mjs wait --event <ID> --appear-seconds 1800`(事件登记之前就能挂上)。
   提醒用户:有 Computer Use 授权弹窗要在 Codex 窗格里批准,测试期间不要手动操作 Obsidian。
4. **读结果**:唤醒后看退出码与 stdout(报告同时写入 `<清单>.result.md`)。
   | 退出码 | 含义 | 你该做 |
   |---|---|---|
   | 0 | ALL PASS | 独立读文件核对关键证据 → 写验证记录 → 更新账簿 |
   | 1 | HAS FAILURES | 逐个 FAIL 先**复现/判断是产品问题还是测试问题**,再修复 → Agy 审计 → 重测 |
   | 2 | 超时 | 看会话文件和窗格,别当作通过;监听器仍在等,结果出来后 `listen-notify.mjs wait --event <Run ID>` 取回 |
   | 3 | 结束但没有 verdict | 读报告,不算通过 |
   | 4 | 停滞(通常在等授权弹窗) | 让用户去窗格批准;监听器仍在等,批准后结果照样落盘,用 `wait` 取回,不必重跑 |
   | 5 | 被中断 | 询问用户 |
   | 6 | 配置错误(窗格不存在、找不到会话、监听器登记失败);或任务发送**没得到确认** | 看 stderr:写着「事件 <ID> 仍在等待,取回命令:…」时**不要重跑**——Codex 可能已经收到,照那条命令(已做 shell 引用,可原样复制)后台取回;orca 给了请求 ID 的,记在事件目录 `task-send.json`(只有确认 Codex 没收到时才用 `orca terminal send … --retry-request <ID>` 重放;提示写「窗格已换代」时**不要**重放,先人工核对窗格)。只有 orca 能证明没送达(`terminal_handle_stale`、`terminal_not_found`、runtime 身份核对失败,或错误数据里 `requestSent:false`/`effectsApplied:false`)**且没有**标 `deliveryOutcome:'unknown'`/`retrySafe:false` 时才会取消事件;发送只到 `input_accepted`(没看到 `turn_started`)不算失败,脚本照常等;其余情况修配置再跑 |
5. **永远独立核对**:Codex 说 PASS 的关键步骤,你自己读文件确认(校验和、deal_id、文件数)。Codex 的报告是证据之一,不是唯一证据。

## 下拉框与键盘输入(Cua)
Computer Use 驱动不了 Obsidian 的原生下拉框;Codex 改用 Cua Driver 的 MCP 工具(`list_windows`、`get_window_state`、`set_value`、`click`、`press_key`、`type_text`、`hotkey`),权限由受限守护进程限定在 Obsidian。说明、配置片段、踩过的坑、怎么撤销见 `cua/README.md`。
- **验收前** `node .claude/skills/codex-acceptance/cua/cua-bounded.mjs start`(先预检权限、清单、默认 socket 上没有守护进程 → 起受限守护进程并确认 bounded → 经受限 socket 确认只开着临时 vault `vault` 一个 Obsidian 窗口 → 再查一次默认 socket;启动开始后任何一步不过、出错、状态判断不了或被中断,就把两个 socket 都停掉、杀掉子进程并复查。冷启动时窗口检查在起守护进程**之后**,所以开 Codex 前先开好窗口);**Codex 开始前**跑 `… check --strict`(守护进程必须在跑且是 `start` 起的那个、经受限 socket 用同一判据查窗口实际通过,必须退出 0;不带 `--strict` 的 `check` 只是冷启动预检);**验收后** `… stop`。
- `start` 启动**之前**就拒绝的情况(默认 socket 上已有守护进程、或状态判断不了)不会替你停它:运行验收的人确认没有别的会话在用 Cua 后跑 `… stop` 清理,再 `start`。
- **只开着 `vault` 一个 Obsidian 窗口是规程,不是技术强制**:沙箱按应用划分,不按库划分;脚本只在 `start` 与 `check --strict` 两个时间点按标题检查。验收期间不要打开别的库。
- Codex 验收窗格启动命令:`codex -c features.memories=false --sandbox read-only --ask-for-approval on-request -C <spike vault 目录>`。MCP 只在启动时加载,改配置后重启。
- `set_value` 总是报「没选中」但值已改:清单里要求**读回**(`get_window_state`)。
- 仍然**不要**给 Codex 配置无限制的 Cua(MCP 必须带 `--embedded` 与受限 socket)。

## 调用者被杀了怎么办
脚本或调用它的会话(如 device-tester)被杀,worker 照样等,结果写进 `~/.deal-flow/listeners/<Run ID>/notification.txt`。调度者每轮跑 `listen-notify.mjs status`:看到 `attention … <Run ID> … why=no-waiter`,就后台跑 `listen-notify.mjs wait --event <Run ID>` 取回。**不要**因为等待者死了就重跑验收。

## 回传机制(为什么可靠)
不抓终端屏幕。Codex 把每个 turn 写进 `~/.codex/sessions/**/rollout-*.jsonl`,turn 结束时写入 `event_msg/task_complete`,其 `last_agent_message` 就是最终报告。脚本给每次任务打唯一 `Run ID`,提示里写成 `Run ID: <ID> | …`;只认 Codex 用户消息里完整的这个字段(`acc-1` 不会匹配 `acc-10` 或 `acc-1.x`;旧格式 `Run ID: <ID>. Read …` 仍认得),且这条消息不早于登记;只取这条消息所在回合(`turn_id`)的 `task_complete`(本回合 ID 只取那条用户消息自带的 `turn_id`,不推断;完成事件缺 `turn_id` 或用户消息没带时**不给结论**:退出 3,stdout 第一行 `UNATTRIBUTED: 回合归属无法确认`,status 列为 attention `turn-unattributed`,请自己对照会话文件核对),同一 ID 重发取最后一轮;监听器 worker 据此在登记之后产生的新会话文件里定位本次运行,轮询到 `task_complete` 即写出结果,脚本读到后输出。`orca terminal wait --for tui-idle` 只作发送前的空闲提示,因为"空闲"也可能是在等授权。已用 `--session <rollout.jsonl>` 离线验证解析。真机:第 1–2 轮修复**之前**的版本验证过两次(t09-diag-d1、t09-e1);修复后的版本(1603da9)于 2026-12-06 真机跑通一次短任务(lsn-probe-1:登记 → `/clear` → 发任务 → 定位会话 → 完成 → 结果 → 回执 → 输出,退出码 0),真实交互式会话文件的 `turn_id` 字段与旧格式提示词也在真机上核对过;**长报告的真机复验没做成**(Codex 没有按要求写出长报告),只有单元测试覆盖。第 3 轮的改动(发送失败白名单、回合归属不确定时不给结论、引用后的取回命令)、第 4 轮的改动(Orca 送达未知标记、按 `result.send` 阶段判断、不推断回合)与第 5 轮的收尾(顶层 `data` 的标记、窗格换代时不提示重放)都没有真机复验;第 4 轮的成功回应形状取自本机 Orca 源码,没有用真实 Orca 的输出核对。

## 已知限制
- 只适用于 Orca 管理的 Codex 窗格(herdr 管不到 Orca 窗格;herdr 自己的窗格另有 `herdr agent wait`)。
- `/clear` 是否生效通过"出现新会话文件且只含本次提示"判断。
- 超时/停滞只能发现,不能替用户点授权。
- `cua-bounded.mjs` 只用假的 `cua-driver` 测过,真机全流程没跑过;`call --socket` 在守护进程刚好消失时会不会拉起守护进程没验证;新的 Agent 规程(审计者、device-tester 走 Cua)还没在真实审计或验收里用过(见 `cua/README.md`「没验证」)。
