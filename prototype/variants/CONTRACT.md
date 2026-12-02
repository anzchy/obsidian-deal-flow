# 变体约定(PROTOTYPE · 一次性 · 在分支 `prototype/page-variants` 上)

问题:**「台账」和「周报」两个页面应该长什么样?** 每个页面做几个**结构完全不同**的变体(不是换颜色),在同一页面里用底部浮动条切换(`?ledger=<id>` / `?week=<id>`)。宿主是 `prototype/PROTOTYPE_template.html`,**不要修改宿主文件**,只新建你自己的变体文件。

## 文件与注册

每个变体是 `prototype/variants/` 下一个独立的 `.js` 文件,文件名 `ledger-<id>.js` 或 `week-<id>.js`(`<id>` 如 `agy-1`)。文件里只做一件事:往注册表里放一个对象:

```js
VARIANTS.ledger['agy-1'] = {            // 周报页用 VARIANTS.week['agy-1']
  name: '管线泳道',                     // 底部浮动条显示的名字
  css: `.v-agy-1 { ... }`,              // 只写属于你的样式,每条选择器以 .v-<id> 开头
  render() { return `<div class="v-agy-1">…</div>`; },   // 返回要放进 #main 的 HTML 字符串
  bind(root) { /* 可选:渲染后给 root(=#main)里的元素加额外交互;不要用 render() 之外的方式改全局状态 */ }
};
```

- 构建脚本会把每个文件原样放进 `<script>` 并包上 try/catch;**不要在文件里写 `</script>`**。
- 不要联网、不要引用外部库或字体。不要用任何真实公司/人名,数据只用宿主给的虚构示例。
- 每个页面的变体要**互相结构不同**:不同的版面、不同的信息层级、不同的主操作。禁止"又一个卡片网格"。
- **不要运行构建脚本**(会和别人互相覆盖输出),只用 `node --check prototype/variants/<你的文件>.js` 做语法检查。
- 只允许新建/修改你自己负责的文件。

## 宿主的全局可用项(只读使用)

数据:`deals`(项目 `{id,name,company,folder,missing?}`)、`engs`(跟进 `{id,deal,fund,stage|outcome,reason?,started}`)、`events`(事件 `{uid,week,day,deal,eng,type,text,author,stageTo?,outcomeTo?}`)。常量:`STAGES`(线索…投决)、`OUTS`(已投/放弃/观察池)、`FUNDS`、`AU`(作者)、`TODAYS='2026-12-01'`、`WD`('一二三四五六日')。

函数:`D_(id)`、`E_(id)`、`eOf(dealId)`(该项目全部跟进)、`active(dealId)`(进行中)、`cand(dealId)`(可归属跟进=进行中或已投)、`cl(eng)`(跟进的短标签)、`isStale(eng)`、`lastEng(eng)`、`lastDeal(dealId)`、`evOfDeal(dealId)`、`days(dateStr)`(距今天数)、`esc(s)`(HTML 转义,拼接用户数据时必须用)、`sdot(stage)`/`engPill(eng)`(阶段/跟进胶囊 HTML)、`tag(text,cls)`、`addDays(d,n)`、`monday(d)`、`isoWeek(d)`、`md(d)`('MM/DD')、`toast(html)`。

CSS 变量(浅深色自动):`--text --muted --faint --bg --surface --field --hover --border --accent --on-accent --ok --warn --bad`;现成的类:`.pill .tag .seg .item .card .co .chips .infobox .warnbox .mini .h .lock .ghost button.p`。可以用也可以不用。风格要求见 `DESIGN.md`:黑白灰、克制、状态靠圆点/形状而非多色。

## 台账页变体(`VARIANTS.ledger`)要求

渲染整个台账页(替换宿主原来的表格/看板/超期/已结束四个视图)。必须让用户能:看到所有项目及其并行状态(每条跟进的阶段或结局)、一眼看出**超期未动的跟进**(`isStale`)和是哪条、看到「最近一次」、打开项目详情、一键打开材料夹、新建项目、看到已结束(已投/放弃/观察池)的跟进及放弃原因。

