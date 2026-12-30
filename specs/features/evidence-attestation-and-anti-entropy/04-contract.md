# Feature Contract & Tasks: evidence-attestation-and-anti-entropy

- **Contract-Status**: DRAFT (Pending Gate1)
- **Feature Branch**: `feature/evidence-attestation-and-anti-entropy`
- **LoopX Goal**: `evidence-attestation-and-anti-entropy-goal`
- **Spec Anchors**: `REQ-EVIDENCE-2`, `REQ-EVIDENCE-1`, `REQ-EVIDENCE-FRESH-1`, `REQ-SLIMMING-1`, `ADR-0034`, `ADR-0030`, `ADR-0035`, `ADR-0008`

## 1. 契约冻结 (TypeScript Interfaces & Invariants)

```typescript
export type OracleKind = 'proven' | 'tested' | 'trusted' | 'na';
export type OcrSeverity = 'high' | 'medium' | 'low';

export interface HeldOutAttestationV0 {
  schema_version: 'held_out_verify_tree_attestation_v0';
  business_repo: string;
  business_repo_sha: string;
  core_version: string;
  verify_tree_version: string;
  issuer: string;
  verdict: 'passed' | 'failed';
  issued_at?: string;
  scenarios?: Array<{
    scenario_id: string;
    category?: string;
    verdict: 'passed' | 'failed' | 'skipped';
    duration_ms?: number;
    summary?: string;
  }>;
}

export interface PrivateVerifyTreeMountV0 {
  schema_version: 'private_verify_tree_mount_v0';
  access_mode: 'read_only';
  verify_tree_version: string;
  mount_id: string;
  attestation_path?: string;
}

export interface RedactedScenarioExport {
  schema_version: 'loopx_redacted_scenarios_v0';
  identity: {
    business_repo_sha: string;
    core_version: string;
    verify_tree_version: string;
    issuer: string;
  };
  verdict: 'passed' | 'failed';
  scenario_count: number;
  scenarios: Array<{
    scenario_id: string;
    category: string;
    verdict: 'passed' | 'failed' | 'skipped';
    duration_ms: number | null;
  }>;
}

export interface AntiEntropyProjection {
  measured: boolean;
  files_added: number;
  files_modified: number;
  files_deleted: number;
  lines_added: number;
  lines_deleted: number;
  net_lines: number;
  ratchet_status: 'pass' | 'fail' | 'not_measured';
  orphan_violations: number | null;
  shortcut_violations: number | null;
}

export interface NoProseViolation {
  rule_id: string;
  file: string;
  line: number | null;
  message: string;
  suggestion: string;
}
```

### 核心不变量（Fail-Closed Invariants）

1. **零侵入 `loopx-verify-trees`**：任何回执消费、挂载验证与场景导出必须严格只读；非 `read_only` 挂载或写意图标记一律 fail-closed 拒绝。
2. **四身份隔离与防泄漏**：`business_repo_sha`（及 `business_repo`）、`core_version`、`verify_tree_version`、`issuer` 四者均须非空且匹配预期上下文；含宿主机绝对路径（`<host-home>/...`、`C:\...`）或私有 `loopx-verify-trees` 内部路径/凭据的回执一律拒绝。
3. **`proven` 防伪不可绕过**：无已校验实证回执（`change-quality` 或 `held_out_verify_tree_attestation_v0` 绑定精确 `headOid`）时，任何 `claimed_oracle_kind === 'proven'` 一律抛 `ORACLE_KIND_UNPROVEN` 阻断。
4. **反熵投影零口号**：`quality-ingest.js` 产出的 `05-evidence.md` 与 `qualityResult` 严禁静态硬编码反熵口号，必须基于真实机检数据或显式 `NOT_MEASURED`。
5. **生产引用图与 `/no-prose` 必含替代写法**：孤儿模块与仅测试引用生产模块在 L0 阻断；`/no-prose` 每条违规必须提供非空 `suggestion` 与 `替代写法:` 文本。

## 2. AC 矩阵

