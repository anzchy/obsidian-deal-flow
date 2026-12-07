# 设计:Cua 受限守护进程的安全启停脚本(`cua-bounded.mjs`)

目标:真机验收时让 Codex 通过 MCP 用 Cua Driver 驱动 Obsidian 的下拉框与键盘输入,而 Cua 的权限**只到 Obsidian、只到清单里的工具**。脚本只负责「起、停、查」受限守护进程,不改任何用户配置。

**安全原则**:这个脚本起停的是一个能操作界面的守护进程。凡是**判断不了**的情况(守护进程状态查询超时/出错/输出认不出、停止后没能确认、窗口列表认不出)一律按失败处理,宁可拒绝启动,也不放行。

## 组成
```
Codex 验收窗格 ──MCP(cua-driver mcp --embedded --socket S)──▶ 受限守护进程(serve --permission-mode bounded,清单 M,socket S)──▶ Obsidian
                                     │ 守护进程不在时直接报错退出(--embedded),不会自己拉起无限制守护进程
cua-bounded.mjs start/stop/status/check ──只调用 status / stop / serve / permissions status / call list_windows(必带 --socket S)──▶ cua-driver
```
- S = `<状态目录>/cua.sock`,pid 文件 `<状态目录>/cua.pid`,启动记录 `<状态目录>/bounded-start.json`。状态目录默认 `~/.deal-flow/cua`(`--state-dir` 可换),创建为 `0700`,不许是符号链接;`serve.log` 以 `O_NOFOLLOW`、`0600` 打开;启动记录用随机临时名 + 排他创建(`wx`)+ rename 原子写入,`0600`。
- M = 仓库里的 `.claude/skills/codex-acceptance/cua/obsidian-bounded.yaml`(`--manifest` 可换;必须是普通文件)。
- 默认 socket(`~/Library/Caches/cua-driver/cua-driver.sock`)上的任何守护进程都视为**无限制**,因为本流程从不在那里起守护进程。

## 守护进程状态:三态
`cua-driver status [--socket]` 的结果解析为:
- `running`:退出码 0 且输出含 `daemon is running`(另取 `permission mode`、`capability manifest … valid=true`、`capability manifest sha256`)。
- `not-running`:退出码 **1** 且输出含 `daemon is not running`(真机实测的形状)。
- `unknown`:其它一切(超时——`--driver-timeout-s`,默认 30 秒、进程出错、别的退出码、认不出的输出)。**`unknown` 一律按失败处理。**

「bounded」= `running` 且 `permission mode: bounded` 且清单 `valid=true` 且报告了清单哈希。

## 子命令与规则
| 子命令 | 行为 |
|---|---|
| `check`(只读) | R1 `cua-driver` 存在;R2 辅助功能与屏幕录制都已授权(`permissions status --json`);R3 默认 socket 是 `not-running`;R4 清单存在,打印 sha256。受限 socket:`not-running` → R5 标 SKIP(见取舍 1),退出 0;`unknown` 或非 bounded → 失败;bounded → R5 窗口检查,之后再查一次 R3 |
| `start` | 先跑 R1–R4,不过就**拒绝启动**。受限 socket `unknown` → 拒绝;已有非 bounded → 两边停掉并失败;已有 bounded → 只有启动记录完好、清单路径与 sha256 都没变、守护进程报告的哈希与记录一致时才沿用(不覆盖记录),否则停掉重起。起 `serve --permission-mode bounded --capability-manifest M --approve-capability-manifest --socket S --pid-file P`(后台,保留子进程句柄),轮询到 `running`(上限 `--start-timeout-s`,默认 15 秒)→ R6 必须 bounded → R5 窗口检查 → 再查 R3 → 原子写启动记录。**任何一步不过都回滚**(见下) |
| `stop` | `stop --socket S` 与 `stop`(默认 socket),轮询(上限 `--stop-timeout-s`,默认 5 秒,每 200ms)直到两边都 `not-running`;确认后删启动记录与 pid 文件;确认不了就报「停止未确认」,退出 1 |
| `status` | 打印两个 socket 的状态。退出 1 的情况:任一边 `unknown`;默认 socket 在跑;受限 socket 在跑但不是 bounded;受限 socket 在跑但启动记录缺失、损坏或哈希不一致。**两边都没在跑时退出 0**(没有起过,也是安全状态) |

