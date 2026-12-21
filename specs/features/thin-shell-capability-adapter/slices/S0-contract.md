# thin-shell-capability-adapter — S0 预置契约锚点（Pre-S1 Contract-Binding Integration）

- **Feature**: `thin-shell-capability-adapter`
- **Slice**: `S0`（Pre-S1 Contract-Binding Integration 预置；**不是** `Story-S1`–`Story-S6` 用户故事切片）
- **Contract-Status**: DRAFT（Phase 0 Spec Anchor；Gate1 待授权人审批冻结）
- **主契约**: [04-contract.md](../04-contract.md) §5、§6.1、§6.2、§6.4
- **Owner**: 授权人在 Gate1 指定并记录于本锚点冻结记录的 **Pre-S1 Integration Owner / `workflow-platform` 维护者**；必须由独立 PR 执行，不得由 S1–S6 实现 worker 夹带，不得自批/自审
- **Allowed Write Scope**: `lib/contract-binding.js`, `lib/write-scope-guard.js`, `lib/workflows/pr.js`, `lib/workflows/pre-review-check.js`, `lib/workflows/todo.js`, `lib/workflows/check.js`, `lib/workflows/review.js`, `slimming-baseline.json`, `tests/unit/thin-shell/s0/**`（仅 `S0` 预置自身机器范围；单契约文件绑定，不取并集；与主契约 §6.1 `S0` 行逐 token 一致）

## 关联 Requirement

- `REQ-CONTRACT-LOCK-1`、`REQ-FEATURE-MULTI-PR-1`、`REQ-THIN-SHELL-1`、`REQ-POLYFILL-CARRIER-1`

## Acceptance Criteria（AC 矩阵）

| AC | Story / 切片 | 可观测验收标准 |
|---|---|---|
| AC-S0-ANCHOR | `S0`（Pre-S1 集成预置，非 Story） | 在 S1 开始前合并契约绑定集成与严格 scope 模式：`lib/contract-binding.js` 与 `pr.js`/`pre-review-check.js`/`todo.js`/`check.js`/`review.js` 按 `(feature, slice_id, pr_role)` 选择**唯一** scope contract（`S0`–`S6` 切片读取 `specs/features/<feature>/slices/<slice_id>-contract.md`；`spec_anchor`/`full`/无切片读取 `specs/features/<feature>/04-contract.md`），冲突/缺失锚点/非法角色 fail-closed，main 契约不 union 切片范围；`lib/write-scope-guard.js` 的 `buildCheckVerdict` 增加 `strictScope` 模式并由选择器在切片锚点下传入，严格模式只允许选中锚点 `Allowed Write Scope`（及经子集校验的显式 `sliceScopes`），不自动放行 `specs/features/<feature>/**`、`specs/archive/**/proofs/**`、由契约文本 `ADR-NNNN` 推导的 ADR、PRD/Design 或其他隐式路径；`check-branch --strict-scope` 同步可用；真实 `pr create --write-scope`、`pre-review --l0-only`、`todo claim/done` 与 `check` 回归在临时仓证明 S1 实现路径被 S1 锚点接受、主契约拒绝实现路径、跨片范围拒绝、S3 分支修改 `04-contract.md`/`05-evidence.md`/PRD/Design 均 exit 1、S3 合法路径 exit 0 且无人工 `check-subset` 替代；`slimming-baseline.json` 按 §4.2 仅处理本片锚点内实际新增/修改/删除生产模块的精确行（登记 `lib/contract-binding.js` 实测指标；对实际修改的 `lib/write-scope-guard.js` 与 5 个接线模块既有行按实测值精确调整并记录依据、不设余量；删除/缩小则删除/下调；不越界改他片行或无依据抬高无关行）并在锚点内跑通 `node scripts/l0-ratchet.js`/clean `npm run verify`；`tests/unit/thin-shell/s0/**` 覆盖正负矩阵；不改冻结 `00`–`04`。 |

## Scope

