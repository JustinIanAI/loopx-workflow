# Lean PRD: review-evidence-closure

> 本文件是本胶囊的需求切片，不另立产品正文。产品需求唯一来源：[docs/prd/loopx-workflow.md](../../../docs/prd/loopx-workflow.md)；本切片只引用既有 `REQ-*` 与 ADR。见 [ADR-0001](../../../docs/adr/0001-product-source-of-truth.md)。

- **Feature**: `review-evidence-closure`
- **Goal**: `review-evidence-closure-goal`
- **Branch**: `feature/review-evidence-closure`（基线 `aef3794`）
- **产品依据**: `REQ-QUALITY-1`、`REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-TRACE-3`、`REQ-RESPOND-1`、`REQ-PR-BODY-1`
- **设计依据**: [ADR-0011](../../../docs/adr/0011-evidence-traceability-and-quality.md)、[ADR-0012](../../../docs/adr/0012-delivery-authorization-and-recovery.md)
- **关联 Issue**: Refs #44（范围 1-4 / W6-1~W6-4；不单独关闭 Issue，W6 整体闭环后关闭）

## 1. 核心目标

把 ADR-0011/ADR-0012 决议的行为补进三处实现：`respond-report.js` 的精确 head fail-closed、`authentic-review.js` 的 Formal Review 发布通道与 `buildBody` 六问、`ingest-to-loopx-quality.js` 的证据契约与 Freshness 矩阵，使审查证据链（REQ→Story→AC→Contract→Test→Diff→Evidence→PR）可观测且不可伪造。

## 2. 覆盖的产品需求

| REQ | 本切片如何覆盖 | 切片验收 |
|---|---|---|
| `REQ-RESPOND-1` | `loadReviewResult` 精确 head 必填+匹配，缺失/回退非 0 | 正则断言抛错信息；mock 目录缺文件时退出码 ≠ 0 |
| ADR-0012 决策 4 | Formal Review 发布经 `pulls/<pr>/reviews`；退役 issue-comment 兜底 | mock `gh` 断言调用 `api` + `reviews`；`gh pr comment` 调用次数 = 0 |
| `REQ-EVIDENCE-1` | 16 字段证据行 + 六状态 + Oracle；缺结果拒写 passed | 证据文件 16 列全在；`not_run` 不变 `passed` 的负向用例 |
| `REQ-EVIDENCE-FRESH-1` | Freshness 矩阵写入：纯 docs 不失效，package*.json blob 使 Test 行失效 | diff 全 docs 时门禁行仍 `passed`；改 package.json 时 Test 行失效 |
| `REQ-TRACE-3` | Todo 无 Story、Test 无 AC → WARN；Receipt 指纹不一致 → 阻断 | 夹具缺 Story 行时 WARN 输出；指纹不齐时非 0 |
| `REQ-PR-BODY-1` | `buildBody` 六问 + `Real-vs-Mock` 列 + 模板退役 | 正则断言六问标题；缺胶囊 `NOT_PROVIDED`；模板无 8 项 |

## 3. 用户旅程

1. `dev-feature` 执行 `loopx-flow review <pr>` → `authentic-review.js` 发布 Formal Review（`pulls/<pr>/reviews`）→ GitHub PR 页面出现带 `reviewCommentMarker` 的五段报告，`merge` 可核验 `commit_id==headRefOid`。
2. `loopx-flow respond <pr>` 在精确 head 无产物时 Fail-Closed，提示重跑 `review`，不伪造当前 head 的回复。
3. `loopx-flow check` 经 `ingest` 写 `05-evidence.md` 16 字段证据行 + Freshness 矩阵，审批人在 PR 正文六问中看到每段的真实数据源或 `NOT_PROVIDED`。

## 4. 切片验收（可观察的 before → after）

| 场景 | Before | After |
|---|---|---|
| respond 精确 head 缺失 | 静默回退旧 artifact | 非 0 + 明确错误提示 |
| review 发布 | `gh pr comment` issue-comment | `gh api .../pulls/<pr>/reviews` formal review |
| 证据文件 | 现有门禁行（Oracle/Real-vs-Mock 等列不全） | 16 字段行 + Freshness + 六状态 |
| PR 正文 | 四段 + 三列矩阵 | 四段 + 六问 + 四列矩阵 |
| PR 模板 | 8 项手填表 + `Fixes #` | 只保留生成正文说明 |
| QUICKSTART | `gh pr create --fill` | `loopx-flow pr create` |

## 5. 承重假设与反驳矩阵（strategy-red-team）

| # | 假设 | Fails if | 最便宜测试 |
|---|---|---|---|
| A1 | Formal Review 可经 `gh api` 发布 | 403/网络隔离 | mock gh 成功/失败两种夹具 |
| A2 | 模板 8 项无脚本依赖 | pipeline-pr 断言失败且无替代数据源 | 迁移断言到生成正文 |
| A3 | 矩阵节标题稳定 | S3 改标题 S4 投影失效 | S3 不改节标题；S4 三态回落实测 |
| A4 | CLI 参数面不变 | bin/loopx-flow 调用方参数不匹配 | 阶段 7 `review` 实跑一次确认 |

## 6. 非目标（Out of Scope）

- 不新增 ADR；不改变 Gate1/Gate2 授权主体、门禁数量、`user_gate` evidence 固定串。
- 不改变 `loopx change-quality` Receipt schema。
- 不实现 SSH/GPG 签名（ADR-0019 后续增强）。
- 不触及 `docs/prd`、`docs/design`、`docs/adr` 正文（仅引用）。

## 7. 价值主张

- **谁**：审批人（严君）。
- **为什么**：现在审查结论落在 issue-comment 上，Gate2 无法核验 `commit_id==head`；证据行缺字段，审批人无法判断一行证据是新鲜还是失效。
- **以前**：读 issue-comment + 手填 8 项表，凭感觉判断。
- **怎么做**：审查走 Formal Review，证据 16 字段 + Freshness 可比对，PR 正文六问每段标数据源。
- **之后**：Gate2 以 `commit_id==headRefOid` 机械核验；证据失效可追溯到 scope/head/依赖变更。
