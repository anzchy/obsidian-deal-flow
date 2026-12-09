# Cua 受限守护进程(Codex 驱动 Obsidian 的下拉框与键盘)

Obsidian 的原生 `<select>` Sky Computer Use 驱动不了(`elementHasNoFrame`)。Cua Driver(0.73.1,`~/.local/bin/cua-driver`,MIT)通过无障碍接口能驱动。Codex 通过 MCP 使用它,权限用**受限(bounded)守护进程 + 能力清单**限定在 Obsidian。设计见 `docs/design/cua-bounded.md`。

## 一图流
```
Codex 验收窗格
  └─ MCP: cua-driver mcp --embedded --socket ~/.deal-flow/cua/cua.sock
        └─ 受限守护进程 serve --permission-mode bounded --capability-manifest obsidian-bounded.yaml
              └─ 只放行 Obsidian(md.obsidian)+ 清单里的 11 个工具
默认 socket(~/Library/Caches/cua-driver/cua-driver.sock):必须没有守护进程(那里的都是无限制的)
```

## 文件
- `obsidian-bounded.yaml`:能力清单(版本 3)。正式使用**固定用这份**:脚本核对它的 sha256 等于 `cua-bounded.mjs` 里的 `PINNED_MANIFEST_SHA256`,不等就拒绝(改清单要同时改这个常量,并重新审计)。`expires_after: 6h`、`idle_timeout: 60m`:过期后调用返回 `authorization context expired`,`stop` 再 `start`。`desktop.display: true` 是因为不开它 `list_windows` 本身会被拒;整屏截图仍由「工具不在 `allow.tools` 里」挡住。
- `cua-bounded.mjs`:`check`(只读预检)/`start`/`stop`/`status`。只调用 `cua-driver` 的 `status`、`stop`、`serve`、`permissions status`、`call list_windows`。退出码 0 通过、1 不通过或状态无法确认、2 用法错误。守护进程状态查询超时、出错、输出认不出都按失败处理;失败时不回显 `cua-driver` 的输出(可能含窗口标题)。
- `cua-driver` 的位置:先找 `~/.local/bin/cua-driver`,没有再按 `PATH` 找。
- 只给测试用的开关:`CUA_DRIVER_BIN`(设了就必须显式给 `--state-dir`,且它与正式状态目录 `~/.deal-flow/cua` 按 realpath 比较互不包含;输出会标 `driver: custom`)、`--manifest`(只能和 `CUA_DRIVER_BIN` 及这样的 `--state-dir` 一起用;用真实驱动时一律拒绝)。正式使用两者都不要用。

## 用法
```bash
node .claude/skills/codex-acceptance/cua/cua-bounded.mjs start    # 验收前:预检 → 起受限守护进程 → 确认 bounded、只开着 vault 一个窗口
node .claude/skills/codex-acceptance/cua/cua-bounded.mjs check --strict   # 派工前(Codex 开始前):守护进程必须在跑、是 start 起的那个(启动记录与清单哈希核对)、R5 实际通过
node .claude/skills/codex-acceptance/cua/cua-bounded.mjs check    # 冷启动预检(不带 --strict:守护进程没跑时 R5 标 SKIP、退出 0)
node .claude/skills/codex-acceptance/cua/cua-bounded.mjs status   # 随时:受限 socket 应为 bounded,默认 socket 应为 not running
node .claude/skills/codex-acceptance/cua/cua-bounded.mjs stop     # 验收后:两个 socket 都停掉并确认 not running
```
- `start` 在启动**之前**发现默认 socket 上已有守护进程(或状态判断不了)时只拒绝,**不会替你停它**(它可能是别人正在用的)。由运行验收的人(device-tester 或调度者)确认没有别的会话在用 Cua 后,运行 `stop` 清理(它停两个 socket),再 `start`。
- 启动开始之后,任何失败、异常或 Ctrl-C/SIGTERM 都会回滚:停两个 socket、杀掉本次起的 `serve` 子进程,再重新查一遍两边,确认都停了才说「已确认停掉」。
- 只有本次 `start` 拉起自己的受限 `serve` 后,启动轮询才识别 `starting`:退出码 1、stdout 为空、stderr 恰为 `Cua Driver daemon is starting`、`  socket: <受限 socket>`、`  lock held: <受限 socket>.lock` 三行,两个路径都须逐一匹配本次目标。`starting` 和 `not-running` 共用现有轮询间隔与 `--start-timeout-s`(默认 15 秒)。`unknown` 立即回滚。预检、默认 socket、`check --strict`、`status` 和 `stop` 遇到 `starting` 仍按 `unknown` 处理。
- 中断:`start` 全程处理 SIGINT/SIGTERM,先完整回滚再以 130(SIGINT)/143(SIGTERM)退出;回滚途中再收到信号只记录「回滚进行中」,不提前退出。
- 停机时限(`stop` 与回滚相同):两个 socket 的所有 `stop`/`status` 共用一个 `--stop-timeout-s` 预算(默认 5 秒,每次调用按剩余时间截短,最少 0.2 秒),杀子进程另有上限(SIGTERM 3 秒 + SIGKILL 2 秒)。总上限约为 `--stop-timeout-s` + 5 秒 + 1 秒余量。
- 日志里的 `permission mode` 只打印已知值(`bounded`、`standard`、`unrestricted`),其它一律显示「未知」。
Codex 验收窗格启动(MCP 在会话**启动时**才加载,改配置后要重启):
```bash
codex -c features.memories=false --sandbox read-only --ask-for-approval on-request -C <spike vault 目录>
```

