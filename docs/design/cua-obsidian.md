# 设计:`cua-obsidian` —— 带保护的 Obsidian 下拉框驱动脚本

开发流程工具,不是插件产品代码(不动 `src/`、不动账簿功能行)。技能目录:`.claude/skills/cua-obsidian/`。第 1 轮审计(Codex、Agy 均 FAIL)后按 `FIX-cua-r1` 修订;第 2 轮复核(Codex FAIL)后按 `FIX-cua-r2` 修订。

## 为什么

真机验收里 Computer Use(Sky)点不动 Obsidian 的原生 `<select>`(`elementHasNoFrame`)。Cua Driver 0.73.1 的 `set_value` 能改,
但**每次都报错**(「exposed no options…」),与实际结果相反;spike 中还因按序号点击点中了菜单栏。所以要一个只做少数几件事、处处读回、拒绝猜测的薄脚本。

## 命令(每条输出一行 JSON;退出码 0 成功 / 1 失败或被拒 / 2 用法错误)

| 子命令 | 动界面? | 做什么 |
|---|---|---|
| `windows` | 否 | `list_windows {app:"Obsidian"}`,列出窗口与认出的库名 |
| `snapshot --vault V [--query Q]` | 否 | 读树,输出控件摘要 |
| `get --vault V --label L [--nth N]` | 否 | 读一个控件当前的值 |
| `select --vault V --label L [--nth N] --value X` | 是 | 给 `AXPopUpButton` 设值,读回为准;原值已等于期望值时不动作,返回 `unchanged`(退出码 3) |
| `press --vault V --label L [--nth N]` | 是 | 对 `AXButton` 做 `press`,报告树是否变化(只报告) |
| `key --vault V --key escape\|return\|tab` | 是 | 只允许这三个键 |

## 怎么识别控件

用 `get_window_state` 的 `tree_format:"elements"`(结构化:`element_index`、`element_token`、`role`、`subrole`、`label`、`title`、`description`、`value`、`parent_index`、`depth`、`enabled`)。

- **标签** = `description`,其次 `title`,其次 `label`——但 `label` 等于 `value` 时只是值的回显(真机上文本框、静态文本如此),不算。都去空白,空白不算。精确匹配 `--label`。
- **祖先链**:真机树有两个根——0 号 `AXWindow` 与 `AXMenuBar`(菜单栏项的父链走到菜单栏根)。目标的父链必须一路解析到 0 号 `AXWindow`,途中不经过 `AXMenuBar`/`AXMenu`/`AXMenuItem`;缺节点、成环、步数超过元素数、根不是 0 号窗口,一律拒绝。
- **令牌**:用树里返回的 `element_token`,并核对它等于 `<snapshot_id>:<element_index>`;没有就拒绝,不自己拼。
- **稳定身份**:祖先的「角色:标签」链(不含序号,按树缓存)+ 角色 + 标签 + 同身份序号。`press` 的「树变了没」与 `select` 的读回都用它,不用会漂移的 `element_index`。
  它分不出「同一控件被重绘」与「换成同身份的新控件」——这是已知局限。

## 怎么认库(按路径绑定)

窗口标题是 `<笔记> - <库> - Obsidian <版本>` 或 `<库> - Obsidian <版本>`,笔记名与库名都可能含 ` - `,标题本身有歧义
(`Work - vault - Obsidian 1.15.1` 可能是库 `vault` 里的笔记 `Work`,也可能是库 `Work - vault`)。所以只读 Obsidian 的库注册表
`~/Library/Application Support/obsidian/obsidian.json`(`vaults{id:{path,…}}`):

