# 设计:`cua-obsidian` —— 带保护的 Obsidian 下拉框驱动脚本

开发流程工具,不是插件产品代码(不动 `src/`、不动账簿功能行)。技能目录:`.claude/skills/cua-obsidian/`。

## 为什么

真机验收里 Computer Use(Sky)点不动 Obsidian 的原生 `<select>`(`elementHasNoFrame`)。Cua Driver 0.73.1 的 `set_value` 能改,
但**每次都报错**(「exposed no options…」),与实际结果相反;spike 中还因按序号点击点中了菜单栏。所以要一个只做少数几件事、处处读回、拒绝猜测的薄脚本。

## 命令(每条输出一行 JSON;退出码 0 成功 / 1 失败 / 2 用法错误)

| 子命令 | 动界面? | 做什么 |
|---|---|---|
| `windows` | 否 | `list_windows {app:"Obsidian"}`,列出窗口与从标题解析出的 vault 名 |
| `snapshot --vault V [--query Q]` | 否 | 读树,输出控件摘要(角色、子角色、标签、值、行号) |
| `get --vault V --label L [--nth N]` | 否 | 读一个控件当前的值 |
| `select --vault V --label L [--nth N] --value X` | 是 | 给 `AXPopUpButton` 设值,读回为准 |
| `press --vault V --label L [--nth N]` | 是 | 对 `AXButton` 做 `press`,报告树是否变化(只报告,不判定) |
| `key --vault V --key escape\|return\|tab` | 是 | 只允许这三个键 |

## 怎么识别控件

用 `get_window_state` 的 **`tree_format:"elements"`**(结构化数组:`role`、`subrole`、`title`、`description`、`value`、`parent_index`、
`element_index`),不解析 Markdown 文本树——Markdown 里的引号与括号会出现在用户文字中,解析不可靠。

- **标签** = `description`,没有则 `title`;两者都没有就是**无标签控件**(结构化里的 `label` 字段会退回到值,不用它)。
  依据:同一次真机读取里,Markdown 的 `AXGroup (打开快速切换)` ↔ 元素 `description:"打开快速切换"`;`AXWindow "…"` ↔ `title`;
  `AXTextField = "week"` ↔ `value:"week"` 且无 description/title。故 spike 里的 `AXPopUpButton = "进展" (类型)` 应为
  `value:"进展"`、`description:"类型"`。**这一映射对下拉框尚未在真机上以 elements 格式读到过**(读它需要打开对话框,属于动界面,留给调度者真机试用)。
- 定位:**角色 + 标签(+ `--nth`,从 1 开始)**,从不接受行号。同标签多个且没给 `--nth` → 拒绝并列出候选。
- 拒绝:角色不符合子命令(`select` 只要 `AXPopUpButton`、`press` 只要 `AXButton`)、`AXMenuBarItem`/`AXMenu`/`AXMenuItem`/`AXMenuBar`
  及其子孙(沿 `parent_index` 上溯)、窗口三色按钮(子角色 `AXCloseButton`/`AXMinimizeButton`/`AXFullScreenButton`/`AXZoomButton`)、无标签控件。

## 安全模型怎么落到代码

1. **vault 名单**:`ALLOWED_DEFAULT=['vault']` + `CUA_OBSIDIAN_ALLOW`;`DENIED=['Obsidian_2026','obsidian-vault']` 硬编码,比较时去空白、不分大小写,
   优先于允许名单。除 `windows` 外,每条子命令在**调用驱动之前**校验;不通过则一次驱动调用都不发。
2. **窗口唯一且匹配**:`list_windows` → 只取 `app_name==="Obsidian"` 且非 `window_sharing_indicator`;标题按 ` - ` 从右切,最后一段须为
   `Obsidian <版本>`,倒数第二段是 vault。匹配 0 或 ≥2 个都拒绝并列出(vault + 标题)。读树的回包 `window_title`/`window_id` 也须一致。
   动界面的动作:读树 → **动作前重新 `list_windows` 校验同一 `window_id`** → 动作 → **动作后再校验** → 读回。
3. **工具白名单**:唯一出口 `callDriver(tool,args)`,常量 `TOOL_POLICY` 只含 `list_windows`、`get_window_state`、`set_value`、
   `click`(只许 `action:"press"`;任务书允许的 `cancel` 没有子命令用到,不放开)、`press_key`(只许 escape/return/tab);
   任何参数里出现 `delivery_mode`、`modifier(s)`、`x`/`y` 一律拒绝。测试用假驱动的调用日志断言从没收到过白名单外的工具或参数。
4. **不按序号**:命令行不接受行号;令牌只由「找到的元素」拼出。
5. **不信 `set_value`**:忽略其退出码与输出;读回值等于期望才成功(读回最多 3 次,间隔 `CUA_OBSIDIAN_READBACK_MS`,默认 300ms——只是读)。
   读取 `max_elements` 先 700,`truncated:true` 则 2000 重读,仍截断则失败。失败时附 `set_value` 原始输出(截断到 2000 字)。
6. **session**:每次运行一个 `cua-obsidian-<随机 hex>`,所有调用都带它;动作用的令牌来自紧邻的那次读取,并带上该次读取的 `ui_tree_revision`
   (树在两次之间变了,驱动会以 `stale_revision` 拒绝,而不是点错)。
7. 不联网、不写文件、不改配置;只往 stdout 写一行 JSON。(任务书里可选的 `--out` 不实现,需要时由调用者重定向 stdout。)
8. 失败不补救:脚本里没有任何「失败后再按键/再点击」的分支。

## 夹具与假驱动

`scripts/fixtures/fake-cua-driver.mjs`:可执行的假 `cua-driver`(由 `CUA_DRIVER_BIN` 指向),读 `FAKE_CUA_SCENARIO`(场景 JSON),
状态与调用日志写在 `FAKE_CUA_STATE`(测试临时目录)。它模拟:按 session 的 snapshot 递增、令牌过期(`stale_element_token`)、
`max_elements` 截断、`query` 过滤、`set_value` 的三种行为、`click` 改树或不改树、`list_windows` 按调用次序返回不同窗口列表(模拟窗口被切换)。

| 场景 | 来源 |
|---|---|
| `dialog.json` 写周报对话框:`类型`/`日期`/`跟进` 下拉框、`内容` 文本框、`预览`/`保存周报` 按钮、两条同标签「公司」下拉框、菜单栏、三色按钮 | spike 的 Markdown 片段按上面的映射转成 elements;菜单栏与三色按钮来自本次只读真机读取 |
| `set_value`:报错但已改(真机行为,原文报错)/ 报成功但没改 / 报错且没改 | 任务书 |
| 窗口:单窗口(真机 `list_windows` 原样)、两个同名窗口、只有别的 vault、动作前/后被切换 | 真机 + 构造 |
| 截断:700 截断 2000 不截断 / 一直截断 | 构造 |

## 未验证

真机端到端(尤其 elements 格式下下拉框的 description/value 映射、带 `ui_tree_revision` 的 `set_value`/`click`、`press_key` 带 `window_id`
在后台的效果)、多窗口与弹出窗口、Obsidian 其他控件类型。
