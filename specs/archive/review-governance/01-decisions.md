# Architecture Decisions: review-governance
- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-11-30 11:39:53)
- **Feature**: review-governance
- **关联 ADR**: [ADR-0026](../../../docs/adr/0026-review-governance.md)（文档静态分流、上轮 findings 继承、同主题单在途、三轮上限与终局汇总）

## 1. 实现取舍
- **分流判定只认 PR 文件集**：`docs/**/*.md` 与 `specs/**/*.md` 走静态三项；`AGENTS.md`、`README.md`、`skills/**/*.md`、`.github/**` 是行为指令面，仍走完整模型审查。不能按标题或提交信息判断，否则 #112 那种 `AGENTS.md` 被当 R0 的情况会复发。
- **轮次不落本地状态**：轮次从 GitHub 上 `loopx-flow:review:<pr>@<head>` 标记去重计数，避免多机/多 Agent 漂移；本地缓存只做加速。
- **findings 随报告发布**：结构化 findings 以隐藏标记写入 review comment，GitHub 成为 carryover 与 summary 的权威来源，缺上轮证据时 fail-closed。
- **同主题判定用 authority roots**：只按真实文件集计算 `agents/adr/prd/design/capsule/skill/cli` 根，聊天标题与分支名不参与；`--stack-on` 只允许真实祖先提交，`supersede` 只允许同作者。
- **静态检查只扫变更文件**：不因历史遗留文档失败而阻断本次交付；改动 ADR 状态为 Accepted 时，必须有绑定当前 head 的 `adr-accepted:` 授权评论。
- **P3 永不阻塞**：P3 不进 carryover、不改变 verdict、只进终局汇总的“非阻塞建议”，避免 #116 那种为一行 P3 反复提交。
