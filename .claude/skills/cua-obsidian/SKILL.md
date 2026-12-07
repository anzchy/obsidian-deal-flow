---
name: cua-obsidian
description: 用 Cua Driver CLI 带保护地操作真实 Obsidian 里 Computer Use(Sky)点不动的控件——原生下拉框(`<select>`,无障碍树里是 AXPopUpButton)设值、按按钮、按 Escape/Return/Tab,每步读回核对。只在临时验收 vault 上用。真机验收中遇到「下拉框选不了 / elementHasNoFrame / 只能请用户手动选」时使用;不用于普通点击、输入文字或任何非验收 vault。
---

# cua-obsidian

`scripts/cua-obsidian.mjs`:零依赖 Node 脚本,包一层 `cua-driver call …`,只做少数几件事,处处校验、读回为准。设计与取舍见 `docs/design/cua-obsidian.md`。

> **状态:只在假驱动与录好的夹具上测过,还没有在真机上端到端跑过任何动界面的命令。** 见文末「未验证」。

## 何时用

- 真机验收里 Sky 驱动不了 Obsidian 的原生 `<select>`(报 `elementHasNoFrame`),例如「写周报」对话框的 类型 / 公司 / 跟进 / 日期 下拉框。
- 需要读回某个控件当前的值,作为验收证据。
- 其它步骤(输入文字、点普通元素、截图)仍由 Sky 做。本脚本**不**提供输入文字、像素点击、菜单、快捷键。

## 安全模型

下面每条都有测试;每条都在代码上真实做过「改坏 → 测试失败 → 还原」,清单在 PR #54 描述里。

1. **只操作允许的库,并按路径绑定**:
   - 库名允许名单**精确匹配**(分大小写、不去空白):默认只有 `vault`;`CUA_OBSIDIAN_ALLOW=a,b` 可加名字。
   - `Obsidian_2026`、`obsidian-vault` **永远拒绝**(硬编码,不分大小写,环境变量绕不过)。被拒时一次驱动调用都不发。
   - **按路径绑定**:只读 Obsidian 的库注册表(`~/Library/Application Support/obsidian/obsidian.json`),窗口对应的库在注册表里的文件夹路径必须等于允许路径。
     默认允许路径是 `~/Documents/01_Coding/obsidian-deal-flow-spike/vault`(相对主目录,本项目约定的临时验收库位置;`CUA_OBSIDIAN_ALLOW_PATH` 可覆盖,逗号分隔)。
     两边都规范化(首尾空白、尾斜杠)后比较,且都必须真实存在、**路径上不得有符号链接**。所以别处另一个也叫 `vault` 的真实库放行不了。
   - 注册表须是普通文件、不超过 1 MB、合法 JSON、没有重复键、每条都是绝对路径;否则拒绝。不依赖它的 `open` 字段。
     **注册表的内容(路径、id、其它库名)只在内存里比对,绝不出现在输出或错误信息里。**
   - **覆盖了认库依据就不能用真实驱动动界面**:设了 `CUA_OBSIDIAN_REGISTRY`、`CUA_OBSIDIAN_ALLOW` 或 `CUA_OBSIDIAN_ALLOW_PATH` 而没设 `CUA_DRIVER_BIN` 时,`select`/`press`/`key` 一律拒绝,只读子命令照常。
