<!--
代码 PR:写清改了什么、为什么这样改、审计中发现的关键取舍、没验证的清单。不要写 Validated-by。
验证记录 PR(只含 docs/validation/** 与账簿对应行):squash 后 main 上的提交正文就是这段描述,
描述的最后一段必须是 trailer 块,例如「Validated-by: <角色> run=<运行 ID>」,之后不能再有任何内容。
这一行 Validated-by: 只写一行且 ≤ 72 字符(#58 通过 gh pr merge --squash 且未显式传正文时观察到 squash 正文被硬换行到 ≤ 72 个字符,长行被拆开后不再是 trailer;因此 R14 保留长度限制);细节写进上面的正文。
见 docs/design/pr-rules-ci.md「squash 之后的 trailer」与「GitHub 对 squash 正文的硬换行」。
-->
