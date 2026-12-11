# Feature Capsule: review-runtime-v2-verifytree-l2

> **特性描述**：补记 PR #193 已交付的 Review Runtime V2（跨进程预算、salvage 判据、owner.lock 原子认领）与 VerifyTree L2（tree_sha 剪枝不变量、Diff 降噪、收据防伪、review.profile），并将 ADR-0033 晋升为 Accepted
- **Feature Name**: `review-runtime-v2-verifytree-l2`
- **Branch**: `feat/kr4-batch1-review-v2-verifytree-l2`
- **LoopX Goal**: `review-runtime-v2-verifytree-l2-goal`
- **Current Status**: DRAFT（待 Gate1）
- **Contract Status**: DRAFT（待 Gate1 冻结）

## 过程文档索引

1. [01-decisions.md](01-decisions.md) - 阶段 1：本胶囊实现取舍（关联 ADR-0033 / ADR-0017 / ADR-0031 / ADR-0027）
2. [02-prd.md](02-prd.md) - 阶段 2：覆盖的 `REQ-REVIEW-2` 增补项 7/8 与承重假设
3. [03-stories.md](03-stories.md) - 阶段 3：Story-1..Story-9 与 AC
4. [04-contract.md](04-contract.md) - 阶段 4：接口、AC 矩阵、Verification Plan 与任务表

> 本胶囊是治理补记，零 `lib/**`、零 `tests/**` 源码改动；运行时证据见 PR #193 与 `specs/archive/verification-harness/proofs/`。