2. **窗口唯一且匹配**:标题须以 ` - Obsidian <版本>` 结尾;把它前面所有从右拼起的后缀都当候选库名,与注册表里的库目录名比对,**恰好一个**命中才算认出(`Work - vault` 这种两义标题会被拒绝);标题里任何一段命中拒绝名单就拒绝。0 个或多个匹配窗口都拒绝,只报其它窗口的数量与类别(已拒绝 / 认不出),不报标题。动界面的动作**之前**重新校验同一个窗口,**之后**再校验一次;读树回包的 `pid`、`window_id`、`app_name`、标题也要对得上。
3. **动界面时只能开着这一个 Obsidian 窗口**:Obsidian 是单进程多窗口,按键/动作是否只落到指定窗口没在真机证实。所以 `select`/`press`/`key` 要求 `list_windows {app:"Obsidian"}` 里除目标窗口与屏幕共享指示器(`kind:"window_sharing_indicator"`)外**没有任何其它窗口**——不论库名、`app_name` 或其它 `kind`。只读子命令不要求。
4. **只调用白名单工具,参数按工具列允许键**:`list_windows`、`get_window_state`、`set_value`、`click`(只 `press`)、`press_key`(只 escape/return/tab)。`click` 与 `press_key` **显式**传 `delivery_mode:"background"`,且只允许这一个值——不依赖驱动默认值(哪天默认变了也不会变成前台);多出任何键(修饰键、像素坐标等)都拒绝。
5. **只按「角色 + 标签(+ `--nth`)」定位**,不接受行号;标签精确匹配(`保存` 不会命中 `保存周报`)。`select` 只对 `AXPopUpButton`,`press` 只对 `AXButton`。目标的祖先链必须一路走到 0 号 `AXWindow`,途中不经过菜单;缺节点、成环、根是菜单栏或别的元素一律拒绝。三色按钮、禁用控件、无标签控件拒绝。`--nth` 只在允许的同名控件里数。动作用树里返回的 `element_token`,不自己拼;树回包缺 `ui_tree_revision`(或不是整数)就不动作。
6. **不信 `set_value` 的返回值**:真机上它每次都报「exposed no options…」但值其实改了。脚本忽略返回,重新读树,用**稳定身份**(祖先链的「角色:标签」+ 角色 + 标签 + 同身份序号)找回目标:同身份的控件数不变、其它同身份控件的值不变、目标值等于期望,才算 `confirmed`。目标原值已等于期望值时**不动作**,返回 `unchanged`(退出码 3)。树被截断先加大到 2000 重读,仍截断就失败。
7. **`press`/`key` 只认驱动明确的成功**:退出码 0、`status:"ok"`、没有 `error`/`refusal`、`effect` 不是 `refused`;其它任何回包(含 `{}`)都按「不知道」失败。`effect`(`unverifiable`/`suspected_noop`)原样报告,不自行判定成功。
8. **不回显敏感原文**:驱动原始回包只在失败时附上,且去掉见过的窗口标题、`title` 字段与绝对路径并截断;成功时只转述 `status`/`effect`/`route`。
9. **同一 session**:每次运行一个 `cua-obsidian-<随机>` 标签;动作带上紧邻那次读取的 `ui_tree_revision`(驱动文档说树在那之后被读到变化会以 `stale_revision` 拒绝;真机未验证)。
10. 不联网、不写文件、不改任何配置(包括 Cua Driver 的遥测设置)。
11. **失败不补救**:不会自动按 Escape 或点别处,只报告现状,由调度者决定下一步。

## 命令

在仓库根目录运行(需要 Cua Driver 守护进程在运行,`cua-driver status` 可查):

| 命令 | 动界面? | 说明 |
|---|---|---|
| `node .claude/skills/cua-obsidian/scripts/cua-obsidian.mjs windows` | 否 | 列出 Obsidian 窗口与认出的库名 |
| `… snapshot --vault vault [--query 类型]` | 否 | 控件摘要(`row`、`role`、`label`、`value`),调试用 |
| `… get --vault vault --label 类型 [--nth N]` | 否 | 读一个控件的当前值 |
| `… select --vault vault --label 类型 --value 决策 [--nth N]` | 是 | 给下拉框设值,读回为准 |
| `… press --vault vault --label 保存周报 [--nth N]` | 是 | 按一个按钮,报告树有没有变化 |
| `… key --vault vault --key escape` | 是 | 只允许 `escape`、`return`、`tab` |

动界面的三条命令都要求**只开着 `vault` 这一个 Obsidian 窗口**。`CUA_OBSIDIAN_READBACK_MS`:读回重试的间隔毫秒数,0–10000,默认 300。

