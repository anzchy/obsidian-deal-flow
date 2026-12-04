# Deal Flow 插件开发交接(2026-12-04)

给下一个会话的接力文档。只写进度与下一步,细节以文末引用为准,不在此重复。

## 一句话现状
骨架、新建项目、新建跟进、登记材料夹已合并并真机验证;**周报最简表格版 PR #36 已通过真机重测,等用户合并**。其余切片(#7–#19、#21、#22)未开始。

## 已开发(已合并 main)
| 切片 | PR | 内容 | 真机验证 |
|---|---|---|---|
| T01 脚手架/新建项目/台账视图(#3) | #26 | 项目笔记、三份 `.base`、`deal_id` | 通过(`docs/validation/T02-*`、S0) |
| T03 新建跟进 + 基金受控列表(#4) | #28 | 跟进笔记、`engagement_summary` | 通过 |
| T05 登记默认材料夹(#6) | #29 | `default_folder`,只读不改文件夹 | 通过 |
| Agy 审计修复 | #32 | 回滚误删、串行锁、`setFrontmatterKey` 等 | 回归通过(`REGRESSION-…`) |
| 同名项目选择器 | #35 | 同名项目下拉带笔记名 + 短 id | 重测 6/6 通过(`SAMENAME-RETEST-…`) |
| 文档 | #20 #23 #24 #25 | 设计、账簿、ADR-0005、S0 记录 | — |

## 进行中:PR #36 周报最简表格版(分支 `feat/t04-weekly-v2`)
- 已实现:写周报命令、表格录入、预览、一次保存周报 + 事件笔记(全有或全无、日志与恢复)、同作者同周拒绝覆盖。
- 验证:Agy 审计三轮 PASS;自动化 201 个测试;**Codex 真机重测 11/11 通过**(`docs/validation/WEEKLY-2026-12-04.md`)。
- **待用户合并**。合并后关闭 #5;账簿相关行保持 Partial。

## 待开发(按依赖,详见 issue 与 `docs/feature-ledger.md`)
- #7 骨架真机验收(J1+J2 最薄一条)—— 可立刻做,无阻塞。
- #9 阶段推进/回退/结局(T08)→ 解锁 #10、#12、#18;#8 事件归属与别名联想(T07,依赖 #7)。
- #10 周报编辑/幂等/删除(T09)—— 解决"已存周报只能首次保存"。
- #11 保存失败恢复与格式提示(T10);#12 看板与超期(T11);#13 例会汇总;#14 抽屉/主题;#15 J3;#16 Finder 打开材料夹;#17 同类入口;#18 公司再来了;#19 J4+J5。
- #21 公司名册台账(日常入口);#22 表格录入周报精修(示范、常用项目带入)。
- 加固类:**#33 视图(.base)版本化**(老 vault 的 `项目.base` 缺新列,插件不自动覆盖);**#30** Agy 复审的 medium/low 汇总。
- v1.1(待办生命周期、多材料夹、AI/DeepSeek 周报整理)、v1.5(图谱联动、导入)尚未立票推进。

## 待验证
- 账簿全部实现行仍是 **Partial**,只有有真机证据的才升级。WEEK-11(写入中途故障的真机复现)、编辑已存周报、阶段变化/归属、移动端均未真机验证。
- #7、#13 以后的 J1–J5 旅程验收尚未跑。
- 旧 vault 的 `项目.base` 缺列(#33)未处理。
- Agy 本轮之外的 low 项(#30)未清。

## 工作约定(用户定的)
1. 每次实现后:自检 → **Agy 审计(只读)** → 修完 critical/high → 才让用户测。
2. 验收由 **Codex 通过 Computer Use** 执行,**复用同一 Orca 窗格,先 `/clear` 再发任务**;我独立读文件核对;验证记录写 `docs/validation/`。
3. 我不合并 PR,用户合并。不 force-push;堆叠 PR 在底层合并后要 rebase 到 main 另开分支。
4. 流程:grill → to-spec → to-tickets → 实现;语言用中文,账簿/ADR 用项目词汇(`GLOSSARY.md`)。

## 工具与环境
- Codex 验收 skill:分支 `feat/codex-acceptance-skill`(提交 `47cee79`,**未开 PR**),位于 `.claude/skills/codex-acceptance/`;脚本轮询 Codex 会话文件的 `task_complete` 回传结果,须 `run_in_background`。
- 固定 Codex 窗格:`term_fefbc152-07b2-44ca-be81-7e4eb4a755eb`(Orca)。
- 临时 vault 与清单:`/Users/jackcheng/Documents/01_Coding/obsidian-deal-flow-spike/`(vault/、materials/、`computer-use-*.md`;每轮换新虚构名字)。**永远不要碰真实 vault**(`Obsidian_2026`、`huanxi-ai/obsidian-vault`)。
- Agy 偶发 Google "Eligibility check … EOF" 网络错误:等待后重试一次。
- 测试:`npm test`(vitest);构建 `npm run build`;构建后把 `main.js`/`manifest.json` 复制进 vault 的 `.obsidian/plugins/deal-flow/` 再重载。
- mac-mini 遗留(未清理,待用户决定):`~/Applications/Obsidian.app`、`~/obsidian-deal-flow-spike`、DMG/日志、`~/Library/Application Support/obsidian`。

## 建议下一步与技能
1. 若用户已合并 #36:`gh issue close 5`,把 main 拉到最新。
2. 决定 `feat/codex-acceptance-skill` 是否开 PR。
3. 做 **#7 骨架真机验收**,用 `codex-acceptance` skill。
4. 再按依赖取下一张票(建议 #9 → #10);实现用 `mattpocock-skills:tdd`,审计用 `cc-suite:agy`,PR 描述用 `mattpocock-skills:pr`,出 bug 用 `diagnose`。

## 引用(不在此重复)
- 规格:issue #1;票:#5–#22;词汇 `GLOSSARY.md`;设计 `DESIGN.md`;决策 `docs/adr/0001–0005`。
- 功能账簿 `docs/feature-ledger.md`;旅程 `docs/journeys.md`;验证记录 `docs/validation/`。
- 交付规则 `AGENTS.md`。
