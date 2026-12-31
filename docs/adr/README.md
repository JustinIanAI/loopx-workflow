# ADR

产品行为的增量只放这里。一份 ADR 修订 [产品 PRD](../prd/loopx-workflow.md) 里的 `REQ-*`；若命令、失败条件或不变量变了，同时修订 [详细设计](../design/loopx-workflow-design.md)。

Feature 胶囊的 `01-decisions.md` 只记录该胶囊怎么实现，并链接到相关 ADR。不要在胶囊里新写一套产品决策。

## 编号

`NNNN-短横线标题.md`，四位递增。`0001` 已用于确立本文档体系。

## 模板

```markdown
# ADR-NNNN：标题

- **状态**：Proposed | Accepted | Absorbed by ADR-MMMM | Superseded by ADR-MMMM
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

## 生命周期

- **Active 热读索引（≤12 份）** 是默认阅读面；`docs/adr/` 顶层的每份 ADR 都必须在此登记。
- **Archive 归档索引** 只用于追溯；`docs/adr/archive/` 中的 ADR 状态必须是 `Absorbed`（结论被某份 Active ADR 完整吸收）或 `Superseded`（被后续 ADR 明确取代）。
- `scripts/lint-runner.js`、`scripts/docs-static-check.js`、`lib/infra/acceptance-rules.js` 与 `lib/workflows/doctor.js` 共同机械校验两份索引、`ADR-NNNN` 引用完整性与 Active 上限。

## Active 热读索引（10 份，`scripts/lint-runner.js` 机械校验双向一致）

| 编号 | 文件 | 标题 | 状态 |
|------|------|------|------|
| 0001 | [0001-product-source-of-truth.md](0001-product-source-of-truth.md) | 产品正文与增量决策 | Accepted |
| 0008 | [0008-application-orchestration-layer.md](0008-application-orchestration-layer.md) | 应用编排层定位与权威边界 | Accepted |
| 0010 | [0010-command-contracts-and-execution-protocol.md](0010-command-contracts-and-execution-protocol.md) | 命令体系与场景操作契约 | Accepted |
| 0013 | [0013-align-review-architecture-with-loopx-philosophy.md](0013-align-review-architecture-with-loopx-philosophy.md) | 审查管线回归 LoopX 原生文件契约与两阶段解耦 | Accepted |
| 0020 | [0020-authorization-mode-switch.md](0020-authorization-mode-switch.md) | 授权模式切换命令与授权纪元失效 | Accepted |
| 0026 | [0026-review-governance.md](0026-review-governance.md) | 审查治理：文档静态分流、上轮继承、单在途主题与三轮上限 | Accepted |
| 0030 | [0030-feature-object-model-and-multi-pr-delivery.md](0030-feature-object-model-and-multi-pr-delivery.md) | Feature 对象模型与多 PR 交付生命周期 | Accepted |
| 0034 | [0034-acceptable-tree-and-thin-review-adapter.md](0034-acceptable-tree-and-thin-review-adapter.md) | VerifyTree 分层验证与薄宿主 Review 适配器（V1.2.1 修订） | Accepted |
| 0035 | [0035-slimming-guardrails-and-retirement.md](0035-slimming-guardrails-and-retirement.md) | 精简硬化护栏、ADR 生命周期收敛与三条退役边界 | Accepted |
| 0036 | [0036-native-loopx-project-state-completeness.md](0036-native-loopx-project-state-completeness.md) | 项目级 LoopX 状态完整性：Goal 身份统一、原生 Todo/Gate 幂等投影与 Evidence artifact 回挂 | Accepted |

## Proposed 待决区（不计入 Active 上限 12 份）

| 编号 | 文件 | 标题 | 状态 |
|------|------|------|------|
| 0037 | <a href="ADR%2D0037-global-packaging-and-external-onboarding.md">任务指定的 Proposed ADR</a> | 标准可分发包与外部仓库安全接入 | Proposed |
| 0038 | <a href="ADR%2D0038-thin-shell-capability-adapter.md">薄接入壳与能力自适应适配契约</a> | 薄接入壳、能力协商、Polyfill 载体与仓库 pack 治理边界（Phase 0 Spec Anchor） | Proposed |
| 0039 | <a href="ADR%2D0039-loopx-2-4-4-anchor-and-rev28-evidence-contract.md">LoopX 2.4.4 锚点升级与 revision 28 证据契约</a> | 2.4.4 锚点、动作专属帮助签名与 effect_check 证据适配 | Proposed |
| 0040 | <a href="ADR%2D0040-loopx-2x-compatible-range-and-schema-negotiation.md">LoopX 2.x 小版本升级无感化</a> | 兼容区间、schema 协商与薄适配层 | Accepted |
| 0041 | <a href="ADR%2D0041-decouple-post-merge-capsule-archival.md">合入与终验解耦物理胶囊归档，废除收尾型 Archive PR</a> | 取消 merge/close 物理目录移动与 chore/archive-* 收尾 PR，改由权威状态判定交付闭环 | Accepted |

> 说明：Phase 0 历史时期 Active 热读索引曾为 12/12 满额，本区保留 `ADR-` 前缀文件登记。**Wave 0.4 已归档 `0021`/`0022`，当前 Active 为 10/12（已腾出 2 个名额供 `0037`/`0038` 转正）**；`0040` 已在 PR `#239` 获 Owner 接受并标为 `Accepted`，暂留本区仅等待 `NNNN-` 文件名迁移与合并入 `0038`。Gate1 接受 `0037`/`0038` 时由授权人签批转正。
>
> **Wave 0.4 Active `<=12` 收敛方案（待授权人 `adr-accepted:` 签批，本 PR 不擅自修改 ADR 状态）**：
> - 归档 `0021`（`Absorbed by ADR-0020`）与 `0022`（`Absorbed by ADR-0030`）腾出 2 个 Active 名额；**归档 `0022` 时须同步迁移既有 `0004` / `0005` 指向 `ADR-0022` 的吸收引用至 `ADR-0030`**；
> - 将 `0037`（并入 PR `#243` `required_status_checks` 与 PR `#244` `init --with-ci` 修订条款）与 `0038` 转正入 Active（稳守 12/12）；
> - `0039`（`2.4.4` 锚点）在 PR `#239` 合入后由 `0040`（`2.x` 兼容区间与 schema 协商）取代归档，`0040` 结论并入 `0038`；
> - 后续 Wave 2/3 增量优先修订 Active `0013` / `0026` / `0034`，不新立突破上限的 ADR。

