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
- M = 仓库里的 `.claude/skills/codex-acceptance/cua/obsidian-bounded.yaml`。正式使用**只能**用它,并核对 sha256 等于脚本里的 `PINNED_MANIFEST_SHA256`(不是普通文件或哈希不符就 R4 失败)。`--manifest` 只给测试用:必须设置了 `CUA_DRIVER_BIN`(假驱动),并且 `--state-dir` 与正式状态目录按 realpath 比较**互不包含**(不相等、不是它的祖先或后代,符号链接别名也算),否则用法错误。
- 默认 socket(`~/Library/Caches/cua-driver/cua-driver.sock`)上的任何守护进程都视为**无限制**,因为本流程从不在那里起守护进程。

## 常规查询与启动轮询
`cua-driver status [--socket]` 的结果解析为:
只认真机实测(0.73.1)的两种形状:
- `running`:退出码 0,**stdout** 第一行是 `Cua Driver daemon is running`,两个流里都没有 `not running`(另从 stdout 取 `permission mode`、`capability manifest … valid=true`、`capability manifest sha256`)。
- `not-running`:退出码 **1**,stdout 为空,**stderr 恰好只有一行** `Cua Driver daemon is not running`(真机就写在 stderr;stderr 里多出任何诊断文字都不算)。
- `unknown`:其它一切(超时——`--driver-timeout-s`,默认 30 秒、进程出错、别的退出码、两种说法冲突、认不出的输出)。**`unknown` 一律按失败处理。**

本次 `start` 拉起自己的受限 `serve` 后,启动轮询额外识别 `starting`。要求退出码 1、stdout 为空、stderr 恰为以下三行(可带一个末尾换行),Socket S 和锁路径 `S.lock` 逐一匹配本次启动的目标:

```text
Cua Driver daemon is starting
  socket: S
  lock held: S.lock
```

`starting` 与 `not-running` 共用原有轮询间隔(200 ms 后过信号检查点)和总预算(`--start-timeout-s`,默认 15 秒)。正式就绪仍需完成 `start` 的所有检查并写入启动记录。预检、默认 socket、`check --strict`、`status`、`stop` 和回滚后的停机查询遇到 `starting` 仍返回 `unknown`。

`permissions status --json` 也要求退出码 0,否则按读不到权限处理。

「bounded」= `running` 且 `permission mode: bounded` 且清单 `valid=true` 且报告了清单哈希。

## 子命令与规则
| 子命令 | 行为 |
|---|---|
| `check`(只读) | R1 `cua-driver` 存在;R2 辅助功能与屏幕录制都已授权(`permissions status --json`);R3 默认 socket 是 `not-running`;R4 清单存在,打印 sha256。受限 socket:`not-running` → R5 标 SKIP(见取舍 1),退出 0;`unknown` 或非 bounded → 失败;bounded → R5 窗口检查,之后再查一次 R3 |
| `check --strict`(派工前) | 同上预检,再要求:受限守护进程**正在运行**且是 bounded;启动记录完好、清单路径与哈希、守护进程报告的哈希都与记录一致(与 `start` 沿用分支同一核验);R5 **实际通过**(不是 SKIP);之后默认 socket 仍空闲。任何一条不满足就退出 1 |
| `start` | 先跑 R1–R4,不过就**拒绝启动**。受限 socket `unknown` → 拒绝;已有非 bounded → 两边停掉并失败;已有 bounded → 只有启动记录完好、清单路径与 sha256 都没变、守护进程报告的哈希与记录一致时才沿用(不覆盖记录),否则停掉重起。起 `serve --permission-mode bounded --capability-manifest M --approve-capability-manifest --socket S --pid-file P`(后台,保留子进程句柄),轮询到 `running`(上限 `--start-timeout-s`,默认 15 秒)→ R6 必须 bounded → R5 窗口检查 → 再查 R3 → 原子写启动记录。**任何一步不过都回滚**(见下) |
| `stop` | 与回滚同一套停止逻辑(没有子进程):两个 socket 的所有 `stop`/`status` 共用一个 `--stop-timeout-s` 预算(默认 5 秒,每次调用按剩余时间截短,最少 0.2 秒),期间反复新查、还在跑的再停;确认两边都 `not-running` 后删启动记录与 pid 文件;确认不了就报「停止未确认」,退出 1。回滚另加杀子进程的上限(SIGTERM 3 秒 + SIGKILL 2 秒),总上限约 `--stop-timeout-s` + 5 秒 + 1 秒余量 |
| `status` | 打印两个 socket 的状态。退出 1 的情况:任一边 `unknown`;默认 socket 在跑;受限 socket 在跑但不是 bounded;受限 socket 在跑但启动记录缺失、损坏或哈希不一致。**两边都没在跑时退出 0**(没有起过,也是安全状态) |

