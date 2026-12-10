# User Stories & Sizing: review-evidence-closure

- **Feature**: `review-evidence-closure`
- **Goal**: `review-evidence-closure-goal`
- **Branch**: `feature/review-evidence-closure`（基线 `aef3794`）
- **拆分原则**: 按可验证结果与权威边界拆分；不设 LOC 上限；每个 Story 独立可测；S1→S2→S3→S4 串行（同文件只顺序改一个范围）。
- **追溯**: `REQ-RESPOND-1`/`REQ-EVIDENCE-1`/`REQ-PR-BODY-1` → 本文件 Story → `04-contract.md` AC 矩阵 → Test → Evidence → PR。

## 1. Story 执行表（供人工排期；Gate1 机械校验读取本表）

| Story ID | 业务结果 | Required Write Scope | Depends On | Validation Command |
|---|---|---|---|---|
| `Story-S1` | `respond-report.js` 精确 head fail-closed | `skills/code-review/scripts/respond-report.js`, `tests/unit/respond-report.test.js` | — | `node --test tests/unit/respond-report.test.js` |
| `Story-S2` | Formal Review 发布通道 + 退役 issue-comment 兜底 | `skills/code-review/scripts/authentic-review.js`, `tests/unit/authentic-review-pipeline.test.js` | `Story-S1` | `node --test tests/unit/authentic-review-pipeline.test.js` |
| `Story-S3` | ingest 证据契约 16 字段 + Freshness + TRACE-3 分级 | `skills/code-review/scripts/ingest-to-loopx-quality.js`, `tests/unit/ingest-gate-results.test.js` | `Story-S2` | `node --test tests/unit/ingest-gate-results.test.js` |
| `Story-S4` | buildBody 六问 + Real-vs-Mock 列 + 模板/QUICKSTART 退役 | `skills/code-review/scripts/authentic-review.js`, `.github/PULL_REQUEST_TEMPLATE.md`, `docs/QUICKSTART.md`, `tests/unit/pr-six-questions.test.js`, `tests/unit/pipeline-pr.test.js` | `Story-S3` | `node --test tests/unit/pr-six-questions.test.js tests/unit/pipeline-pr.test.js` |

## 2. 3C + INVEST 故事明细

### Story-S1：respond 精确 head fail-closed

- **Card**: 作为审批人，我希望 `respond` 在当前 PR head 无对应审查产物时明确失败而不是拿旧产物回复，以便不把旧结论伪造成当前结论。
- **Conversation**: `loadReviewResult` 要求 `head` 必填；精确文件 `<pr>@<head>.json` 不存在即抛错非 0；不再用 `files[0]` 回退；`head` 为空直接抛错。
- **Confirmation**:
  - `AC-S1-1`：精确 head 存在时正常加载。
  - `AC-S1-2`：精确 head 缺失时非 0 + 错误信息含 `精确 head` 与 `loopx-flow review`。
  - `AC-S1-3`：`head` 为空时非 0，不回退。
- **INVEST**: Independent；Negotiable；Valuable；Estimable；Small；Testable。
- **剩余 gap**: 无。**下一 owner**: `dev-feature`。**独立可测性**: 临时目录夹具驱动 `loadReviewResult`。

### Story-S2：Formal Review 发布通道

- **Card**: 作为 Gate2，我希望审查结论以 Formal Review 发布到 PR 上，以便机械核验 `commit_id==headRefOid`。
- **Conversation**: `publishReview` 改走 `gh api repos/%s/pulls/%d/reviews`，`event` 依 verdict（APPROVE→`COMMENT`、REQUEST_CHANGES→`REQUEST_CHANGES`）；正文含 marker + 五段 + verdict；`delete-first` 退役 `gh pr comment` 路径与 `REVIEW_UPSERT_PUBLISH` 开关。
- **Confirmation**:
  - `AC-S2-1`：mock `gh` 断言调用 `api` + `reviews`。
  - `AC-S2-2`：`gh pr comment` 调用次数 = 0；`agent_comment_ok` 无残留。
  - `AC-S2-3`：正文含 `reviewCommentMarker` 与 `English verdict`。
- **INVEST**: Independent（只改发布函数）；Negotiable；Valuable；Estimable；Small；Testable。
- **剩余 gap**: 无。**下一 owner**: `dev-feature`。**独立可测性**: mock `gh` 断言参数。

### Story-S3：证据契约与 Freshness

- **Card**: 作为审批人，我希望每行证据带 16 字段与 Freshness 说明，以便判断证据是否仍然有效。
- **Conversation**: `ingest` 补齐 16 字段（Evidence Ref/Type/REQ/Story/AC/Test/Goal/Contract SHA/Commit/Diff Fingerprint/Status/Oracle/Scope/Real-vs-Mock/Freshness/Linked Receipt）；六状态 `passed/failed/blocked/not_run/not_applicable/deferred`；Freshness 矩阵（纯 docs 不失效；`package*.json` blob 使 Test 行失效）；`evidence_refs` 过滤运行态工件；`REQ-TRACE-3` 分级（Todo 无 Story、Test 无 AC → WARN；指纹不一致 → 阻断）。
- **Confirmation**:
  - `AC-S3-1`：证据行含 16 字段列。
  - `AC-S3-2`：`not_run/blocked/deferred` 不被写成 `passed`。
  - `AC-S3-3`：Freshness 矩阵两条失效规则可观测。
  - `AC-S3-4`：运行态工件不在 `evidence_refs`；TRACE-3 分级可观测。
- **INVEST**: Independent；Negotiable；Valuable；Estimable；Small；Testable。
- **剩余 gap**: 无。**下一 owner**: `dev-feature`。**独立可测性**: 夹具 gate 结果驱动 `buildEvidenceContent`。

### Story-S4：六问 + 模板退役

- **Card**: 作为审批人，我希望 PR 正文六问每段来自真实数据源，以便不靠手填表判断依据与边界。
- **Conversation**: `buildBody` 新增六问 Q1-Q6 与 `Real-vs-Mock` 列三态投影；`.github/PULL_REQUEST_TEMPLATE.md` 退役 8 项表只留生成说明；`docs/QUICKSTART.md` 改 `loopx-flow pr create`；`tests/unit/pipeline-pr.test.js` 的模板断言迁移到生成正文。
- **Confirmation**:
  - `AC-S4-1`：胶囊齐全时六问含 Goal/REQ/ADR/AC/Head，Head 等于 `git rev-parse HEAD`。
  - `AC-S4-2`：无胶囊时胶囊相关段 `NOT_PROVIDED`，退出 0。
  - `AC-S4-3`：矩阵 `Real-vs-Mock` 三态（投影/追加/回落）可观测。
  - `AC-S4-4`：模板无 `8 项`/`Fixes #`/`[ ]`；正文含 `结果锚定`/`before -> after`/`边界声明`。
- **INVEST**: Independent；Negotiable；Valuable；Estimable；Small；Testable。
- **剩余 gap**: 无。**下一 owner**: `dev-feature`。**独立可测性**: 临时目录夹具驱动 `--generate-pr-body`。
