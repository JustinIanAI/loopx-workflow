# Quality & Verification Evidence: loopx-native-adaptation

> Phase 0 Spec Anchor 初始证据页。本页不伪造 LoopX change-quality 收据、Gate 通过结论或未执行的测试结果；`approve`、`release-approve`、`merge` 与真实 registry 写入在 Phase 0 均未执行。以下数据来自提交 `546bcb8` 上的实际本地执行（其后仅回填本证据页，属 docs-only 变更，不改变代码/生产面与契约 scope）。

## 1. LoopX 质量凭据 (Change Quality Receipt)

- **Status**: `unverified`
- **原因**: Phase 0 只提交 `specs/features/loopx-native-adaptation/**` 与 `docs/adr/**` 文档，无生产代码、无门禁收据写入；`loopx-flow check`/`approve` 未运行，Gate1 等待主人审阅。
- **Review Engine**: 未运行（Spec Anchor Draft PR 阶段）
- **Receipt Chain**: `unverified (Gate1 pending; no code change)`

## 2. 代码审查结论

- **Reviewer**: 待审（Draft PR 停在 Gate1）
- **Blocker 缺陷数**: 未评估
- **Warnings / Advisory**: 待 Gate1 审阅清单
- **反熵增治理**: 本 Phase 0 零生产代码；后续 Slice 遵守 `delete-first`、L0 单调棘轮（基线 25,643L）与 ADR-0036。

## 3. 本地硬门禁实测（Phase 0，实际执行）

- **Gate Results Source**: 本地 `npm run typecheck` / `npm run lint` / `npm run build` / `npm run test` 实际输出（非 `loopx-flow check` 收据）
- **执行时提交**: `546bcb830ce69d178b06ba2629a0abd04e53603a`
- **Gate Verdict**: `failed (typecheck/lint/build passed; test 1314 pass / 2 fail，失败项为既有 ADR 生命周期快照测试与本 Phase 0 允许写范围冲突，见残余风险)`
- **补充文档核验**: `node scripts/docs-static-check.js --base origin/main` exit 0（`origin/main` 为 PR 实际基线 `20df8795`；本地 `main` 分支仍停在 `2211723`，不作为 diff 基线）；`node lib/contract-spec.js verify --contract specs/features/loopx-native-adaptation/04-contract.md --json` exit 0，`ok=true`、`goal_id=goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`、`allowed_write_scopes` 非空。
- **边界核验**: `git diff --name-only origin/main...HEAD` 仅 8 个 `specs/features/loopx-native-adaptation/**` 与 `docs/adr/**` 文件；真实项目级 registry 文件 SHA256 前后均为 `76636ea18a2ed966d8c86666f50a962941191be125c06fc409ddd793369f8c75`（mtime `1797240190`、size `15571` 不变）；`.loopx/registry.json` 不存在。

| 门禁动作 | 命令 | 退出码 | 实测状态 | 覆盖说明 | Oracle | Scope | Real-vs-Mock | 残余风险与假设 |
|---|---|---|---|---|---|---|---|---|
| `typecheck` | `npm run typecheck` | `0` | passed | TypeScript 类型检查 | `npm run typecheck` | docs-only-pr | real | 无生产代码变更 |
| `lint` | `npm run lint` | `0` | passed | 语法、卫生、ADR 索引、agent-context、L0 棘轮（441–567ms） | `npm run lint` | docs-only-pr | real | 仅有既有已合入本地分支 WARN，不阻断 |
| `build` | `npm run build` | `0` | passed | 构建与 CLI 入口健康度 | `npm run build` | docs-only-pr | real | 无生产代码变更 |
| `test` | `npm run test` | `1` | failed | 单测 1323：pass 1314、fail 2、skipped 7；失败为 `tests/unit/adr-status-drift.test.js`（真实仓库 ADR 状态零漂移闭环，0036 为 Proposed）与 `tests/unit/slimming-wave0-guardrails.test.js`（Active=11 硬编码，现为 12） | `npm run test` | docs-only-pr | real | 两测试断言 v1.2.2 的 ADR 生命周期快照（Active=11、全部 Accepted）；本 Phase 0 写范围禁止改 `tests/**` 或生产代码，无法在不越界的前提下更新测试；详见第 7 节 |

