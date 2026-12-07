# Feature Contract & Tasks: review-evidence-closure

- **Contract-Status**: DRAFT (Pending Approval)
- **Feature**: review-evidence-closure
- **Feature Branch**: feature/review-evidence-closure
- **LoopX Goal**: review-evidence-closure-goal

## 1. 契约冻结 (TypeScript Interfaces & Invariants)

```typescript
// ---------- S1: respond-report loadReviewResult ----------
export interface LoadReviewResultResult {
  artifactPath: string;
  artifact: unknown;
}
// 行为：head 必填且精确匹配 `<pr>@<head>.json`；缺失即抛错非 0，不再回退 files[0]
// INV-R1: head 为空 → 抛错（禁止 exact=null → files[0] 静默回退）
// INV-R2: 精确文件不存在 → 抛错“精确 head 审查产物缺失，请先执行 loopx-flow review <pr>”

// ---------- S2: authentic-review Formal Review 发布 ----------
export interface PublishReviewOptions {
  repo: string;
  pr: number;
  headOid: string;
  body: string;
  verdict: 'APPROVE' | 'REQUEST_CHANGES';
}
// 行为：gh api repos/{repo}/pulls/{pr}/reviews，event = verdict==='APPROVE' ? 'COMMENT' : 'REQUEST_CHANGES'
// INV-P1: 正文含 reviewCommentMarker(pr, headOid) + English verdict 行
// INV-P2: gh pr comment（issue-comment）路径与 REVIEW_UPSERT_PUBLISH 开关 delete-first 退役，零残留
// INV-P3: 绝不生成 author-owned 批准标题（event 只能 COMMENT / REQUEST_CHANGES）

// ---------- S3: ingest 证据契约 ----------
export type EvidenceStatus = 'passed' | 'failed' | 'blocked' | 'not_run' | 'not_applicable' | 'deferred';
export interface EvidenceRow {
  evidenceRef: string;  // 既有 REQ/Story/AC/Test 拼接，不新开 EVID-01
  type: string;
  req: string;
  story: string;
  ac: string;
  test: string;
  goal: string;
  contractSha: string;
  commit: string;
  diffFingerprint: string;
  status: EvidenceStatus;
  oracle: string;       // 可复跑命令 / 独立断言
  scope: string;
  realVsMock: 'real' | 'mock';
  freshness: string;    // scope_fingerprint / headRefOid / contract_revision 对齐说明
  linkedReceipt: string;
}
// INV-E1: ingest 只消费 check 退出码；缺结果拒绝写 passed（可写 failed/not_run）
// INV-E2: 四门禁不得标 not_applicable；not_applicable 只留 05-evidence，不进入 LoopX validation
// INV-E3: LoopX validation 只映射 passed/failed/skipped（not_run/blocked/deferred → skipped + required:true）
// INV-E4: Freshness：纯 docs diff 不使代码证据失效；package.json/package-lock.json blob 使 Test 行失效；04-contract.md 变化只走 Gate1 SHA
// INV-E5: evidence_refs 过滤运行态工件（.loopx/、.loopx/tmp 等）
// INV-E6: REQ-TRACE-3 分级：Todo 无 Story、Test 无 AC → WARN；Receipt 指纹不一致 → 阻断

// ---------- S4: buildBody 六问 ----------
export interface PrSixQuestions {
  readonly basis: string;         // Q1 依据哪个 Goal/REQ/ADR：00-INDEX.md + 02-prd.md，缺段 NOT_PROVIDED
  readonly gapClosed: string;     // Q2 关闭哪个缺口：02-prd.md 切片验收 Before -> After，缺段 NOT_PROVIDED
  readonly acStatus: string;      // Q3 AC 哪些满足：04-contract.md AC 矩阵，缺段 NOT_PROVIDED
  readonly realVsMock: string;    // Q4 真实入口 vs Mock：真实 diff + 门禁实测为 real；矩阵 mock 行为 mock
  readonly head: string;          // Q5 当前 Head：git rev-parse HEAD；取不到 NOT_PROVIDED
  readonly unverified: string;    // Q6 哪些未验证/后续：02-prd.md 非目标 + 增量边界
}
// INV-Q1: 六问每段只来自真实数据源或 NOT_PROVIDED；禁止静态「已通过」与固定映射
// INV-Q2: Q5 head 必须等于 git rev-parse HEAD
// INV-Q3: 05-evidence 矩阵已含 Real-vs-Mock 列时原样投影；不含则追加填 real；列数不齐或无矩阵回落实测四门禁
// INV-Q4: 既有四段正文、### 验证矩阵 标题、npm run 行保持兼容；新增六问位于验证矩阵之前
// INV-Q5: PR 模板不再含 8 项表、Fixes #、四门禁勾选；QUICKSTART 改 loopx-flow pr create
```

## 2. AC 矩阵 (Acceptance Criteria)

