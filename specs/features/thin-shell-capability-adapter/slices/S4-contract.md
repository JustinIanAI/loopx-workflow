# thin-shell-capability-adapter — S4 切片契约锚点

- **Feature**: `thin-shell-capability-adapter`
- **Slice**: `Story-S4`
- **Contract-Status**: DRAFT（Phase 0 Spec Anchor；Gate1 待授权人审批冻结）
- **主契约**: [04-contract.md](../04-contract.md) §6.1、§6.2、§6.3
- **Allowed Write Scope**: `lib/workflows/review.js`, `lib/workflows/respond.js`, `lib/workflows/pr.js`, `lib/workflows/authentic-review.js`, `lib/review/**`, `lib/review-governance.js`, `skills/code-review/scripts/authentic-review.js`, `lib/polyfills/host-review/**`, `lib/polyfills/topic-conflict/**`, `lib/polyfills/prestart-dedupe/**`, `tests/unit/authentic-review-*.test.js`, `tests/unit/review-*.test.js`, `tests/unit/fastpath-protection.test.js`, `tests/unit/mode-a-formal-review-switch.test.js`, `tests/unit/delivery-review-merge-lock.test.js`, `tests/unit/verify-fixes-*.test.js`, `tests/unit/pipeline-pr.test.js`, `tests/unit/issue-pr-body.test.js`, `tests/unit/review-governance*.test.js`, `tests/unit/adr-0030-m3-multi-pr-topic.test.js`, `tests/unit/pr-body-generator.test.js`, `tests/unit/respond-report.test.js`, `tests/unit/thin-shell/s4/**`, `tests/unit/polyfills/host-review-*.test.js`, `tests/unit/polyfills/topic-conflict-*.test.js`, `tests/unit/polyfills/prestart-dedupe-*.test.js`, `specs/features/thin-shell-capability-adapter/retirement-receipts/host-review.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/topic-conflict.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/prestart-dedupe.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/host-review.verification.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/topic-conflict.verification.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/prestart-dedupe.verification.json`, `slimming-baseline.json`（仅 `Story-S4` 自身机器范围；单契约文件绑定，不取并集；与主契约 §6.1 `Story-S4` 行逐 token 一致）

## 关联 Requirement

- `REQ-THIN-SHELL-1`、`REQ-QUALITY-1`、`REQ-FAILCLOSED-1`

## Acceptance Criteria（AC 矩阵）

| AC | Story / 切片 | 可观测验收标准 |
|---|---|---|
| AC-S4-ANCHOR | `Story-S4` | 评审/PR 双轨 delete-first、单一宿主委派、P7/P3/P4：仅声明本锚点 `Allowed Write Scope` 的精确 token 范围；实现须满足主契约 `Story-S4` 对应 AC-S4-1..AC-S4-3、§7.0 权威 A1 表、§7.2 manifest/`capability_id` 唯一形态与 §7.5 B→R→D→E 回执链（如适用：D 的 `M` 白名单 cleanup 支持直接字面引用及按 caller 目录 POSIX 规范化且不逃 repo root 的相对/仓根相对静态 `import`/`export ... from`、字面动态 `import()`、`require()`/`require.resolve()` 解析命中该 polyfill `expected_delete_set`/manifest/目录，非字面或删除集外拒绝；仍只允许移除/改指既有原生/共享模块，禁止新实现/新文件/shim/第二实现/新引用；退役持久证据使用 attempt-scoped `refs/loopx/retirements/<polyfill-id>/<attempt-id>/{B,R,D,E}` 或 tag fallback `refs/tags/loopx-retirements/<polyfill-id>/<attempt-id>/{B,R,D,E}`，`<attempt-id>`=该 attempt E commit 全 40-hex 小写 OID，旧 attempt refs 不可移动/删除/复用且可恢复，修订 PR 生成新 E OID/新 namespace，E 不自写自身 hash/attempt-id，selected `attempt_id`/`original_refs`（可选只读 `prior_attempt_refs`）记录在外部 PR 与 `wf_polyfill_post_merge_audit_v0` 且 `attempt_id`=`pr_head_commit`=E OID）；本锚点 PR 的 live 守卫遵循 §6.4 唯一选择器：本 Feature 以主契约顶部逐字节精确的 `<!-- loopx-contract-scope-binding: strict-slice-anchors-v1 -->` 为显式 opt-in strict 模式，从可信 Gate1 冻结记录/gate metadata 的 40-hex `approved_base_revision` 与 `frozenAnchorDigests` 校验冻结基线并从由持久不可变 freeze ref/tag（`refs/loopx/contract-freezes/<feature>/<approved-base-revision>` 或等价 annotated tag fallback；fresh clone 按确定 ref 从 `origin` 自动 fetch 并核验 OID，squash+`--delete-branch` 后仍可解析且不要求其为 `main` 祖先）固定的冻结 Git tree 选择范围，缺失/非法基线、持久 freeze ref/tag 缺失/指向非该提交/对象不可用或摘要/marker 不符 `SLICE_ANCHOR_UNVERIFIED` fail-closed，实现 PR 不得修改冻结 `00`–`04` 或任意 `slices/*-contract.md`（`SLICE_ANCHOR_MODIFIED`，即使 `contract_sha` 未变）；无 marker 的 legacy Feature（含 ADR 0030 `billing` 任意非空切片 ID）行为保持；本锚点自身范围 `write-scope-guard check-subset` 正例 exit 0，与任何其它切片范围或 Phase 0 实现路径混合负例 exit 1。 |

