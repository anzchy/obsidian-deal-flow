# 设计:`cua-obsidian` —— 带保护的 Obsidian 下拉框驱动脚本

开发流程工具,不是插件产品代码(不动 `src/`、不动账簿功能行)。技能目录:`.claude/skills/cua-obsidian/`。第 1 轮审计(Codex、Agy 均 FAIL)后按 `FIX-cua-r1` 修订。

## 为什么

真机验收里 Computer Use(Sky)点不动 Obsidian 的原生 `<select>`(`elementHasNoFrame`)。Cua Driver 0.73.1 的 `set_value` 能改,
但**每次都报错**(「exposed no options…」),与实际结果相反;spike 中还因按序号点击点中了菜单栏。所以要一个只做少数几件事、处处读回、拒绝猜测的薄脚本。

## 命令(每条输出一行 JSON;退出码 0 成功 / 1 失败或被拒 / 2 用法错误)

| 子命令 | 动界面? | 做什么 |
|---|---|---|
| `windows` | 否 | `list_windows {app:"Obsidian"}`,列出窗口与认出的库名 |
| `snapshot --vault V [--query Q]` | 否 | 读树,输出控件摘要 |
| `get --vault V --label L [--nth N]` | 否 | 读一个控件当前的值 |
| `select --vault V --label L [--nth N] --value X` | 是 | 给 `AXPopUpButton` 设值,读回为准 |
| `press --vault V --label L [--nth N]` | 是 | 对 `AXButton` 做 `press`,报告树是否变化(只报告) |
| `key --vault V --key escape\|return\|tab` | 是 | 只允许这三个键 |

## 怎么识别控件

用 `get_window_state` 的 `tree_format:"elements"`(结构化:`element_index`、`element_token`、`role`、`subrole`、`label`、`title`、`description`、`value`、`parent_index`、`depth`、`enabled`)。

- **标签** = `description`,其次 `title`,其次 `label`——但 `label` 等于 `value` 时只是值的回显(真机上文本框、静态文本如此),不算。都去空白,空白不算。精确匹配 `--label`。
- **祖先链**:真机树有两个根——0 号 `AXWindow` 与 `AXMenuBar`(菜单栏项的父链走到菜单栏根)。目标的父链必须一路解析到 0 号 `AXWindow`,途中不经过 `AXMenuBar`/`AXMenu`/`AXMenuItem`;缺节点、成环、步数超过元素数、根不是 0 号窗口,一律拒绝。
- **令牌**:用树里返回的 `element_token`,并核对它等于 `<snapshot_id>:<element_index>`;没有就拒绝,不自己拼。
- **稳定身份**:祖先的「角色:标签」链(不含序号)。`press` 的「树变了没」与 `select` 的读回都用它,不用会漂移的 `element_index`。

## 怎么认库(按路径绑定)

窗口标题是 `<笔记> - <库> - Obsidian <版本>` 或 `<库> - Obsidian <版本>`,笔记名与库名都可能含 ` - `,标题本身有歧义
(`Work - vault - Obsidian 1.15.1` 可能是库 `vault` 里的笔记 `Work`,也可能是库 `Work - vault`)。所以只读 Obsidian 的库注册表
`~/Library/Application Support/obsidian/obsidian.json`(`vaults{id:{path,…}}`):

1. 标题须以 ` - Obsidian <版本>` 结尾;任何一段(或候选)命中拒绝名单 → 记为拒绝名单窗口。
2. 「Obsidian <版本>」前所有从右拼起的后缀都是候选;与注册表各库路径的目录名比对,**恰好一个**注册表条目命中才认出(两义或同名目录都拒绝)。
3. 认出的库名须**精确**在允许名单里,且它在注册表里的路径须等于允许路径(默认 spike 的临时 vault,`CUA_OBSIDIAN_ALLOW_PATH` 覆盖)。
4. 注册表读不到/格式不对 → 拒绝。不看 `open` 字段(语义未验证)。注册表内容只在内存里,不进输出、错误或测试快照;测试用虚构注册表(`CUA_OBSIDIAN_REGISTRY`)。

## 安全模型怎么落到代码