**R5 窗口检查**:经受限 socket `call list_windows {"app":"Obsidian"}`,去掉 `kind: window_sharing_indicator`,必须**恰好 1 个**窗口;标题必须**以** ` - vault - Obsidian`(可带版本号 ` v?数字(.数字)*`,如 ` 1.15.1`)**结尾**,且按 ` - ` 切开的任何一段都不**包含**(不区分大小写)`obsidian_2026`、`obsidian-vault`。

**窗口身份是规程,不是技术强制**:能力清单按应用(`md.obsidian`)放行,守护进程分不清库;R5 只在 `start` 之后与 Codex 开始前的 `check --strict` 两个时间点检查。验收期间只允许打开 `vault` 一个 Obsidian 窗口,靠规程保证。只输出窗口数量与固定文字,**不回显 `cua-driver` 的任何输出**(可能含真实库的窗口标题)。

**回滚**:`start` 从起子进程(或沿用已有守护进程)开始,用 try/catch 包住后续每一步:窗口检查、读清单、写启动记录等抛出的异常,以及 SIGINT/SIGTERM,都走同一个回滚。信号处理:`start` 一开始就装上处理器(预检之后的所有停机分支——已有非 bounded 守护进程、沿用核对不过后的停机——都在保护内);处理器只记下第一个信号;各步之间的检查点先让出一次事件循环(信号经事件循环送达,而启动步骤多是同步调用)再判断;`catch` 里 `await` 完整回滚之后 `finally` 才卸载处理器,所以回滚途中再收到信号只打印「回滚进行中」、不提前退出;结束后以 130(SIGINT)/143(SIGTERM)退出。预检刚结束、还没起停任何守护进程时收到信号,直接按信号退出码退出,不做回滚。(用假驱动实测:信号落在一次同步的 `cua-driver` 调用期间时,这次调用本身会失败,于是走该规则的失败回滚,退出码同样是 130/143。检查点里「先让出事件循环」是另一道防线,覆盖信号落在两次同步调用之间的情况,这一点没有能稳定复现的黑盒测试。)启动后的查询结果是 `unknown` 时立即回滚(仅 `not-running` 或符合上述条件的 `starting` 继续等待)。回滚步骤:
1. 两个 socket 都 `stop`;有本次起的后台子进程就 `SIGTERM`(等 3 秒)→ `SIGKILL`(等 2 秒)。
2. 然后在同一个 `--stop-timeout-s` 预算内**重新查询**两个 socket(不用回滚前的结果);还在跑的(例如子进程在第一次 `stop` 之后才开始监听)再 `stop` 一次。
3. 两边都 `not-running` 且子进程已退出,才删 pid 文件与启动记录并打印「已确认停掉」;否则打印「停止未确认」。

`start` 在启动**之前**的拒绝(默认 socket 已在跑或状态未知)不停任何东西:那个守护进程可能是别的会话在用,由运行验收的人确认后跑 `stop` 清理。

