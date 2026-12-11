# Contract: acceptable-tree-l0-l1

- **Contract-Status**: DRAFT (Pending Approval)
- **Feature Branch**: feature/acceptable-tree-l0-l1
- **LoopX Goal**: acceptable-tree-l0-l1-goal
- **References**: `REQ-EVIDENCE-FRESH-1`, `REQ-REVIEW-1`, `REQ-REVIEW-2`, `REQ-FAILCLOSED-1`, ADR-0034, ADR-0011, ADR-0031
- **Scope**: Wave 1A — ADR-0034 退役入库 Proof + 沙箱/控制面底座加速 + AcceptableTree L0/L1 快退门禁（不让 `authentic-review.js` 大改，不新建 `lib/review/*`）
- **Non-goals**: Component 4 薄宿主 Review 适配器、`#193@ef2316b` 可靠性内核移植、`authentic-review.js` 瘦身（Wave 1B）。

## AC 矩阵 (Acceptance Criteria)

| AC | Story | 验收标准 | 验证方式 |
|---|---|---|---|
| AC-1 | Story-1 | Git 索引零 tracked `cli-surface-proof.{json,md}`；`.gitignore` 含 `specs/**/proofs/cli-surface-proof.*` 防回流 | `git ls-files 'specs/**/proofs/cli-surface-proof.*'` 为空 |
| AC-2 | Story-1 | `docs/adr/0034-acceptable-tree-and-thin-review-adapter.md` 状态 `Accepted`，覆盖 D1–D4；ADR README 双向登记一致 | `npm run lint`（ADR 索引机械校验） |
| AC-3 | Story-1 | `Proof Freshness` Job 名保持不变，改为 `--verify-live --output-dir "$RUNNER_TEMP/cli-surface-proof"` | `.github/workflows/proof-freshness.yml` + `node scripts/prove-freshness.js --verify-live` exit 0 |
| AC-4 | Story-2 | `>1MB` 二进制+文本 diff 经临时 patch 文件 `git apply --binary` 成功，`hermetic-repo.js` 静态锁定不再把 diff 塞进 stdin | `node --test tests/unit/hermetic-large-diff.test.js` |
| AC-5 | Story-2 | 连续 5 轮 `--test-concurrency=4 tests/unit/verification-harness*.test.js` 实测 0 Flake | 5 轮 `node --test` 均 exit 0 |
| AC-6 | Story-2 | `run-unit-tests.mjs` 支持 `--tier quick|premerge|full` 与 `--from-git-diff`，全局并发槽位 `<=10` | `node --test tests/unit/run-unit-tests-*.test.js` |
| AC-7 | Story-2 | `loopx-flow doctor` 热命中 `<1.5s`，纯本地检查内聚为内存同步函数 | `/usr/bin/time -p ./bin/loopx-flow doctor` |
| AC-8 | Story-3 | `lib/domain/acceptable-tree.js` 构造器硬校验 `checker`/`input_refs`/`output_refs` 两两无交集，实现六态投影与测试反向映射 | `node --test tests/unit/acceptable-tree.test.js` |
| AC-9 | Story-3 | `pre-review-check.js` `<2s` 聚合 L0/L1 违规并支持双源门禁凭据与 `--allow-unverified-gates` | `node --test tests/unit/pre-review-check.test.js` |
| AC-10 | Story-3 | `check` 未命中缓存时 `typecheck+lint+build` 并行，任一失败短路 `test`；纯文档改动命中缓存 `0ms` | `node --test tests/unit/gate-cache.test.js` + `npm run verify` |

## Allowed Write Scope

- `specs/features/acceptable-tree-l0-l1`
- `docs/adr/0034-acceptable-tree-and-thin-review-adapter.md`
- `docs/adr/README.md`
- `docs/prd/loopx-workflow.md`
- `docs/design/loopx-workflow-design.md`
- `specs/archive/verification-harness/04-contract.md`
- `specs/archive/verification-harness/proofs`
- `.gitignore`
- `lib/domain/acceptable-tree.js`
- `lib/capability-probe.js`
- `lib/workflows/doctor.js`
- `lib/workflows/pre-review-check.js`
- `lib/workflows/prove-surface.js`
- `lib/infra/acceptance-rules.js`
- `lib/workflows/gate-cache.js`
- `lib/workflows/check.js`
- `lib/workflows/pr.js`
- `lib/workflows/pipeline.js`
- `lib/workflows/review.js`
- `scripts/preflight-check.sh`
- `scripts/lint-runner.js`
- `scripts/run-unit-tests.mjs`
- `scripts/prove-freshness.js`
- `skills/verification-harness/scripts/prove-cli-surface.js`
- `.github/workflows/proof-freshness.yml`
- `package.json`
- `tests/unit/**`

## Verification Plan

1. TDD：`node --test tests/unit/acceptable-tree.test.js tests/unit/pre-review-check.test.js tests/unit/hermetic-large-diff.test.js`
2. 并发：连续 5 轮 `node --test --test-concurrency=4 tests/unit/verification-harness*.test.js`（0 Flake）
3. 全量：`npm run typecheck && npm run lint && npm run build && npm run test`（exit 0，0 fail）
4. 实时 Proof：`node scripts/prove-freshness.js --verify-live`（exit 0）
5. 基准：`/usr/bin/time -p ./bin/loopx-flow doctor`（热命中 `<1.5s`）、`/usr/bin/time -p npm run test:quick`（单模块 `<10s`）
6. `git status --short` 为空；`./bin/loopx-flow status --next acceptable-tree-l0-l1 --format json` 只读

## 依赖顺序 (Dependency Order)

1. Story-1：文档与 Proof 退役（约束后续 CI）
2. Story-2：沙箱与控制面底座（约束测试稳定性）
3. Story-3：AcceptableTree 与 L0/L1 门禁（消费前两者）
