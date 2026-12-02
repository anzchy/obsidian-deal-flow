# DESIGN.md — obsidian-deal-flow

> 设计参考:`joeseesun/qiaomu-home`(Obsidian 启动页插件)的 `styles.css`。我们沿用它的思路,不照搬外观:
> **继承 Obsidian 主题变量,黑白灰克制,卡片化,留白大,动效轻。** 本插件是"工作台",信息密度比启动页高,所以字号和间距收紧一档。

## 1. 原则

1. **不自带色板。** 底色、文字、边框全部来自 Obsidian 变量,浅色/深色/第三方主题自动适配。插件只定义少量语义变量。
2. **单一强调色 = 单色。** 强调色用主题的 `--interactive-accent`;我们覆盖为黑白灰(浅色 `#202020`,深色 `#ededed`),不引入品牌色。状态靠"小圆点 + 文字",不靠大块颜色。
3. **卡片 + 细边框,不用阴影。** 卡片 `1px` 边框、圆角 16;阴影只给弹层。
4. **语义色只出现在"需要注意"的地方**:超期未动(红)、已投(绿)。其余全部灰阶。
5. **一屏一件事。** 每个视图一个主任务,次要信息放右侧抽屉,不并排堆叠。
6. **敏感数据不出屏。** 示例、截图、文档一律使用虚构数据。

## 2. 令牌(CSS 变量,前缀 `--df-`)

```css
.df-root {
  /* 继承 Obsidian */
  --df-text:      var(--text-normal);
  --df-muted:     var(--text-muted);
  --df-faint:     var(--text-faint);
  --df-surface:   var(--background-secondary);
  --df-field:     var(--background-primary-alt);
  --df-hover:     var(--background-modifier-hover);
  --df-border:    var(--background-modifier-border);
  --df-focus:     var(--background-modifier-border-focus);
  --df-accent:    var(--interactive-accent);

  /* 语义色(仅这三个) */
  --df-ok:        #2fb67c;   /* 已投 / 正常 */
  --df-warn:      #d9a13b;   /* 临近超期 */
  --df-bad:       #d6564f;   /* 超期未动 / 放弃 */

  /* 形状 */
  --df-r-card: 16px;  --df-r-pill: 999px;  --df-r-field: 8px;  --df-r-modal: 14px;
  /* 间距 */
  --df-gap: 14px;  --df-pad-card: 12px 14px;  --df-pad-page: 24px;
}
.theme-light .df-root { --interactive-accent:#202020; --interactive-accent-hover:#3b3b3b; --text-on-accent:#fff }
.theme-dark  .df-root { --interactive-accent:#ededed; --interactive-accent-hover:#d4d4d4; --text-on-accent:#171717 }
```

阶段色不使用多彩色。六个**阶段**(线索 → 投决)与三个**结局**(已投 / 放弃 / 观察池)分开表达;阶段用**灰度深浅**表示进度,再用圆点形状区分:

| 阶段 | 圆点 | 说明 |
|---|---|---|
| 线索 / 初聊 | 空心圆 `○` | 灰 `--df-faint` |
| 深入 / 立项 / 尽调 / 投决 | 半实 `◐`→实 `●` | 由浅到深的灰,越靠后越深 |
| 结局·已投 | 实心绿 `●` | `--df-ok` |
| 结局·放弃 | 划线 `⊘` | 文字 `--df-faint`,不使用红色(红色只留给超期) |
| 结局·观察池 | 虚线圆 `◌` | `--df-faint` |

## 3. 字体与字号

- 字体**不声明**,继承 Obsidian(`--font-interface`);等宽场景用 `--font-monospace`。
- 字号阶梯:`11`(辅助/标签)·`12`(次要)·`13`(正文/表格)·`15`(卡片标题/视图标题)·`22`(项目页标题)。
- 字重只用 400 / 600。数字列用 `font-variant-numeric: tabular-nums`。

## 4. 组件

| 组件 | 规范 |
|---|---|
| **卡片** | 背景 `--df-surface`,`1px --df-border`,圆角 16,内边距 `12px 14px`;卡片头高 28,`gap:8`,标题 13/600 |
| **胶囊 / 标签** | 圆角 999,高 20,字号 11,背景 `--df-field`,无边框;阶段胶囊带前置圆点 |
| **按钮** | 默认:`--df-field` 底、`1px` 边框、圆角 8;主按钮:`--df-accent` 底、`--text-on-accent` 字。每屏最多 1 个主按钮 |
| **输入** | 高 32,圆角 8,聚焦 `0 0 0 2px --df-focus` |
| **表格(Base)** | 无竖线、行间 `1px --df-border`,行高 36,表头 12 灰色,悬停 `--df-hover` |
| **看板列** | 列宽 `minmax(220px,1fr)`,列头"阶段名 + 数量"12 灰;卡片 12px 圆角,间距 8 |
| **抽屉(详情)** | 宽 380,右侧,无遮罩;Esc 关闭 |
| **弹层 / Modal** | 圆角 14,宽 `min(820px,94vw)`;唯一允许阴影 `var(--shadow-l)` |
| **图标** | Lucide(Obsidian 内置 `setIcon`),线宽 1.5,尺寸 14/16 |
| **空状态** | 一行灰字 + 一个动作按钮,不放插画 |

## 5. 布局

- 页面容器最大宽 **1080**(表格/看板)或 **760**(周报表单,阅读型);内边距 24。
- 视图顶部一条**工具栏**:左视图名,中视图切换(分段控件),右主操作。高 44。
- 看板与图谱使用 `grid auto-fill minmax(220px,1fr)`,窄容器(`@container max-width:560px`)降为单列。
- 窄屏/小面板:抽屉改为底部 sheet。

## 6. 三个视图的落点

| 视图(对应 Base) | 主形态 | 关键视觉 |
|---|---|---|
| **项目.base 台账** | 表格 / 看板 / 超期未动 | 阶段圆点 + 最近一次(超期红字)+ 行内"在 Finder 中打开"图标按钮 |
| **周报.base** | 左:周列表;右:本周表单 + md 预览 | 每条草稿前缀 `[[deal_id]]` 胶囊;保存后提示"写入 1 篇周报 + N 个事件" |
| **事件.base 时间线** | 项目页内嵌竖向时间线 | 左细线 + 节点圆点(类型:进展○/决策◆/待办□),日期弱化 |
| **图谱(联动)** | 按大类分组的公司胶囊 | 已在台账:胶囊前加阶段圆点;超期:红点;点击开抽屉看状态与周报 |

## 7. 动效与可访问性

- 过渡 `120–160ms ease-out`,仅用于悬停、抽屉滑入、视图切换淡入。
- 全部动效遵守 `prefers-reduced-motion`(关闭)。
- 对比度:正文与背景 ≥ 4.5:1;状态不只靠颜色,必须同时有形状或文字。
- 键盘:表格行可聚焦,`Enter` 打开抽屉,`Esc` 关闭;主要动作有命令面板入口。

## 8. 不做

- 不做壁纸/毛玻璃(启动页的特色,工作台不需要)。
- 不引入第二种强调色或渐变。
- 不在 UI 中展示或硬编码真实项目名;截图一律用示例数据。
