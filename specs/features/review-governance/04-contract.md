# Feature Contract & Tasks: review-governance

- **Contract-Status**: DRAFT (Pending Approval)
- **Feature Branch**: feature/review-governance
- **LoopX Goal**: review-governance-goal
- **References**: `REQ-DOCS-DELIVERY-1`、`REQ-REVIEW-3`、`REQ-REVIEW-4`、`REQ-PR-TOPIC-1`、ADR-0026

## 1. 契约冻结 (TypeScript Interfaces & Invariants)
```typescript
export type Impact = 'R0' | 'R1' | 'R2';
export type Severity = 'P0' | 'P1' | 'P2' | 'P3';
export type CarryStatus = 'fixed' | 'reproducible' | 'obsolete';

export interface ReviewFinding {
  id: string;
  severity: Severity;
  file: string;
  line: number | null;
  summary: string;
  status?: CarryStatus;
  evidence?: string;
}

export interface ReviewFindingsMarker {
  schema_version: 'loopx_review_findings_v1';
  pr: number;
  head: string;
  verdict: 'APPROVE' | 'REQUEST_CHANGES';
  findings: ReviewFinding[]; // 仅 P0-P2；P3 在 p3
  p3: ReviewFinding[];
}

export interface ReviewReportRef {
  head: string;
  verdict: 'APPROVE' | 'REQUEST_CHANGES';
  findings: ReviewFinding[];
}

export interface DocsStaticCheck {
  id: 'adr_metadata' | 'cross_refs' | 'markdown';
  status: 'pass' | 'fail';
  detail: string;
}

export interface DocsStaticResult {
  ok: boolean;
  scope: string[];
  checks: DocsStaticCheck[];
  errors: string[];
}

export interface ReviewSummary {
  pr: number;
  head: string;
  rounds: number;
  blockers: ReviewFinding[];
  body: string;
  conclusion: 'gate2_ready' | 'blocked';
}

export interface TopicMarker {
  schema_version: 'loopx_topic_v1';
  roots: string[];
  stack_parent: number | null;
}

export interface TopicConflict {
  conflict: boolean;
  with: number[];
  shared: string[];
}

export function classifyChangedFiles(files: string[]): { docsOnly: boolean; roots: string[] };
export function detectTopicConflict(
  candidate: TopicMarker,
  open: Array<{ pr: number; marker: TopicMarker | null }>,
): TopicConflict;
export function parseFindingsMarker(body: string): ReviewFindingsMarker | null;
export function buildFindingsMarker(marker: ReviewFindingsMarker): string;
export function countReviewRounds(commentBodies: string[], pr: number): number;
export function buildSummary(input: {
  pr: number;
  head: string;
  reports: ReviewReportRef[];
  evidence: string[];
}): { ok: boolean; body: string; blockers: ReviewFinding[] };
```

### 不变量
- `docsOnly` 当且仅当文件集非空且每个文件匹配 `^(docs|specs)/.*\.md$`；`AGENTS.md`/`README.md`/`skills/**` 永不算 docs-only。
- P3 永不进入 `findings`、永不进入 carryover、永不改变 verdict；仅在 summary 的“非阻塞建议”出现。
- 轮次 = 不同 head 的 `loopx-flow:review:<pr>@<head>` 标记数；`docs-static` 与 `review-summary` 标记不计轮。
- 第 4 轮模型复审一律退出码 2；`--summary` 是唯一出口。
- 复审 ≥2 轮时，`merge` 要求当前 head 的 APPROVE 报告或 summary 标记；summary 有未闭环 P0–P2 时拒绝发布。
- 同主题冲突 = 主题键相同（同一 capsule / 同一 ADR / 同一 Issue / 同一产品根组合）；纯 `cli`/`skill` 文件重叠只作提示。

## 2. AC 矩阵

