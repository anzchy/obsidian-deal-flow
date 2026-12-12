# 本机草稿存储（#83，第一批）

`src/core/local-drafts.ts` 的 `LocalDrafts` 接受同步 `DraftStorage`（`keys/get/set`）。生产适配使用浏览器 localStorage，每条记录一次 `setItem` 原子替换；不写 vault、保存日志或插件设置。每次内容变化同步落盘，没有异步防抖队列，所以旧请求不能晚于新请求覆盖内容。存储异常保留上次成功的字节，周报显示暂存失败及完整复制通道。

键前缀为 `deal-flow:drafts:v1:`，包含 `[vault完整路径, entry, week, author]` 的 JSON 编码；后缀为独立会话 ID。每个窗口写自己的槽，不更新共享索引、不覆盖另一窗口。桌面适配在 `src/shell/local-drafts.ts`，同名不同路径的 vault 分开；现有无实际 App 的测试不启用默认适配。

快速记录接入接口：

```ts
const scope = { vault, entry: 'quick' as const, week, author };
store.write(scope, sessionId, {
  rows, affairs: '', loaded: null,
  rawText, confirmedLineIds, sourceIds,
});
const choices = store.list(scope); // 只列本入口、本作者、本周、本 vault
store.retire(scope, sessionId); // 仅成功写入正式记录或明确丢弃后调用
```

`rawText` 允许多行未归属原文；`confirmedLineIds` 保留稳定的已确认行 ID，供后续拆分器排除重复生成。快速记录通过 CaptureModal 接入拆分和恢复。调用方恢复时新建自己的会话 ID，并继承 `sourceIds = [选中槽ID, ...选中槽.content.sourceIds]`；成功/明确丢弃时结束自身及这些祖先槽，防止跨多次重开恢复后留下旧原稿。`retire` 写小型终止标记，保留标记以拒绝旧窗口继续写入已结束槽；不清同周其他独立窗口的草稿。

周报只在点击恢复时替换界面内容；当前另有编辑先存自己的独立槽。恢复的 `loaded` 带原始周报与事件快照、永久 ID 和锁定信息，删除预览确认不持久化。恢复前重新读取当前正式周报；与原快照不一致或读取失败时保留旧文字与完整原快照，禁用预览/正式保存，提供复制，丢弃后重新读取当前版本。正常恢复仍走原周报核心校验、锁定和原子写入路径。

没有独立真机验证 Obsidian 关闭/重启、真实多窗口 localStorage 时序；浏览器存储配额、用户手工清理本机缓存会影响草稿。localStorage 同步写完成代表本机存储 API 接受，不声明断电持久性。终止标记长期保留，有小量累积。若正式保存成功但终止标记写入失败，会提示本机清理失败，当前窗口不再自动暂存；重开恢复仍需快照检查，不自动覆盖已存周报。