## Scope

本锚点只授权 `Story-S4` 的机器写范围（共 33 个 token）。主契约 `04-contract.md` 只声明 Phase 0 的 17 个文档范围 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`，仅在规范 `ADR-NNNN` 命名与同后缀内匹配 Proposed ADR 0038 并拒绝 `ADR-003*9-...`，是受限模式而非任意全路径单文件排他），不覆盖本锚点的实现/测试/回执路径；本锚点也不授权其它切片（`S1`–`S6` 中除自身外的切片）、`S0` 预置范围或任何 Phase 0 胶囊文档（`00`–`05`、`slices/S*-contract.md`；S0 预置已于 S1 前独立合并；切片对锚点内共享文件的修改不得回退 §6.4 实时选择规则（显式 opt-in marker 判定、由持久不可变 freeze ref/tag 固定的 `approved_base_revision`/`frozenAnchorDigests` 冻结摘要校验（fresh clone 自动 fetch 并核验 OID）、冻结主契约/任意 `slices/*-contract.md` 按内容/摘要（非 ancestry）不可变锁（`SLICE_ANCHOR_MODIFIED` 即使 `contract_sha` 未变）、legacy Feature 主契约兼容与既有 `slice` 行为）；不得修改冻结 `00`–`04` 或任意 `slices/*-contract.md`；不得回退严格模式语义）。`slimming-baseline.json` 按 §4.2 仅处理本片锚点内实际新增/修改/删除生产模块的精确行（新增手工登记实测指标；合同所需实现实际改动本片既有模块时按实测值精确调整并记录依据、不设余量；删除/缩小则删除/下调；不越界改他片模块行或无依据抬高无关既有阈值），并在自身锚点内跑通 `node scripts/l0-ratchet.js`/clean `npm run verify`；P7/P3/P4 的 D 退役伴随清理仅可使用本锚点内路径（含本锚点所列 polyfill/测试/回执、所属 dispatcher/caller/test 与 baseline 的 D 删除/下调行），不授权 ADR/Design/`05-evidence.md`，S6 只做最终核验与汇总。切片 PR 必须使用本锚点执行 `write-scope-guard check-subset`/`contract-spec verify` 并在 `PR Declared Slice Scope` 声明自身精确范围；发现额外路径须先经 Spec 修订 PR 重过 Gate1。

## Verification Plan

- `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/slices/S4-contract.md --json` 期望 exit 0。
- `node lib/contract-spec.js write-scopes --contract specs/features/thin-shell-capability-adapter/slices/S4-contract.md` 期望输出与 §6.1 `Story-S4` 行逐 token 一致（33 个）。
- `node lib/write-scope-guard.js check-subset --contract specs/features/thin-shell-capability-adapter/slices/S4-contract.md --slice-scopes '<本锚点精确 token 列表>'` 期望 exit 0；与任意其它切片 token 组合（全部有序跨片 `Si ∪ Sj`，`i ≠ j`）或未列入路径负例均期望 exit 1。
- 实现阶段按主契约 §4.2/§4.3 对应专项验证执行 clean tree `loopx-flow doctor`、`npm run verify`、对应决策矩阵/回归/离线旅程（含相对 import cleanup 正负例、attempt-scoped refs 修订 attempt 保留旧 refs 可恢复/新 E OID namespace、selected audit `attempt_id`/`original_refs` 与 E 回执不自写 hash 证据；缺失 selected refs 仅披露 `pre_merge_only` 边界）；不修改冻结 `00`–`04` 或任意 `slices/*-contract.md`；`slimming-baseline.json` 按 §4.2 有界写权仅用于本片锚点内实际新增/修改/删除生产模块的精确行（新增登记实测指标、既有模块合同所需变化按实测调整并记录依据、删除/缩小则删除/下调；不越界改他片行或无依据抬高无关阈值）。

## Dependency Order（依赖顺序）

依赖 Phase 0 本锚点、Gate1 冻结与 S0 Pre-S1 集成预置；按主契约 §5 依赖顺序执行（Phase 0 → Gate1 → S0 → S1 → S2 → S3 → S4 → S5 → S6），后片不得夹带前片未合并工作；语义变化先走 Spec 修订 PR 与 Gate1。
