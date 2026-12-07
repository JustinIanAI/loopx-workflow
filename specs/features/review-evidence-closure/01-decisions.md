# 架构决策备忘录: review-evidence-closure

- **Feature**: `review-evidence-closure`
- **LoopX Goal**: `review-evidence-closure-goal`
- **Branch**: `feature/review-evidence-closure`（基线 `aef3794`）
- **方案状态**: Proposed（待 Gate1 规格授权；落款 `APPROVED BY HUMAN` 由 `loopx-flow approve contract` 在人工授权通过后写入）
- **关联 Issue**: Refs #44 / TRE-82（W6 Stage5/P1）

## 1. 关联决策（产品级取舍的唯一正文）

本胶囊不立新 ADR。产品级取舍全部已在以下 Accepted ADR 中裁决，本文件只记录实现取舍并链接：

- [ADR-0011](../../../docs/adr/0011-evidence-traceability-and-quality.md) 决策 1-10：证据契约 16 字段、六状态、Oracle、Freshness 矩阵、六问、Failure semantics、evidence_refs 边界、数据落点映射；验收 T1-T6。
- [ADR-0012](../../../docs/adr/0012-delivery-authorization-and-recovery.md) 决策 4（Formal Review 发布通道）、决策 10（数据落点：Gate2 绑定 `commit_id==headRefOid`）。
- [ADR-0001](../../../docs/adr/0001-product-source-of-truth.md) 产品正文唯一：本胶囊不在 `02-prd.md` 另立需求。

## 2. 决策要点摘要

| # | 分歧 | 结论 | 理由 |
|---|---|---|---|
| D1 | respond 精确 head 缺失的行为 | `loadReviewResult` 要求 `head` 必填且精确匹配；缺失即抛错非 0，不再回退 `files[0]`；`head` 为空直接抛错（防 `exact=null → files[0]` 静默回退） | REQ-RESPOND-1 + ADR-0011 决策 8/T4：回退旧 artifact 伪造当前 head 的审查结论 |
| D2 | Formal Review 发布通道 | `gh api repos/{owner}/{repo}/pulls/{pr}/reviews` 发布，`event` 依 verdict：APPROVE→`COMMENT`、REQUEST_CHANGES→`REQUEST_CHANGES`；正文含 `reviewCommentMarker` 与五段模板 + `English verdict`；`delete-first` 退役 `gh pr comment` issue-comment 路径与 `REVIEW_UPSERT_PUBLISH` 开关 | ADR-0012 决策 4/10：Gate2 只认 formal review 的 `commit_id==headRefOid`；issue-comment 不产生可核验绑定 |
| D3 | 证据契约补齐范围 | `ingest` 补齐 16 字段列（Evidence Ref/Type/REQ/Story/AC/Test/Goal/Contract SHA/Commit/Diff Fingerprint/Status/Oracle/Scope/Real-vs-Mock/Freshness/Linked Receipt）与六状态；Freshness 矩阵写入（纯 docs 不失效；package*.json blob 使 Test 行失效）；`evidence_refs` 过滤运行态工件；`REQ-TRACE-3` 分级校验（Todo 无 Story、Test 无 AC → WARN；Receipt 指纹不一致 → 阻断） | REQ-EVIDENCE-1/FRESH-1/TRACE-3；现有 ingest 已有六状态映射（passed/failed/skipped），缺列与交叉校验 |
| D4 | buildBody 六问与模板退役 | 六问 Q1-Q6 全部来自真实数据源（胶囊 `00-INDEX/02-prd/04-contract` + `git rev-parse HEAD` + 真实 diff + 05-evidence 矩阵），缺段 `NOT_PROVIDED`；矩阵 `Real-vs-Mock` 列三态（投影/追加/回落）；`.github/PULL_REQUEST_TEMPLATE.md` 退役手填表只留生成正文说明；`docs/QUICKSTART.md` 改 `loopx-flow pr create` | REQ-PR-BODY-1 + ADR-0011 决策 7；已有 `pr-six-questions` 草案胶囊实现取舍并入本胶囊，避免第二份规格 |
| D5 | 串行 Slice 顺序 | S1（respond）→ S2（Formal Review）→ S3（证据契约）→ S4（六问+模板），同文件只顺序改一个范围；单 PR 顺序落地，冲突面为零 | 4 范围共改 `authentic-review.js`，并行必冲突；串行 Slice 共享同一 Goal，每个 Story 独立可测 |
| D6 | 被否决：Formal Review 保留 issue-comment 兜底 | 否决 | ADR-0012 退役条目明确删除 issue-comment-only 审查发布；留兜底等于保留第二权威通道 |

## 3. 承重假设

- A1：`gh api repos/.../pulls/<pr>/reviews` 在本仓库的 `gh` 认证下可发布 COMMENT/REQUEST_CHANGES（已用 `--inject-review` 路径验证过同 API 可达性）。
- A2：`.github/PULL_REQUEST_TEMPLATE.md` 的 8 项表只被 `tests/unit/pipeline-pr.test.js` 与人工审批引用，无其他脚本依赖其内容。
- A3：`05-evidence.md` 验证矩阵节标题为 `### 验证矩阵`（现码既有约定）；S4 的投影逻辑依赖段标题稳定，S3 不改变节标题。
- A4：`bin/loopx-flow` 的 `review` 子命令调用 `authentic-review.js` 的参数面不变，仅发布实现内部变更；`respond` 调用 `respond-report.js` 的 CLI 面不变。

## 4. 风险

- R1（P1）：Formal Review API 返回结构与现有 `publishReviewCommentUpsert` 调用方期望不同；`persistReviewArtifact` 的 `published` 字段语义需同步，S2 须先查调用方再改。
- R2（P2）：在途 PR #177（`feat/adr-0031-review-evidence-projection`）同改 `authentic-review.js` 的 evidence 投影段；串行落地时后提交者解决冲突。
- R3（P2）：`buildBody` 六问新增输出可能破坏 `tests/unit/pipeline-pr.test.js` 的正文断言；S4 须迁移断言到新正文而非删除。
- R4（P1）：范围 3 的 Freshness 矩阵与范围 4 的矩阵投影耦合（S3 改矩阵格式 → S4 的三态逻辑失效）；S3 须在 S4 之前冻结矩阵列约定。
