# obsidian-deal-flow

Obsidian 插件:把投资例会/周报与项目台账连成一条时间线(Base 视图 + 图谱联动 + 一键在 Finder 打开项目文件夹)。
设计规范见 `DESIGN.md`。数据只在本地 vault,不上传、不含遥测。

> 本仓库为私有仓库。不要把真实项目名、LP、金额写入代码、测试、issue 或 prototype;一律使用虚构示例数据。

## Agent skills

### Issue tracker

Issues 在 GitHub Issues(`gh` CLI)。See `docs/agents/issue-tracker.md`.

### Triage labels

使用默认五个标签(needs-triage / needs-info / ready-for-agent / ready-for-human / wontfix)。See `docs/agents/triage-labels.md`.

### Domain docs

single-context(根目录 `GLOSSARY.md` + `docs/adr/`)。See `docs/agents/domain.md`.