1. **库**:`DEFAULT_ALLOWED_VAULTS=['vault']` + `CUA_OBSIDIAN_ALLOW`(精确);`DENIED_VAULTS`(不分大小写、去空白,优先);`DEFAULT_ALLOWED_PATHS` + `CUA_OBSIDIAN_ALLOW_PATH`。
   除 `windows` 外,库名在任何驱动调用之前校验;路径在认出窗口后校验。`main(argv, env)` 的 `env` 一路传下去。
2. **窗口**:`resolveWindow` 只取 `app_name==="Obsidian"` 且无 `kind` 的窗口,`pid`/`window_id` 必须是正整数;读树回包的 `app_name`、`pid`、`window_id`、标题都要对上。
   动界面的动作:校验窗口 → 读树 → **动作前再校验** → 动作 → **动作后再校验** → 读回(`key` 没有读树,紧挨动作校验一次)。
3. **同进程多窗口**:`key` 要求没有任何其它 Obsidian 窗口(`other_windows_open`);`select`/`press` 要求没有拒绝名单库或认不出的窗口(`unsafe_window_open`)。
   **放开条件**:真机证实 `press_key`/`click`/`set_value` 带 `pid`+`window_id` 时只作用于该窗口(例如另开一个临时库窗口并获得焦点,按 Escape 后核对两个窗口的树)。
4. **工具白名单**:唯一出口 `makeDriver().callDriver` 先过 `checkDriverCall`:`TOOL_POLICY` 按工具列**允许的参数键**与值约束(`click` 只 `press`,`press_key` 只 `KEYS`,`get_window_state` 只 `elements` 且不截图),每次调用必须带本次运行的 session。
   测试另有一份**独立**白名单,在每个用例后检查假驱动的调用日志。
5. **读回**:忽略 `set_value` 的返回;读回最多 3 次(间隔 `CUA_OBSIDIAN_READBACK_MS`,默认 300,0–10000)。同名控件组的长度与各成员祖先链不变、其它成员值不变、目标值等于期望才成功。
   读取 `max_elements` 先 700,截断则 2000,仍截断则失败。
6. **动作结果**:`click`/`press_key` 退出码非 0、有 `refusal`、`status`/`effect` 为 `refused` → `action_refused`,附原始返回,不再做任何调用。
7. **session**:每次运行一个 `cua-obsidian-<12 位 hex>`;动作带紧邻读取的 `ui_tree_revision`。
8. 不联网、不写文件、不改配置;只往 stdout 写一行 JSON(可选的 `--out` 不实现)。`CUA_DRIVER_BIN`/`CUA_OBSIDIAN_REGISTRY` 被设置时输出标 `custom` 并在 stderr 警告。
9. 失败不补救:没有任何「失败后再按键/再点击」的分支。

## 夹具与假驱动

`scripts/fixtures/fake-cua-driver.mjs`:可执行的假 `cua-driver`(`CUA_DRIVER_BIN` 指向),读 `FAKE_CUA_SCENARIO`,状态与调用日志写在 `FAKE_CUA_STATE`(测试临时目录,用完删除)。
模拟:snapshot 递增与令牌过期、`max_elements` 截断、`query`、`set_value` 四种行为、动作后同名控件换位、`click` 改树/只漂移序号/被拒、`press_key` 被拒、`list_windows` 按调用次序变化。

| 夹具 | 来源 |
|---|---|
| `note-window.real.json` | 调度者对临时 vault 笔记视图的只读真机采样(elements 格式,原样) |
| `list-windows.real.json`、`set-value-error.real.txt` | 真机 `list_windows` 回包、spike 中 `set_value` 的真实报错 |
| `dialog.extra.json` | 构造的「写周报」对话框子树(按 spike Markdown 推断),接在真机窗口子树之后;另有菜单里的同名下拉框、菜单栏下的同名按钮 |
| `registry.fake.json` | 虚构注册表(`/fake/vaults/...`) |

## 未验证

真机端到端(`select`/`press`/`key` 都没在真机跑过)、真实对话框里下拉框的字段形态、同进程多窗口时按键/动作的目标窗口(见上面的放开条件)、
对话框打开后的令牌格式、`ui_tree_revision` 是否误拒、`click` 的真实 `effect`、读回等待是否够、真机上是否存在认不出标题的 Obsidian 窗口、Obsidian 其它控件类型。