本锚点只授权 `S0` 预置的机器写范围（共 9 个 token）。主契约 `04-contract.md` 只声明 Phase 0 的 17 个文档范围 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`，仅在规范 `ADR-NNNN` 命名与同后缀内匹配 Proposed ADR 0038 并拒绝 `ADR-003*9-...`，是受限模式而非任意全路径单文件排他），不覆盖本锚点的实现/测试路径；本锚点不授权任何 `Story-S1`–`Story-S6` 业务实现、不新增用户 Story，也不授权修改冻结 `00`–`04` 或其它 Phase 0 胶囊文档。S0 仅包含实时 scope 选择、调用链接线与 `write-scope-guard.js` 的严格模式（owner/规则见 §6.4）；`slimming-baseline.json` 按 §4.2 仅处理本片锚点内实际新增/修改/删除生产模块的精确行（新增手工登记实测指标；合同所需实现实际改动本片既有 `lib/write-scope-guard.js` 与 5 个接线模块时按实测值精确调整并在 PR 记录依据与前后值、不设余量；删除/缩小则删除/下调；禁止无依据抬高无关既有阈值、弱化守卫或改写他片模块行；当前 `l0-ratchet.js` 不自行校验行归属/依据，越界或依据不足由切片 diff 审计/回归拒绝）；`pre-review-check.js`/`pr.js`/`review.js`/`check.js` 后续切片对各自业务语义的修改仍归各自锚点，但任何后续切片不得回退本锚点冻结的选择规则与严格模式语义。切片 PR 必须使用本锚点执行 `write-scope-guard check-subset`/`contract-spec verify` 并在 `PR Declared Slice Scope` 声明自身精确范围；发现额外路径须先经 Spec 修订 PR 重过 Gate1。

## Verification Plan

- `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/slices/S0-contract.md --json` 期望 exit 0。
- `node lib/contract-spec.js write-scopes --contract specs/features/thin-shell-capability-adapter/slices/S0-contract.md` 期望输出与 §6.1 `S0` 行逐 token 一致（9 个）。
- `node lib/write-scope-guard.js check-subset --contract specs/features/thin-shell-capability-adapter/slices/S0-contract.md --slice-scopes '<本锚点精确 token 列表>'` 期望 exit 0；与任意其它切片 token 组合或未列入路径负例均期望 exit 1。
- 真实临时仓库回归：`pr create --write-scope lib/paths.js`（S1 分支接受、主契约/full 拒绝实现路径、S1 分支传 `lib/adapters/loopx.js` 拒绝）；`pre-review --l0-only --json`（S1 分支读取 S1 锚点，跨片变更拒绝）；`todo claim/done` 与 `check` 经 `todo.js` 选择 S1 锚点且不因主契约误拒；严格模式负例（S3 分支修改 `specs/features/thin-shell-capability-adapter/04-contract.md`、`05-evidence.md`、`docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md` 均 exit 1；S3 合法修改 `lib/write-scope-guard.js`、`slimming-baseline.json` 等自身 token 路径 exit 0），证明不依赖 feature 文档/PRD/Design/ADR 隐式白名单；所有路径从分支/PR meta/显式 flags 解析且冲突 fail-closed。
- 实现阶段按主契约 §4.2/§4.3 对应专项验证执行 clean tree `loopx-flow doctor`、`npm run verify`（在自身 9-token 范围内完成；`slimming-baseline.json` 按 §4.2 登记新增 `lib/contract-binding.js` 实测指标、按实测值精确调整本片实际修改的 `lib/write-scope-guard.js` 与 5 个接线模块既有行并记录依据、删除/下调缩小行，不越界改他片行或无依据抬高无关阈值；未登记新模块时 `node scripts/l0-ratchet.js` exit 1，越界/无依据上调负例由 diff 审计/回归拒绝）；不修改冻结 `00`–`04`。

## Dependency Order（依赖顺序）

本预置位于 Phase 0 与 Gate1 冻结之后、`Story-S1` 之前，是 S1–S6 的强制前置；按主契约 §5 依赖顺序执行（Phase 0 → Gate1 → S0 → S1 → S2 → S3 → S4 → S5 → S6），后片不得夹带前片未合并工作；语义变化先走 Spec 修订 PR 与 Gate1。
