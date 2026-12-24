# ADR 0040：LoopX 2.x 小版本升级无感化（兼容区间、schema 协商与薄适配层）

- **状态**：Proposed（待 Owner 在本 PR 当前 head 发布含 `adr-accepted: <本 ADR 完整路径>` 与 `head=<最新 40 位 oid>` 的授权评论并确认 Accepted 后生效；在此之前行为变更仅存在于 PR 分支，不进入 main，作者自写状态不构成授权）
- **日期**：2026-12-24
- **关联**：[ADR-0010](0010-command-contracts-and-execution-protocol.md)（命令契约与三层能力探针）、ADR 0039（2.4.4 锚点与 revision 28 证据契约）、[ADR-0034](0034-acceptable-tree-and-thin-review-adapter.md)（薄适配边界）、[ADR-0035](0035-slimming-guardrails-and-retirement.md)（精简棘轮）
- **需求锚点**：`REQ-CAPABILITY-1`、`REQ-AVAIL-1`、`REQ-ISSUE-PIPELINE-1`
- **关联设计**：[详细设计](../design/loopx-workflow-design.md) §3.1（上游契约锚点与三层能力探针矩阵）

## 背景

LoopX 2.x 小版本（补丁/次要版本）升级会新增可选字段、调整输出细节或扩展 2.x 版本号。旧实现对精确补丁号（`2.3.0 / 2.4.4`）做白名单，并把 `issue-fix feasibility`、`pr-review --check-merge-readiness` 的成功/错误包裸解析散落在核心 workflow 中，导致正常小版本升级出现无谓告警或必须逐版本改核心代码。

## 决策

1. **兼容区间替代精确补丁号**：能力探针第 3 层使用 `ANCHOR.compatibleRange = '>=2.3.0 <3.0.0'`（金丝雀实测锚点仍为 `2.4.4`），由 `ANCHOR.allows(version)` 做数值化区间判定；`prove-surface` 版本就绪判定、`doctor` 文案与能力矩阵缓存键统一使用兼容区间。区间内任意 `2.x` 版本不输出软提示；区间外版本仅输出软提示，不阻断第 1/2 层已通过的命令。
2. **运行时能力探测/schema 协商**：保留三层探针与未知 `schema_version` Fail-Closed（含协商子节 `decision.schema_version` / `readiness_observation.schema_version` 存在时的白名单校验）；在字段契约上区分稳定核心字段与可选附加字段。新增顶层或协商子节（`decision`、`readiness_observation`）的可选/附加字段返回 `schema_additive` advisory（不阻断核心业务）；核心字段缺失/类型不符仍 Fail-Closed。`goal-acceptance.verify`、`issue-fix.feasibility`、`pr-review.merge-readiness` 使用协商式字段契约。
3. **底层输出差异收口薄适配层**：`lib/adapters/loopx.js` 统一完成噪音前缀容错解析、协商契约校验与 advisory 透传；核心 workflow 只消费稳定核心字段（`decision.route`、`ready`、`blocking_reasons` 等），移除核心层裸 JSON 解析/字段猜测；`close` 读取 Goal 必需 Todo 列表失败或契约失配时不再写空 `{"todos":[]}` 继续评估，而是 Fail-Closed 保持 Goal 活跃并输出重跑指令。

## 否决

- 不放宽未知 `schema_version` 或缺失核心字段的 Fail-Closed 边界。
- 不保留精确补丁号白名单的并行判定路径（delete-first）。
- 不在核心 workflow 中继续新增按版本号猜测内部字段的分支。

## 修订

- PRD：更新 `REQ-CAPABILITY-1`（兼容区间、schema 协商与薄适配层）、`REQ-AVAIL-1`（兼容基线区间表述）与 `REQ-FEATURE-FINAL-ACCEPTANCE-1`（`close` 读取 Todo 失败 Fail-Closed）。
- 设计：更新 §3.1 上游锚点、第 2/3 层说明与协商契约边界，以及 `close` 行为边界。
- 退役：移除精确补丁号兼容数组作为复杂度判定依据；历史 ADR 保留当时决策记录。

## 不做什么

- 不修改 `package.json` 版本或发布产物，不改变 Gate1/Gate2 授权与 `loopx-flow merge` 合入路径。
- 不改变能力探针三层结构与 BLOCK/WARN 分级。