| AC | 需求 | Story | 验证 |
|---|---|---|---|
| AC-1 | 纯 docs/specs PR 不调用模型，发布 `docs-static` 标记 | Story-1 | `tests/unit/docs-static-check.test.js` |
| AC-2 | `AGENTS.md` 变更不被判 docs-only | Story-1 | `tests/unit/review-governance.test.js`、`tests/unit/review-governance-cli.test.js` |
| AC-3 | 静态三项失败时非 0 且不发布标记 | Story-1 | `tests/unit/docs-static-check.test.js` |
| AC-4 | `merge` 接受 docs-static 标记，拒绝“静态标记 + 代码文件” | Story-1 | partial：现有 merge 套件覆盖 review 标记通道；docs-static 分支待补专用用例 |
| AC-5 | 第 2 轮自动继承上轮 P0–P2；P3 不继承 | Story-2 | `tests/unit/review-governance.test.js`（纯逻辑）；`authentic-review` 集成待补 |
| AC-6 | 有上轮报告但无 findings 证据时非 0 | Story-2 | partial：逻辑已实现；空 findings 继续的集成用例待补 |
| AC-7 | P3-only verdict 为 APPROVE 且不产生新轮 | Story-2 | `tests/unit/review-governance.test.js`（P3 分离/汇总）；`authentic-review` 集成待补 |
| AC-8 | 第 4 次 review 非 0，提示 `--summary` | Story-3 | `tests/unit/review-governance-cli.test.js` |
| AC-9 | summary 覆盖每轮 head；未闭环 P0–P2 时拒绝发布 | Story-3 | `tests/unit/review-governance.test.js` |
| AC-10 | ≥2 轮时 merge 要求 APPROVE 或 summary | Story-3 | partial：`review_gate_ok` 已实现；summary 分支待补专用 merge 用例 |
| AC-11 | 同一 capsule/ADR 主题时 pr create 非 0；不同 ADR 不误伤 | Story-4 | `tests/unit/review-governance-cli.test.js` |
| AC-12 | `--stack-on` 仅祖先提交放行；`supersede` 仅同作者 | Story-4 | partial：主题键与祖先校验有 CLI 用例；`supersede` 同作者校验待补 |

### Deferred verification（本 PR 明确保留）
- AC-4/AC-10 的 docs-static 与 summary 分支：需要 mock `gh pr view --json comments/files` + merge 的最小夹具，下一增量补 `tests/unit/merge-review-gate.test.js`。
- AC-5/AC-6/AC-7 的 `authentic-review.js` 集成：需要真实模型输出夹具；当前只覆盖纯逻辑与标记编解码。
- AC-12 的 `pr supersede` 同作者校验：需要 mock `gh api user` 与 `gh pr view --json author`。

## 3. Scope
- **in scope**：`bin/loopx-flow` 的 review/pr/merge/doctor 编排；`lib/review-governance.js`；`scripts/docs-static-check.js`；`skills/code-review/scripts/authentic-review.js` 的 findings 标记、carryover、P3、轮次硬门禁；ADR-0026、PRD、design、AGENTS.md；配置 `review.max_rounds`。
- **out of scope**：不改 LoopX 原生 `pr-review` 的 verdict policy 与服务端规则；不改 Gate1/Gate2 授权主体；不自动关闭他人 PR；不做语义级文档事实核查（由 summary 账本 + 人工 Gate2 承担）。

## 4. Verification Plan
- `npm run typecheck && npm run lint && npm run build && npm run test`
- `loopx-flow check --goal-id review-governance-goal`
- 手工：`loopx-flow review <docs-pr>` 只产生静态报告；第 4 轮返回 2；同主题第二 PR 被阻断。

## 5. 依赖顺序
1. `lib/review-governance.js` + 单测（纯函数，无 IO）
2. `scripts/docs-static-check.js` + 单测
3. `bin/loopx-flow` review 分流 / 轮次 / summary / merge 门禁
4. `bin/loopx-flow` pr topic guard / supersede
5. `authentic-review.js` findings 标记 / carryover / P3 / 第 4 轮拒绝
6. ADR/PRD/design/AGENTS 回写与证据

## 2. 任务清单 (Tasks)
- [ ] 【 】t1: 契约冻结与 Gate1 审批
- [ ] 【 】t2: `lib/review-governance.js` 与单测
- [ ] 【 】t3: `scripts/docs-static-check.js` 与单测
- [ ] 【 】t4: `bin/loopx-flow` 四条命令接入
- [ ] 【 】t5: `authentic-review.js` 标记 / carryover / P3 / 轮次门禁
- [ ] 【 】t6: 文档回写、四门禁与严格收据
