---
name: cua-obsidian
description: 用 Cua Driver CLI 带保护地操作真实 Obsidian 里 Computer Use(Sky)点不动的控件——原生下拉框(`<select>`,无障碍树里是 AXPopUpButton)设值、按按钮、按 Escape/Return/Tab,每步读回核对。只在临时验收 vault 上用。真机验收中遇到「下拉框选不了 / elementHasNoFrame / 只能请用户手动选」时使用;不用于普通点击、输入文字或任何非验收 vault。
---

# cua-obsidian

`scripts/cua-obsidian.mjs`:零依赖 Node 脚本,包一层 `cua-driver call …`,只做少数几件事,处处校验、读回为准。设计与取舍见 `docs/design/cua-obsidian.md`。

## 何时用

- 真机验收里 Sky 驱动不了 Obsidian 的原生 `<select>`(报 `elementHasNoFrame`),例如「写周报」对话框的 类型 / 公司 / 跟进 / 日期 下拉框。
- 需要读回某个控件当前的值,作为验收证据。
- 其它步骤(输入文字、点普通元素、截图)仍由 Sky 做。本脚本**不**提供输入文字、像素点击、菜单、快捷键。

## 安全模型(代码里都有测试与变异验证)

1. **只操作允许的 vault**:默认只有 `vault`(临时验收 vault);`CUA_OBSIDIAN_ALLOW=a,b` 可扩展;`Obsidian_2026`、`obsidian-vault` **永远拒绝**(硬编码,不分大小写,环境变量绕不过)。被拒时一次驱动调用都不发。
2. **窗口唯一且匹配**:从窗口标题 `<笔记> - <vault> - Obsidian <版本>` 解析 vault;0 个或多个匹配都拒绝并列出现有窗口。每个动界面的动作**之前**重新校验同一个窗口,**之后**再校验一次。
3. **只调用白名单工具**:`list_windows`、`get_window_state`、`set_value`、`click`(只 `press`)、`press_key`(只 escape/return/tab);参数里出现 `delivery_mode`(前台)、修饰键、像素坐标一律拒绝。
4. **只按「角色 + 标签(+ `--nth`)」定位**,不接受行号。`select` 只对 `AXPopUpButton`,`press` 只对 `AXButton`;菜单栏、菜单及其子孙、窗口三色按钮、禁用控件、无标签控件一律拒绝。同标签多个时必须给 `--nth`,否则拒绝并列出候选。
5. **不信 `set_value` 的返回值**:真机上它每次都报「exposed no options…」但值其实改了。脚本忽略返回,重新读树,值等于期望才算成功。树被截断先加大到 2000 重读,仍截断就失败。
6. **同一 session**:每次运行一个 `cua-obsidian-<随机>` 标签;动作用紧邻那次读取的令牌,并带上它的 `ui_tree_revision`(树变了驱动会拒绝,而不是点错)。
7. 不联网、不写文件、不改任何配置(包括 Cua Driver 的遥测设置)。
8. **失败不补救**:不会自动按 Escape 或点别处,只报告现状,由调度者决定下一步。

## 命令

在仓库根目录运行(需要 Cua Driver 守护进程在运行,`cua-driver status` 可查):

| 命令 | 动界面? | 说明 |
|---|---|---|
| `node .claude/skills/cua-obsidian/scripts/cua-obsidian.mjs windows` | 否 | 列出 Obsidian 窗口与 vault 名 |
| `… snapshot --vault vault [--query 类型]` | 否 | 控件摘要(`row`、`role`、`label`、`value`),调试用 |
| `… get --vault vault --label 类型 [--nth N]` | 否 | 读一个控件的当前值 |
| `… select --vault vault --label 类型 --value 决策 [--nth N]` | 是 | 给下拉框设值,读回为准 |
| `… press --vault vault --label 保存周报 [--nth N]` | 是 | 按一个按钮,报告树有没有变化 |
| `… key --vault vault --key escape` | 是 | 只允许 `escape`、`return`、`tab` |

`--label` 是控件的无障碍标签(下拉框通常是它前面的字段名,如 `类型`、`公司`、`跟进`、`日期`;按钮是按钮上的文字)。拿不准时先 `snapshot --query <字>` 看。

## 怎么读输出

每条命令往 stdout 写**一行 JSON**。退出码 `0` 成功、`1` 失败或被拒、`2` 用法错误。

- 成功:`{"ok":true,"command":"select","vault":"vault","label":"类型","value":"决策","target":{…}}`
- `press` 成功:`changed` 为 `true`/`false`,`click.effect` 是驱动的原话(`unverifiable`/`suspected_noop`)。**`changed:false` 不代表失败**,只是树没变,要结合截图或下一步判断。
- 失败:`{"ok":false,"error":{"code":…,"message":…,…}}`。常见 `code`:

| code | 含义 / 怎么办 |
|---|---|
| `vault_not_allowed` | vault 不在允许名单或在黑名单。不要绕。 |
| `window_not_found` / `window_ambiguous` | 0 个或多个匹配窗口;`error.windows` 列出现有窗口。关掉多余窗口后重试。 |
| `window_mismatch` / `window_changed_after_action` | 读的不是那个窗口,或动作后窗口变了。先看现场再决定。 |
| `not_found` / `ambiguous` / `forbidden_target` | 找不到、多个(加 `--nth`)、或目标属于被拒绝的类型;`error.candidates` 列出候选与原因。 |
| `tree_truncated` | 树太大;关掉无关面板再试,或用 `snapshot --query` 定位。 |
| `readback_mismatch` | 读回值 ≠ 期望;`error.readback` 是读回的值,`error.set_value_raw` 是驱动原始输出。选项名不对时驱动的报错里通常列出了可选项。 |
| `driver_error` | 驱动本身出错(守护进程没开、权限等),附原始输出。 |

## 与验收的配合

- 下拉框步骤由**调度者或 `device-tester`** 在自己的会话里用 `cua-obsidian.mjs` 执行,并把 JSON 结果写进验收记录作为证据。
- **Codex(Sky)不使用本脚本**;**不要**给 Codex 配置 Cua 的 MCP。Codex 做到下拉框那一步时停下、报告,由调度者用本脚本完成,再让 Codex 继续。
- 本脚本完成的步骤在验收记录里注明「由 cua-obsidian 设值,读回确认」,与 Sky 亲手完成的步骤区分开。
- 脚本报失败时不要让它「再试几种办法」;按上表的 `code` 处理,必要时交给用户手动做,并如实记为手动。

## 测试

`npm run test:skills`(也在 `npm run check` 里):用 `scripts/fixtures/fake-cua-driver.mjs`(由 `CUA_DRIVER_BIN` 指向)与录好的夹具,不碰真实 Obsidian / Cua。
用夹具手动试跑一条:

```sh
D=.claude/skills/cua-obsidian/scripts
printf '{"windowLists":[%s],"elements":%s,"setValue":"error-applied"}' \
  "$(node -p "JSON.stringify(require('./$D/fixtures/list-windows.real.json').windows)")" \
  "$(node -p "JSON.stringify(require('./$D/fixtures/dialog.elements.json').elements)")" > /tmp/cua-scn.json
rm -f /tmp/cua-state.json
CUA_DRIVER_BIN=$D/fixtures/fake-cua-driver.mjs FAKE_CUA_SCENARIO=/tmp/cua-scn.json FAKE_CUA_STATE=/tmp/cua-state.json \
  node $D/cua-obsidian.mjs select --vault vault --label 类型 --value 决策
```