## 4. 结构化证据合同 (16-Field Evidence Contract)

> Status 六态：unverified | recorded | current | stale | failed | unavailable。本页仅为 Phase 0 Spec Anchor 初始证据，不等同于 `check` 生成的四门禁 Receipt（未运行 `ingest`）。

| Evidence Ref | Status | Oracle | Scope | Real-vs-Mock | Freshness | Linked Receipt | Command | Exit Code | Coverage | Residual Risk | Head | Scope Fingerprint | Contract Revision | Docs Only | Gate Verdict |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `REQ-GATE-1:typecheck` | current | `npm run typecheck` | docs-only-pr | real | current | none | `npm run typecheck` | `0` | TypeScript 类型检查 | 无 | 546bcb830ce69d178b06ba2629a0abd04e53603a | 8d4d9f5fca24f2937645b6ce90ef3e5b8cd41c435051feb93ae61f718d298f17 | c3088d56c9a76a3b58e9df3a77e8bc1a8f891a73dc35af2cb26867bab607fa16 | yes | passed |
| `REQ-GATE-1:lint` | current | `npm run lint` | docs-only-pr | real | current | none | `npm run lint` | `0` | 语法/卫生/ADR 索引/agent-context/L0 棘轮 | 无 | 546bcb830ce69d178b06ba2629a0abd04e53603a | 8d4d9f5fca24f2937645b6ce90ef3e5b8cd41c435051feb93ae61f718d298f17 | c3088d56c9a76a3b58e9df3a77e8bc1a8f891a73dc35af2cb26867bab607fa16 | yes | passed |
| `REQ-GATE-1:build` | current | `npm run build` | docs-only-pr | real | current | none | `npm run build` | `0` | 构建与 CLI 入口健康度 | 无 | 546bcb830ce69d178b06ba2629a0abd04e53603a | 8d4d9f5fca24f2937645b6ce90ef3e5b8cd41c435051feb93ae61f718d298f17 | c3088d56c9a76a3b58e9df3a77e8bc1a8f891a73dc35af2cb26867bab607fa16 | yes | passed |
| `REQ-GATE-1:test` | failed | `npm run test` | docs-only-pr | real | current | none | `npm run test` | `1` | 单测 1323：1314 pass / 2 fail / 7 skipped | 既有 ADR 生命周期快照测试未同步（不在允许写范围） | 546bcb830ce69d178b06ba2629a0abd04e53603a | 8d4d9f5fca24f2937645b6ce90ef3e5b8cd41c435051feb93ae61f718d298f17 | c3088d56c9a76a3b58e9df3a77e8bc1a8f891a73dc35af2cb26867bab607fa16 | yes | failed |
| `REQ-DOCS-DELIVERY-1:docs-static` | current | `node scripts/docs-static-check.js --base origin/main` | docs-only-pr | real | current | none | `node scripts/docs-static-check.js --base origin/main` | `0` | ADR 元数据/交叉引用/Markdown 3 项 PASS | 本地 `main` 分支陈旧（2211723），故以 PR 基线 `origin/main` 为 base | 546bcb830ce69d178b06ba2629a0abd04e53603a | 8d4d9f5fca24f2937645b6ce90ef3e5b8cd41c435051feb93ae61f718d298f17 | c3088d56c9a76a3b58e9df3a77e8bc1a8f891a73dc35af2cb26867bab607fa16 | yes | passed |
| `REQ-SLIMMING-1:l0-ratchet` | current | `npm run lint`（含 `scripts/l0-ratchet.js`） | docs-only-pr | real | current | none | `npm run lint` | `0` | L0 逐模块棘轮不增（基线 25,643L 未变） | 无生产代码变更 | 546bcb830ce69d178b06ba2629a0abd04e53603a | 8d4d9f5fca24f2937645b6ce90ef3e5b8cd41c435051feb93ae61f718d298f17 | c3088d56c9a76a3b58e9df3a77e8bc1a8f891a73dc35af2cb26867bab607fa16 | yes | passed |
| `REQ-EVIDENCE-FRESH-1:registry-readonly` | current | 真实 registry 哈希/mtime 前后比对 | phase0-boundary | real | current | none | `shasum -a 256` 与 `stat` | `0` | 真实项目级 registry 零写入；无第二 `.loopx/registry.json` | 未覆盖其他全局 registry 文件（Phase 0 未调用 loopx 写命令） | 546bcb830ce69d178b06ba2629a0abd04e53603a | 8d4d9f5fca24f2937645b6ce90ef3e5b8cd41c435051feb93ae61f718d298f17 | c3088d56c9a76a3b58e9df3a77e8bc1a8f891a73dc35af2cb26867bab607fa16 | yes | passed |

