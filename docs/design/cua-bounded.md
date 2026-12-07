# 设计:Cua 受限守护进程的安全启停脚本(`cua-bounded.mjs`)

目标:真机验收时让 Codex 通过 MCP 用 Cua Driver 驱动 Obsidian 的下拉框与键盘输入,而 Cua 的权限**只到 Obsidian、只到清单里的工具**。脚本只负责「起、停、查」受限守护进程,不改任何用户配置。

## 组成
```
Codex 验收窗格 ──MCP(cua-driver mcp --embedded --socket S)──▶ 受限守护进程(serve --permission-mode bounded,清单 M,socket S)──▶ Obsidian
                                     │ 守护进程不在时直接报错退出(--embedded),不会自己拉起无限制守护进程
cua-bounded.mjs start/stop/status/check ──只调用 status / stop / serve / permissions status / call list_windows──▶ cua-driver
```
- S = `~/.deal-flow/cua/cua.sock`,pid 文件 `~/.deal-flow/cua/cua.pid`,启动记录 `~/.deal-flow/cua/bounded-start.json`(状态目录可用 `--state-dir` 换,测试用)。
- M = 仓库里的 `.claude/skills/codex-acceptance/cua/obsidian-bounded.yaml`(可用 `--manifest` 换)。
- 默认 socket(`~/Library/Caches/cua-driver/cua-driver.sock`)上的任何守护进程都视为**无限制**,因为本流程从不在那里起守护进程。

## 子命令与规则
| 子命令 | 规则(每条有测试与变异验证) |
|---|---|
| `check`(只读) | R1 `cua-driver` 存在;R2 辅助功能与屏幕录制都已授权(`permissions status --json`);R3 默认 socket 上**没有**守护进程;R4 清单存在,打印 sha256;R5 受限守护进程在跑**且**是 bounded 时,`call list_windows {app:"Obsidian"} --socket S` 恰好 1 个窗口且标题含 `- vault - Obsidian`(只输出数量,不输出其它窗口标题) |
| `start` | 先跑 R1–R4;R3 不过就**拒绝启动**并提示 `stop`;受限 socket 上已有守护进程时不再起新的,直接走 R6(是 bounded 只做核对,不是就停掉并失败——曾见过无限制守护进程占了这个 socket);否则后台起 `serve --permission-mode bounded --capability-manifest M --approve-capability-manifest --socket S --pid-file P`;等 `status --socket S` 运行;R6 状态里必须是 `permission mode: bounded` 且 `capability manifest: … valid=true`,否则立刻 `stop --socket S` 并失败;然后跑 R5,窗口不对也停掉并失败;最后再查一次 R3(防止有东西在默认 socket 上拉起守护进程);写启动记录 |
| `stop` | `stop --socket S` 与 `stop`(默认 socket),再 `status` 两边都必须 not running,否则失败 |
| `status` | 打印两个 socket 的运行状态与模式;受限 socket 不是 bounded、或默认 socket 在跑时退出码 1 |

退出码:0 通过,1 有规则不通过,2 用法错误。

## 取舍(实施者的决定,写明理由)
1. **`check` 不直接调用 `list_windows`**:`call` 需要守护进程;受限守护进程没跑时绕过 socket 直接调用,可能像 `mcp --socket` 那样拉起一个无限制守护进程(未验证,但不值得冒险)。所以 R5 只经受限 socket、且只在刚确认它是 bounded 之后执行;没跑时 `check` 标「窗口检查:未执行(start 会在启动后执行)」,不算失败。`start` 一定会执行 R5。
2. **不比较清单文件 sha256 与守护进程报告的 sha256**:本机实测两者不同(守护进程大概对规范化后的内容取哈希,算法未公开)。改为:启动时把两者都写进启动记录;`status` 只在守护进程报告的哈希与启动记录不同时报警(说明守护进程换过)。
3. 清单用调度者本机正在用的那份(版本 3,带中文注释),内容与任务书给的版本一致。
4. `CUA_DRIVER_BIN`:**仅测试用**,设置后每次输出都带 `driver: custom`。正式路径:`~/.local/bin/cua-driver`,没有再找 PATH。
5. 脚本绝不调用会动界面的工具;测试里的假 `cua-driver` 记录全部调用,断言只出现白名单子命令。

## 没验证
- 真实 `cua-driver call list_windows` 的输出形状(本机受限守护进程授权已过期,没取到样本);解析兼容「数组」「`{windows:[…]}`」「`structuredContent.windows`」三种。
- 脚本对真实 `cua-driver` 的 `start`/`stop` 全流程没有在真机跑过;只用假的可执行文件测试。