退出码:0 通过,1 有规则不通过或状态无法确认,2 用法错误(未知子命令或参数、秒数不在 (0, 600]、空路径、清单不是普通文件、设了 `CUA_DRIVER_BIN` 却没给非默认的 `--state-dir`)。

`permission mode` 只打印已知值 `bounded`、`standard`、`unrestricted`(`serve --help` 列出的三种;真机实测见过 `bounded`),其它一律显示「未知」,避免把认不出的输出原样写进日志。

## 取舍(实施者的决定,写明理由)
1. **`check` 不直接调用 `list_windows`**:`call` 需要守护进程;受限守护进程没跑时绕过 socket 直接调用,可能像 `mcp --socket` 那样拉起一个无限制守护进程(未验证,但不值得冒险)。所以 R5 只经受限 socket、且只在刚确认它是 bounded 之后执行;没跑时 `check` 标 SKIP,不算失败。`start` 一定会执行 R5。
2. **不比较清单文件 sha256 与守护进程报告的 sha256**:本机实测两者不同(守护进程大概对规范化后的内容取哈希,算法未公开)。改为:启动时把两者都写进启动记录;以后比较「文件 vs 记录里的文件哈希」与「守护进程 vs 记录里的守护进程哈希」。
3. 清单用调度者本机正在用的那份(版本 3,带中文注释),内容与任务书给的版本一致。
4. `CUA_DRIVER_BIN` **仅测试用**:设置后必须显式给非默认的 `--state-dir`(否则用法错误),每次输出都带 `driver: custom`。正式使用时先找 `~/.local/bin/cua-driver`,不存在再按 `PATH` 查找。
5. 标题判断用「结尾锚定 + 真实库名黑名单」:沙箱按应用划分,分不清 vault,脚本是唯一防线;黑名单只列已知的真实库,其它真实库靠结尾锚定挡住。
6. 测试用的假 `cua-driver` 记录全部调用,输出形状照真机(not running 写 stderr);每次运行脚本后都断言只出现白名单子命令、每次 `call` 都带 `--socket <受限 socket 的完整路径>`、带 `--socket` 的 `status`/`stop` 也只指向它(成功、失败、回滚分支一样查)。假 `serve` 真实写 pid 文件;挂起模式忽略 SIGTERM(覆盖 SIGKILL 升级);`stop` 默认延迟 300ms 才生效(覆盖轮询);还有迟绑定模式(第一次 `stop` 之后才监听)。
7. 清单固定哈希:防的是实施者无意中放宽清单(比如加了截图工具)而没人发现;改清单必须同时改常量,改动会出现在 diff 里被审计看到。

## 未做(记入后续)
- 状态目录的**父路径**是符号链接(别名)时不拒绝,只检查状态目录本身。
- 已经存在的 `serve.log` 不会被收紧权限(新建的才是 `0600`)。
- 启动记录没有绑定守护进程的进程身份(pid + 启动时间),只记哈希。
- `status` 不核对磁盘上的清单文件是否在启动后被改过(`start` 沿用时会核对)。

## 没验证
- #78 的正式脚本仅完成假驱动回归,仍待 macOS 冷启动独立复验 `start` → `check --strict` → `stop`。Issue #78 记录的真机结果来自内存补丁,当时未部署 #72 构建,也未重跑 #72 功能验收。
- 真实 `call list_windows` 的输出形状(本机受限守护进程授权已过期,没取到样本);解析兼容「数组」「`{windows:[…]}`」「`structuredContent.windows`」三种,不符就失败。
- 真实 `cua-driver stop` 是同步还是异步停止;脚本按异步处理(轮询 5 秒)。
- `call list_windows --socket <受限 socket>` 在守护进程刚好消失时会不会拉起守护进程。
- 真实 Obsidian 窗口标题的版本号后缀格式(按 `… - vault - Obsidian 1.15.1` 写的正则)。
- 新的 Agent 规程(审计者运行器定位、Agy 先写 diff 文件、审计者头部、device-tester 走 Cua)还没在真实审计或验收里用过。