可用的交互钩子(写在你生成的元素上即可,宿主已统一处理):
- 任意元素带 `data-id="<dealId>"` → 点击打开项目详情抽屉(宿主的右侧抽屉,已含阶段推进、跟进、时间线)。
- 按钮带 `data-f="<dealId>"` → 在 Finder 中打开材料夹(模拟)。
- 按钮 `id="nd"` → 新建项目。
- 也可在 `bind(root)` 里自己监听,需要时调用 `openDeal(id)`、`openFolder(id)`、`render()`。

## 周报页变体(`VARIANTS.week`)要求

渲染整个周报页(替换宿主原来的「日历 + 草稿 + 右侧 AI 助手」)。必须能完成这条主路径:**选一周(日历) → 说一段话让 AI 整理 或 手动加记录 → 逐条确认(公司/类型/日期/归属/阶段建议) → 保存**;还要能看到本周已保存的记录、带入上周待办、点常用项目快速添加。AI 整理沿用宿主的 `startAI()`(会弹首次同意框);阶段变化只是 AI 建议,勾选后才生效。

状态对象:`wk` = `{week(周一日期), author, saved[], items[](草稿), text(AI 输入框内容), loading, aiNote, cal('week'|'month'), calOpen, month('YYYY-MM'), focus(默认日期), meta}`;`ai` = `{on, open, ...}`。进入渲染前先 `if(!wk.saved) loadSaved();`。

可直接复用的构建块(返回 HTML 字符串):`calCard()`(整张日历卡,含周/月历切换)、`weekCal()`、`monthCal()`、`itemHTML(it,i)`(一张草稿确认卡)、`aiPanel()`(右侧 AI 面板)、`step(n)`(三步进度条)、`problems(it)`(该草稿还差什么)、`wkLabel()`。你也可以完全自己写标记,只要用下面的钩子:

| 作用 | 钩子(放在你的元素上) |
|---|---|
| 日历 | `data-day="YYYY-MM-DD"` 选某天/所在周;`data-wn`=周号用 class `wn` + `data-day`;`data-wnav="-1|1"` 上下周;`data-mnav="-1|1"` 上下月;`data-cal="week|month"` 切换;`data-today` 回今天;`data-calfold` 收起 |
| AI | 输入框 `id="wtx"`;按钮 `id="aigo"` 整理;`id="tour"` 照着示范走一遍;`data-ex="0|1|2"` 把示范文字填入输入框;`id="gear"` AI 设置;`data-aitog` 展开/收起 AI 面板 |
| 添加 | `id="addmore"` 空白一条;`data-common="<dealId>"` 加该公司一条;`data-todo="done|keep"` + `data-u="<事件uid>"` 带入上周待办 |
| 草稿字段 | 内容输入 class `it-tx`;公司 `select.it-co`;归属跟进 `select.it-en`;日期 `select.it-dy`;阶段建议复选框 `input.it-sg`;原因输入 `input.it-rs`(以上都要 `data-i="<草稿下标>"`);类型按钮 `data-ty="进展|决策|待办"` + `data-i`;删除 `data-rmi="<下标>"` |
| 已保存 | `data-rms="<下标>"` 移除/撤销移除已保存的记录(带 `lock` 的不可移除) |
| 保存 | 按钮 `id="save2"`(宿主会校验 `problems`,有问题时请置 `disabled`) |
| 其他 | 作者 `select#au`;`data-meta` 切换作者选择;演示:`input#fl` 模拟保存失败 |

草稿的字段:`{deal,newName,eng,type,text,conf,note,sug,actOn,reason,day,ai}`。公司下拉要包含「新公司」选项(`value="_n"`,当 `it.newName` 存在时已选中)。

## 交付前自查

- `node --check prototype/variants/<文件>.js` 通过。
- 文件里没有 `</script>`,没有网络请求,没有真实人名/公司名。
- 变体名简短,说明它的核心想法(一句话写在文件顶部注释里)。