`--label` 是控件的无障碍标签(下拉框通常是它前面的字段名,如 `类型`、`公司`、`跟进`、`日期`;按钮是按钮上的文字)。拿不准时先 `snapshot --query <字>` 看。

**正式验收不得设置 `CUA_DRIVER_BIN`、`CUA_OBSIDIAN_REGISTRY`、`CUA_OBSIDIAN_ALLOW`、`CUA_OBSIDIAN_ALLOW_PATH`**:它们只给测试用。输出里的 `driver`、`registry`、`allow`、`allow_path` 必须都是 `"default"`;设置了任何一个时 stderr 会打一行 `!! … NOT real-device evidence`。

## 怎么读输出

每条命令往 stdout 写**一行 JSON**。退出码 `0` 成功、`1` 失败或被拒、`2` 用法错误、`3` select 的目标原值已等于期望值(没有动作,`result:"unchanged"`,不算确认)。

- 成功:`{"ok":true,"command":"select","driver":"default","registry":"default","allow":"default","allow_path":"default","result":"confirmed","vault":"vault","label":"类型","value":"决策","target":{…},"set_value_raw":{…}}`
- `press` 成功:`changed` 为 `true`/`false`(比较的是不含序号的树指纹),`driver_result.effect` 是驱动的原话。**`changed:false` 不代表失败**,要结合截图或下一步判断。
- 失败:`{"ok":false,"error":{"code":…,"message":…,…}}`。常见 `code`:

| code | 含义 / 怎么办 |
|---|---|
| `vault_not_allowed` / `vault_path_not_allowed` | 库名不在允许名单、在拒绝名单,或注册表里的路径不是允许路径。不要绕。 |
| `registry_unreadable` | 读不到 Obsidian 的库注册表,或它不是普通文件、过大、有重复键、有相对路径。 |
| `overrides_need_fake_driver` | 覆盖了注册表/允许名单/允许路径却用真实驱动动界面。去掉这些环境变量。 |
| `window_not_found` / `window_ambiguous` | 0 个或多个匹配窗口;只给其它窗口的数量(`other_windows`、`denied`、`unrecognised`)。标题两义(如 `Work - vault`)时也是认不出。 |
| `other_windows_open` | 动界面时旁边还开着别的 Obsidian 窗口(只报数量与类别)。关掉后重试。 |
| `window_mismatch` / `window_changed_after_action` | 读的不是那个窗口,或动作后窗口变了。先看现场再决定。 |
| `not_found` / `ambiguous` / `forbidden_target` | 找不到、多个(加 `--nth`)、或目标属于被拒绝的类型;`error.candidates` 列出候选与原因。 |
| `tree_truncated` | 树太大;关掉无关面板再试,或用 `snapshot --query` 定位。 |
| `readback_mismatch` | 读回不能确认;`error.readback` 是读回的值,`error.set_value_raw` 是驱动原始输出。选项名不对时驱动的报错里通常列出了可选项。 |
| `action_refused` | 驱动没有明确确认 `click`/`press_key`(被拒、失败或回包认不出),附脱敏后的原始返回。 |
| `driver_error` | 驱动本身出错或回包缺字段(守护进程没开、权限、没有 `element_token`、没有 `ui_tree_revision` 等)。 |

## 与验收的配合

- 下拉框步骤由**调度者或 `device-tester`** 在自己的会话里用 `cua-obsidian.mjs` 执行,并把 JSON 结果写进验收记录作为证据。
- **Codex(Sky)不使用本脚本**;**不要**给 Codex 配置 Cua 的 MCP。Codex 做到下拉框那一步时停下、报告,由调度者用本脚本完成,再让 Codex 继续。
- 本脚本完成的步骤在验收记录里注明「由 cua-obsidian 设值,读回确认」,与 Sky 亲手完成的步骤区分开。
- 脚本报失败时不要让它「再试几种办法」;按上表的 `code` 处理,必要时交给用户手动做,并如实记为手动。