| Story | AC ID | Given / When / Then | REQ / ADR | Oracle（可复跑断言） |
|---|---|---|---|---|
| `Story-S1` | `AC-S1-1` | Given 精确 head 产物存在，When `loadReviewResult`，Then 返回该文件 | `REQ-RESPOND-1` | 返回的 artifactPath 以 `<head>.json` 结尾 |
| `Story-S1` | `AC-S1-2` | Given 精确 head 缺失，When 加载，Then 抛错非 0 + 含 `精确 head` 与 `loopx-flow review` | `REQ-RESPOND-1`、ADR-0011 T4 | 抛错信息正则 |
| `Story-S1` | `AC-S1-3` | Given `head` 为空，When 加载，Then 抛错非 0 | `REQ-RESPOND-1` | 抛错信息正则 |
| `Story-S2` | `AC-S2-1` | Given verdict=APPROVE，When 发布，Then mock gh 收到 `api repos/.../pulls/<pr>/reviews` + `event=COMMENT` | ADR-0012 决策 4 | mock gh 参数断言 |
| `Story-S2` | `AC-S2-2` | Given 任意，When 源文件扫描，Then 无 `gh pr comment` 与 `agent_comment_ok` 残留 | ADR-0012 退役条目 | `rg` 断言 |
| `Story-S2` | `AC-S2-3` | Given 发布正文，When 扫描，Then 含 `reviewCommentMarker` 与 `English verdict` | ADR-0012 T8 | 正则断言 |
| `Story-S3` | `AC-S3-1` | Given gate 夹具，When 写证据，Then 每行含 16 字段 | `REQ-EVIDENCE-1` | 列数/表头正则 |
| `Story-S3` | `AC-S3-2` | Given status=not_run，When 写证据，Then 该行仍为 not_run 不是 passed | `REQ-EVIDENCE-1`、ADR-0011 T3 | 行状态断言 |
| `Story-S3` | `AC-S3-3` | Given 纯 docs diff / package.json blob，When 判定 Freshness，Then 分别不失效 / Test 行失效 | `REQ-EVIDENCE-FRESH-1` | 判定函数断言 |
| `Story-S3` | `AC-S3-4` | Given 运行态工件 / TRACE 缺失，When 过滤/校验，Then 不入 refs / WARN 或阻断 | `REQ-TRACE-3` + ADR-0007 | 输出/退出码断言 |
| `Story-S4` | `AC-S4-1` | Given 完整胶囊夹具，When 生成正文，Then 含六问与 Goal/REQ/ADR，Q5 等于 HEAD | `REQ-PR-BODY-1`、ADR-0011 T6 | stdout 正则 + HEAD 相等 |
| `Story-S4` | `AC-S4-2` | Given 无胶囊，When 生成正文，Then 胶囊相关段 NOT_PROVIDED，退出 0 | `REQ-PR-BODY-1` | stdout 正则 + exit code |
| `Story-S4` | `AC-S4-3` | Given 矩阵三态差异，When 生成正文，Then 投影/追加/回落分别可观测 | `REQ-PR-BODY-1`、ADR-0011 决策 7 | 表头出现次数断言 |
| `Story-S4` | `AC-S4-4` | Given 模板与正文，When 扫描，Then 模板无 8 项/Fixes/勾选；正文含 结果锚定/before -> after/边界声明 | ADR-0011 决策 7 退役条目 | 文本断言 |

## 3. Scope

- **In Scope**: `skills/code-review/scripts/respond-report.js`、`skills/code-review/scripts/authentic-review.js`（发布 + buildBody）、`skills/code-review/scripts/ingest-to-loopx-quality.js`、`.github/PULL_REQUEST_TEMPLATE.md`、`docs/QUICKSTART.md` 及对应单测。
- **Out of Scope**: `docs/prd`、`docs/design`、`docs/adr` 正文；`bin/loopx-flow` 参数面；LoopX `change-quality` Receipt schema；SSH/GPG 签名；`docs/guides/reviewer-inspection-guide.md`（仅指向 PR 正文时引用，不改结构）。

## 4. Verification Plan

1. 红：各 Story 先加单测断言，`node --test` 对应文件 FAIL（本胶囊 4 个 AC 分别先红）。
2. 绿：实现后对应单测转绿。
3. 回归：`node --test tests/unit/pipeline-pr.test.js tests/unit/issue-pr-body.test.js tests/unit/ingest-gate-results.test.js tests/unit/respond-report.test.js tests/unit/authentic-review-pipeline.test.js`。
4. 四门禁：`npm run typecheck && npm run lint && npm run build && npm run test`。
5. 负向：无胶囊 → NOT_PROVIDED；列数不齐 → 回落实测；head 缺失 → 非 0；mock gh 断言 `gh pr comment` 次数 0。

## 5. 依赖顺序 (Dependency Order)

`Story-S1` → `Story-S2` → `Story-S3` → `Story-S4`（串行：同文件只改一个范围；S3 冻结矩阵列约定后 S4 才消费）。
