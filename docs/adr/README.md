# ADR

产品行为的增量只放这里。一份 ADR 修订 [产品 PRD](../prd/loopx-workflow.md) 里的 `REQ-*`；若命令、失败条件或不变量变了，同时修订 [详细设计](../design/loopx-workflow-design.md)。

Feature 胶囊的 `01-decisions.md` 只记录该胶囊怎么实现，并链接到相关 ADR。不要在胶囊里新写一套产品决策。

## 编号

`NNNN-短横线标题.md`，四位递增。`0001` 已用于确立本文档体系。

## 模板

```markdown
# ADR-NNNN：标题

- **状态**：Proposed | Accepted | Superseded by ADR-MMMM
- **日期**：2026-12-01

## 背景

什么产品行为对不上现有 REQ，或现有 REQ 的哪条假设失败了。

## 决策

选了什么。

## 否决

否决了什么，为什么不再加一条平行路径。

## 修订

- PRD：改或新增哪些 `REQ-*`；哪条句子删除
- 设计：改了哪一节；没有则写「不改设计」
- 退役：哪份旧说明作废

## 不做什么

本决策明确不实现的邻近能力。
```

Accepted 之前，不要把对应行为写进契约并开始实现。模板中的状态与日期为填空示例，落笔时替换为实际值。

## 已落库 ADR 索引（全量，`scripts/lint-runner.js` 机械校验双向一致）

