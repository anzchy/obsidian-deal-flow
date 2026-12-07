# obsidian-deal-flow

Obsidian 插件:把投资例会/周报与项目台账连成一条时间线(Base 视图 + 图谱联动 + 一键在 Finder 打开项目文件夹)。
设计规范见 `DESIGN.md`。数据只在本地 vault,不上传、不含遥测。

> 本仓库为私有仓库。不要把真实项目名、LP、金额写入代码、测试、issue 或 prototype;一律使用虚构示例数据。

## Project docs

- `GLOSSARY.md` — 领域术语,写代码、测试、issue 时用这里的词。
- `docs/adr/` — 决策记录(ADR-0001 项目与跟进模型、0002 跟进为独立笔记、0003 按旅程切片)。
- `docs/feature-ledger.md` — **功能账簿**:每项能力的状态、验证与验收。改变用户可见行为的那次提交,同时改它的那一行;状态升级不得改写「怎么确认」。
- `docs/journeys.md` — **用户旅程**与切片顺序;J1 + J2 是骨架。
- `docs/validation/` — 真机验证记录(`Shipped` 的前提)。
- `DESIGN.md` — 视觉与组件规范。

## Development

- 命令:`npm install`、`npm run check`(类型检查 + 测试 + 构建)、`npm test`。
- 核心(`src/core/`)不得引用 `obsidian`;外壳(`src/shell/`、`src/main.ts`)保持很薄。测试放 `tests/core/`、`tests/shell/`,用虚构数据。
- 插件源码不得出现网络 API(`tests/meta.test.ts` 会检查);AI 整理是 v1.1 的受限例外,见 ADR-0004。
- **交付流程(用户规定)**:每次写完代码 → 运行 `npm run check` → 交给 Agy 审计(`/cc-suite:agy`,只读)→ 修完所有 critical/high 发现 → 才请用户做真机测试。有 critical/high 未修时不得请用户测试。
- 改变用户可见行为的提交,同时改账簿对应行;状态升级为 `Shipped` 需要真机记录,实现者不能自己出记录。
- **PR 两类,一律 squash**:**代码 PR**(代码/文档/脚本,不含 `docs/validation/**`,提交不带 `Validated-by`);**验证记录 PR**(只含 `docs/validation/**` 与账簿对应行,分支 `docs/validation-<主题>`,不含合并提交(要跟上 main 就 rebase),每个提交带 `Validated-by` trailer,squash 时把它留在提交信息末尾的 trailer 块)。`Shipped` 只能在验证记录 PR 里出现。设计见 `docs/design/pr-rules-ci.md`。
- **squash 后 main 上的提交正文 = PR 描述**(仓库设置:PR 标题 + PR 描述)。验证记录 PR 的描述**最后一段必须是 `Validated-by: …` trailer 块**,之后不放任何内容(落款、`---`、勾选框),且所有提交同一作者;`pr-rules` 检查描述,`main-trailer` 在合并后事后检查。
- 代码 PR 的描述写清为什么这样改与审计中发现的关键取舍(它就是 main 上的提交正文)。
- 并发任务都从 `main` 切出,不堆叠分支。
- **不显式传正文时 squash 正文被硬换行到 72 个字符**(合并 #58 时实测;`npm run merge:pr` 用 `--body-file`,#57、#59–#62 实测原样保留):`Validated-by:` 仍必须**一行且 ≤ 72 个字符**,作为绕过 `merge:pr`(网页合并等)时的兜底,否则被拆开、在 main 上不再是 trailer(`pr-rules` 判 `pr-body-trailer-too-long`);细节写进上面的正文段落。
- 合并一律走 `npm run merge:pr -- <n>`(由调度者在**用户同意后**执行;先 `-- <n> --dry-run`):它做前置检查(只合并到 main;检查有未完成的运行就拒绝)与 `pr-rules` 描述校验,合并前再复查一次,用 `--subject`/`--body-file` 原样传描述,合并后核对 main 上的标题、正文与 `Validated-by`。`--dry-run` 不 `git fetch`。脚本没有自动合并模式。
- 不用脚本时,`gh pr merge --squash` 要核对生成的正文(或显式 `--body-file`),别在合并框里改掉 trailer 块。
- 本地检查:`npm run check:pr`(默认比较 `origin/main...HEAD`;`-- --base <ref> --head <ref>` 可指定)。
- **合并前必须看到 `pr-rules` 与 `check` 两个检查通过**(`gh pr checks <n>`)。免费私有仓库没有分支保护,这是流程要求:调度者不得合并红色的 PR。
- `rules-exempt` 标签让 `pr-rules` 放行,**只有用户可以加**,原因写进 PR 描述。

## Agent 角色(三家共用)

流程:`planner`(Opus)→ Fable + Codex 同时评审 → Agy 裁决 → `delegator`(Sonnet,只派 issue)→ `implementor`(继承当前模型)→ `agy-auditor` / `codex-auditor`(只读审计)→ `device-tester`(Codex 驱动真机)。

- **唯一源文件**:`.claude/agents/*.md`。不要手改 `.codex/` 与 `.agent/`。
- **Agy**:读 `.agent/agents/`(软链接指向 `../.claude/agents`);它不读 `.claude/agents`。agy 的 `model` 只认 `inherit/flash/pro`,写 `model: opus` 整份文件会被**静默跳过**,所以钉模型的 `planner`、`delegator` 只在 Claude 里可见,其余 `model: inherit`。工具限制用 Claude 的 `disallowedTools`,**不写 `tools`**(agy 的工具名与 Claude 不同,写了会报错)。
- **Codex**:只认 `.codex/agents/*.toml`,由 `node scripts/sync-agents.mjs` 生成;改了源文件要重跑,`--check` 可检查是否过期。Codex 的沙箱由父会话决定,agent 文件里不设。
- 实施者用 `claude --agent implementor` 起独立会话;主会话只调度与核对,不编码。
- **监听器**(`.claude/skills/delegator-listener/`):每次派工(实施、审计、真机验收)都**先登记监听事件、再启动对方**;结果由已脱离的 worker 写进 `~/.deal-flow/listeners/<事件>/`,调度者后台 `wait` 被唤醒。真机跑过的只有 `exit-notify` + `codex-rollout`(t09-diag-d1、t09-e1 是第 1 轮修复之前的版本;第 2 轮修复后的版本于 2026-12-06 跑通一次短任务 lsn-probe-1;第 3、4、5 轮改动未真机复验);`report` 信号还没在真实的实施或审计里用过;`orca-terminal`、`orca-idle` 是实验性的(需 `--experimental`)。
- 实施与审计的完成信号:原子发布的报告文件里恰有一行 `Report-Task: <回合 ID>`;验收脚本自动以 Run ID 登记。每轮跑 `listen-notify.mjs status`,退出码 3 表示有事要处理;通知不是验收结论,核对后 `ack`,定期 `prune`。
- 起因:T09 的等待者会话被中止,`ALL PASS` 没人接收(见技能 SKILL.md 的事故复盘)。
- **审计者**:运行器用 `ls -d ~/.claude/plugins/cache/xiaolai/cc-suite/*/scripts/<codex|agy>-runner.mjs | sort -V | tail -1` 取最新版,找不到就报「运行器不存在」并 FAIL,不改成自己读代码;报告头部写明 `审计者: …`,Claude 静态阅读的标「非独立审计」。给 Agy 的提示写「只读文件,不要运行任何命令」并先把 diff 写进文件。沙箱跑不了变异验证就标「没验证」,不声称已跑。
- **真机下拉框与键盘(Cua)**:Codex 通过 MCP 用受限的 Cua Driver 守护进程(只放行 Obsidian),说明见 `.claude/skills/codex-acceptance/cua/README.md`。验收前 `node .claude/skills/codex-acceptance/cua/cua-bounded.mjs start`、派工前 `check --strict`、验收后 `stop`;只开着临时 vault `vault` 一个 Obsidian 窗口;Codex 窗格带 `-c features.memories=false` 启动;不要给 Codex 配置无限制的 Cua。脚本只用假 `cua-driver` 测过,真机全流程未验证。

## Agent skills

### Issue tracker

Issues 在 GitHub Issues(`gh` CLI)。See `docs/agents/issue-tracker.md`.

### Triage labels

使用默认五个标签(needs-triage / needs-info / ready-for-agent / ready-for-human / wontfix)。See `docs/agents/triage-labels.md`.

### Domain docs

single-context(根目录 `GLOSSARY.md` + `docs/adr/`)。See `docs/agents/domain.md`.