## 5. 证据新鲜度失效矩阵 (Freshness Invalidation Matrix)

| Trigger | Observed | State | Effect |
|---|---|---|---|
| `scope_fingerprint` | 8d4d9f5fca24f2937645b6ce90ef3e5b8cd41c435051feb93ae61f718d298f17（`git diff origin/main...546bcb8` 摘要） | current | 指纹漂移会使证据投影为 stale |
| `headRefOid` | 546bcb830ce69d178b06ba2629a0abd04e53603a | current | 新 head 需重跑本地门禁；其后仅回填本证据页属 docs-only，不使代码证据失效 |
| `contract_revision` | c3088d56c9a76a3b58e9df3a77e8bc1a8f891a73dc35af2cb26867bab607fa16 | current | `04-contract.md` 变化只走 Gate1 SHA |
| docs-only diff | yes（8 个文件均在 `specs/**` 与 `docs/adr/**`） | current | 纯文档变更不使代码证据失效 |
| `package.json` / `package-lock.json` | unchanged | current | 无变化 |

## 6. 需求追溯 (REQ-TRACE-3)

- `00-prd.md` 引用的全部 `REQ-*` 均为 `docs/prd/loopx-workflow.md` 既有条目，并在 [04-contract.md](04-contract.md) §1 追踪；本 Phase 0 无未追踪需求 WARN（未运行 `ingest`，以文档对账与 `docs-static-check` 核验为准）。
- 不新建 Trace Registry；`TR-1`..`TR-8` 与 AC-1..AC-12 的对应见契约 AC 矩阵。

## 7. 切片证据与残余风险

- Slice 1（Goal 身份 Resolver）：`unverified`（尚未实现；Gate1 后独立 PR，完成后补齐 resolver 单测、硬编码清零与完整元数据读回证据）。
- Slice 2（Todo/user_gate 投影）：`unverified`（尚未实现；完成后补齐 dry-run/execute/幂等/漂移/user_gate 授权证据与隔离 Canary）。
- Slice 3（Evidence artifact + Canary）：`unverified`（尚未实现；完成后补齐 `authority-sources` 读回、新鲜度更新与隔离 registry 完整性 Canary 证据）。
- **已知测试冲突（必须披露）**：`npm run test` 当前 exit 1，仅 2 项既有测试失败，均因新增 top-level `docs/adr/0036-native-loopx-project-state-completeness.md`（Proposed）触发 v1.2.2 时期的硬编码快照：
  1. `tests/unit/adr-status-drift.test.js`「真实仓库：ADR 状态零漂移闭环」——`scanAdrStatusDrift(docs/adr)` 将 Proposed 记为漂移（0036 在 Gate1 前必须为 Proposed 草案，`docs-static-check` 要求 Accepted 需 PR head 上的 `adr-accepted` 授权评论，Worker 无权伪造）。
  2. `tests/unit/slimming-wave0-guardrails.test.js`「AC-5/AC-6 ADR 生命周期收敛」——断言 `docs/adr/` 顶层 Active=11；加入 ADR-0036 后为 12（仍满足 ADR 索引 ≤12 的机械上限）。
  - Phase 0 允许写范围仅 `specs/features/loopx-native-adaptation/**` 与 `docs/adr/**`，禁止改动 `tests/**`/`lib/**`/`scripts/**`；故无法在本 PR 内更新这两个测试断言。建议 Gate1 主人裁决：在后续治理/实现切片中允许同步测试（Active=12 与 Proposed 草案期间豁免或 Accepted 后收敛），或由主人明确授权其他处置。
- Gate1 审阅清单与 bootstrap 风险见 PR 正文及 `01-decisions.md` D7；本页只记录事实，不宣称任何未执行的审批或门禁通过。