1. 标题须以 ` - Obsidian <版本>` 结尾;任何一段(或候选)命中拒绝名单 → 记为拒绝名单窗口。
2. 「Obsidian <版本>」前所有从右拼起的后缀都是候选;与注册表各库路径的目录名比对,**恰好一个**注册表条目命中才认出(两义或同名目录都拒绝)。
3. 认出的库名须**精确**在允许名单里,且它在注册表里的路径须等于允许路径:默认 `~/` + `DEFAULT_ALLOWED_PATH_IN_HOME`(`Documents/01_Coding/obsidian-deal-flow-spike/vault`,本项目约定的临时验收库位置,相对主目录以免写死用户名),`CUA_OBSIDIAN_ALLOW_PATH` 覆盖。
   两边都规范化(首尾空白、`normalize`、尾斜杠)后比较,且都须真实存在、`realpath` 等于自身(路径上没有符号链接)——只比 `realpath` 会让「允许路径本身是指向别处的链接」通过,所以不用那种比法。
4. 注册表须是普通文件、≤ 1 MB、合法 JSON、无重复键(自写的小扫描器,`JSON.parse` 会静默覆盖)、每条绝对路径;否则拒绝。不看 `open` 字段(语义未验证)。
   注册表内容只在内存里,不进输出、错误或测试快照;测试在临时 `HOME` 里放虚构注册表。
5. **覆盖项**:`CUA_DRIVER_BIN`、`CUA_OBSIDIAN_REGISTRY`、`CUA_OBSIDIAN_ALLOW`、`CUA_OBSIDIAN_ALLOW_PATH` 四个,输出元信息里固定各带一个 `default`/`custom` 字段,custom 时 stderr 警告。
   覆盖了认库依据(后三个任一)而驱动是默认的 → `select`/`press`/`key` 一律拒绝(`overrides_need_fake_driver`),只读子命令照常。

## 安全模型怎么落到代码

1. **库**:`DEFAULT_ALLOWED_VAULTS=['vault']` + `CUA_OBSIDIAN_ALLOW`(精确);`DENIED_VAULTS`(不分大小写、去空白,优先;标题里**任何一段**命中都算);`DEFAULT_ALLOWED_PATH_IN_HOME` / `CUA_OBSIDIAN_ALLOW_PATH`。
   除 `windows` 外,库名在任何驱动调用之前校验;路径在认出窗口后校验。`main(argv, env)` 的 `env` 一路传下去。
2. **窗口**:`list_windows` 的结果里只排除 `kind === "window_sharing_indicator"`;目标窗口须 `app_name==="Obsidian"` 且没有 `kind`,其它任何窗口(任何 `kind`、任何 `app_name`)都算邻窗。`pid`/`window_id` 必须是正整数;读树回包的 `app_name`、`pid`、`window_id`、标题都要对上,`status:"refused"`/`error`/`refusal` 一律失败。
   动界面的动作:校验窗口 → 读树 → **动作前再校验** → 动作 → **动作后再校验** → 读回(`key` 没有读树,紧挨动作校验一次)。读树之前的那次校验用来拿 `pid`/`window_id`,动作前那次防的是读树与动作之间窗口被切换,两次都要。
3. **同进程多窗口**:`select`/`press`/`key` 都要求除目标窗口与屏幕共享指示器外**没有任何其它窗口**(`other_windows_open`,只报数量与类别)。
   **放开条件**:真机证实 `press_key`/`click`/`set_value` 带 `pid`+`window_id` 时只作用于该窗口(例如另开一个临时库窗口并获得焦点,按 Escape 后核对两个窗口的树),以及真实 Obsidian 窗口是否带 `kind`。
4. **工具白名单**:唯一出口 `makeDriver().callDriver` 先过 `checkDriverCall`:`TOOL_POLICY` 按工具列**允许的参数键**与值约束(`click` 只 `press`,`press_key` 只 `KEYS`,`get_window_state` 只 `elements` 且不截图,`set_value`/`click` 须带整数 `ui_tree_revision`),每次调用必须带本次运行的 session。
   **`delivery_mode`**:第 1 轮完全禁止它,依赖驱动默认值(文档说默认 `background`)。第 2 轮改为 `click`/`press_key` **显式**传 `"background"` 且只许这一个值:显式固定比依赖默认值更安全——驱动升级改了默认值,也不会悄悄变成前台(前台会把窗口提到最前、发真实键盘事件)。`set_value` 的参数表里没有这个键,不传。
   测试另有一份**独立**白名单(每个工具一份最小允许键集合 + 值约束),在每个用例后检查假驱动的调用日志(先清空再断言,失败不连带)。
