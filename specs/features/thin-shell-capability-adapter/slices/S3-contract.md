# thin-shell-capability-adapter — S3 切片契约锚点

- **Feature**: `thin-shell-capability-adapter`
- **Slice**: `Story-S3`
- **Contract-Status**: DRAFT（Phase 0 Spec Anchor；Gate1 待授权人审批冻结）
- **主契约**: [04-contract.md](../04-contract.md) §6.1、§6.2、§6.3
- **Allowed Write Scope**: `lib/governance/**`, `lib/packs/schema.js`, `lib/packs/index.js`, `lib/packs/generic/**`, `lib/packs/loopx-workflow/manifest.js`, `lib/packs/loopx-workflow/rules.js`, `lib/packs/loopx-workflow/nodes.js`, `lib/packs/loopx-workflow/checks/**`, `lib/packs/loopx-workflow/tools/lint-runner.js`, `lib/packs/loopx-workflow/tools/docs-static-check.js`, `lib/packs/loopx-workflow/tools/l0-ratchet.js`, `lib/polyfills/verify-tree/**`, `lib/polyfills/write-scope/**`, `lib/polyfills/workflow-docs-spec/**`, `lib/polyfills/repo-guards/**`, `lib/domain/verify-tree.js`, `lib/domain/acceptance-tree.js`, `lib/domain/acceptable-tree.js`, `lib/write-scope-guard.js`, `lib/infra/acceptance-rules.js`, `lib/workflows/pre-review-check.js`, `scripts/lint-runner.js`, `scripts/arch-guard.js`, `scripts/docs-static-check.js`, `scripts/l0-ratchet.js`, `scripts/package-metadata-guard.js`, `scripts/user-docs-onboarding-guard.js`, `scripts/preflight-check.sh`, `tests/unit/acceptance-tree.test.js`, `tests/unit/acceptable-tree.test.js`, `tests/unit/verify-tree-alignment-v121.test.js`, `tests/unit/pre-review-check.test.js`, `tests/unit/governance-invariants-lint.test.js`, `tests/unit/write-scope-guard.test.js`, `tests/unit/docs-static-check.test.js`, `tests/unit/adr-status-drift.test.js`, `tests/unit/packaging-slice2-guards.test.js`, `tests/unit/thin-shell/s3/**`, `tests/unit/polyfills/verify-tree-*.test.js`, `tests/unit/polyfills/write-scope-*.test.js`, `tests/unit/polyfills/workflow-docs-spec-*.test.js`, `tests/unit/polyfills/repo-guards-*.test.js`, `specs/features/thin-shell-capability-adapter/retirement-receipts/verify-tree.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/write-scope.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/workflow-docs-spec.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/repo-guards.json`, `tests/unit/baseline-hygiene-guards.test.js`, `specs/features/thin-shell-capability-adapter/retirement-receipts/verify-tree.verification.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/write-scope.verification.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/workflow-docs-spec.verification.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/repo-guards.verification.json`, `slimming-baseline.json`（仅 `Story-S3` 自身机器范围；单契约文件绑定，不取并集；与主契约 §6.1 `Story-S3` 行逐 token 一致）

## 关联 Requirement

- `REQ-THIN-SHELL-1`、`REQ-QUALITY-1`、`REQ-FAILCLOSED-1`

## Acceptance Criteria（AC 矩阵）

| AC | Story / 切片 | 可观测验收标准 |
|---|---|---|
| AC-S3-ANCHOR | `Story-S3` | 通用治理引擎与仓库 pack、外部离线面、P1/P2/P5/P6、空壳 delete-first 与 baseline-hygiene sandbox 回归：仅声明本锚点 `Allowed Write Scope` 的精确 token 范围；实现须满足主契约 `Story-S3` 对应 AC-S3-1..AC-S3-4、§7.0 权威 A1 表、§7.2 manifest/`capability_id` 唯一形态与 §7.5 B→R→D→E 回执链（如适用）；本锚点自身范围 `write-scope-guard check-subset` 正例 exit 0，与任何其它切片范围或 Phase 0 实现路径混合负例 exit 1。 |

## Scope

本锚点只授权 `Story-S3` 的机器写范围（共 52 个 token）。主契约 `04-contract.md` 只声明 Phase 0 的 17 个文档范围 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`，仅在规范 `ADR-NNNN` 命名与同后缀内匹配 Proposed ADR 0038 并拒绝 `ADR-003*9-...`，是受限模式而非任意全路径单文件排他），不覆盖本锚点的实现/测试/回执路径；本锚点也不授权其它切片（`S1`–`S6` 中除自身外的切片）、`S0` 预置范围或任何 Phase 0 胶囊文档（`00`–`05`、`slices/S*-contract.md`；S0 预置已于 S1 前独立合并；切片对锚点内共享文件的修改不得回退 §6.4 实时选择规则与严格模式语义）。`slimming-baseline.json` 按 §4.2 仅处理本片锚点内实际新增/修改/删除生产模块的精确行（新增手工登记实测指标；合同所需实现实际改动本片既有模块时按实测值精确调整并记录依据、不设余量；删除/缩小则删除/下调；不越界改他片模块行或无依据抬高无关既有阈值），并在自身锚点内跑通 `node scripts/l0-ratchet.js`/clean `npm run verify`；P1/P2/P5/P6 的 D 退役伴随清理仅可使用本锚点内路径（含本锚点所列 polyfill/测试/回执、所属 dispatcher/caller/test 与 baseline 的 D 删除/下调行），不授权 ADR/Design/`05-evidence.md`，S6 只做最终核验与汇总。切片 PR 必须使用本锚点执行 `write-scope-guard check-subset`/`contract-spec verify` 并在 `PR Declared Slice Scope` 声明自身精确范围；发现额外路径须先经 Spec 修订 PR 重过 Gate1。

## Verification Plan

- `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/slices/S3-contract.md --json` 期望 exit 0。
- `node lib/contract-spec.js write-scopes --contract specs/features/thin-shell-capability-adapter/slices/S3-contract.md` 期望输出与 §6.1 `Story-S3` 行逐 token 一致（52 个）。
- `node lib/write-scope-guard.js check-subset --contract specs/features/thin-shell-capability-adapter/slices/S3-contract.md --slice-scopes '<本锚点精确 token 列表>'` 期望 exit 0；与任意其它切片 token 组合（全部有序跨片 `Si ∪ Sj`，`i ≠ j`）或未列入路径负例均期望 exit 1。
- 实现阶段按主契约 §4.2/§4.3 对应专项验证执行 clean tree `loopx-flow doctor`、`npm run verify`、对应决策矩阵/回归/离线旅程；不修改冻结 `00`–`04`；`slimming-baseline.json` 按 §4.2 有界写权仅用于本片锚点内实际新增/修改/删除生产模块的精确行（新增登记实测指标、既有模块合同所需变化按实测调整并记录依据、删除/缩小则删除/下调；不越界改他片行或无依据抬高无关阈值）。

## Dependency Order（依赖顺序）

依赖 Phase 0 本锚点、Gate1 冻结与 S0 Pre-S1 集成预置；按主契约 §5 依赖顺序执行（Phase 0 → Gate1 → S0 → S1 → S2 → S3 → S4 → S5 → S6），后片不得夹带前片未合并工作；语义变化先走 Spec 修订 PR 与 Gate1。
