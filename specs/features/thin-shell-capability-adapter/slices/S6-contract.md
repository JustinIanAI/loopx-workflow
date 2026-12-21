# thin-shell-capability-adapter — S6 切片契约锚点

- **Feature**: `thin-shell-capability-adapter`
- **Slice**: `Story-S6`
- **Contract-Status**: DRAFT（Phase 0 Spec Anchor；Gate1 待授权人审批冻结）
- **主契约**: [04-contract.md](../04-contract.md) §6.1、§6.2、§6.3
- **Allowed Write Scope**: `lib/packs/loopx-workflow/tools/prove-surface.js`, `lib/packs/loopx-workflow/tools/prove-freshness.js`, `lib/packs/loopx-workflow/tools/blind-review.js`, `lib/packs/loopx-workflow/tools/branch-protection.js`, `lib/packs/loopx-workflow/tools/setup-branch-protection.sh`, `lib/workflows/prove-surface.js`, `lib/eval/blind-review.js`, `lib/workflows/core.js`, `scripts/setup-branch-protection.sh`, `scripts/branch-protection.js`, `scripts/prove-freshness.js`, `.github/workflows/proof-freshness.yml`, `skills/verification-harness/scripts/prove-cli-surface.js`, `scripts/agent-context-eval.mjs`, `package.json`, `slimming-baseline.json`, `specs/features/thin-shell-capability-adapter/05-evidence.md`, `tests/unit/packaging-install-e2e.test.js`, `tests/unit/workflow.test.js`, `tests/unit/copy-workflow-runtime.test.js`, `tests/unit/slimming-wave0-guardrails.test.js`, `tests/unit/helpers/verification-harness-helper.js`, `tests/unit/verification-harness-freshness.test.js`, `tests/unit/verification-harness.test.js`, `tests/unit/helpers/adr-0012-gate2-helper.js`, `tests/unit/adr-0012-gate2.test.js`, `tests/unit/thin-shell/s6/**`（仅 `Story-S6` 自身机器范围；单契约文件绑定，不取并集；与主契约 §6.1 `Story-S6` 行逐 token 一致）

## 关联 Requirement

- `REQ-THIN-SHELL-1`、`REQ-QUALITY-1`、`REQ-FAILCLOSED-1`

## Acceptance Criteria（AC 矩阵）

| AC | Story / 切片 | 可观测验收标准 |
|---|---|---|
| AC-S6-ANCHOR | `Story-S6` | 源码工具迁 pack tools、调用方/包面/D6、最终 slimming 基线与最终 05-evidence 汇总：仅声明本锚点 `Allowed Write Scope` 的精确 token 范围；实现须满足主契约 `Story-S6` 对应 AC-S6-1..AC-S6-3、§7.0 权威 A1 表、§7.2 manifest/`capability_id` 唯一形态与 §7.5 B→R→D→E 回执链（如适用：最终汇总须记录 relative import cleanup 白名单结果、attempt-scoped refs/tag fallback 与 selected 外部 audit 的 `attempt_id`/`original_refs`/可选只读 `prior_attempt_refs`，旧 attempt refs 原 OID 可恢复且修订 attempt 使用新 E OID namespace，E 回执不自写自身 hash，缺失 selected refs 时仅披露 `post_merge_reproducible: false`/`audit_scope: "pre_merge_only"`）；本锚点自身范围 `write-scope-guard check-subset` 正例 exit 0，与任何其它切片范围或 Phase 0 实现路径混合负例 exit 1。 |

## Scope

