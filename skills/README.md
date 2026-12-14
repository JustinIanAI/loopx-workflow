# LoopX Workflow 原生技能目录（ADR-0032）

本目录遵循 **ADR-0032**：可机械强制的规则一律下沉为 `tsconfig` / `gate-lint.sh` / `arch-guard.js` / `agent-context-audit.mjs` / 测试与自描述 CLI；技能正文仅保留不可再简化的判断准则，并接受盲法 A/B/C 消融评估（未通过 `>= +2` 中位数门槛即精简或删除）。

| 技能 | 适用阶段 | 职责边界 |
|---|---|---|
| `workflow-conductor` | 全生命周期（`#45`） | L0 认知路由与 `<=3%` 冷启动上下文守卫，基于 `status --next --json` 推进非 Gate 阶段与 200h+ 漂移恢复 |
| `spec-capsule` | 阶段 1–4（Gate1 前） | `01-decisions`、`02-prd`（`REQ-*` 引用与红队假设证伪）、`03-stories` 与 `04-contract`（AC + Write Scope + `todo plan`） |
| `tdd-anti-entropy` | 阶段 5（实现） | `todo claim` 持锁下的 `node:test` + `createHermeticRepo()` 红绿重构与 `delete-first` 清理 |
| `systematic-debugging` | 管线 B（Issue 修复） | 根因排查、`tests/unit/issues/issue-<id>.test.js` 先红后绿、R0/R1/R2 影响分级 |
| `verification-harness` | 阶段 6（实证） | 五维表面驱动（`Surface/Run/Drive/Observe/Isolate`）、`VerifyTree L1` Proof（`specs/archive/verification-harness/proofs/`）与三类故障归因 |
| `code-review` | 阶段 7（审查） | 跨边界不变量反证、`LoopX 2.4.2` 四键 `Reviewer:` 契约、`ADR-0031` 同 `HEAD` 收据投影与 carryover 裁决 |
| `open-code-review` | 选配扫描 | `--with-ocr` 多代理辅助静态/语义扫描（非默认阻塞） |
