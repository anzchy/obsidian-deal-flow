# 台账 / 周报页面变体(PROTOTYPE · 一次性 · 分支 `prototype/page-variants`)

问题:台账页和周报页应该长什么样?每页 5 个变体 + 现有版本(`v0`),在同一页面里用底部浮动条(← →,或键盘方向键)切换;URL 参数 `?tab=base&ledger=<id>` / `?tab=wk&week=<id>` 可直接定位。数据全部是虚构示例。

打开:构建后的 `prototype/PROTOTYPE-obsidian-plugin.html`(重新构建:`python3 -I prototype/PROTOTYPE_build_plugin_demo.py`)。变体约定见 [CONTRACT.md](CONTRACT.md)。

| 页面 | id | 作者 | 名字 | 核心想法 |
|---|---|---|---|---|
| 台账 | claude-1 | Claude | 公司名册 | 通讯录式名册 + 右侧常驻完整档案,需处理的排最前 |
| 台账 | agy-1 | Agy | 管线泳道 | 阶段 × 基金矩阵,超期卡片红边 |
| 台账 | agy-2 | Agy | 分组列表(键盘优先) | Linear 式紧凑分组列表,↑↓ 选中、Enter 详情 |
| 台账 | codex-1 | Codex | 公司档案墙 | 每家公司一张档案卡,跟进叠层 + 最近事件 |
| 台账 | codex-2 | Codex | 时间带 | 90 天横轴,事件圆点,超期红虚线延伸到今天 |
| 周报 | claude-1 | Claude | 三步向导 | 一次只做一件事:说一说 → 逐条确认 → 保存 |
| 周报 | agy-1 | Agy | 日历主导 | 大周历为主,草稿落进对应日期格,底部输入栏 |
| 周报 | agy-2 | Agy | 对话式 | 对话流 + 待确认卡片,底部 composer |
| 周报 | codex-1 | Codex | 文档式大纲 | 按项目分块的单页文档,右侧迷你月历 + AI |
| 周报 | codex-2 | Codex | 表格录入 | 可编辑表格,Tab/Enter 键盘录入,顶部粘贴一段话 |

## 结论(待用户选定后填写)

- 台账:
- 周报:
- 要从各变体「偷」的部分:

选定后:把胜出的写进正式实现;宿主里的变体框架和落选变体不进 main,留在本分支作为一手资料。
