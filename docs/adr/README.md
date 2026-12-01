# ADR

- **日期**：2026-12-01

产品行为的增量只放这里。一份 ADR 修订 [产品 PRD](../prd/loopx-workflow.md) 里的 `REQ-*`；若命令、失败条件或不变量变了，同时修订 [详细设计](../design/loopx-workflow-design.md)。

Feature 胶囊的 `01-decisions.md` 只记录该胶囊怎么实现，并链接到相关 ADR。不要在胶囊里新写一套产品决策。

## 编号

`NNNN-短横线标题.md`，四位递增。`0001` 已用于确立本文档体系。

## 模板

```markdown
# ADR-NNNN：标题

- **状态**：Proposed | Accepted | Superseded by ADR-MMMM
- **日期**：YYYY-MM-DD

## 背景

- **状态**：Proposed | Accepted | Superseded by ADR-MMMM
- **日期**：YYYY-MM-DD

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

Accepted 之前，不要把对应行为写进契约并开始实现。

## 已落库 ADR 索引（节选，非全量，由各 PR 增量追加）

| 编号 | 文件 | 标题 | 状态 |
|------|------|------|------|
| 0001 | [0001-product-source-of-truth.md](0001-product-source-of-truth.md) | 产品正文唯一与 Feature 胶囊边界 | Accepted |
| 0017 | [0017-async-review-execution.md](0017-async-review-execution.md) | 审查管线异步执行（后台作业、状态机、完成标记） | Accepted |
| 0016 | 预留 | `0016-todo-sync-and-write-scope-boundary.md` 由 W9 #47 预留，本仓未占用 | Reserved |

> 说明：本表仅为 TRE-156 落库校验所需的索引增量，遵循“文件名与编号必须是 0017，0016 不得占用”约束；其余 ADR 以 `docs/adr/*.md` 文件系统为准。

