# Feature Capsule: review-evidence-closure

- **Feature**: `review-evidence-closure`
- **Branch**: `feature/review-evidence-closure`（基线 `aef3794`）
- **LoopX Goal**: `review-evidence-closure-goal`
- **Current Status**: PENDING (Gate1 待授权；实现未开始)
- **Contract Status**: DRAFT (Pending Approval)
- **Product Basis**: [`REQ-QUALITY-1`、`REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-TRACE-3`、`REQ-RESPOND-1`、`REQ-PR-BODY-1`](../../../docs/prd/loopx-workflow.md)
- **Design Basis**: [ADR-0011](../../../docs/adr/0011-evidence-traceability-and-quality.md)、[ADR-0012](../../../docs/adr/0012-delivery-authorization-and-recovery.md)
- **ADR**: 无新增 ADR（行为由 Accepted ADR-0011/0012 裁决）
- **关联 Issue**: Refs #44（范围 1-4 / W6-1~W6-4）

## 1. 阶段进度

| 阶段 | 状态 | 产物 |
|---|---|---|
| 0 前置体检 | DONE | `./scripts/preflight-check.sh` rc=0 |
| 1 方案研讨 | DONE | `01-decisions.md` |
| 2 需求切片 | DONE | `02-prd.md`（只引用既有 `REQ-*`；承重假设已红队攻击） |
| 3 特性拆分 | DONE | `03-stories.md`（`Story-S1`–`Story-S4`） |
| 4 规格包 | DONE | `04-contract.md`（冻结候选；Gate1 前不改语义） |
| Gate1 规格授权 | PENDING | 等待人工 `approve contract review-evidence-closure` |
| 5 实现 | NOT STARTED | Gate1 前禁止写实现代码 |
| 6 门禁/证据 | NOT STARTED | — |
| 7 预集成/审查 | NOT STARTED | — |
| Gate2/8 合入 | NOT STARTED | — |

## 2. 文档索引

1. [01-decisions.md](01-decisions.md) — 本胶囊实现取舍，链接 ADR-0011/0012
2. [02-prd.md](02-prd.md) — 需求切片（`REQ-*` 切片验收 + 承重假设）
3. [03-stories.md](03-stories.md) — `Story-S1`–`Story-S4` 与执行表
4. [04-contract.md](04-contract.md) — TS 契约、不变量、AC 矩阵、验证计划
5. `05-evidence.md` — Gate1 后由 `check` 生成，当前不创建

## 3. 契约冻结摘要

- 当前 `04-contract.md` 未冻结；Gate1 授权后由 `approve contract` 锁定 SHA256 并写入 `user_gate` 授权记录。