本锚点只授权 `Story-S6` 的机器写范围（共 27 个 token）。主契约 `04-contract.md` 只声明 Phase 0 的 17 个文档范围 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`，仅在规范 `ADR-NNNN` 命名与同后缀内匹配 Proposed ADR 0038 并拒绝 `ADR-003*9-...`，是受限模式而非任意全路径单文件排他），不覆盖本锚点的实现/测试/回执路径；本锚点不授权其它切片（`S1`–`S6` 中除自身外的切片）或 `S0` 预置范围；Phase 0 文档中**仅额外例外允许 `Story-S6` 最终证据汇总更新 `specs/features/thin-shell-capability-adapter/05-evidence.md`**（本锚点 `Allowed Write Scope` 已列该文件），其它 Phase 0 胶囊文档（`00`–`04`、`slices/S*-contract.md`）仍不授权；S6 不授权删除任何 `lib/polyfills/**` 或执行 P1–P10 的 D 提交（该删除由所属 S3–S5 锚点在自身 scope 内完成；S6 仅最终核验与汇总）。`slimming-baseline.json` 与 S0–S5 共享（见 `04-contract.md` §6.2 显式共享表）：S6 按 §4.2 登记本片新增 pack 工具模块（`lib/packs/loopx-workflow/tools/{prove-surface.js,prove-freshness.js,blind-review.js,branch-protection.js,setup-branch-protection.sh}`）实测指标，精确调整/删除/下调本片旧工具与 `lib/workflows/core.js` 等自身模块行；在全部实现切片合并后做最终基线审计（核验全部 S0–S5 行属当时切片锚点内实际模块、有实测依据、无越界/无依据阈值上调；异常阻断并要求所属切片修复，不越权改他片行），不改变他片已声明的自有模块归属。最终汇总证据必须引用各切片实测的 §7.2 唯一有效开关（显式 override 优先、`enabled_by_default` 一致性、未确认目标同矩阵）、相对 import cleanup 正负例、attempt-scoped refs 修订 attempt 旧 refs 可恢复与 selected audit，不得宣称未执行或缺失证据的结论；切片 PR 必须使用本锚点执行 `write-scope-guard check-subset`/`contract-spec verify` 并在 `PR Declared Slice Scope` 声明自身精确范围；发现额外路径须先经 Spec 修订 PR 重过 Gate1。

## Verification Plan

- `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/slices/S6-contract.md --json` 期望 exit 0。
- `node lib/contract-spec.js write-scopes --contract specs/features/thin-shell-capability-adapter/slices/S6-contract.md` 期望输出与 §6.1 `Story-S6` 行逐 token 一致（27 个）。
- `node lib/write-scope-guard.js check-subset --contract specs/features/thin-shell-capability-adapter/slices/S6-contract.md --slice-scopes '<本锚点精确 token 列表>'` 期望 exit 0；与任意其它切片 token 组合（全部有序跨片 `Si ∪ Sj`，`i ≠ j`）或未列入路径负例均期望 exit 1。
- 实现阶段按主契约 §4.2/§4.3 对应专项验证执行 clean tree `loopx-flow doctor`、`npm run verify`、对应决策矩阵/回归/离线旅程；不修改冻结 `00`–`04` 或任意 `slices/*-contract.md`。
- 最终核验全部 S0–S5 基线行合法（每行属当时切片自身锚点内实际新增/修改/删除模块、有合同/实测依据、无越界改他片行或无依据阈值上调；不弱化既有 slimming/治理/安全守卫），并按 §4.2 登记/调整/删除写回本片新增 pack 工具与旧工具/核心模块的 `slimming-baseline.json` 行（不越权代改他片行）；Phase 0 文档仅允许最终汇总更新 `specs/features/thin-shell-capability-adapter/05-evidence.md`（不修改 `00`–`04`/PRD/Design/ADR）；不执行 D 删除、不删除 `lib/polyfills/**`；最终汇总须记录 selected attempt `attempt_id`=`pr_head_commit`=E OID、`original_refs` 与旧 attempt 只读 `prior_attempt_refs`，并复核相对 import cleanup、有效开关与 legacy ADR 0030 兼容回归证据；不修改冻结 `00`–`04` 或任意 `slices/*-contract.md`。

## Dependency Order（依赖顺序）

依赖 Phase 0 本锚点、Gate1 冻结与 S0 Pre-S1 集成预置；按主契约 §5 依赖顺序执行（Phase 0 → Gate1 → S0 → S1 → S2 → S3 → S4 → S5 → S6），后片不得夹带前片未合并工作；语义变化先走 Spec 修订 PR 与 Gate1。