## 未验证

- **真机端到端**:`select` / `press` / `key` 都没对真实 Obsidian 跑过;只对真机做过只读的 `list_windows`、`get_window_state`。
- **真实对话框里下拉框的字段形态**:夹具里的对话框是按 spike 的 Markdown(`AXPopUpButton = "进展" (类型)`)推断的,字段名可能在 `description` 或 `label`;脚本两者都看。对话框打开时的真实 elements 还没录到。
- **同进程多窗口时动作的目标窗口**:按键/点击/设值是否只落到指定窗口;因此目前动界面时要求只开着一个 Obsidian 窗口。放开条件见设计稿。
- **真实 Obsidian 窗口会不会带 `kind`**:目前除屏幕共享指示器外,带任何 `kind` 的窗口都算邻窗;若真机上 Obsidian 主窗口自带某种 `kind`,动界面会被一律拒绝。
- **驱动动作成功的回包形态**:驱动文档没写 `click`/`press_key` 成功时的 `status` 取值;脚本只认 `status:"ok"`。若真机是别的值,动作会被报为 `action_refused`(fail-closed)。
- **`delivery_mode:"background"`**:显式传它是为了不依赖驱动默认值;驱动文档说这就是默认值,但带着它在 Obsidian 上的实际投递没验证过。
- **令牌格式**:只在笔记视图的真实采样里见过 `sXXXXXXXX:N`;对话框打开后的令牌没见过。
- `ui_tree_revision` 是否会在真机上误拒;`click` press 对 Obsidian 按钮的真实 `effect`;读回 3 次、间隔 300ms 是否够。
- 读回的稳定身份分不出「同一个控件被重绘」与「换成了一个同标签、同祖先链、同位置的新控件」;后者若恰好显示期望值会被当作确认。
- 只按目录名与注册表比对库;注册表格式随 Obsidian 版本变化时会 fail-closed。
- `HOME` 决定默认驱动、注册表与允许路径的位置;它不算「覆盖项」(测试靠它把一切换成临时目录)。

## 测试

`npm run test:skills`(也在 `npm run check` 里):每次运行建一个临时 `HOME`,在默认驱动位置放 `scripts/fixtures/fake-cua-driver.mjs` 的包装、在默认注册表位置放虚构注册表、把默认允许路径建成临时目录;再配真机录的夹具。不碰真实 Obsidian / Cua / `obsidian.json`。用夹具手动试跑一条(这里用环境变量覆盖,所以会打出 `!!` 警告,这是对的):

```sh
D=.claude/skills/cua-obsidian/scripts
node -e '
const f=(p)=>require("./'$D'/fixtures/"+p);
const real=f("note-window.real.json").elements.map(({element_token,frame,...e})=>e);
const x=f("dialog.extra.json"); const m=real.findIndex(e=>e.role==="AXMenuBar");
const elements=[...real.slice(0,m),...x.beforeDialog,...x.dialog,...real.slice(m),...x.afterMenuBar];
console.log(JSON.stringify({windowLists:[f("list-windows.real.json").windows],elements,setValue:"error-applied"}))' > /tmp/cua-scn.json
rm -f /tmp/cua-state.json
mkdir -p /tmp/cua-demo/vault && printf '{"vaults":{"a":{"path":"%s"}}}' "$(cd /tmp/cua-demo/vault && pwd -P)" > /tmp/cua-demo/obsidian.json
CUA_DRIVER_BIN=$D/fixtures/fake-cua-driver.mjs CUA_OBSIDIAN_REGISTRY=/tmp/cua-demo/obsidian.json CUA_OBSIDIAN_ALLOW_PATH="$(cd /tmp/cua-demo/vault && pwd -P)" \
FAKE_CUA_SCENARIO=/tmp/cua-scn.json FAKE_CUA_STATE=/tmp/cua-state.json \
  node $D/cua-obsidian.mjs select --vault vault --label 类型 --value 决策
```
