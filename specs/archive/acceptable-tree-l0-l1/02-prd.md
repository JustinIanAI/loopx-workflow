# PRD: acceptable-tree-l0-l1

## 问题

2026-12-10 ~ 12-11 多 Agent 冲刺暴露端到端交付瓶颈：单 PR 136–153+ agent-分钟；四门禁每轮重复空跑 400s+；`hermetic-repo.js` 大 diff 管道死锁 601s；并发单测 1/3 竞态 Flake；`doctor` 冷启动 12–15s；机器生成的 `cli-surface-proof.{json,md}` 入库导致 HEAD 漂移与缓存击穿。

## 目标

1. 退役入库 Proof JSON，回执只落运行时与 CI 临时目录（ADR-0034 D2）。
2. 用 `AcceptableTree`（`checker ≠ input_refs ≠ output_refs`，六态只读投影）统一 L0/L1 快退门禁（ADR-0034 D1）。
3. 测试沙箱与控制面底座加速：大 diff 无死锁、并发 0 Flake、`doctor` 热命中 `<1.5s`。

## 关联需求

- `REQ-EVIDENCE-FRESH-1`：证据新鲜度对齐内容指纹；纯 docs 变更不使代码证据失效；Proof 不再入库。
- `REQ-REVIEW-1`、`REQ-REVIEW-2`：审查报告结构与执行契约；本 Wave 只增加前置确定性准入，不改变五段结构。
- ADR-0034（D1–D4）、ADR-0011（证据新鲜度）、ADR-0031（门禁收据投影）。

## 非目标（Wave 1B）

薄宿主 `loopx-flow review --prepare/--submit`、`lib/review/*` 拆分、`#193@ef2316b` 的 `owner.lock claim_id` / Salvage / idle watchdog 移植、`authentic-review.js` 瘦身。