5. **读回**:动作前原值已等于期望值 → 不动作,返回 `unchanged`。否则忽略 `set_value` 的返回;读回最多 3 次(间隔 `CUA_OBSIDIAN_READBACK_MS`,默认 300,0–10000),按稳定身份找回目标:同身份控件数不变、其它同身份控件值不变、目标值等于期望才 `confirmed`。
   读取 `max_elements` 先 700,截断则 2000,仍截断则失败。
6. **动作结果**:`click`/`press_key` 只有「退出码 0 + `status:"ok"` + 无 `error`/`refusal` + `effect` 不是 `refused`」才算驱动确认;其它一律 `action_refused`,附脱敏原始返回,不再做任何调用。驱动文档没写成功形态,`status:"ok"` 来自 spike 记录,未在真机核对。
7. **脱敏**:驱动原文只在失败时附上,去掉本次见过的窗口标题、`title`/`window_title` 字段与绝对路径,截断到 1000 字;成功时只转述 `status`/`effect`/`route`。窗口列表只给允许名单内的库的标题,其它窗口只给类别(denied / unrecognised / other_vault),错误里只给数量。
8. **session**:每次运行一个 `cua-obsidian-<12 位 hex>`;动作带紧邻读取的 `ui_tree_revision`。
9. 不联网、不写文件、不改配置;只往 stdout 写一行 JSON(可选的 `--out` 不实现)。
10. 失败不补救:没有任何「失败后再按键/再点击」的分支。

## 夹具与假驱动

`scripts/fixtures/fake-cua-driver.mjs`:可执行的假 `cua-driver`。测试为每次运行建临时 `HOME`,把它包装后放在默认驱动位置(也可用 `CUA_DRIVER_BIN` 指向),读 `FAKE_CUA_SCENARIO`,状态与调用日志写在 `FAKE_CUA_STATE`(临时目录,用完删除)。
模拟:snapshot 递增与令牌过期、`max_elements` 截断、`query`、`set_value` 四种行为、动作后同名控件换位或重绘(删/加控件)、`click` 改树/只漂移序号/任意回包、`press_key` 任意回包、读树回包字段覆盖或删除、`list_windows` 按调用次序变化。

| 夹具 | 来源 |
|---|---|
| `note-window.real.json` | 调度者对临时 vault 笔记视图的只读真机采样(elements 格式;原样,只加了一个 `_source` 说明字段) |
| `list-windows.real.json`、`set-value-error.real.txt` | 真机 `list_windows` 回包、spike 中 `set_value` 的真实报错 |
| `dialog.extra.json` | 构造的「写周报」对话框子树(按 spike Markdown 推断),接在真机窗口子树之后;另有菜单里的同名下拉框、菜单栏下的同名按钮 |
| `registry.fake.json` | 虚构注册表(`/fake/vaults/...`),用于 `loadRegistry` 单元测试;端到端测试在临时 `HOME` 里生成指向真实临时目录的注册表 |

## 未验证

真机端到端(`select`/`press`/`key` 都没在真机跑过)、真实对话框里下拉框的字段形态、同进程多窗口时动作的目标窗口(见上面的放开条件)、
真实 Obsidian 窗口是否带 `kind`、驱动动作成功回包的 `status` 取值、显式 `delivery_mode:"background"` 的实际投递、对话框打开后的令牌格式、`ui_tree_revision` 是否误拒、
`click` 的真实 `effect`、读回等待是否够、稳定身份分不出同身份的重绘与替换、Obsidian 其它控件类型。
