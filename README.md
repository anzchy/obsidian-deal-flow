# Deal Flow(Obsidian 插件)

把周报、项目台账和材料夹连成一条时间线。数据只存在你的 vault 里,插件本身不联网。

> 状态:开发中(v0.0.1)。规格见 [issue #1](https://github.com/anzchy/obsidian-deal-flow/issues/1),能力与验收见 [docs/feature-ledger.md](docs/feature-ledger.md),旅程见 [docs/journeys.md](docs/journeys.md)。

## 要求
- 桌面版 Obsidian **1.15.1** 或更高(仅桌面)

## 开发
```bash
npm install
npm run check        # 类型检查 + 全部测试 + 构建
npm test             # 只跑测试(Vitest,不需要启动 Obsidian)
npm run dev          # 监听并持续构建
```

### 两个测试接缝
- **Vault 核心**(`src/core/`):纯逻辑,不依赖 Obsidian,输入是"文件内容的映射",输出是"要写入的文件"。
- **插件外壳**(`src/shell/`、`src/main.ts`):很薄,把核心接到 Obsidian;测试用 `tests/mocks/obsidian.ts` 模拟 Obsidian API。
- 模拟环境证明不了的事(Base 渲染、重启后仍在、Finder 打开)要在**真实桌面 Obsidian**里验证,记录写入 `docs/validation/`。

## 在真实 Obsidian 里试用
先用一个**临时 vault**,不要用日常 vault。
```bash
npm run build
npm run install-dev -- /path/to/临时-vault
```
然后在 Obsidian 里:设置 → 第三方插件 → 启用 **Deal Flow**。命令面板(⌘P)里有:
- `Deal Flow: 新建项目`
- `Deal Flow: 新建跟进`:选项目、选基金(只能从 `设置/基金.md` 的列表里选),生成一条「线索」跟进
- `Deal Flow: 登记材料夹`:选项目,粘贴材料夹的绝对路径(Finder 里右键文件夹 → 拷贝为路径名);只记录路径,绝不复制、移动或修改文件夹里的内容
- `Deal Flow: 写周报`:填你的名字,在表格里一行一条(公司、类型、内容、日期),可先预览再保存;保存是全有或全无,中途中断会在下次启动时自动回滚
- `Deal Flow: 打开项目台账`

## 数据放在哪
插件会在你的 vault 里创建:`项目/`(每个项目一篇笔记)、`跟进/`(每条跟进一篇笔记)、`设置/基金.md`(基金列表,在 `funds` 里增删)和 `视图/`(`项目.base`、`跟进.base`、`事件.base`)。项目笔记上的 `engagement_summary` 是插件维护的派生属性,可重建,不要手改。都是普通 Markdown 和 Base 文件,停用插件后仍可阅读。已存在的 `.base` 文件绝不会被覆盖;如果想用到新版默认视图里的新列,删掉旧的 `.base` 文件,插件下次启动会重建。