## Archive 归档索引（25 份，仅追溯）

| 编号 | 文件 | 标题 | 状态 |
|------|------|------|------|
| 0002 | [archive/0002-merge-compensation.md](archive/0002-merge-compensation.md) | 合入后的补偿与全局退役 | Absorbed by ADR-0030 |
| 0003 | [archive/0003-approve-doctor-sync.md](archive/0003-approve-doctor-sync.md) | 审批、体检与全局同步的失败边界 | Absorbed by ADR-0010 |
| 0004 | [archive/0004-check-goal-identity.md](archive/0004-check-goal-identity.md) | check 的 Goal 身份与契约门禁 | Absorbed by ADR-0030 |
| 0005 | [archive/0005-quality-scan-pr-body.md](archive/0005-quality-scan-pr-body.md) | 质量扫描范围与 PR 正文真实性 | Absorbed by ADR-0030 |
| 0006 | [archive/0006-document-code-change-governance.md](archive/0006-document-code-change-governance.md) | 文档分级与代码生命周期双轨治理 | Absorbed by ADR-0001 |
| 0007 | [archive/0007-environment-governance.md](archive/0007-environment-governance.md) | 控制面路由统一、运行时工件隔离与 GitHub API 预算基线 | Absorbed by ADR-0010 |
| 0009 | [archive/0009-specification-authorization.md](archive/0009-specification-authorization.md) | Gate 1 规格授权 | Absorbed by ADR-0020 |
| 0011 | [archive/0011-evidence-traceability-and-quality.md](archive/0011-evidence-traceability-and-quality.md) | 证据契约、追溯与质量裁决 | Absorbed by ADR-0034 |
| 0012 | [archive/0012-delivery-authorization-and-recovery.md](archive/0012-delivery-authorization-and-recovery.md) | 交付授权、决策面与跨系统恢复 | Absorbed by ADR-0030 |
| 0014 | [archive/0014-temp-artifact-path-remediation-and-history-sanitization.md](archive/0014-temp-artifact-path-remediation-and-history-sanitization.md) | 临时工件与路径映射治理及历史凭据净化 | Absorbed by ADR-0010 |
| 0015 | [archive/0015-todo-managed-execution-and-capability-probe.md](archive/0015-todo-managed-execution-and-capability-probe.md) | 受管 Todo 执行委托与三层能力探针 | Absorbed by ADR-0030 |
| 0016 | [archive/0016-todo-sync-and-write-scope-boundary.md](archive/0016-todo-sync-and-write-scope-boundary.md) | 独立 todo sync 与双层写范围边界 | Superseded by ADR-0030 |
| 0017 | [archive/0017-review-pipeline-reliability.md](archive/0017-review-pipeline-reliability.md) | 审查管线可靠性、复用边界与原生能力消费 | Absorbed by ADR-0013 |
| 0018 | [archive/0018-gate1-github-signed-authorization.md](archive/0018-gate1-github-signed-authorization.md) | Gate1 授权通道与 GitHub 评论签名（被 ADR-0019 取代） | Superseded by ADR-0019 |
| 0019 | [archive/0019-gate-signature-via-github.md](archive/0019-gate-signature-via-github.md) | Gate 授权签名面迁移到 GitHub | Absorbed by ADR-0020 |
| 0021 | [archive/0021-gate2-rebind-patch-id.md](archive/0021-gate2-rebind-patch-id.md) | Gate2 授权复用：`gate2_rebind=patch_id` 的纯 base 前进安全边界 | Absorbed by ADR-0020 |
| 0022 | [archive/0022-merge-verify-change-quality-receipt.md](archive/0022-merge-verify-change-quality-receipt.md) | 合入前核验 change-quality 严格收据（覆盖全部可解析 Goal 的 PR） | Absorbed by ADR-0030 |
| 0023 | [archive/0023-issue-impact-levels-and-fix-delivery.md](archive/0023-issue-impact-levels-and-fix-delivery.md) | Issue 修复的影响分级与交付检查 | Absorbed by ADR-0010 |
| 0024 | [archive/0024-resolve-runtime-registry-from-loopx.md](archive/0024-resolve-runtime-registry-from-loopx.md) | 本地 registry 缺失时向 LoopX 解析运行时 registry | Absorbed by ADR-0010 |
| 0025 | [archive/0025-gate1-decisions-checkpoint-not-a-precondition.md](archive/0025-gate1-decisions-checkpoint-not-a-precondition.md) | Gate1 决策落款不再作为 `approve` 的前置 | Absorbed by ADR-0020 |
| 0027 | [archive/0027-canonical-project-registry-for-linked-worktrees.md](archive/0027-canonical-project-registry-for-linked-worktrees.md) | linked worktree 绑定 canonical 项目 registry | Absorbed by ADR-0008 |
| 0028 | [archive/0028-async-review-execution.md](archive/0028-async-review-execution.md) | 审查管线异步执行（后台作业、状态机、完成标记） | Superseded by ADR-0035 |
| 0029 | [archive/0029-proof-field-list-additive.md](archive/0029-proof-field-list-additive.md) | Proof 字段清单为增量开放——新增证据字段不触发契约重签 | Absorbed by ADR-0034 |
| 0031 | [archive/0031-review-evidence-projection.md](archive/0031-review-evidence-projection.md) | 审查四门禁改为投影同一 head 的收据 | Absorbed by ADR-0013 |
| 0032 | [archive/0032-empirical-context-governance-and-skill-topology.md](archive/0032-empirical-context-governance-and-skill-topology.md) | 实证上下文治理、机械门禁下沉与原生技能拓扑收敛 | Absorbed by ADR-0008 |

`0033` 为保留空号，无文件、不进入索引。
