# notification.txt 的格式

worker 在完成信号出现(或到总时限)后写入事件目录;由 `renderNotification`(`scripts/listen-notify.mjs`)生成。示例(虚构):

```
Deal-flow listener · 事件 acc-demo1
任务: codex-acceptance /tmp/spike/T99-spec.md
结果: complete — 已完成,报告自称 ALL PASS(仍需独立核对)
Verdict: ALL PASS
来源: /Users/…/.codex/sessions/2026/12/05/rollout-….jsonl
路线: exit-notify
事件目录: /Users/…/.deal-flow/listeners/acc-demo1
完成时间: 2026-12-05T14:03:11.402Z
下一步: 读 poll-result.json 与来源并独立核对;核对后运行 listen-notify.mjs ack --event acc-demo1。这不是验收或审计结论,不要据此合并。
----- 报告 -----
| 步骤 | 结果 | … |
ALL PASS
```

规则:
- `结果` 只有 `complete` 才写「已完成」;`timeout`、`aborted`、以及 orca-idle 的辅助信号一律写「需要检查」。任何情况下都不写「通过」「已验收」。
- 报告正文在通知里最多显示 20000 字符,超出截断并注明;**完整报告**在 `poll-result.json` 的 `message`(verdict 也是在完整报告上算的)。
- orca-terminal 路线在输入框被保持过时,末尾追加一行 `Send held <n>s while the destination input box was not empty.`
- (orca-terminal,实验性)往窗格发的只有一行令牌 `: DEAL_FLOW_LISTENER_EVENT_<event>`(在 shell 里 `:` 是空操作);完整内容只在这个文件里。