| 编号 | 文件 | 标题 | 状态 |
|------|------|------|------|
| 0001 | [0001-product-source-of-truth.md](0001-product-source-of-truth.md) | 产品正文与增量决策 | Accepted |
| 0002 | [0002-merge-compensation.md](0002-merge-compensation.md) | 合入后的补偿与全局退役 | Accepted |
| 0003 | [0003-approve-doctor-sync.md](0003-approve-doctor-sync.md) | 审批、体检与全局同步的失败边界 | Accepted |
| 0004 | [0004-check-goal-identity.md](0004-check-goal-identity.md) | check 的 Goal 身份与契约门禁 | Accepted |
| 0005 | [0005-quality-scan-pr-body.md](0005-quality-scan-pr-body.md) | 质量扫描范围与 PR 正文真实性 | Accepted |
| 0006 | [0006-document-code-change-governance.md](0006-document-code-change-governance.md) | 文档分级与代码生命周期双轨治理 | Accepted |
| 0007 | [0007-environment-governance.md](0007-environment-governance.md) | 控制面路由统一、运行时工件隔离与 GitHub API 预算基线 | Accepted |
| 0008 | [0008-application-orchestration-layer.md](0008-application-orchestration-layer.md) | 应用编排层定位与权威边界 | Accepted |
| 0009 | [0009-specification-authorization.md](0009-specification-authorization.md) | Gate 1 规格授权 | Accepted |
| 0010 | [0010-command-contracts-and-execution-protocol.md](0010-command-contracts-and-execution-protocol.md) | 命令体系与场景操作契约 | Accepted |
| 0011 | [0011-evidence-traceability-and-quality.md](0011-evidence-traceability-and-quality.md) | 证据契约、追溯与质量裁决 | Accepted |
| 0012 | [0012-delivery-authorization-and-recovery.md](0012-delivery-authorization-and-recovery.md) | 交付授权、决策面与跨系统恢复 | Accepted |
| 0013 | [0013-align-review-architecture-with-loopx-philosophy.md](0013-align-review-architecture-with-loopx-philosophy.md) | 审查管线回归 LoopX 原生文件契约与两阶段解耦 | Accepted |
| 0014 | [0014-temp-artifact-path-remediation-and-history-sanitization.md](0014-temp-artifact-path-remediation-and-history-sanitization.md) | 临时工件与路径映射治理及历史凭据净化 | Accepted |
| 0015 | [0015-todo-managed-execution-and-capability-probe.md](0015-todo-managed-execution-and-capability-probe.md) | 受管 Todo 执行委托与三层能力探针 | Accepted |
| 0016 | [0016-todo-sync-and-write-scope-boundary.md](0016-todo-sync-and-write-scope-boundary.md) | 独立 todo sync 与双层写范围边界 | Accepted |
| 0017 | [0017-review-pipeline-reliability.md](0017-review-pipeline-reliability.md) | 审查管线可靠性、复用边界与原生能力消费 | Accepted |
| 0018 | [0018-gate1-github-signed-authorization.md](0018-gate1-github-signed-authorization.md) | Gate1 授权通道与 GitHub 评论签名（被 ADR-0019 取代） | Superseded by ADR-0019 |
| 0019 | [0019-gate-signature-via-github.md](0019-gate-signature-via-github.md) | Gate 授权签名面迁移到 GitHub | Accepted |
| 0020 | [0020-authorization-mode-switch.md](0020-authorization-mode-switch.md) | 授权模式切换命令与授权纪元失效 | Accepted |
| 0021 | [0021-gate2-rebind-patch-id.md](0021-gate2-rebind-patch-id.md) | Gate2 授权复用：`gate2_rebind=patch_id` 的纯 base 前进安全边界 | Accepted |
| 0022 | [0022-merge-verify-change-quality-receipt.md](0022-merge-verify-change-quality-receipt.md) | 合入前核验 change-quality 严格收据（覆盖全部可解析 Goal 的 PR） | Accepted |
| 0023 | [0023-issue-impact-levels-and-fix-delivery.md](0023-issue-impact-levels-and-fix-delivery.md) | Issue 修复的影响分级与交付检查 | Accepted |
| 0024 | [0024-resolve-runtime-registry-from-loopx.md](0024-resolve-runtime-registry-from-loopx.md) | 本地 registry 缺失时向 LoopX 解析运行时 registry | Accepted |
| 0025 | [0025-gate1-decisions-checkpoint-not-a-precondition.md](0025-gate1-decisions-checkpoint-not-a-precondition.md) | Gate1 决策落款不再作为 `approve` 的前置 | Accepted |
| 0026 | [0026-review-governance.md](0026-review-governance.md) | 审查治理：文档静态分流、上轮继承、单在途主题与三轮上限 | Accepted |
| 0027 | [0027-canonical-project-registry-for-linked-worktrees.md](0027-canonical-project-registry-for-linked-worktrees.md) | linked worktree 绑定 canonical 项目 registry | Accepted |
| 0028 | [0028-async-review-execution.md](0028-async-review-execution.md) | 审查管线异步执行（后台作业、状态机、完成标记） | Accepted |
| 0029 | [0029-proof-field-list-additive.md](0029-proof-field-list-additive.md) | Proof 字段清单为增量开放——新增证据字段不触发契约重签 | Accepted |
| 0030 | [0030-feature-object-model-and-multi-pr-delivery.md](0030-feature-object-model-and-multi-pr-delivery.md) | Feature 对象模型与多 PR 交付生命周期 | Accepted |
| 0031 | [0031-review-evidence-projection.md](0031-review-evidence-projection.md) | 审查四门禁改为投影同一 head 的收据 | Accepted |
| 0032 | [0032-empirical-context-governance-and-skill-topology.md](0032-empirical-context-governance-and-skill-topology.md) | 实证上下文治理、机械门禁下沉与原生技能拓扑收敛 | Accepted |
| 0034 | [0034-acceptable-tree-and-thin-review-adapter.md](0034-acceptable-tree-and-thin-review-adapter.md) | VerifyTree 分层验证与薄宿主 Review 适配器（V1.2.1 修订） | Accepted |
| 0035 | [0035-slimming-guardrails-and-retirement.md](0035-slimming-guardrails-and-retirement.md) | 精简硬化护栏、ADR 生命周期收敛与三条退役边界 | Accepted |
