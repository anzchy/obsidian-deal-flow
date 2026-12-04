# 视图(.base)版本化与更新提示(PR #41、VIEW-12)真机验收记录

- 日期:2026-12-04
- 机器:本机 MacBook,桌面 Obsidian 1.15.1,浅色主题;**临时 vault**(虚构数据)
- 构建:`main` 的 `e54972a`(#41 合并后)
- 方法:**Codex 通过 Computer Use 操作真实 Obsidian**(只读沙箱,`on-request` 批准),先 `/clear` 再发任务。清单 `obsidian-deal-flow-spike/computer-use-base-versioning.md`,报告同目录 `*.result.md`。**Claude 独立读文件核对,与 Codex 描述一致。**
- 验证者:Codex(Computer Use);实现者:Claude 与 Agy。
- 结论:**B1–B8 通过,B9 失败**。B9 是审计提前指出的真机风险,这次被真机复现。

| 步骤 | 结果 | 看到的 |
|---|---|---|
| 前置 | 通过 | `视图/` 里没有 `.bak`;三个文件的初始校验和与清单一致;`data.json` 只有 `author` |
| B1 只提示不改 | 通过 | 重载后自动弹出 `视图有新版本 (1/3)`,第一项 `项目.base`,`版本 0 → 1`,没有「你改过它」;弹窗打开期间三个文件的校验和不变、没有备份 |
| B2 查看差异 | 通过 | 等宽逐行差异,新增行 `+ # deal-flow-base-version: 1`、`+       - note.engagement_summary`,按钮变「收起差异」;文件不变 |
| B3 更新并备份 | 通过 | 通知 `已更新「项目.base」到 v1,旧文件已备份为「视图/项目.base.bak」`;新文件首行是版本标记且含汇总列;`.bak` 校验和等于原文件 `c98bee56…0547` |
| B4 改过的文件二次确认 | 通过 | `跟进.base` 有「你改过它」;点一次「更新」出现红字 `你改过它,请再次确认是否更新为新版模板(旧文件会先备份到同目录)。`,主按钮变「确认更新」;此时文件与校验和未变、没有备份;改点「保留我的版本」 |
| B5 稍后不记录 | 通过 | `事件.base` 点「稍后」弹窗关闭,文件不变;`data.json` 只记 `视图/跟进.base: 1`,**原来的 `author` 仍在**(合并写入) |
| B6 重启只再提示未答复的 | 通过 | 只提示 `事件.base`,标题没有 `(n/m)`;已更新的与已保留的不再出现;点保留后 `data.json` 记下两条,`author` 仍在 |
| B7 再重启 | 通过 | 没有弹窗 |
| B8 表格出现新列 | 通过 | 打开项目台账,列头 `名称`、`deal_id`、`aliases`、`engagement_summary`;`示例项目辛` 的汇总是 `主基金 · 线索` |
| **B9 Bases 界面改动后版本标记** | **失败** | 用 Obsidian 自带 Bases 界面隐藏 `aliases` 一列后,保存的文件**首行不再是版本标记**,并且属性写法被规范化(`note.deal_id` → `deal_id`)。重启后插件把它当成版本 0,再次弹出 `版本 0 → 1 · 你改过它` |

## 独立核对(Claude 读文件)
- `视图/项目.base.bak` SHA-256 `c98bee56…0547`,等于原文件;`视图/跟进.base` `dd562d20…1c63` 与 `视图/事件.base` `7ce9cf6e…4e7b` 在整个过程中未被改动。
- B9 之后 `视图/项目.base` 全文(SHA-256 `8134e643…3456`):

```yaml
filters:
  and:
    - file.hasTag("deal")
views:
  - type: table
    name: 项目
    order:
      - file.name
      - deal_id
      - engagement_summary
```

- `data.json` 最终为 `{"author":"测试员癸","dismissedBaseVersions":{"视图/跟进.base":1,"视图/事件.base":1}}`。

## B9 的含义
用户每次在 Obsidian 里调整视图(账簿 VIEW-09 要支持的正常操作),Obsidian 重写文件时不会保留首行注释,于是插件下次启动把这份已经是新版的视图误判成旧版本,并弹出「你改过它」。只靠文件首行记版本不可靠。修复方案:插件在自己的数据里同时记录每个视图的版本,文件里的标记丢了也能识别;见后续 PR。

## 没有覆盖的部分(账簿保持 Partial)
- 深色主题与第三方主题。
- 差异块里新增行的颜色:截图里差异块下部未完整显示,Codex 没有单独目视确认 `engagement_summary` 那一行。

## 修复后的真机复验(PR #44):通过

- 构建:分支 `fix/base-version-survives-bases-ui`,提交 `8ad40c7`。Codex run `acc-mx8qde4r-h0k4`。清单 `obsidian-deal-flow-spike/computer-use-base-retest.md`。
- 前一次尝试(run `acc-mx8qbpxl-9u4o`)在前置检查中止:Codex 把隐藏目录里的 `data.json` 当成不存在,又把上一轮遗留的旧弹窗当成状态异常。这是清单没写清楚,不是产品问题;补上说明后重跑。
- 准备:删除三个视图文件与旧备份,`data.json` 重置为只有 `author`,让插件**首次生成**视图。

| 步骤 | 结果 | 看到的 |
|---|---|---|
| R1 首次生成 | 通过 | 重载后没有提示;三个视图生成,首行都是 `# deal-flow-base-version: 1`;`data.json` 新增 `baseVersions`,三项均为 1,`author` 仍在 |
| R2 Bases 编辑 | 通过 | 用 Bases 的「属性」菜单隐藏 `aliases` 列,Obsidian 保存后**再次丢掉首行版本注释**(这是要制造的场景) |
| R3 重启 | 通过 | 重启后**没有**「视图有新版本」提示;`项目.base` 校验和与 R2 相同(插件没碰它);没有 `.bak`;`data.json` 不变 |
| R4 再重启 | 通过 | 仍然没有提示;台账里 `aliases` 仍隐藏、`engagement_summary` 显示;文件与 `data.json` 不变 |

独立核对(Claude 读文件):`视图/项目.base` 第一行是 `filters:`(标记已被 Obsidian 剥掉),SHA-256 `8134e643…3456`,与 R2 之后一致,说明插件没有改写;`跟进.base` 与 `事件.base` 仍带标记;`data.json` 为 `{"author":"测试员癸","baseVersions":{"视图/项目.base":1,"视图/跟进.base":1,"视图/事件.base":1}}`;`视图/` 里没有 `.bak`。此外首次生成的 `项目.base` 校验和 `d828034f…7ee2` 与第一次验收里「更新」写出的新版完全一致。

结论:B9 已修复。未覆盖:记录的降级与清除(只有自动化测试,变异验证确认有效)、深色与第三方主题。

