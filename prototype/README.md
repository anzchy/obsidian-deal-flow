# 原型(PROTOTYPE · 一次性)

`PROTOTYPE-obsidian-plugin.html` 是单文件离线原型,全部示例数据为虚构。重新生成:`python3 -I prototype/PROTOTYPE_build_plugin_demo.py`。

页面形态已选定:**台账 = 公司名册**,**周报 = 表格录入**(见 [DESIGN.md §9](../DESIGN.md))。它们作为默认视图放在 `variants/` 里。

另外 8 个落选的变体以及切换用的底部浮动条留在分支 `prototype/page-variants`(一手资料,不进 main):其 README 列出了全部 10 个变体和约定。

## 弹窗与提示、用户旅程(2026-12 增补)

- 「弹窗与提示」标签页:插件命令真正弹出的对话框与通知文案,每个弹窗多种状态,地址参数直达,如 `PROTOTYPE-obsidian-plugin.html?tab=dlg&d=report&s=choose`。加 `&embed=1` 隐藏外框(旅程图用它做缩略图)。
- 弹窗样式**只有一份**:仓库根目录的 `styles.css`(真实插件加载的就是它),`PROTOTYPE_build_plugin_demo.py` 把它内嵌进原型,所以 mockup 与插件一致。规范见 [DESIGN.md §10](../DESIGN.md)。新页面放在 `pages/*.js`,构建时内嵌。
- `journeys.html`:用户旅程图(参照 Mado 的 `states/journeys.html`),由 `python3 -I prototype/PROTOTYPE_build_journeys.py` 从 [`docs/journeys.md`](../docs/journeys.md) 生成;**md 是权威**,不要手改 html。不显示实现进度(进度看功能账簿)。
- 注意:`PROTOTYPE_build_plugin_demo.py` 读取本机另一个知识库里的赛道图谱 CSV 来生成「图谱」标签页的数据,别的机器无法重新生成;其中的公司名来自行业数据而不是虚构,见 issue 记录。