**R5 窗口检查**:经受限 socket `call list_windows {"app":"Obsidian"}`,去掉 `kind: window_sharing_indicator`,必须**恰好 1 个**窗口;标题必须**以** ` - vault - Obsidian`(可带版本号,如 ` 1.15.1`)**结尾**,且按 ` - ` 切开的任何一段都不是 `Obsidian_2026`、`obsidian-vault`。只输出窗口数量与固定文字,**不回显 `cua-driver` 的任何输出**(可能含真实库的窗口标题)。

**回滚**:两个 socket 都 `stop`,有本次起的后台子进程就 `SIGTERM`(等 3 秒)→ `SIGKILL`(等 2 秒),再轮询确认两边 `not-running`、子进程已退出;确认后删 pid 文件与启动记录并打印「已确认停掉」,否则打印「停止未确认」。

退出码:0 通过,1 有规则不通过或状态无法确认,2 用法错误(未知子命令或参数、秒数不在 (0, 600]、空路径、清单不是普通文件、设了 `CUA_DRIVER_BIN` 却没给非默认的 `--state-dir`)。

## 取舍(实施者的决定,写明理由)
1. **`check` 不直接调用 `list_windows`**:`call` 需要守护进程;受限守护进程没跑时绕过 socket 直接调用,可能像 `mcp --socket` 那样拉起一个无限制守护进程(未验证,但不值得冒险)。所以 R5 只经受限 socket、且只在刚确认它是 bounded 之后执行;没跑时 `check` 标 SKIP,不算失败。`start` 一定会执行 R5。
2. **不比较清单文件 sha256 与守护进程报告的 sha256**:本机实测两者不同(守护进程大概对规范化后的内容取哈希,算法未公开)。改为:启动时把两者都写进启动记录;以后比较「文件 vs 记录里的文件哈希」与「守护进程 vs 记录里的守护进程哈希」。
3. 清单用调度者本机正在用的那份(版本 3,带中文注释),内容与任务书给的版本一致。
4. `CUA_DRIVER_BIN` **仅测试用**:设置后必须显式给非默认的 `--state-dir`(否则用法错误),每次输出都带 `driver: custom`。正式路径:`~/.local/bin/cua-driver`,没有再找 PATH。
5. 标题判断用「结尾锚定 + 真实库名黑名单」:沙箱按应用划分,分不清 vault,脚本是唯一防线;黑名单只列已知的真实库,其它真实库靠结尾锚定挡住。
6. 测试用的假 `cua-driver` 记录全部调用;每次运行脚本后都断言只出现白名单子命令、每次 `call` 都带 `--socket`(成功、失败、回滚分支一样查)。

## 没验证
- 对真实 `cua-driver` 的 `start`/`stop`/`status` 全流程没在真机跑过;只用假的可执行文件测试。
- 真实 `call list_windows` 的输出形状(本机受限守护进程授权已过期,没取到样本);解析兼容「数组」「`{windows:[…]}`」「`structuredContent.windows`」三种,不符就失败。
- 真实 `cua-driver stop` 是同步还是异步停止;脚本按异步处理(轮询 5 秒)。
- `call list_windows --socket <受限 socket>` 在守护进程刚好消失时会不会拉起守护进程。
- 真实 Obsidian 窗口标题的版本号后缀格式(按 `… - vault - Obsidian 1.15.1` 写的正则)。
- 新的 Agent 规程(审计者运行器定位、Agy 先写 diff 文件、审计者头部、device-tester 走 Cua)还没在真实审计或验收里用过。