## Codex 配置片段(手动加进 `~/.codex/config.toml`;脚本不会改它)
```toml
[mcp_servers.cua-driver]
command = "/Users/<你>/.local/bin/cua-driver"
args = ["mcp", "--embedded", "--socket", "/Users/<你>/.deal-flow/cua/cua.sock"]   # --embedded 必须有
startup_timeout_sec = 30
tool_timeout_sec = 120
default_tools_approval_mode = "approve"
enabled_tools = ["list_windows", "get_window_state", "set_value", "click", "double_click", "press_key", "type_text", "hotkey", "scroll", "get_screen_size", "check_permissions"]
```
**不要**给 Codex 配置无限制的 Cua(不带 `--embedded`、不带受限 socket、或 `serve` 不带 `--permission-mode bounded`)。

## 使用前提
- **验收期间只允许打开临时 vault `vault` 一个 Obsidian 窗口。这是规程,不是技术强制**:沙箱按应用(`md.obsidian`)划分,不按库划分,守护进程本身分不清临时 vault 与真实库;验收途中有人打开真实库,Codex 就能操作它。脚本只在两个时间点按窗口标题检查(`start` 起守护进程之后、Codex 开始前的 `check`):恰好 1 个窗口、标题以 ` - vault - Obsidian[ 版本号]` 结尾、任何一段都不包含已知真实库名;只报窗口数量,不输出标题。
- 辅助功能与屏幕录制已授予 Cua Driver(`cua-driver permissions status`;没有就 `cua-driver permissions grant`)。

## 踩过的坑
1. `cua-driver mcp --socket <不存在的 socket>` 在受限守护进程没起时,会**自己拉起一个标准模式(无限制)守护进程**,监听默认 socket;还出现过无限制守护进程占了受限 socket。所以 MCP 必须带 `--embedded`:守护进程不在时直接报错退出(退出码 1,`no Cua Driver daemon listening on …`),不拉起任何东西。`start` 在启动前后都检查默认 socket,受限 socket 上不是 bounded 就停掉并失败。
2. 受限模式的真实回应:清单外的工具 → `Permission denied: tool '…' is outside the capability manifest`;非 Obsidian 窗口 → `bounded_resource_outside_manifest`(`desktop pid … window … is outside the capability manifest`);不开 `desktop.display` 连 `list_windows` 也被拒。
3. `set_value` 改下拉框总是返回「没选中」的错误,**但值实际已改**:必须用 `get_window_state` 读回。
4. Codex 的 MCP 只在会话启动时加载,改配置后重启验收窗格里的 Codex。
5. Codex 偶发 `Error: account/read failed: workspace routing discovery failed (code -32603)`:网络路由问题,与 Cua 无关,重启 TUI 重试。
6. Codex 不带 `-c features.memories=false` 时,会在读规程时并行检索项目目录外的记忆索引(已违反规程 4 次)。

## 怎么撤销
1. `node .claude/skills/codex-acceptance/cua/cua-bounded.mjs stop`(确认两边都 not running)。
2. 从 `~/.codex/config.toml` 删掉 `[mcp_servers.cua-driver]` 整段,重启 Codex。
3. 可选:删 `~/.deal-flow/cua/`(socket、pid、`bounded-start.json`、`serve.log`)。

## 没验证
- #78 的正式脚本仅完成假驱动回归,仍待 macOS 冷启动独立复验 `start` → `check --strict` → `stop`。Issue #78 记录的真机结果来自内存补丁,当时未部署 #72 构建,也未重跑 #72 功能验收。
- 真实 `call list_windows` 的输出形状没取到样本(本机受限守护进程授权已过期);脚本兼容数组、`{windows:[…]}`、`structuredContent.windows` 三种,真实形状不在其中时 R5 会失败(不会误放行)。
- 真实 Obsidian 窗口标题的版本号后缀(按 `… - vault - Obsidian 1.15.1` 写的结尾锚定)。
- 真实 `cua-driver stop` 是否异步停止;脚本按异步处理,最多轮询 5 秒。
- 守护进程报告的清单哈希与文件 sha256 不同(本机实测),算法未知;脚本不比较两者,分别与启动记录比较。
- `call list_windows --socket <受限 socket>` 在守护进程刚好消失时会不会拉起守护进程:没验证;脚本只在刚确认受限守护进程是 bounded 之后调用,调用后再查一次默认 socket。
- 新的 Agent 规程(审计者运行器定位、Agy 先写 diff 文件、审计者头部、device-tester 走 Cua)还没在真实审计或验收里用过。
