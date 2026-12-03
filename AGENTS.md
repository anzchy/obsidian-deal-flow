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

## Agent skills

### Issue tracker

Issues 在 GitHub Issues(`gh` CLI)。See `docs/agents/issue-tracker.md`.

### Triage labels

使用默认五个标签(needs-triage / needs-info / ready-for-agent / ready-for-human / wontfix)。See `docs/agents/triage-labels.md`.

### Domain docs

single-context(根目录 `GLOSSARY.md` + `docs/adr/`)。See `docs/agents/domain.md`.
