# Feature Capsule: slimming-hardening

- **Feature Name**: `slimming-hardening`
- **Branch**: `feature/slimming-hardening`
- **LoopX Goal**: `slimming-hardening-goal`
- **Current Status**: `IN_PROGRESS (Stage 1~4 Spec Anchor)`
- **Contract Status**: `DRAFT (Pending Gate 1)`
- **Primary ADR**: [ADR-0035](../../../docs/adr/0035-slimming-guardrails-and-retirement.md)（Proposed）
- **Delivery Model**: 单 Feature 多 PR（[ADR-0030](../../../docs/adr/0030-feature-object-model-and-multi-pr-delivery.md)）；本 PR 仅承载 Spec Anchor

## PR 切片索引

| 顺序 | 切片 | 内容 | PR 角色 |
|---|---|---|---|
| 1 | Spec Anchor | ADR-0035、PRD/Design 修订、本胶囊 00~05 | `spec_anchor` |
| 2 | Wave 0 | L0 防回胖护栏（基线棘轮、`// shortcut:`、worktree/分支守卫、harness 快照与 pipefail）、ADR 归档 34→≤12 落地；新增代码 ≤500L | `slice` |
| 3 | Wave 1 | 壳/透传收敛；退役 `scripts/fast-fix-push.sh`，统一到 `loopx-flow issue` + `loopx-flow pr` | `slice` |
| 4 | Wave 2 | `prove` 面合一；退役 `prove:freshness` legacy 无入库 Proof 分支，只保留 `--verify-live` | `slice` |
| 5 | Wave 3-C1 | 审查合一切片 C1 | `slice` |
| 6 | Wave 3-C2 | 审查合一切片 C2 | `slice` |
| 7 | Wave 3-C3 | 审查合一切片 C3；退役 `--async/--status/--resume` 与 `.loopx/jobs/` | `slice` |
| 8 | 中期 Gate | Wave 0–3 结束 ≤23,000L（约 -30%）复核；安全/速度零退化后决定是否进入 Wave 4–6 | Gate 复核 |
| 9 | Wave 4–6（可选） | 仅在中期 Gate 放行后规划，最终目标 ≤16,330L（约 -50%） | 待定 |

## 过程文档索引

1. [01-decisions.md](01-decisions.md) — 本胶囊的实现取舍（链接 ADR-0035 / ADR-0030）
2. [02-prd.md](02-prd.md) — 本胶囊覆盖的 `REQ-*`
3. [03-stories.md](03-stories.md) — Story 拆解与 AC 关联
4. [04-contract.md](04-contract.md) — AC 矩阵、Scope、Write Scope、Verification、依赖与切片边界
5. [05-evidence.md](05-evidence.md) — Gate 1 后由实测填充