| AC | Story | 可核验断言（Observable Oracle） |
|---|---|---|
| `AC-S1-1` | `Story-S1` | `lib/domain/attestation.js`（零 I/O，过 `arch-guard`）校验 `held_out_verify_tree_attestation_v0` 与 `private_verify_tree_mount_v0`，分离并核对四类身份（`business_repo_sha`、`core_version`、`verify_tree_version`、`issuer`），对错仓、错提交、非 `read_only` 挂载、路径/凭据泄漏一律 fail-closed 拒绝。 |
| `AC-S1-2` | `Story-S1` | `exportRedactedScenarios()` 仅导出脱敏场景指标（`scenario_id`/`category`/`verdict`/`duration_ms` 与四身份摘要），彻底剥离私有路径、原始文本与凭据。 |
| `AC-S1-3` | `Story-S1` | `lib/infra/attestation-consumer.js` 零写入目标目录；未配置时返回 `not_configured` 不影响既有仓；配置或显式要求时失败即 fail-closed。 |
| `AC-S1-4` | `Story-S1` | `doctor.js`、`lib/feature-closeout.js`（`close`）与 `lib/workflows/approve.js`（`release-approve`）接入可选外部回执门禁并通过正反单测。 |
| `AC-S2-1` | `Story-S2` | `quality-ingest.js` 正确归因 `Oracle Kind`（`proven / tested / trusted / na`），无实证回执自称 `proven` 一律 `ORACLE_KIND_UNPROVEN` 拒绝；保留 16 字段 `EVIDENCE_FIELDS` 兼容。 |
| `AC-S2-2` | `Story-S2` | `ocr_block_severity` 支持 CLI `--ocr-block-severity` 与 `loopx-workflow.config.json` `review.ocr_block_severity`，默认 `high+medium`，非法枚举值 fail-closed 退出码 2。 |
| `AC-S2-3` | `Story-S2` | 移除 `quality-ingest.js` 硬编码反熵口号，改为真实 diff/守卫机械投影（无输入时输出 `NOT_MEASURED`）。 |
| `AC-S3-1` | `Story-S3` | `lib/infra/acceptance-rules.js` 新增 `checkProductionModuleReferences` 并入 `verify-tree-drift-guards`，精准检出孤儿模块与仅被 `tests/**` 引用的伪活跃生产模块，且本仓运行 0 误报。 |
| `AC-S3-2` | `Story-S3` | `lib/infra/no-prose-audit.js` 作为仓库无关 `/no-prose` 引擎接入 `lib/packs/generic/index.js`（`generic-no-prose`）、`lib/packs/loopx-workflow/rules.js` 与 `lib/domain/verify-tree.js`（`no-prose-context-audit`），每条违规必含 `suggestion` 与 `替代写法:`。 |
| `AC-S3-3` | `Story-S3` | `slimming-baseline.json` 按实测精确登记新增/调整模块，`npm run verify`、`node scripts/l0-ratchet.js --base-ref main`、`node scripts/arch-guard.js` 与 `./bin/loopx-flow doctor` 全绿。 |

## 3. Scope

- **In scope**：`lib/domain/attestation.js`、`lib/domain/verify-tree.js`、`lib/infra/attestation-consumer.js`、`lib/infra/acceptance-rules.js`、`lib/infra/no-prose-audit.js`、`lib/packs/generic/index.js`、`lib/packs/loopx-workflow/rules.js`、`lib/workflows/quality-ingest.js`、`lib/workflows/doctor.js`、`lib/workflows/approve.js`、`lib/feature-closeout.js`、`slimming-baseline.json`、`tests/unit/**`、`specs/features/evidence-attestation-and-anti-entropy/**`、`docs/adr/0034-acceptable-tree-and-thin-review-adapter.md`、`docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md`
- **Out of scope**：Goal 2 写域（`lib/review/**`、`lib/workflows/review.js`、`lib/workflows/authentic-review.js`）、Goal 4 写域（沙箱 V2 / `adversary` / `run-ocr.sh` 退役）、`loopx-verify-trees` 私有仓任何写入。
- **Allowed Write Scope**: `lib/domain/attestation.js`, `lib/domain/verify-tree.js`, `lib/infra/attestation-consumer.js`, `lib/infra/acceptance-rules.js`, `lib/infra/no-prose-audit.js`, `lib/packs/generic/index.js`, `lib/packs/loopx-workflow/rules.js`, `lib/workflows/quality-ingest.js`, `lib/workflows/doctor.js`, `lib/workflows/approve.js`, `lib/feature-closeout.js`, `slimming-baseline.json`, `tests/unit/**`, `specs/features/evidence-attestation-and-anti-entropy/**`, `docs/adr/0034-acceptable-tree-and-thin-review-adapter.md`, `docs/prd/loopx-workflow.md`, `docs/design/loopx-workflow-design.md`

## 4. 五维 Verification Plan

- **Surface**：`./bin/loopx-flow doctor` 显示外部回执状态栏；`quality-ingest.js --ocr-block-severity` 非法值退出 2。
- **Run**：`npm run verify`（`typecheck` + `lint` + `build` + `test:unit`）+ S1/S2/S3 专项单测与反例集。
- **Drive**：在隔离临时仓库中执行 `doctor`、`close`、`release-approve`、`quality-ingest`、`generic` pack `/no-prose` 与 `checkProductionModuleReferences` 正负端到端用例。
- **Observe**：`05-evidence.md` 记录实测命令输出、`l0-ratchet.js --base-ref main` 实测行数与单测结果。
- **Isolate**：所有测试均在临时目录/内存夹具运行，绝不写入真实工作树或 `loopx-verify-trees`。

## 5. 依赖顺序 (Dependency Order)

`Story-S1` → `Story-S2` → `Story-S3`

## 6. 任务清单 (Tasks)

- [x] 【✓】t1: Phase 0 规格胶囊（`00–05`）+ `ADR-0034` Goal 3 修订 + PRD `REQ-EVIDENCE-2` + Design §8.6
- [ ] 【 】t2: `Story-S1` 外部回执只读消费者（`lib/domain/attestation.js` + `lib/infra/attestation-consumer.js`）+ `doctor`/`close`/`release-approve` 可选门禁 + 脱敏场景导出
- [ ] 【 】t3: `Story-S2` `quality-ingest.js` 本地 `Oracle Kind` 防伪 + `ocr_block_severity` 配置化 + 移除硬编码反熵口号改为机械投影
- [ ] 【 】t4: `Story-S3` `VerifyTree` L0 孤儿/仅测试引用守卫 + 通用 Pack `/no-prose` L0 节点 + 全量门禁与棘轮验证
