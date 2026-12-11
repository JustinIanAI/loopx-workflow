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

## 已落库 ADR 索引（节选，按需增量追加）

| 编号 | 文件 | 标题 | 状态 |
|------|------|------|------|
| 0001 | [0001-product-source-of-truth.md](0001-product-source-of-truth.md) | 产品正文唯一与 Feature 胶囊边界 | Accepted |
| 0016 | [0016-todo-sync-and-write-scope-boundary.md](0016-todo-sync-and-write-scope-boundary.md) | 独立 todo sync 与双层写范围边界 | Accepted |
| 0017 | [0017-review-pipeline-reliability.md](0017-review-pipeline-reliability.md) | 审查管线可靠性、复用边界与原生能力消费 | Proposed |
| 0028 | [0028-async-review-execution.md](0028-async-review-execution.md) | 审查管线异步执行（后台作业、状态机、完成标记） | Accepted |
| 0029 | [0029-proof-field-list-additive.md](0029-proof-field-list-additive.md) | Proof 字段清单为增量开放——新增证据字段不触发契约重签 | Accepted |
| 0031 | [0031-review-evidence-projection.md](0031-review-evidence-projection.md) | 审查四门禁改为投影同一 head 的收据 | Accepted |
| 0032 | [0032-empirical-context-governance-and-skill-topology.md](0032-empirical-context-governance-and-skill-topology.md) | 实证上下文治理、机械门禁下沉与原生技能拓扑收敛 | Accepted |
| 0033 | [0033-review-runtime-v2-and-verifytree-l2.md](0033-review-runtime-v2-and-verifytree-l2.md) | 审查运行时 V2 与 VerifyTree L2 剪枝不变量 | Accepted |
