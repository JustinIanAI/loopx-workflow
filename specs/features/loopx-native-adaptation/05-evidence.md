# Quality & Verification Evidence: loopx-native-adaptation

> Phase 0 Spec Anchor 与 Gate1 冻结证据页。本页不伪造 LoopX change-quality 收据、LoopX Gate 通过结论或未执行的测试结果；本阶段未执行 `loopx-flow approve`、`release-approve`、`merge`，未写入真实 LoopX registry。以下数据来自执行提交 `ab102b9cbd689454ed4889ff4405fcbee84c1f61` 的干净工作树实际本地执行；其后回填本证据页属 docs-only 变更，不改变 `04-contract.md` 冻结字节、生产面或测试代码。

## 1. LoopX 质量凭据 (Change Quality Receipt)

- **Status**: `unverified`
- **原因**: Phase 0 仅提交 Feature 胶囊、ADR-0036 与 Gate1 授权的最小治理测试快照，无生产代码、无门禁收据写入；`loopx-flow check`/`approve` 未运行，LoopX 原生 change-quality 收据与 `user_gate` 授权记录尚待 bootstrap 路径补齐（见 `01-decisions.md` D7/D9）。
- **Review Engine**: 未运行（PR #225 已转 Ready，等待 Codex R1 独立审查）
- **Receipt Chain**: `unverified (Gate1 owner-approved and recorded; no production code)`

## 2. 代码审查结论

- **Reviewer**: 待 Codex R1 独立审查（PR #225 Ready for Review）
- **Blocker 缺陷数**: 未评估
- **Warnings / Advisory**: Gate1 bootstrap 仍受未改造代码 `${feature}-goal` 查询路径限制；PR #225 仅记录主人授权的 GitHub Gate1/`adr-accepted` 授权评论，不伪造 LoopX 原生锁/`user_gate`。
- **反熵增治理**: 本 Phase 0 零生产代码；后续 Slice 遵守 `delete-first`、L0 单调棘轮（基线 25,643L）与 ADR-0036（Accepted）。

## 3. 本地硬门禁实测（Phase 0 Gate1 冻结，干净工作树实际执行）

- **Gate Results Source**: 本地 `npm run typecheck` / `npm run lint` / `npm run build` / `npm run test` 实际输出（非 `loopx-flow check` 收据）
- **执行时提交**: `ab102b9cbd689454ed4889ff4405fcbee84c1f61`
- **Gate Verdict**: `passed (typecheck/lint/build/test 全 exit 0；单测 1323：pass 1316、fail 0、skipped 7；验证 harness 24：pass 24、fail 0、skipped 0)`
- **补充文档核验**: `node scripts/docs-static-check.js --base origin/main` 对含治理测试快照的混合 diff 按脚本设计返回 exit 3（`不是纯文档 diff`）；纯文档子集在临时仓库复跑 exit 0，ADR 元数据/交叉引用/Markdown 三项 PASS；`node lib/contract-spec.js verify --contract specs/features/loopx-native-adaptation/04-contract.md --json` exit 0，`ok=true`、`goal_id=goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`、`allowed_write_scopes` 非空。
- **边界核验**: PR diff 为 9 个文件（`specs/features/loopx-native-adaptation/**`、`docs/adr/**` 与 Gate1 授权的最小治理测试快照 `tests/unit/slimming-wave0-guardrails.test.js`）；无 `lib/**`、`bin/**`、`scripts/**`、`package.json` 改动；真实项目级 registry 文件 SHA256 前后均为 `76636ea18a2ed966d8c86666f50a962941191be125c06fc409ddd793369f8c75`（mtime `1797240190`、size `15571` 不变）；worktree 无 `.loopx/registry.json`。
- **Gate1 授权记录**: 2026-12-15 主人经飞书 Card 2.0 一键决策（消息 `om_x100b7d259ee5f4a0c0a452cacaf6184`、`request_id=item22_pr225_phase0_gate1_01`、`choice=approve_gate1_pr225`）批准冻结契约、接受 ADR-0036，并授权最小更新既有治理测试快照；PR #225 上由 `accepted_by=JustinIanAI` 记录绑定精确契约 SHA/spec commit 的 gate=1 授权评论与绑定精确 head 的 `adr-accepted` 评论。

| 门禁动作 | 命令 | 退出码 | 实测状态 | 覆盖说明 | Oracle | Scope | Real-vs-Mock | 残余风险与假设 |
|---|---|---|---|---|---|---|---|---|
| `typecheck` | `npm run typecheck` | `0` | passed | TypeScript 类型检查 | `npm run typecheck` | spec-docs-and-test-snapshot | real | 无生产代码变更 |
| `lint` | `npm run lint` | `0` | passed | 语法、卫生、ADR 索引、agent-context、治理不变量、L0 棘轮（约 539ms） | `npm run lint` | spec-docs-and-test-snapshot | real | 仅有既有已合入本地分支 WARN，不阻断 |
| `build` | `npm run build` | `0` | passed | 构建与 CLI 入口健康度 | `npm run build` | spec-docs-and-test-snapshot | real | 无生产代码变更 |
| `test` | `npm run test` | `0` | passed | 主单测 1323：1316 pass / 0 fail / 7 skipped；验证 harness 24：24 pass / 0 fail；原两项 ADR 快照冲突已按 Gate1 授权收敛 | `npm run test` | spec-docs-and-test-snapshot | real | `adr-status-drift` 随 ADR-0036 转 Accepted 自然通过；`slimming-wave0-guardrails` Active 快照按授权由 11→12（注明 PR #225 授权新增 ADR-0036） |
| `docs-static (mixed diff)` | `node scripts/docs-static-check.js --base origin/main` | `3` | expected-mixed-diff | 脚本对非纯文档 diff（含 1 个授权测试文件）按设计返回 3；非文档错误 | `node scripts/docs-static-check.js --base origin/main` | mixed-diff | real | ADR 三项由纯文档子集复跑覆盖 |
| `docs-static (pure docs subset)` | 临时仓库复跑 `scripts/docs-static-check.js`（仅胶囊/ADR 文档 diff） | `0` | passed | ADR 元数据、相对链接/ADR/REQ 引用、围栏/注释/表格列数 3 项 PASS | `scripts/docs-static-check.js` | pure-docs-subset | real | 临时仓库仅用于隔离验证，不写入真实 registry |
| `contract-spec` | `node lib/contract-spec.js verify --contract specs/features/loopx-native-adaptation/04-contract.md --json` | `0` | passed | `ok=true`、`goal_id=goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`、0 Story、Allowed Write Scope 非空 | `lib/contract-spec.js` | frozen-contract | real | 冻结契约含 Gate1 授权记录；SHA256 由 PR 授权评论绑定 |
| `l0-ratchet` | `npm run lint`（含 `scripts/l0-ratchet.js`） | `0` | passed | L0 逐模块棘轮不增（基线 25,643L 未变） | `npm run lint` | spec-docs-and-test-snapshot | real | 无生产代码变更 |
| `registry-readonly` | 真实 registry SHA256/mtime/size 前后比对 | `0` | passed | 真实项目级 registry 零写入；worktree 无第二 `.loopx/registry.json` | `shasum -a 256` 与 `stat` | phase0-boundary | real | 未运行 `approve`/`release-approve`/`merge` 或任何 LoopX 写命令 |

## 4. 结构化证据合同 (16-Field Evidence Contract)

> Status 六态：unverified | recorded | current | stale | failed | unavailable。本页仅为 Phase 0 Spec Anchor 证据，不等同于 `check` 生成的四门禁 Receipt（未运行 `ingest`）。

| Evidence Ref | Status | Oracle | Scope | Real-vs-Mock | Freshness | Linked Receipt | Command | Exit Code | Coverage | Residual Risk | Head | Scope Fingerprint | Contract Revision | Docs Only | Gate Verdict |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `REQ-GATE-1:typecheck` | current | `npm run typecheck` | spec-docs-and-test-snapshot | real | current | none | `npm run typecheck` | `0` | TypeScript 类型检查 | 无 | ab102b9cbd689454ed4889ff4405fcbee84c1f61 | 75b13e9ccfa7c936b06b21cbc62388f353c22c5e5bc85ec643e790a9bbe4c6c4 | 49939a0db892a1d5cecfd7ada6496d4caeeebe0af6ce0c1419ba722d851a0c76 | no (authorized test snapshot) | passed |
| `REQ-GATE-1:lint` | current | `npm run lint` | spec-docs-and-test-snapshot | real | current | none | `npm run lint` | `0` | 语法/卫生/ADR 索引/agent-context/治理不变量/L0 棘轮 | 无 | ab102b9cbd689454ed4889ff4405fcbee84c1f61 | 75b13e9ccfa7c936b06b21cbc62388f353c22c5e5bc85ec643e790a9bbe4c6c4 | 49939a0db892a1d5cecfd7ada6496d4caeeebe0af6ce0c1419ba722d851a0c76 | no (authorized test snapshot) | passed |
| `REQ-GATE-1:build` | current | `npm run build` | spec-docs-and-test-snapshot | real | current | none | `npm run build` | `0` | 构建与 CLI 入口健康度 | 无 | ab102b9cbd689454ed4889ff4405fcbee84c1f61 | 75b13e9ccfa7c936b06b21cbc62388f353c22c5e5bc85ec643e790a9bbe4c6c4 | 49939a0db892a1d5cecfd7ada6496d4caeeebe0af6ce0c1419ba722d851a0c76 | no (authorized test snapshot) | passed |
| `REQ-GATE-1:test` | current | `npm run test` | spec-docs-and-test-snapshot | real | current | none | `npm run test` | `0` | 主单测 1323：1316 pass / 0 fail / 7 skipped；验证 harness 24：24 pass / 0 fail | 原两项 ADR 快照已按 Gate1 授权收敛 | ab102b9cbd689454ed4889ff4405fcbee84c1f61 | 75b13e9ccfa7c936b06b21cbc62388f353c22c5e5bc85ec643e790a9bbe4c6c4 | 49939a0db892a1d5cecfd7ada6496d4caeeebe0af6ce0c1419ba722d851a0c76 | no (authorized test snapshot) | passed |
| `REQ-DOCS-DELIVERY-1:docs-static` | current | `node scripts/docs-static-check.js --base origin/main` | mixed-diff | real | current | none | `node scripts/docs-static-check.js --base origin/main` | `3` | 混合 diff 按设计返回 3；纯文档子集 3 项 PASS | 测试快照不在纯文档检查范围 | ab102b9cbd689454ed4889ff4405fcbee84c1f61 | 75b13e9ccfa7c936b06b21cbc62388f353c22c5e5bc85ec643e790a9bbe4c6c4 | 49939a0db892a1d5cecfd7ada6496d4caeeebe0af6ce0c1419ba722d851a0c76 | no (authorized test snapshot) | passed-with-expected-mixed-diff |
| `REQ-CAPSULE-1:contract-verify` | current | `node lib/contract-spec.js verify` | frozen-contract | real | current | none | `node lib/contract-spec.js verify --contract specs/features/loopx-native-adaptation/04-contract.md --json` | `0` | `ok=true`、0 Story、Allowed Write Scope 非空、Goal ID 正确 | 契约 SHA 由 PR 授权评论绑定 | ab102b9cbd689454ed4889ff4405fcbee84c1f61 | 75b13e9ccfa7c936b06b21cbc62388f353c22c5e5bc85ec643e790a9bbe4c6c4 | 49939a0db892a1d5cecfd7ada6496d4caeeebe0af6ce0c1419ba722d851a0c76 | no (authorized test snapshot) | passed |
| `REQ-SLIMMING-1:l0-ratchet` | current | `npm run lint`（含 `scripts/l0-ratchet.js`） | spec-docs-and-test-snapshot | real | current | none | `npm run lint` | `0` | L0 逐模块棘轮不增（基线 25,643L 未变） | 无生产代码变更 | ab102b9cbd689454ed4889ff4405fcbee84c1f61 | 75b13e9ccfa7c936b06b21cbc62388f353c22c5e5bc85ec643e790a9bbe4c6c4 | 49939a0db892a1d5cecfd7ada6496d4caeeebe0af6ce0c1419ba722d851a0c76 | no (authorized test snapshot) | passed |
| `REQ-EVIDENCE-FRESH-1:registry-readonly` | current | 真实 registry 哈希/mtime/size 前后比对 | phase0-boundary | real | current | none | `shasum -a 256` 与 `stat` | `0` | 真实项目级 registry 零写入；无第二 `.loopx/registry.json` | 未覆盖其他全局 registry 文件（未调用 loopx 写命令） | ab102b9cbd689454ed4889ff4405fcbee84c1f61 | 75b13e9ccfa7c936b06b21cbc62388f353c22c5e5bc85ec643e790a9bbe4c6c4 | 49939a0db892a1d5cecfd7ada6496d4caeeebe0af6ce0c1419ba722d851a0c76 | no (authorized test snapshot) | passed |

## 5. 证据新鲜度失效矩阵 (Freshness Invalidation Matrix)

| Trigger | Observed | State | Effect |
|---|---|---|---|
| `scope_fingerprint` | 75b13e9ccfa7c936b06b21cbc62388f353c22c5e5bc85ec643e790a9bbe4c6c4（`git diff origin/main...ab102b9` 摘要） | current | 指纹漂移会使证据投影为 stale |
| `headRefOid` | ab102b9cbd689454ed4889ff4405fcbee84c1f61 | current | 新 head 需重跑本地门禁；其后仅回填本证据页属 docs-only，不改变契约 SHA 与测试快照 |
| `contract_revision` | 49939a0db892a1d5cecfd7ada6496d4caeeebe0af6ce0c1419ba722d851a0c76 | current | `04-contract.md` 变化只走 Gate1 SHA 与新的授权评论 |
| docs/governance-test diff | specs/docs + 1 个治理测试快照 | current | 本 Phase 0 含授权测试快照；生产代码不变 |
| `package.json` / `package-lock.json` | unchanged | current | 无变化 |

## 6. 需求追溯 (REQ-TRACE-3)

- `00-prd.md` 引用的全部 `REQ-*` 均为 `docs/prd/loopx-workflow.md` 既有条目，并在 [04-contract.md](04-contract.md) §1 追踪；本 Phase 0 无未追踪需求 WARN（未运行 `ingest`，以文档对账、`docs-static-check` 纯文档子集与 `contract-spec` 核验为准）。
- 不新建 Trace Registry；`TR-1`..`TR-8` 与 AC-1..AC-12 的对应见契约 AC 矩阵。

## 7. 切片证据与残余风险

- Slice 1（Goal 身份 Resolver）：`passed`（实现提交 `9ad22bf1f16f7ed3cf295ee9878503af7e24830e`；见 §8。Gate1 已冻结，本证据不替代独立 PR 审查/合入）。
- Slice 2（Todo/user_gate 投影）：`unverified`（尚未实现；完成后补齐 dry-run/execute/幂等/漂移/user_gate 授权证据与隔离 Canary）。
- Slice 3（Evidence artifact + Canary）：`unverified`（尚未实现；完成后补齐 `authority-sources` 读回、新鲜度更新与隔离 registry 完整性 Canary 证据）。
- **Gate1 冻结已闭环（2026-12-15）**：
  1. 主人经飞书 Card 2.0 一键决策（`om_x100b7d259ee5f4a0c0a452cacaf6184`、`request_id=item22_pr225_phase0_gate1_01`、`choice=approve_gate1_pr225`）批准 PR #225 Gate1 冻结契约与 ADR-0036 接受，并授权最小更新既有治理测试快照。
  2. `docs/adr/0036-native-loopx-project-state-completeness.md` 状态改为 `Accepted`，`docs/adr/README.md` Active 12/12 同步；`tests/unit/adr-status-drift.test.js` 真实仓库零漂移测试自然通过。
  3. `tests/unit/slimming-wave0-guardrails.test.js` 按授权仅将 Active ADR 快照由 11 更新为 12，并注明「PR #225 授权新增 ADR-0036」；全量测试与 CI 转绿。
  4. `04-contract.md` 置 `FROZEN & APPROVED` 并记录 Gate1 授权；`01-decisions.md` 落款 `APPROVED BY HUMAN (JustinIanAI@2026-12-15 11:18:00)` 并新增 D9 记录。
  5. PR #225 上记录由 `accepted_by=JustinIanAI` 发布的精确契约 SHA/head 的 gate=1 与 `adr-accepted` 授权评论，随后转 Ready for Review 等待 Codex R1。
- **残余风险 / 边界（不掩盖）**：
  - 本阶段不运行 `loopx-flow approve contract`（会写真实项目级 registry 且当前 `${feature}-goal` bootstrap 不匹配），不运行 `release-approve`、`merge`；真实项目 registry 保持零写入。LoopX 原生 `contract_revision` 锁与 `user_gate` 授权记录尚未写入，仍按 `01-decisions.md` D7/D9 由后续 Slice 1/主人裁决合法补齐；PR #225 授权评论只记录 GitHub 侧 Gate1/ADR 接受事实，不冒充 LoopX 原生锁。
  - `node scripts/docs-static-check.js --base origin/main` 对混合治理测试 diff 按设计返回 exit 3；纯文档子集复跑 exit 0，ADR 元数据/交叉引用/Markdown 三项通过。
  - Workbench v24 未消费 `goal_source_links`、无 change-quality 专用 UI、`status.py` 未填充 `goal_channel_projection.artifacts` 属上游边界，本仓不私改上游。
- 本页只记录事实，不宣称任何未执行的 LoopX 原生审批、收据或合入通过。

## 8. Slice 1 实现证据（Goal 身份统一 Resolver，2026-12-15）

> 本页在实现提交 `9ad22bf1f16f7ed3cf295ee9878503af7e24830e`（基线 `origin/main @ 669fe6d26614811b582115ca37db3a3fe25c1805`）的干净工作树上采集；其后提交仅回填本证据页，不改变 `04-contract.md` 冻结字节、生产面或测试代码。未运行 `approve contract`、`release-approve`、`merge`，未写入任何真实 registry。

### 8.1 变更范围与 AC 对应

- **提交**：`9ad22bf1f16f7ed3cf295ee9878503af7e24830e`（`feat(resolver): unify Goal/Feature resolver for Slice 1`），相对 `origin/main`：`38 files changed, 840 insertions(+), 444 deletions(-)`；分类：`lib/**` 15 文件 `+337/-392`（净删除 55 行）、`tests/**` 21 文件 `+496/-45`、`docs/**` 2 文件 `+7/-7`。
- **生产文件**：`lib/feature-identity.js`（唯一 Resolver 入口）、`lib/feature-closeout.js`、`lib/review-governance.js`、`lib/workflows/{approve,auth-gate,check,core,merge,pr,review,runtime,status,status-next,todo}.js`；另为验证夹具提交更新 `lib/workflows/prove-surface.js`（`lib/**` 属于冻结契约 Allowed Write Scope；仅同步 golden 契约/离线 fake registry 的 `LoopX Goal` 与完整 Goal 元数据，保证 verification-harness 真实 Step 4 Gate1 路径可运行，未弱化断言）。
- **文档先改**：`docs/prd/loopx-workflow.md`（`REQ-FEATURE-GOAL-BINDING-1`/`REQ-STATUS-NEXT-1`）与 `docs/design/loopx-workflow-design.md` 对应节已先于代码更新；未修改冻结的 `specs/features/loopx-native-adaptation/01~04`。
- **AC-2 / TR-1 / TR-2**：Resolver 优先级为显式 `--feature`/`--goal-id` > 冻结契约 `LoopX Goal` 与 PR `loopx-meta`（须一致）> 分支前缀 `feature/<name>[/<slice>]`（分支仅定 Feature/Slice，不推导 Goal）；支持原生 `goal-<uuid>`（含真实 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`）。冲突/缺失/歧义/元数据不完整分别返回 `GOAL_BINDING_CONFLICT`、`GOAL_NOT_FOUND`、`GOAL_AMBIGUOUS`、`GOAL_METADATA_INCOMPLETE` 等 fail-closed 非 0；读取 canonical registry 校验 `1 Feature:1 Goal` 并返回完整元数据 `id/display_name/status/role/repo/state_file/authority_sources/coordination/storage_target/registered_agents`。
- **AC-3 / TR-3**：`grep -rn '\$\{feature\}-goal' lib bin scripts` 仅剩 `lib/feature-identity.js:78` 的唯一 legacy 只读兼容分支（带 `// shortcut: legacy read-only fallback; target=ADR-0036; remove-by=Wave-4`）；写路径使用 legacy 派生返回 `GOAL_LEGACY_WRITE_FORBIDDEN`；`status --next` 只读投影 Goal 元数据且失败标记 `NOT_VERIFIED`；worktree 不存在第二 `.loopx/registry.json`。边界说明：不在 Slice 1 14 文件清单内的 `lib/workflows/doctor.js`、`lib/workflows/quality-ingest.js` 仍有 `${ident.feature}-goal`/`${options.feature}-goal` 间接派生，按写范围约束未改动，留待后续收敛。
- **AC-4 / AC-11**：新增 `tests/unit/goal-resolver-slice1.test.js` 15 用例（优先级、冲突、legacy 只读/写拒绝、真实 `goal-d6ce...` 只读完整元数据、registry 缺失/不完整/歧义、静态硬编码清零断言）；既有 Gate1/Gate2/review/issue 安全断言未弱化。

### 8.2 本地硬门禁实测（实现提交干净工作树）

- **Gate Results Source**：本地 `npm run typecheck` / `npm run lint` / `npm run build` / `npm run test` / `npm run verify` 实际输出（非 `loopx-flow check` 收据）
- **执行时提交**：`9ad22bf1f16f7ed3cf295ee9878503af7e24830e`
- **Gate Verdict**：`passed`
- **L0 棘轮**：`node scripts/l0-ratchet.js` 输出 `[✓] 精简棘轮 PASS（逐模块只降不升 + shortcut 未到期 + 本地 Git 事实）`；当前生产代码行合计 `25,615`，较基线 `25,643` 净降 `28` 行；逐模块 lines/top_level/functions 均未上升。
- **real-vs-mock**：resolver/registry/goal-projection 逻辑与新增测试为 real（隔离临时仓库/临时 `LOOPX_REGISTRY`）；既有 e2e 中的 loopx/gh 替身属既有 contract fake，未新增对真实 registry 的写路径。

| 门禁动作 | 命令 | 退出码 | 实测状态 | 覆盖说明 | Oracle | Scope | Real-vs-Mock | 残余风险与假设 |
|---|---|---|---|---|---|---|---|---|
| `typecheck` | `npm run typecheck` | `0` | passed | `tsc --noEmit` 全量类型检查 | `npm run typecheck` | slice1-resolver | real | 无 |
| `lint` | `npm run lint` | `0` | passed | 12 项 Lint + `[L0-ratchet] PASS`（约 451ms） | `npm run lint` | slice1-resolver | real | 仅有既有已合入本地分支 WARN，不阻断 |
| `build` | `npm run build` | `0` | passed | 构建产物与 CLI 入口权限/健康度 100% | `npm run build` | slice1-resolver | real | 无 |
| `test` | `npm run test` | `0` | passed | 主单测 1339：1331 pass / 0 fail / 8 skipped；verification-harness 24：24 pass / 0 fail / 0 skipped | `npm run test` | slice1-resolver | real+既有合同 fake | 跳过项均为既有环境/条件用例 |
| `verify` | `npm run verify` | `0` | passed | typecheck + lint(L0 PASS) + build + test 全绿 | `npm run verify` | slice1-resolver | real+既有合同 fake | 未替代 Gate2 人工审批 |
| `resolver-slice1` | `node --test tests/unit/goal-resolver-slice1.test.js` | `0` | passed | 15 tests / 15 pass / 0 fail，覆盖 AC-2/AC-3/AC-4 定点矩阵 | `node --test` | slice1-resolver | real | 单元隔离 |
| `status-next(default)` | `bin/loopx-flow status --next loopx-native-adaptation --format json` | `1` | expected-blocked | `read_only=true`；默认 canonical main registry（20 goals）不含 `goal-d6ce...` → `result=NOT_VERIFIED`、`goal_id=""`、`goal_error=GOAL_NOT_FOUND`、`stage=gate1`、`blocked=[loopx_status_task_graph, change_quality_verify, pr-review, goal_identity]`、`recommendation.command=loopx-flow doctor` | `bin/loopx-flow status --next` | read-only projection | real | 未写 registry；说明真实 Goal 仅存在于 dev registry，非本 PR 改绑范围 |
| `status-next(dev-registry)` | `LOOPX_REGISTRY=<loopx-runtime-root>/loopx-workflow-dev.registry.json bin/loopx-flow status --next loopx-native-adaptation --format json` | `1` | expected-blocked | `read_only=true`；`goal_id=goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`、`goal_source=contract`、`result=BLOCKED`；`goal_metadata` 完整投影 display_name/status=active/role=primary/repo/state_file/authority_sources=[]/coordination.registered_agents=[antigravity]/storage_target=sqlite+hard_lease；`blocked=[pr-review readiness ready=false]`；`recommendation.command=loopx-flow approve contract loopx-native-adaptation`；`drift_alarms=[pr_head_mismatch PR #225 head 8e1cd39394 != local HEAD 9ad22bf1f1]` | `bin/loopx-flow status --next` | read-only projection | real | 命令只读，未写任何 registry |
| `registry-readonly` | 真实 registry SHA256/mtime/size 前后比对 | `0` | passed | 见 §8.3 哈希表；执行命令与全量测试前后三份真实 registry 均不变 | `shasum -a 256` 与 `stat` | real-registry-boundary | real | 未运行 `approve`/`release-approve`/`merge` |
| `second-registry-absent` | `test ! -e .loopx/registry.json` | `0` | passed | worktree 无第二 `.loopx/registry.json`；新增/修改测试均使用隔离临时 `LOOPX_REGISTRY` | shell `test` | worktree-boundary | real | 无 |

### 8.3 真实 registry 只读边界（前后一致）

| Registry | SHA256 | mtime | size |
|---|---|---|---|
| `<repo-root>/.loopx/registry.json` | `2b41324d440cd52383251a79d667dd4ec73179c13f5c709cb22dd6d615a85c1b` | `1797324271` | `60486` |
| `<loopx-runtime-root>/loopx-workflow-dev.registry.json` | `76636ea18a2ed966d8c86666f50a962941191be125c06fc409ddd793369f8c75` | `1797240190` | `15571` |
| `<user-home>/.loopx/registry.global.json` | `9311db0795c0811b725fb2b061ebf4e04001186b0b4686c0f28e2e7031639932` | `1797324271` | `224653` |

### 8.4 Slice 1 残余风险 / 未纳入本切片

- Slice 2（Todo/user_gate 写投影）与 Slice 3（Evidence artifact 回挂）未实现；本切片不会执行任何 Todo/Evidence/registry 写操作。
- `status --next` 对默认 canonical main registry 仍因目标 Goal 不在该 registry 返回 `NOT_VERIFIED`/`GOAL_NOT_FOUND`；使用只读 dev registry 时完整元数据投影成功但按既有 drift/readiness 事实返回 `BLOCKED`，未伪造 Gate 通过或 readiness。
- `lib/workflows/doctor.js` / `lib/workflows/quality-ingest.js` 的间接 Goal 派生不在 Slice 1 14 文件写清单内，按约束未改动，需后续独立收敛。
- Gate1/Gate2 授权与合入仍只由授权人执行；本 PR 不自行 merge、关闭 Goal、打 Tag 或发送外部消息。

## 9. Slice 1 Codex Round 1 闭环证据（2026-12-16）

> 本轮针对 PR #226 @ `e3a5000c12bf6952ad90d764d4ddb7add5b4f435` 的 Codex Round 1 2×P1 + 2×P2 审查意见，在实现提交 `9b6257474c2dbb7526b1760b799ddca872c983ba`（基线 `e3a5000`）的干净工作树上采集；其后提交仅回填本证据页，不改变冻结的 `specs/features/loopx-native-adaptation/01~04`、生产面或测试代码。未运行 `approve contract`、`release-approve`、`merge`，未写入任何真实 registry。

### 9.1 4 项审查意见闭环

- **R1-F1 / P1（`lib/workflows/merge.js`）**：`cmdMerge` 中显式 `--goal-id` 与契约/PR meta/分支输入统一经由 `lib/feature-identity.js` 的 `resolveFeatureIdentity(..., { mode: 'write' })` 解析；显式值与契约/PR meta 不一致立即 `GOAL_BINDING_CONFLICT` fail-closed，冲突时在任何 `gh pr merge` / `loopx goal-lifecycle` 调用之前退出。回归用例：`R1-F1：merge 显式 --goal-id 与契约/meta 冲突时 fail-closed，零 gh pr merge/goal-lifecycle`（`tests/unit/goal-resolver-slice1-round1.test.js`）。
- **R1-F2 / P1（`lib/workflows/review.js`）**：`resolveGoalId` 不再条件式返回空串，所有 review 路径（模型审查、宿主委派、summary、`--verify-fixes` 前置）无条件走 Resolver，分支/PR meta 的 Feature 指向契约均读取并交叉校验；非 feature 分支也通过 PR meta 的 feature 定位 `04-contract.md`，写路径禁止空结果。`runHostDelegation` 与 `cmdReview` 的 `pr-review` 调用无条件携带 `--goal-id`。回归用例：`R1-F2：review 非 feature 分支仍按 PR meta 的 feature 读取契约并拦截 goal 冲突`、`R1-F2：review 无显式/meta/契约输入时写路径 Fail-Closed 且零 packet 拉取`；同步更新 `review-goal-id-precedence`、`review-host-delegation-gates` 夹具（未弱化安全断言）。
- **R1-F3 / P2（`lib/workflows/todo.js`）**：只读 `todoPlan` 的 Resolver 与 `verifyContractStage` 均显式使用 `mode: 'read'`，合法 legacy 胶囊（无 `LoopX Goal`）可生成计划；`todoLease` / claim/done 等写路径仍以写模式拒绝并返回 `GOAL_LEGACY_WRITE_FORBIDDEN`。回归用例：`R1-F3：todo plan 只读 read 模式兼容 legacy 胶囊且零写调用；claim 写路径仍拒绝 GOAL_LEGACY_WRITE_FORBIDDEN`。
- **R1-F4 / P2（`lib/workflows/pr.js`、`lib/workflows/review.js`）**：`createPr` / `buildTopic` / review 的 `resolveGoalId` 在 Resolver 前调用 `ctx.requireRegistry()`，复用既有 runtime-registry 合法回退链（`loopx --format json status` projection envelope 校验）；显式 `LOOPX_REGISTRY` 指向不存在路径或 linked worktree 仍按 ADR-0027 fail-closed。回归用例：`R1-F4：pr create 本地 registry 缺失时经 requireRegistry() runtime fallback 成功`、`R1-F4：显式 LOOPX_REGISTRY 不存在路径 fail-closed 且不回退 status`、`R1-F4：review 宿主委派在本地 registry 缺失时经 requireRegistry() runtime fallback 解析 Goal`。

### 9.2 本地硬门禁实测（实现提交干净工作树）

- **Gate Results Source**：本地 `npm run verify`（内含 `npm run typecheck` / `npm run lint` / `npm run build` / `npm run test`）实际输出（非 `loopx-flow check` 收据）
- **执行时提交**：`9b6257474c2dbb7526b1760b799ddca872c983ba`
- **Gate Verdict**：`passed`
- **TDD 证据**：新增 `tests/unit/goal-resolver-slice1-round1.test.js` 7 用例先红后绿；专项复核 `node --test tests/unit/goal-resolver-slice1-round1.test.js tests/unit/delivery-review-merge-lock.test.js tests/unit/review-model-effort-passthrough.test.js tests/unit/mode-a-formal-review-switch.test.js tests/unit/review-goal-id-precedence.test.js tests/unit/review-host-delegation-gates.test.js` 为 42 tests / 42 pass / 0 fail；merge 相关回归 `adr-0022` / `adr-0020` / `verify-fixes-133` / `adr-0012` / `invariants-property` / `fastpath-protection` 为 121 tests / 121 pass / 0 fail。
- **L0 棘轮**：`[L0-ratchet] 精简棘轮 PASS`；当前生产代码行合计 `25,608`，较基线 `25,643` 净降 `35` 行；修改模块逐项不升：`lib/workflows/merge.js` 818（基线 829）、`lib/workflows/pr.js` 399（基线 399）、`lib/workflows/review.js` 761（基线 761，functions 41≤42）、`lib/workflows/todo.js` 371（基线 373）。
- **real-vs-mock**：4 项修复及新增回归使用隔离临时仓库 / 隔离临时 `LOOPX_REGISTRY`，未访问或写入真实 registry；既有 CLI 夹具中的 loopx/gh 替身属合同 fake，未新增真实写路径。

| 门禁动作 | 命令 | 退出码 | 实测状态 | 覆盖说明 | Oracle | Scope | Real-vs-Mock | 残余风险与假设 |
|---|---|---|---|---|---|---|---|---|
| `typecheck` | `npm run typecheck` | `0` | passed | `tsc --noEmit` 全量类型检查 | `npm run typecheck` | slice1-r1 | real | 无 |
| `lint` | `npm run lint` | `0` | passed | 12 项 Lint + `[L0-ratchet] PASS` | `npm run lint` | slice1-r1 | real | 仅有既有已合入本地分支 WARN，不阻断 |
| `build` | `npm run build` | `0` | passed | 构建产物与 CLI 入口权限/健康度 100% | `npm run build` | slice1-r1 | real | 无 |
| `test` | `npm run test` | `0` | passed | 主单测 1346：1338 pass / 0 fail / 8 skipped；verification-harness 24：24 pass / 0 fail / 0 skipped | `npm run test` | slice1-r1 | real+既有合同 fake | 跳过项均为既有环境/条件用例 |
| `verify` | `npm run verify` | `0` | passed | typecheck + lint(L0 PASS) + build + test 全绿 | `npm run verify` | slice1-r1 | real+既有合同 fake | 未替代 Gate2 人工审批 |
| `r1-regression` | `node --test tests/unit/goal-resolver-slice1-round1.test.js` | `0` | passed | 7 tests / 7 pass / 0 fail；4 项审查意见定点矩阵 | `node --test` | slice1-r1 | real | 单元隔离临时仓库 |
| `merge-regression` | `node --test` merge/review 既有套件（见 §9.2） | `0` | passed | 42 + 121 tests 全绿；既有 Gate1/Gate2/review/issue 安全断言未弱化 | `node --test` | slice1-r1 | real+既有合同 fake | 无 |
| `registry-readonly` | 真实 registry SHA256/mtime/size 前后比对 | `0` | passed | 见 §9.3；执行命令与全量测试前后三份真实 registry 均不变 | `shasum -a 256` 与 `stat` | real-registry-boundary | real | 未运行 `approve`/`release-approve`/`merge` |
| `second-registry-absent` | `test ! -e .loopx/registry.json` | `0` | passed | worktree 无第二 `.loopx/registry.json`；所有新增/修改测试使用隔离临时 `LOOPX_REGISTRY` 或临时仓库 | shell `test` | worktree-boundary | real | 无 |

### 9.3 真实 registry 只读边界（前后一致）

| Registry | SHA256 | mtime | size |
|---|---|---|---|
| `<repo-root>/.loopx/registry.json` | `2b41324d440cd52383251a79d667dd4ec73179c13f5c709cb22dd6d615a85c1b` | `1797324271` | `60486` |
| `<loopx-runtime-root>/loopx-workflow-dev.registry.json` | `76636ea18a2ed966d8c86666f50a962941191be125c06fc409ddd793369f8c75` | `1797240190` | `15571` |
| `<user-home>/.loopx/registry.global.json` | `9311db0795c0811b725fb2b061ebf4e04001186b0b4686c0f28e2e7031639932` | `1797324271` | `224653` |

### 9.4 残余风险 / 边界

- 本轮未实现 Slice 2 Todo 写投影或 Slice 3 Evidence artifact 回挂；未修改冻结的 `specs/features/loopx-native-adaptation/01~04`。
- 未弱化或删除既有 Gate1/Gate2/review/issue 安全测试；仅按新的 fail-closed 写路径契约补充测试夹具的显式 `--goal-id` / 隔离 registry Goal，以及更新 R1-F2 写路径空输入预期。
- Gate1/Gate2 授权、PR 合入与 CI 复核由授权协调流程执行；本 PR 不自行 merge、关闭 Goal、打 Tag 或发送外部消息。

## 10. Slice 1 Codex Round 2 闭环证据（2026-12-16）

> 本轮针对 PR #226 @ `627e7b70e0b156a9fe3d0e1197d8f6bd3c87a428` 的 Codex Round 2 4×P2 审查意见（R2-F1..R2-F4），在实现提交 `8033b5d2d80a32345b8fac3ad8c90c7f4f6af24d`（基线 `627e7b7`）的干净工作树上采集；其后提交仅回填本证据页，不改变冻结的 `specs/features/loopx-native-adaptation/01~04`、生产面或测试代码。未运行 `approve contract`、`release-approve`、`merge`，未写入任何真实 registry。

### 10.1 4 项审查意见闭环

- **R2-F1 / P2（`lib/workflows/status.js`）**：`cmdStatusNext` 在 `terminal === 'active'` 首次调用 Resolver 前尝试 `ctx.requireRegistry()`，对齐既有 runtime-registry 回退链（`loopx --format json status` + `loopx_projection_envelope_v0` 校验），并用 `try/catch` 保持只读语义与不抛异常；回退不可用时 Resolver 仍按 `GOAL_NOT_FOUND`/`goal_identity` 降级为 `NOT_VERIFIED`，不伪造元数据。回归用例：`R2-F1：status --next 本地 registry 缺失时经 runtime-registry fallback 投影 Goal 元数据且只读`（`tests/unit/goal-resolver-slice1-round2.test.js`），断言 `read_only=true`、`goal_id`/完整 `goal_metadata`、`goal_error=null`、零 registry 写入、无本地 `.loopx/registry.json`、后续只读调用绑定 `--registry <runtime registry>`、无 `todo add/claim`。
- **R2-F2 / P2（`lib/workflows/core.js`）**：`cmdArchive` 在「仅源归档」与「仅归档幂等重入」两个 Resolver 前均调用 `ctx.requireRegistry()`，复用 runtime-registry 回退链；显式 `LOOPX_REGISTRY` 不存在路径或 linked worktree 仍按 ADR-0027 fail-closed，不回退探询。回归用例：`R2-F2：archive 本地 registry 缺失时经 runtime-registry fallback 完成仅源归档与幂等重入，且保持 fail-closed`，断言两次回退各一次 `--format json status`、仅源归档与幂等重入均成功且不嵌套、runtime registry 字节不变、显式缺失路径非 0 且不再新增 status 探询。
- **R2-F3 / P2（`lib/workflows/review.js`）**：新增单行 `reviewFeature(ctx, snap)`，本地分支优先，detached exact-head 时从 PR snapshot 的 `headRefName` 经 `parseBranchIdentity` 识别 feature 契约；已接入 `runHostDelegation`、`cmdReview`（preReview/模型路径）、`runVerifyFixesPreflight` 与 `emitSummary` 汇总路径，显式 `--goal-id` 与 PR `headRefName` 契约冲突仍由统一 Resolver fail-closed。回归用例：`R2-F3：detached exact-head + 无 loopx-meta 时按 PR headRefName 的 feature 读取契约并解析 Goal`、`R2-F3：detached exact-head 下 PR headRefName 契约与显式 --goal-id 冲突必须 fail-closed 且零 packet`。
- **R2-F4 / P2（`lib/workflows/approve.js`、`lib/workflows/todo.js`、`lib/workflows/check.js`）**：`verifyContractStage` 接受并透传调用方显式/已解析 `goalId` 作为 `cliGoalId`；`todoPlan` 二次 Gate1 解析传 `goalId`，`cmdCheck` 统一传已解析 `resolvedGoal`，避免原生 Goal 被回退为 legacy 派生；legacy 契约 + 显式 native Goal 的只读兼容保持不变，写路径仍拒绝 legacy 派生。回归用例：`R2-F4：legacy 契约 + 显式 native Goal 的 todo plan 只读兼容，二次 Gate1 解析不得丢失 --goal-id`（断言 `read_only=true`、`goal_id=NATIVE_GOAL`、`todo list`/`todo plan` 均携带 `--goal-id`、零 registry 写入与零 `todo add`）。

### 10.2 本地硬门禁实测（实现提交干净工作树）

- **Gate Results Source**：本地 `npm run verify`（内含 `npm run typecheck` / `npm run lint` / `npm run build` / `npm run test`）实际输出（非 `loopx-flow check` 收据）
- **执行时提交**：`8033b5d2d80a32345b8fac3ad8c90c7f4f6af24d`
- **Gate Verdict**：`passed`
- **TDD 证据**：新增 `tests/unit/goal-resolver-slice1-round2.test.js` 5 用例先红后绿（初始 5/5 失败，修复后 5/5 通过）；定向回归 19 个既有/新增相关套件共 229 tests / 229 pass / 0 fail；全量 verify 0 fail。
- **L0 棘轮**：`[L0-ratchet] 精简棘轮 PASS`（`npm run lint` 内输出 `[L0-ratchet] 精简棘轮 PASS`）；当前生产代码行合计 `25,610`，较基线 `25,643` 净降 `33` 行；修改模块逐项不升：`lib/workflows/status.js` 231（基线 233）、`lib/workflows/core.js` 347（基线 348）、`lib/workflows/approve.js` 368（基线 368，同物理行扩展 JSDoc）、`lib/workflows/todo.js` 371（基线 373）、`lib/workflows/check.js` 320（基线 320）、`lib/workflows/review.js` 760（基线 761，functions 42≤42）。
- **real-vs-mock**：4 项修复及新增回归使用隔离临时仓库 / 隔离临时 `LOOPX_REGISTRY` 或 mock loopx/gh 夹具，未访问或写入真实 registry；既有 CLI 夹具中的 loopx/gh 替身属合同 fake，未新增真实写路径。

| 门禁动作 | 命令 | 退出码 | 实测状态 | 覆盖说明 | Oracle | Scope | Real-vs-Mock | 残余风险与假设 |
|---|---|---|---|---|---|---|---|---|
| `typecheck` | `npm run typecheck` | `0` | passed | `tsc --noEmit` 全量类型检查 | `npm run typecheck` | slice1-r2 | real | 无 |
| `lint` | `npm run lint` | `0` | passed | 12 项 Lint + `[L0-ratchet] 精简棘轮 PASS` | `npm run lint` | slice1-r2 | real | 仅有既有已合入本地分支 WARN，不阻断 |
| `build` | `npm run build` | `0` | passed | 构建产物与 CLI 入口权限/健康度 100% | `npm run build` | slice1-r2 | real | 无 |
| `test` | `npm run test` | `0` | passed | 主单测 1351：1343 pass / 0 fail / 8 skipped；verification-harness 24：24 pass / 0 fail / 0 skipped | `npm run test` | slice1-r2 | real+既有合同 fake | 跳过项均为既有环境/条件用例 |
| `verify` | `npm run verify` | `0` | passed | typecheck + lint(L0 PASS) + build + test 全绿 | `npm run verify` | slice1-r2 | real+既有合同 fake | 未替代 Gate2 人工审批 |
| `r2-regression` | `node --test tests/unit/goal-resolver-slice1-round2.test.js` | `0` | passed | 5 tests / 5 pass / 0 fail；R2-F1..R2-F4 定点矩阵 | `node --test` | slice1-r2 | real | 单元隔离临时仓库 |
| `targeted-regression` | `node --test` 19 个相关套件（见 §10.2） | `0` | passed | 229 tests / 229 pass / 0 fail；既有 Gate1/Gate2/status-next/archive/todo/review/check 安全断言未弱化 | `node --test` | slice1-r2 | real+既有合同 fake | 无 |
| `registry-readonly` | 真实 registry SHA256/mtime/size 前后比对 | `0` | passed | 见 §10.3；执行命令与全量测试前后三份真实 registry 均不变 | `shasum -a 256` 与 `stat` | real-registry-boundary | real | 未运行 `approve`/`release-approve`/`merge` |
| `second-registry-absent` | `test ! -e .loopx/registry.json` | `0` | passed | worktree 无第二 `.loopx/registry.json`；所有新增/修改测试使用隔离临时 `LOOPX_REGISTRY` 或临时仓库 | shell `test` | worktree-boundary | real | 无 |

### 10.3 真实 registry 只读边界（前后一致）

| Registry | SHA256 | mtime | size |
|---|---|---|---|
| `<repo-root>/.loopx/registry.json` | `2b41324d440cd52383251a79d667dd4ec73179c13f5c709cb22dd6d615a85c1b` | `1797324271` | `60486` |
| `<loopx-runtime-root>/loopx-workflow-dev.registry.json` | `76636ea18a2ed966d8c86666f50a962941191be125c06fc409ddd793369f8c75` | `1797240190` | `15571` |
| `<user-home>/.loopx/registry.global.json` | `9311db0795c0811b725fb2b061ebf4e04001186b0b4686c0f28e2e7031639932` | `1797324271` | `224653` |

### 10.4 残余风险 / 边界

- 本轮未实现 Slice 2 Todo 写投影或 Slice 3 Evidence artifact 回挂；未修改冻结的 `specs/features/loopx-native-adaptation/01~04`。
- 未弱化或删除既有 Gate1/Gate2/review/issue 安全测试；新增测试仅使用隔离临时目录/临时 registry。
- `reviewFeature` 在 detached exact-head 且 PR `headRefName` 非 `feature/<name>[/<slice>]` 时不推导 Feature，继续按既有 PR meta/显式 `--goal-id` 路径 fail-closed 或解析。
- Gate1/Gate2 授权、PR 合入与 CI 复核由授权协调流程执行；本 PR 不自行 merge、关闭 Goal、打 Tag 或发送外部消息。

## 11. Slice 2 Todo / user_gate 投影证据（2026-12-16）

> 本切片按冻结 `04-contract.md` §1.2/§2/§6 实现 TR-4 / TR-5（AC-5 / AC-6 / AC-7 / AC-11）。PRD/设计修订先于代码落盘；在实现提交 `9a738d7973b6f00479a764496c3e548cd3baa1e8` 的干净工作树上采集。未运行 `approve contract`、`release-approve`、`merge`，未写入任何真实 registry；冻结胶囊 `01~04`、真实 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5` 状态均未改动。

### 11.1 实现范围与行为闭环

- **`loopx-flow todo project <feature> [--plan <file>] [--execute] [--goal-id <gid>] [--supersede <todo-id> ...]`**（`lib/workflows/todo-helpers.js` + `lib/workflows/todo.js` 分派）：
  - `todo plan` 保持只读零写入；`todo project` 默认 dry-run 零写入，仅 `--execute` 写入，`--execute --dry-run` 同时出现退出码 2。
  - 前置统一 Resolver（写模式拒绝 legacy 派生）解析 Goal，要求 `04-contract.md` 为 `FROZEN & APPROVED` 且 SHA256 等于 Goal 锁定 `contract_revision`；`--plan` 严格按 `loopx_planning_batch_proposal_v1` 校验并输出字段明细（缺失 `expected_provider_revision`/`outcome`/`todos` 等非 0 零写入）。
  - 隔离三元组 `task_domain=code`、真实 git remote 派生的 `task_repository`、契约 `Allowed Write Scope` 非空 `required_write_scopes` 缺任一非 0 零写入。
  - `--execute` 调用原生 `todo plan-batch --dry-run` 预检（已存在当前任务时跳过；原生普通规划路径/不支持错误按 fallback 记录；致命错误透传非 0），逐条 `todo add --role agent --operation-id wf-task:<feature>:<sha12>:<task_key> --task-domain code --task-repository ... --required-write-scope ... --note wf-task:...` 幂等写入；`todo project-markdown --goal-id --provider-revision --execute` 由 LoopX 原生渲染 `ACTIVE_GOAL_STATE.md`；随后读回 `status --include-task-graph` + `todo list` 校验任务、旧 Todo supersede 与 user_gate 完整存在。
  - 契约 SHA / 任务键漂移旧 Todo 未显式 `--supersede` 非 0 且列出 todo-id、零写入；显式 `--supersede` 先受管 `todo claim` 再原生 `todo supersede --successor-todo-id ... --reason "wf-project-drift successor=<id>"`，保留历史；重复同结果 `--execute` 由原生 `operation_id` 重放幂等且不再触发 plan-batch/新增 Todo。
  - 不创建独立 Todo 账本、本地计划文件或 Trace Registry；Todo 文本携带 `[AC-*]`/`[REQ-*|TR-*|Story-*]` 标签，原生 `note` 携带 `wf-task:<feature>:<sha12>:<task_key>` 归属标记。
- **`user_gate` 幂等投影**（`lib/workflows/todo-helpers.js` + `lib/workflows/approve.js` 接入点）：
  - `todo project` 将待决 Gate1/Gate2 以原生 `role=user`、`task_class=user_gate`、`--decision-scope`（Gate1 `other:goal:<contractSha>`，Gate2 `other:goal:<contractSha>:gate2:<pr>:<head12>`）、`--global-gate` open Todo 投影；均已存在/已批准时幂等读回。
  - `approve contract` Gate1 与 `release-approve` 授权评论路径调用共享完成逻辑：授权后以原生 `todo complete --decision-outcome approve --evidence <固定 evidence>` 完成对应 Gate1/Gate2 user_gate；重复同结果幂等跳过；既有 approve evidence 不一致或 reject/cancel 冲突 Fail-Closed，不覆盖历史；Gate1 锁哈希、评论签名/作者校验、`contract_revision` 校验、Gate2 head 绑定安全断言未弱化（`approve.js` 仅替换原 todo add/complete 调用为共享幂等实现）。
  - 既有 `prove-surface.js` 合同 fake 在重置胶囊后同时重置 fake userGates 状态，以隔离 independent 与 single_owner 两个独立授权场景；新增 `todo list` schema 夹具仅服务既有 Gate1 合同 fake，不改变真实 LoopX 语义。
- **文档先行**：`docs/prd/loopx-workflow.md` 修订 `REQ-GOAL-PLANNING-1` / `REQ-TODO-TRACE-1`；`docs/design/loopx-workflow-design.md` §3.1 新增 `todo project` 命令行与 §10 失败矩阵扩展；不修改冻结 `specs/features/loopx-native-adaptation/01~04`。

### 11.2 测试矩阵（Real vs Mock）

| 测试套件 | 用例数 | 结果 | 类型 | 覆盖重点 |
|---|---:|---|---|---|
| `tests/unit/todo-project.test.js` | 6 | 6 pass / 0 fail | 合同 Fake CLI（状态机） | dry-run 零写入与互斥参数；未冻结/篡改/缺 remote/缺 scopes/非法 plan 明细零写入；`--execute` 参数、三元组、operation_id、note、user_gate、plan-batch、project-markdown、读回、二次幂等；SHA 漂移无 supersede 零写入列 id / 显式 supersede claim+supersede；project 遇到 reject/cancel 不覆盖；release-approve Gate2 完成、重复幂等、reject/evidence 不一致 Fail-Closed |
| `tests/unit/todo-project-canary.test.js` | 1 | 1 pass / 0 fail | **真实 LoopX 2.4.2 CLI** + 隔离临时仓库/Registry/Home/Runtime/Tmp | Real Isolated CLI Canary（AC-7）：真实 bootstrap/configure-goal/register-agent、真实 Gate1 `approve contract`、dry-run 零 Todo、`todo project --execute` 写任务 + Gate1 approved + Gate2 open；真实 `loopx todo list`/`status --goal-id --include-task-graph`/`ACTIVE_GOAL_STATE.md` 读回完整任务与 user_gate；二次执行任务/user_gate 数量/ids/状态文件哈希幂等；隔离 registry 文件 SHA256/mtime/size 不变；沙箱仅单一 registry，主仓与 `~/.loopx` 无残留 |
| `tests/unit/todo-plan.test.js` | 4 | 4 pass / 0 fail | Fake CLI + 真实 CLI Canary | `todo plan` 只读零写入回归与既有真实 `todo plan` + 写范围守卫 Canary（AC-7 回归断言） |
| 合并定向运行 | 11 | 11 pass / 0 fail | real + 合同 fake | `node --test tests/unit/todo-project.test.js tests/unit/todo-project-canary.test.js tests/unit/todo-plan.test.js`（exit 0，约 14.3s） |
| 既有安全/授权回归 | — | 0 fail | real + 既有合同 fake | `verification-harness.test.js` 24/24（含 Step 4 single_owner/independent 真实沙箱）；`adr-0030-m1-contract-gate1.test.js` 3/3；Gate1/Gate2/todo managed/写范围守卫/fail-closed 套件随全量 verify 通过 |

### 11.3 本地硬门禁实测（实现提交干净工作树）

- **Gate Results Source**：本地 `npm run verify`（含 `npm run typecheck` / `npm run lint` / `npm run build` / `npm run test`）实际输出（非 `loopx-flow check` 收据）
- **执行时提交**：`9a738d7973b6f00479a764496c3e548cd3baa1e8`
- **Gate Verdict**：`passed`
- **TDD 证据**：新增合同 fake 6 用例与真实 CLI Canary 1 用例先红后绿；与 `todo-plan.test.js` 合并定向运行 11/11 pass；真实 Canary 初始仅因原生 `user_gate` 文本优先级前缀 `[P0] ` 与状态文件 URL 编码仓库值调整断言后通过，生产行为未弱化。
- **L0 棘轮**：`[L0-ratchet] 精简棘轮 PASS`（逐模块只降不升 + shortcut 未到期 + 本地 Git 事实）；当前生产代码行合计 `25,560`，较基线 `25,643` 净降 `83` 行（较 Slice 2 前实测 `25,610` 净降 `50` 行）。
- **逐模块对比（当前 vs 基线）**：`lib/workflows/todo-helpers.js` 323 / top 3 / fn 19（基线 370 / 5 / 19，Δlines -47）；`lib/workflows/todo.js` 372 / 9 / 13（基线 373 / 9 / 13，Δ -1）；`lib/workflows/approve.js` 364 / 8 / 22（基线 368 / 8 / 22，Δ -4）；`lib/workflows/prove-surface.js` 1200 / 21 / 43（基线 1200 / 21 / 43，Δ 0）；`lib/workflows/pipeline.js` 271 / 6 / 14（基线 271 / 6 / 14，Δ 0）。
- **real-vs-mock**：真实 CLI Canary 使用隔离临时目录与隔离 `LOOPX_REGISTRY`/`LOOPX_TMP_DIR`/`LOOPX_RUNTIME_ROOT`/`HOME` 及真实 `loopx` 2.4.2，未访问或写入真实项目/global registry；合同 fake 用例仅用于失败矩阵与约束校验；真实 registry 前后 SHA256/mtime/size 一致（见 §11.4）。

| 门禁动作 | 命令 | 退出码 | 实测状态 | 覆盖说明 | Oracle | Scope | Real-vs-Mock | 残余风险与假设 |
|---|---|---|---|---|---|---|---|---|
| `typecheck` | `npm run typecheck` | `0` | passed | `tsc --noEmit` 全量类型检查 | `npm run typecheck` | slice2-todo | real | 无 |
| `lint` | `npm run lint` | `0` | passed | 12 项 Lint + `[L0-ratchet] 精简棘轮 PASS`（412ms） | `npm run lint` | slice2-todo | real | 仅有既有已合入本地分支 WARN，不阻断 |
| `build` | `npm run build` | `0` | passed | 构建产物与 CLI 入口权限/健康度 100% | `npm run build` | slice2-todo | real | 无 |
| `test` | `npm run test` | `0` | passed | 主单测 1358：1350 pass / 0 fail / 8 skipped；verification-harness 24：24 pass / 0 fail / 0 skipped；新增 7 用例全绿 | `npm run test` | slice2-todo | real + 既有合同 fake + 真实隔离 Canary | 8 跳过项为既有环境/条件用例 |
| `verify` | `npm run verify` | `0` | passed | typecheck + lint(L0 PASS) + build + test 全绿 | `npm run verify` | slice2-todo | real + 既有合同 fake + 真实隔离 Canary | 未替代 Gate2 人工审批 |
| `slice2-regression` | `node --test tests/unit/todo-project.test.js tests/unit/todo-project-canary.test.js tests/unit/todo-plan.test.js` | `0` | passed | 11 tests / 11 pass / 0 fail；覆盖 AC-5/AC-6/AC-7 定点矩阵 | `node --test` | slice2-todo | real + 合同 fake | 无 |
| `verification-harness` | `node --test tests/unit/verification-harness.test.js`（verify 内） | `0` | passed | 24 tests / 24 pass；Step 4 真实沙箱 single_owner/independent 授权未弱化 | `node --test` | slice2-todo | real + 合同 fake | 无 |
| `status-next(default)` | `bin/loopx-flow status --next loopx-native-adaptation --format json` | `1` | expected-blocked | `read_only=true`；默认 canonical registry 不含目标 Goal → `result=NOT_VERIFIED`、`goal_id=""`、`goal_error=GOAL_NOT_FOUND`、`stage=gate1`、`blocked=[loopx_status_task_graph, change_quality_verify, pr-review, goal_identity]`、`recommendation.command=loopx-flow doctor`；未写 registry | `bin/loopx-flow status --next` | read-only projection | real | 需 dev/项目 registry 才可投影完整 Goal 元数据 |
| `registry-readonly` | 真实 registry SHA256/mtime/size 前后比对 | `0` | passed | 见 §11.4；整个验证前后真实 registry 均不变 | `shasum -a 256` 与 `stat` | real-registry-boundary | real | 未运行 `approve`/`release-approve`/`merge`（仅隔离沙箱内授权路径测试） |
| `second-registry-absent` | `test ! -e .loopx/registry.json` | `0` | passed | worktree 无第二 `.loopx/registry.json`；真实 Canary 断言沙箱仅单一项目 registry，主仓/宿主机无残留 | shell `test` | worktree-boundary | real | 无 |

### 11.4 真实 registry 只读边界（前后一致）

| Registry | SHA256 | mtime | size |
|---|---|---|---|
| `<repo-root>/.loopx/registry.json`（主 checkout） | `2b41324d440cd52383251a79d667dd4ec73179c13f5c709cb22dd6d615a85c1b` | `1797324271` | `60486` |
| `<user-home>/.loopx/registry.global.json` | `9311db0795c0811b725fb2b061ebf4e04001186b0b4686c0f28e2e7031639932` | `1797324271` | `224653` |

- 本 worktree 无 `.loopx/registry.json`；真实隔离 Canary 的 registry 文件 SHA256/mtime/size 在执行前后严格一致；真实 registry 未发生任何写入。

### 11.5 AC 清单与残余边界

- **AC-5**：`todo plan` 只读回归通过；`todo project` 默认 dry-run 零写入 / 仅 `--execute` 写入 / `--execute --dry-run` 退出 2；原生 `todo plan-batch` 预检 + `todo add --operation-id` + `todo claim`+`supersede` + `todo project-markdown` 路径闭合；隔离三元组缺一非 0 零写入；二次执行幂等无重复；SHA 漂移未显式 `--supersede` 非 0 列 id 且零写入、显式 supersede 保留历史；无本地账本/Trace Registry。
- **AC-6**：待决 Gate1/Gate2 以原生 `role=user`/`task_class=user_gate`/`decision_scope`/`--global-gate` open Todo 呈现；仅授权 `approve contract`/`release-approve` 路径调用 `--decision-outcome approve --evidence`；重复同结果幂等，reject/cancel/evidence 不一致 Fail-Closed；Gate1 锁/评论签名/Gate2 head rebind 安全断言未弱化。
- **AC-7**：隔离 registry 真实 LoopX 2.4.2 CLI Canary 验证 `loopx status --goal-id --include-task-graph`、`loopx todo list` 与 `ACTIVE_GOAL_STATE.md` 可见完整任务与 user_gate；二次执行幂等；沙箱/主仓无第二 `.loopx/registry.json`；`todo plan` 只读与既有写范围守卫回归通过。
- **AC-11**：`npm run verify` 全绿；初始实现时 L0 总生产代码行 `25,560 ≤ 25,643` 基线。**Round 1 审查后状态见 §12**：恢复可读格式并保留 F1–F5 逻辑后基线显式调整为 `25,970L`（较 `25,643` +327L，待审查人批准）；无新增 shortcut 欠账；冻结胶囊 `01~04` 未修改。
- **残余风险 / 边界**：Gate2 合入、Goal 关闭、Tag 与外部通知不在本切片范围，由授权协调流程执行；真实项目级 registry 不含目标 Goal 时 `status --next` 如实返回 `NOT_VERIFIED`/`GOAL_NOT_FOUND`，未伪造 Gate/readiness；`todo project` 对原生 `plan-batch` 仅支持普通路径/不支持错误降级为逐条 `todo add`，致命失败透传非 0。


## 12. Slice 2 Round 1 独立审查整改闭环（F1–F5，2026-12-16）

> 针对 PR #227 @ `1ff07124014e1f78662c2e71b3711824479cb80c` 的 Codex Round 1 审查（2×P1 + 2×P2 + 1×P3）逐项 TDD 先红后绿整改；实现提交 `d706317`（evidence 文档提交随后以独立 commit 落盘），在干净工作树执行 `npm run verify`。未执行 `approve contract` / `release-approve` / `merge`，未写入任何真实 registry。

### 12.1 五项整改闭环

| 项 | 级别 | 整改实现 | 回归测试（先红后绿） |
|---|---|---|---|
| F1 Gate2 PR head 绑定 | P1 | `resolveGate2Pr` 仅通过 `ctx.gh.getPrSnapshot(pr)` 读取 PR snapshot：要求 `snapshot.ok === true`、40 位十六进制 `headRefOid`、`headRefName === 当前分支`、本地 `git rev-parse HEAD === headRefOid`；任一缺失/不一致 Fail-Closed，禁止用本地 HEAD 代替；Gate2 `user_gate` scope 与 `release-approve` 使用同一 `gate2ScopeKey(contractSha, pr, head)` | `todo-project.test.js`「F1 Gate2 绑定 PR snapshot headRefOid」：不匹配本地 HEAD 的 dry-run/execute 均失败零写入、错误分支失败零写入、匹配时 dry-run/execute scope 与 `release-approve` 命中同一 scope 且不重复新增 Gate2；Canary 同步写 PR snapshot 文件并在 freeze commit 后更新精确 head |
| F2 过期 open user_gate 漂移 | P1 | `todo project` 计算 Gate1 过期 scope 与当前 PR 旧 head Gate2 的 open user_gate 集合，并入 `supersede.required`；dry-run/execute 在未显式 `--supersede <id>` 时一律非 0、列出旧 todo-id、零写入；显式处理先原生 `todo complete --decision-outcome cancel --evidence wf-project-stale;...` 取消并保留历史，再投影当前 scope；读回确认旧 gate 为 terminal cancel 且无旧 open Gate2；`syncGate2UserGate`（`release-approve`）自动取消同 PR 旧 head open Gate2 并在完成后复核无残留，解除 `checkOpenTodos`/`close` 阻塞 | `todo-project.test.js`「F2 Gate2 head 漂移」与「F2 release-approve 自动取消旧 head 的 open Gate2」：无 `--supersede` dry-run/execute 均列出旧 id 且零写入；显式取消后旧记录 `decision_outcome=cancel,done=true`、仅当前 head 一条 active/approved、`checkOpenTodos` 通过；release-approve 自动取消旧 open Gate2 且 `checkOpenTodos` 通过 |
| F3 仅工作流标记 Todo 纳入漂移 | P2 | `buildTasks` 仅把 `markerFromTodo(todo, feature)` 命中 `wf-task:<feature>:<sha12>:<key>`（`note` 或文本方括号标记）的未终态 agent Todo 视为漂移/可 supersede；无标记的原生 agent Todo 不纳入 required、不 claim、不 supersede、不改写 | `todo-project.test.js`「F3 仅 wf-task:<feature>: 工作流标记 Todo 纳入漂移」：预置 `manual-001` 无关原生 Todo，dry-run 无漂移错误且 `supersede.required=[]`，非法 `--supersede manual-001` 失败，execute 后该 Todo 保持 open 且零 claim/supersede/complete 写调用 |
| F4 可读格式/去压行/L0 护栏 | P2 | 删除 `eslint-disable max-len`；`todo-helpers.js` 恢复既有函数多行正常格式（保留并重新导出原有 helpers，去除基线中已无调用的 `renderTodoPlan`/`writeScopeVerdict`/`checkScopeVerdict`/CLI 死代码）；新增逻辑拆入 `lib/workflows/todo-project.js`（04-contract §6 允许的 `lib/workflows/` 最小投影模块）并删除 `gh.js parsePrView` 与 `auth-gate.js` 3 个未使用导出等死代码；`scripts/arch-guard.js` 接入静态护栏：两文件禁止 `eslint-disable max-len`、最大行宽 ≤150、源文件字节上限（helpers ≤11 KiB、project ≤42 KiB）；`todo-project.test.js` 增加等价回归 | `todo-project.test.js`「F4 投影实现无 eslint-disable max-len、无超长压行且源文件体量受控」先红（旧实现有 `eslint-disable max-len`/超长行）后绿；`npm run lint` 中 `arch-guard` 与 `[L0-ratchet] 精简棘轮 PASS` 通过 |
| F5 `--plan` schema 严格校验 | P3 | `validateProposal` 强制 `schema_version === 'loopx_planning_batch_proposal_v1'` 且仅接受该结构；`cmdTodoProject` 删除 undocumented summary/nested fallback，`--plan` 只读 JSON 文件并直接校验 proposal | `todo-project.test.js`「F5 --plan 仅接受 schema_version=loopx_planning_batch_proposal_v1；缺 schema_version 与 summary 输入拒绝」先红后绿：缺 `schema_version` 与旧 summary 输入均非 0、输出 schema 错误、零 `todo add` 写入 |

### 12.2 F4 代码体量 / 基线对比（诚实披露）

| 文件 | 切片前基线（`slimming-baseline.json`） | `1ff0712` 旧实现 | Round 1 整改后（`d706317`） | 说明 |
|---|---:|---:|---:|---|
| `lib/workflows/todo-helpers.js` | 370 代码行 / 17,297 bytes | 323 代码行 / 49,413 bytes（压行 + `eslint-disable max-len`） | 195 代码行 / 9,753 bytes（max line 136） | 恢复既有函数正常多行格式；仅保留仍被 `todo.js` 使用的 helpers 并 re-export 投影模块 |
| `lib/workflows/todo-project.js` | —（新增） | 0（逻辑挤在 helpers） | 568 代码行 / 39,972 bytes（max line 149） | 允许的 `lib/workflows/` 最小投影模块，F1–F5 逻辑独立成模块，可读多行 |
| 两文件合计 | 370 代码行 / 17,297 bytes | 323 代码行 / 49,413 bytes | 763 代码行 / 49,725 bytes | 字节数与旧实现基本持平（+312 bytes），不再以压行隐藏增长；行数真实反映新增逻辑 |
| 其他生产删除 | — | — | `lib/adapters/gh.js` 601→585（-16）、`lib/workflows/auth-gate.js` 1084→1056（-28）、`scripts/arch-guard.js` 64→78（+14 护栏） | delete-first 去除无调用死代码；`lib/domain/verify-tree.js` 输入引用声明新增模块 |
| L0 总生产代码行 | 25,643（V1.2.2 基线） | 25,560 | **25,970** | 显式调整基线 +327 行（+1.27%）；`slimming-baseline.json` 逐模块登记并写回当前实际（其他模块随下降下调） |

- **明确请求批准**：按 F4 审查意见“通过真正的删除/复用控制新增生产代码量，或在申请批准后显式调整基线”，已采取 delete-first 删除死代码并拆分可复用共享 helpers；剩余 763 行/49.7 KiB 为 F1–F5 原生投影、读回与 fail-closed 校验的真实逻辑，无法在不牺牲安全/可读性的前提下压到 25,643L 内。本次已显式将 `slimming-baseline.json` 调整为逐模块当前实际、总基线 25,970L，**请审查人/授权人明确批准该基线调整**；未获批准前该项属于对冻结 AC-11 总行数上限的显式偏离，不应视为已豁免。
- `npm run lint`：`[L0-ratchet] 精简棘轮 PASS`（逐模块 lines/top_level/functions 均不高于更新后基线）；`arch-guard` 最大行宽/体量护栏通过；零 `eslint-disable max-len`。

### 12.3 本轮验证结果（干净树 `d706317`）

- **Gate Results Source**：本地 `npm run verify` 实际输出（非 `loopx-flow check` 收据）。
- **Gate Verdict**：`passed`（exit 0）。
- **命令与结果**：
  - `npm run typecheck`：exit 0。
  - `npm run lint`：exit 0，12 项静态检查全 PASS；`[L0-ratchet] 精简棘轮 PASS`；`arch-guard` 通过；零 `eslint-disable max-len`。
  - `npm run build`：exit 0，`Build verification passed`。
  - `npm run test`：exit 0；主单测 1,364 tests / 1,356 pass / 0 fail / 8 skipped；前端/治理子套件 40 tests / 39 pass / 0 fail / 1 skipped；`verification-harness` 24 tests / 24 pass / 0 fail / 0 skipped。
  - `node --test tests/unit/todo-project.test.js`：12 tests / 12 pass / 0 fail（F1–F5 定向矩阵 + 原有回归）。
  - `node --test tests/unit/todo-project-canary.test.js`：1 test / 1 pass / 0 fail（真实 LoopX 2.4.2 隔离 Canary）。
  - `npm run verify`：exit 0（typecheck + lint + build + test 全绿）。
- **real-vs-mock**：真实 CLI Canary 使用隔离临时目录与 `LOOPX_REGISTRY`/`LOOPX_TMP_DIR`/`LOOPX_RUNTIME_ROOT`/`HOME` 及真实 `loopx` 2.4.2；其余为合同 Fake CLI 状态机；真实 registry 未读写（仅只读哈希校验）。
- **文档先行**：本轮同步修订 `docs/prd/loopx-workflow.md`（`REQ-GOAL-PLANNING-1`）与 `docs/design/loopx-workflow-design.md`（`todo project` 行为与失败矩阵），覆盖 PR snapshot head 绑定、过期 user_gate 显式 supersede/cancel、仅标记 Todo 纳入漂移、`--plan` schema 严格输入。

### 12.4 真实 registry 只读边界（Round 1 前后一致）

| Registry | SHA256 | mtime | size |
|---|---|---|---|
| `<repo-root>/.loopx/registry.json`（主 checkout） | `2b41324d440cd52383251a79d667dd4ec73179c13f5c709cb22dd6d615a85c1b` | `1797324271` | `60486` |
| `<loopx-runtime-root>/loopx-workflow-dev.registry.json`（`~/.loopx-2.4/`） | `76636ea18a2ed966d8c86666f50a962941191be125c06fc409ddd793369f8c75` | `1797240190` | `15571` |
| `<user-home>/.loopx/registry.global.json` | `9311db0795c0811b725fb2b061ebf4e04001186b0b4686c0f28e2e7031639932` | `1797324271` | `224653` |

- 三份真实 registry 在 Round 1 整改与全量 `npm run verify` 前后 SHA256 / mtime / size 字节级一致；本 worktree 无 `.loopx/registry.json`；未运行任何真实 `approve` / `release-approve` / `merge`。

### 12.5 残余风险 / 边界

- **待批准项**：F4 L0 总基线由 25,643 显式调整为 25,970（见 §12.2），需审查人/授权人明确批准；若要求严格维持 25,643，需要进一步批准删减/复用范围或另行优化，不在未授权情况下继续压行或删无关功能。
- 本轮未修改冻结 `specs/features/loopx-native-adaptation/01~04`、Slice 1 resolver 逻辑、Slice 3 evidence/authority-source 逻辑、上游 loopx/Workbench 代码或真实 registry；未自行 merge、关闭 Goal 或发送外部消息。

## 13. Slice 2 Round 2 P2 精准整改（Gate2 PR 编号精确边界，2026-12-16）

> 针对 PR #227 Codex Round 2 复审（已验证 Round 1 F1–F5 全部闭环）唯一遗留 P2：`lib/workflows/todo-project.js` 的 `gateMatches` 对 Gate2 `user_gate` 文本使用无边界 `text.includes("Gate2 release authorization: <feature> PR #<pr>")`，当同 Goal 下 PR `#4` 与 `#42` 并存时，`#4` 会误命中 `#42` 的 open `user_gate`，将其判为过期并可能在 `release-approve` 时错误取消。本轮仅做最小精准修复，实现提交 `129d02ffb5281472eecc147654ccb4c8efa504ae`（evidence 文档随后以独立 commit 落盘），未 amend / force-push / merge / 发飞书。

### 13.1 根因与修复

- **根因**：Gate2 文本匹配 `text.includes(... PR #${pr})` 无右边界，`PR #4` 是 `PR #42` 的前缀；`operation_id` 分支本身以冒号分隔（`wf-gate:${feature}:gate2:${pr}:`）无此问题。
- **修复**：保留精确 `operation_id` 前缀匹配（带分隔符 `:`），文本分支改为转义 `feature` / `pr` 后的精确正则 `Gate2 release authorization: ${featureToken} PR #${prToken}(?!\\d)`，确保 `#4` 不匹配 `#42` 等同前缀编号；Gate1 匹配逻辑不变。
- **回归测试**：`tests/unit/todo-project.test.js` 新增「R2 F2 Gate2 PR 编号精确边界：#4 不得误伤同 Goal 下 #42 的 open user_gate（project 与 release-approve）」。测试在隔离沙箱先由 `todo project --execute` 建 Gate1 与 Gate2 `#42`，将 `#42` 的 `operation_id` 置空以强制走文本匹配分支，再切到同 Goal 的 PR `#4`：
  - `todo project` dry-run 退出 0，`gates.gate2.pr === '4'`、`state === 'pending_add'`、`supersede.required === []`，stderr 不含 `#42` todo id；
  - `todo project --execute` 退出 0，`#42` `user_gate` 保持 open，新增 `#4` scope（`${sha}:gate2:4:${head12}`）文本精确为 `Gate2 release authorization: ${feature} PR #4`；
  - `release-approve 4` 退出 0，`#42` 仍为 open（`decision_outcome === null`、`done === false`），`#4` Gate2 完成 approve/done，调用日志中无 `todo complete --todo-id <g42> --decision-outcome cancel`。
- **先红后绿**：修复前仅运行该新测试失败（exit 1，`[-] [FAIL-CLOSED] 契约 SHA/任务键漂移或过期 user_gate 未显式处理: todo-004`，因 PR `#4` 误把 `#42` 判 stale）；matcher 修复后新测试通过；随后全量定向矩阵 `tests/unit/todo-project.test.js` + `tests/unit/todo-project-canary.test.js` 为 14 tests / 14 pass / 0 fail / 0 skipped。

### 13.2 L0 棘轮 / 体量变化

| 项 | Round 1 后（`effa918` 基线） | Round 2 修复后（`129d02f`） | 变化 |
|---|---:|---:|---:|
| `lib/workflows/todo-project.js` 代码行 / top_level / functions | 568 / 13 / 63 | 570 / 13 / 63 | +2 行（转义与精确正则边界逻辑） |
| `slimming-baseline.json` 总基线 | 25,970 | 25,972 | +2（同步逐模块实际值） |

- `node scripts/l0-ratchet.js` / `npm run lint` 中 `[L0-ratchet] 精简棘轮 PASS`；`arch-guard` 通过；`todo-project.js` 40,172 bytes（≤42 KiB）、max line 149（≤150）、零 `eslint-disable max-len`。
- 冻结胶囊 `specs/features/loopx-native-adaptation/01~04`、Slice 1 resolver 逻辑、Slice 3 evidence/authority-source 逻辑、上游 loopx/Workbench 代码均未改动。

### 13.3 本轮验证结果（干净树 `129d02f`，evidence 文档提交前）

- **Gate Results Source**：本地 `npm run verify` 实际输出（非 `loopx-flow check` 收据）。
- **Gate Verdict**：`passed`（exit 0）。
- **命令与结果**：
  - `npm run typecheck`：exit 0。
  - `npm run lint`：exit 0，12 项静态检查全 PASS；`[L0-ratchet] 精简棘轮 PASS`；`arch-guard` 通过；零 `eslint-disable max-len`。
  - `npm run build`：exit 0，`Build verification passed`。
  - `npm run test`：exit 0；主单测 1,365 tests / 1,357 pass / 0 fail / 8 skipped；前端/治理子套件 40 tests / 39 pass / 0 fail / 1 skipped；`verification-harness` 24 tests / 24 pass / 0 fail / 0 skipped。
  - `node --test tests/unit/todo-project.test.js tests/unit/todo-project-canary.test.js`：14 tests / 14 pass / 0 fail / 0 skipped（含新增 PR `#4`/`#42` 互不误伤回归与真实 LoopX 2.4.2 隔离 Canary）。
  - `npm run verify`：exit 0（typecheck + lint + build + test 全绿）。
- **real-vs-mock**：真实 CLI Canary 使用隔离临时目录与 `LOOPX_REGISTRY`/`LOOPX_TMP_DIR`/`LOOPX_RUNTIME_ROOT`/`HOME` 及真实 `loopx` 2.4.2；其余为合同 Fake CLI 状态机；真实 registry 未读写（仅只读哈希校验）。

### 13.4 真实 registry 只读边界（Round 2 前后一致）

| Registry | SHA256 | mtime | size |
|---|---|---|---|
| `<repo-root>/.loopx/registry.json`（主 checkout） | `2b41324d440cd52383251a79d667dd4ec73179c13f5c709cb22dd6d615a85c1b` | `1797324271` | `60486` |
| `<loopx-runtime-root>/loopx-workflow-dev.registry.json`（`~/.loopx-2.4/`） | `76636ea18a2ed966d8c86666f50a962941191be125c06fc409ddd793369f8c75` | `1797240190` | `15571` |
| `<user-home>/.loopx/registry.global.json` | `9311db0795c0811b725fb2b061ebf4e04001186b0b4686c0f28e2e7031639932` | `1797324271` | `224653` |

- 三份真实 registry 在 Round 2 修改、定向测试、全量 `npm run verify` 前后 SHA256 / mtime / size 字节级一致；本 worktree 无 `.loopx/registry.json`；未运行任何真实 `approve` / `release-approve` / `merge`。

## 14. Slice 3 原生 Evidence 投影（TR-6 / TR-7，AC-8 / AC-9 / AC-10，2026-12-16）

> 对应冻结契约 `04-contract.md` §1.2 / §2 / §6 与设计 `02-design.md` §5。首轮实现提交 `558e89e270ec207a86706e3d4b158a1ebf56c8ec`（本文档随后独立 commit 落盘）；未改动 Slice 1 resolver 优先级、Slice 2 Todo/user_gate 写语义、上游 loopx/Workbench 代码或任何真实 registry。Codex R1 F1/F2/F4 修复提交 `aa39d42efbb94d311ff019f80ab22528d859afb7`；Codex R1-F3 的 source_id 命名条款修订由主人 Gate1 授权（见 §14.7），仅改命名/查询兼容条款，未改任何无关冻结条款。

### 14.1 实现与文档先行

- **文档先行**：先修订 `docs/prd/loopx-workflow.md` 的 `REQ-EVIDENCE-1` / `REQ-EVIDENCE-FRESH-1` 与 `docs/design/loopx-workflow-design.md` §3.1 命令表、§8.2.4 原生 authority-sources 回挂契约、§10 失败矩阵，再实现代码（ADR-0036 已 Accepted，无新增/改绑 ADR）。
- **命令入口**：`lib/workflows/pipeline.js` 新增 `evidence` 命令（`requiresRegistry: true`，handler `evidence.cmdEvidence`）与 `evidence attach <feature> [--execute] [--goal-id <gid>] [--pr <n>] [--slice <id>] [--dry-run]`；`bin/loopx-flow` 保持薄入口未变。默认 dry-run 零写入；仅 `--execute` 写入；`--execute --dry-run`、未知参数、非法 `--pr` 退出 2 且零写入。
- **模块落点**：复用既有 evidence 模块 `lib/workflows/evidence-builder.js#cmdEvidence`（不新增未映射生产模块，保持 VerifyTree 反孤儿覆盖且不修改允许写范围外的 `lib/domain/verify-tree.js` / `scripts/**`）。投影只经原生 `register-authority-source` / `update-authority-source` / `authority-sources`，不直接改 registry JSON、不建本地账本、不自定义 registry schema。
- **六类 artifact 与原生 source-id**：LoopX 2.4.2 校验原生 `source_id` 必须以字母数字开头且仅允许 `[A-Za-z0-9._-]`（正则 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`，冒号会被原生 CLI 拒绝），因此原生 source-id 统一采用稳定合规点号编码 `wf.<feature>.prd` / `.design` / `.contract` / `.evidence.<scope>` / `.pr.<n>` / `.review.<pr>.<head12>`；经主人 Gate1 最小修订批准（`request_id=item22_pr228_r1_f3_gate1_amend_01`，`message_id=om_x100b7d14c014d0a4c48f24469d633ee`，`choice=approve_gate1_amend_dot_id`）已同步修订 `04-contract.md` TR-6/AC-8、ADR-0036、胶囊设计、PRD/设计文档与 §14.7。原生 `loopx authority-sources --goal-id` 返回 `id=wf.<feature>.*`，本仓命令 JSON 兼容输出 `logical_source_id=wf:<feature>:*` 的单向确定性映射，不篡改原生 schema。六类 `role/source-kind` 为 `workflow_prd/doc`、`workflow_design/doc`、`workflow_contract/doc`、`workflow_evidence/doc`、`change_request/github_pr`、`review_verdict/review`。
- **脱敏与新鲜度**：`source_ref` 只传规范路径/URL 给原生 CLI，由 LoopX 持久化为 `source_ref_kind=opaque_ref`、`source_ref_sha256`、`source_ref_redacted=true`；命令 JSON 输出不含 `source_ref`，错误信息 scrub 原始引用，不复制正文/凭据。PRD/Design 按文件 blob SHA256 更新；Contract 按完整 SHA256 与 Goal 锁定 `contract_revision` 判定 `current/stale`；05-evidence 仍以四门禁 receipt head 判定 freshness（receipt head == 本地 head 为 `current`，否则 `stale`；缺 receipt 时取文件 SHA256 且存在为 `current`），并把文件内容 SHA256 纳入 revision 为 `${head}:${文件 SHA256}`，确保同 HEAD 下文件内容变化仍触发 `update-authority-source`；PR 按 PR headRefOid 与当前 head；review 按 `<head12>:<verdict>`。仅在解析出当前 PR 上下文时，才将既有不在期望集中、head 已切换的旧 PR / review 来源由 `update-authority-source --freshness stale` 降级；无 PR 上下文的 `check`/`approve` 钩子完全保留既有 PR/review freshness，不误标 `stale`。每次 `--execute`（包括零操作幂等重放）在列出来源后与读回后都校验 feature 前缀来源脱敏状态，发现既有 `source_ref_redacted=false` 或裸 `source_ref`/`raw_source_ref` 立即 fail-closed 并提示原生清理/迁移、零写入且不打印成功结果；重复同结果投影零写调用、registry 字节不变。
- **原生调用与读回**：所有 register/update（含 `--dry-run` 预检）始终附带 `--no-global-sync`；`--execute` 先对全部动作原生 `--dry-run` 预检，再实写并经 `authority-sources --format json` 分页读回校验 role/source_kind/revision/freshness/owner_status/gate_status 与脱敏标志；任一失败非 0，不伪造成功；原生能力形状不支持时显式命令 fail-closed。
- **非阻断钩子与告警**：`lib/workflows/approve.js`（Gate1 契约锁定后）、`check.js`（严格收据通过后）、`pr.js`（create/update/ready 成功后）、`review.js`（精确 head 提交/发布成功后）调用 `safeProjectEvidence`；钩子捕获所有异常，仅打印 `[WARN]`，不改退出码、不触碰 Gate/exact_review/change-quality/`05-evidence.md` 结论，旧 Fake CLI 不支持 `authority-sources` 形状时静默跳过不污染既有输出。`status --next` 由 `status.js` 只读调用 `collectArtifactAlerts`（分页读 `authority-sources`）并把缺失/stale 告警注入 `status-next.js` 顶层 `drift_alarms`（保持七段/五权威键契约不变，零写入）。

### 14.2 AC-8 / AC-9 / AC-10 验证矩阵

| AC | 测试 | 断言摘要 | 结果 |
|---|---|---|---|
| AC-8 | `tests/unit/evidence-attach.test.js`（10 tests，状态机 Fake CLI；含 R1-F1/F2/F4 回归） | 参数互斥/未知参数/非法 PR 退出 2 零写入；默认 dry-run 零写入且六类 artifact 映射正确（全部原生 `source_id` 匹配 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`，且 `logical_source_id` 与点号原生 ID 单向确定性对应）；输出无原始 `source_ref`/正文；`--execute` 原生 register + 读回校验；全部 register/update 调用均含 `--no-global-sync` 且无 `sync-global`；二次执行幂等零写调用/registry 字节不变；R1-F1 无 PR 钩子保留既有 current PR/review；R1-F2 零操作 `--execute` 检出既有裸引用/`redacted=false` 必须 fail-closed、零写入且不打印成功结果；R1-F4 同 HEAD 下 05-evidence 内容变更经 update 刷新 revision | 10 pass / 0 fail |
| AC-9 | 同上 + `tests/unit/evidence-canary.test.js` | PRD/Design 文件 SHA、Contract 锁定不一致、05-evidence `${head}:${文件 SHA256}` revision 与 receipt head freshness、新 head PR/review 更新 revision/freshness；旧 PR 101 与旧 review `head12` 均标 `stale`；无 PR 上下文不误标 `stale`；原生写失败与读回/既有未脱敏均 fail-closed；非阻断钩子仅 WARN；`status --next` 只读收集缺失/stale 告警且七段键不变 | 10 pass / 0 fail |
| AC-10 | `tests/unit/evidence-canary.test.js`（1 test，真实 LoopX 2.4.2 CLI，无 mock LoopX） | 临时仓库 + 隔离 `LOOPX_REGISTRY`/`LOOPX_RUNTIME_ROOT`/`LOOPX_TMP_DIR`/`HOME`：真实 `bootstrap --goal-id --display-name --state-file --no-global-sync` + `configure-goal --registered-agent`；`approve contract` + 真实 `todo project --execute` 产生 2 条 agent Todo（AC-1/AC-2）与 2 条 user_gate（Gate1 approved、Gate2 pending open/global_gate）；`evidence attach --pr 101` dry-run 零写入、`--execute` 写入六类 source；`loopx status --goal-id --include-task-graph`、`loopx todo list --role agent/user`、`loopx authority-sources --goal-id --format json`、`ACTIVE_GOAL_STATE.md` 与 canonical registry JSON `authority_registry.project_materials` 全部读回一致；registry 无原始路径/URL/正文；第二次 `todo project` 与 `evidence attach` 幂等（0 新 Todo/source、attach registry 字节不变）；临时目录仅唯一 `.loopx/registry.json`；真实主仓/宿主机/真实项目 registry SHA256/mtime/size 前后一致 | 1 pass / 0 fail |

Canary 实测隔离环境里真实原生 `authority-sources` 返回 6 个 source（`wf.slice3-canary.prd/design/contract/evidence.full/pr.101/review.101.<head12>`），`source_ref_redacted=true`，`source_ref_sha256` 为 64 位 hex，`authority_registry.project_materials` 同样 6 条；原始 PRD/Design/Contract/05-evidence 路径、PR URL、review cache 路径及四段唯一正文标记均未出现在 registry JSON 文本中。真实 `approve contract` 钩子先在隔离 registry 登记了 4 条基础来源（05-evidence 尚未生成时为 `unavailable`），随后 `check`/显式 attach 将其更新为 `current` 并补齐 PR/review，验证了新鲜度更新路径。

### 14.3 L0 棘轮与基线诚实披露（请 Gate 2 决策）

| 文件 | 切片前基线代码行 | 本次后代码行 | 变化 |
|---|---:|---:|---:|
| `lib/workflows/evidence-builder.js` | 861 | 1,526 | +665（复用既有 evidence 模块新增 Slice 3 投影命令/钩子/告警及 Codex R1 F1/F2/F4 修复与 F3 兼容映射收敛） |
| `lib/workflows/pr.js` | 399 | 412 | +13（PR 钩子 + 流程分支收敛） |
| `lib/workflows/status-next.js` | 384 | 396 | +12（只读 artifact 告警注入 `drift_alarms`） |
| `lib/workflows/review.js` | 760 | 771 | +11（submit/模型审查成功钩子） |
| `lib/workflows/status.js` | 231 | 235 | +4（只读 authority-sources 告警收集） |
| `lib/workflows/pipeline.js` | 271 | 274 | +3（`evidence` 命令注册） |
| `lib/workflows/approve.js` | 364 | 365 | +1（非阻断钩子） |
| `lib/workflows/check.js` | 320 | 321 | +1（非阻断钩子） |
| **生产代码总行数** | **25,972** | **26,682** | **+710（+2.73%）** |
| 生产模块数 | 83 | 83 | 0（未新增模块） |

- `slimming-baseline.json` 已按实测逐模块同步更新（仅上述 8 个模块变化；其余模块基线不变），`node scripts/l0-ratchet.js` 输出 `[L0-ratchet] 精简棘轮 PASS`。
- **明确请求 Gate 2 审查/批准**：本次严格按“复用既有 evidence 模块 + 诚实更新基线 + 披露净增量”执行；`+710` 行中首轮 `+694` 为 AC-8/9/10 的原生投影、脱敏读回、幂等/新鲜度更新、真实 CLI Canary 与四个非阻断钩子/只读告警的真实逻辑，Codex R1 F1/F2/F4 修复增 17 行，R1-F3 兼容映射修正复用既有 tail 变量净减 1 行（净 +16），未使用 `eslint-disable max-len`、未压行、未修改允许范围外文件。该总行数偏离冻结 AC-11 的 25,643L 起点上限，**请主人在 Gate 2 明确批准该基线调整**；未获批准前不应视为已豁免。

### 14.4 首轮实现验证结果（干净树 `558e89e270ec207a86706e3d4b158a1ebf56c8ec`，evidence 文档提交前；R1 修复后最新实跑见 §14.7）

- **Gate Results Source**：本地 `npm run verify`（typecheck + lint + build + test）实际输出，非 `loopx-flow check` 收据。
- **Gate Verdict**：`passed`（exit 0）。
- **命令与结果**：
  - `npm run typecheck`：exit 0。
  - `npm run lint`：exit 0，12 项静态检查全 PASS（含 VerifyTree 反孤儿覆盖、`[L0-ratchet] 精简棘轮 PASS`）；`node scripts/arch-guard.js` 0 boundary violations。
  - `npm run build`：exit 0，`Build verification passed`。
  - `npm run test`：exit 0；主单测 1,373 tests / 1,365 pass / 0 fail / 8 skipped；前端/治理子套件 40 tests / 39 pass / 0 fail / 1 skipped；`verification-harness` 24 tests / 24 pass / 0 fail / 0 skipped。
  - 定向：`node --test tests/unit/evidence-attach.test.js`：7 tests / 7 pass / 0 fail（AC-8/AC-9 Fake CLI 矩阵 + 状态告警/非阻断钩子/脱敏失败关闭）；`node --test tests/unit/evidence-canary.test.js`：1 test / 1 pass / 0 fail（真实 LoopX 2.4.2 隔离完整性 Canary）。
  - `npm run verify`：exit 0。
- **real-vs-mock**：`evidence-canary.test.js` 使用隔离临时仓库/registry/runtime/tmp/HOME 与真实 `loopx` 2.4.2 CLI（bootstrap/configure-goal/approve contract/todo project/authority-sources/status/todo list）；仅 `gh` 使用 mock 返回 PR 快照与 Gate1 评论。`evidence-attach.test.js` 使用状态机 Fake CLI（不存 raw ref、模拟原生 ID 校验/脱敏/写读回）。无真实外部写入。

### 14.5 真实 registry 只读边界（本轮前后一致）

| Registry | SHA256 | mtime | size |
|---|---|---|---|
| `<worktree>/.loopx/registry.json` | 不存在（未创建） | — | — |
| `<repo-root>/.loopx/registry.json`（主 checkout） | 不存在（未创建） | — | — |
| `<loopx-home>/.loopx-2.4/loopx-workflow-dev.registry.json` | `76636ea18a2ed966d8c86666f50a962941191be125c06fc409ddd793369f8c75` | `1797240190573` | `15571` |
| `<user-home>/.loopx/registry.global.json` | `9311db0795c0811b725fb2b061ebf4e04001186b0b4686c0f28e2e7031639932` | `1797324271536` | `224653` |

- 本 worktree 与主 checkout 均无 `.loopx/registry.json`；真实项目 registry/global registry 的 SHA256/mtime/size 与 Slice 2 evidence 记录一致，本轮未运行任何真实 `approve` / `release-approve` / `merge`，未触碰真实 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5` 状态。

### 14.6 上游边界与残余风险

- **上游边界（客观记录，不修补）**：Workbench v24 尚未消费 registry `goal_source_links`；Workbench 无 `change-quality` 专用 UI；`status.py` 的 `goal_channel_projection.artifacts` 当前未填充，故本 Slice 只依赖原生 `authority_registry.project_materials` 与 `loopx authority-sources` 读回。
- **原生 ID 字符集**：LoopX 2.4.2 原生 `source_id` 校验正则为 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`（拒绝含 `:`）；按主人 Gate1 修订（`request_id=item22_pr228_r1_f3_gate1_amend_01` / `message_id=om_x100b7d14c014d0a4c48f24469d633ee` / `choice=approve_gate1_amend_dot_id`），原生落盘与契约规范统一为 `wf.<feature>.<kind>[.<suffix>]`，查询兼容规则见 §14.7；本仓不修改上游校验。
- **基线偏离待批**：见 §14.3（总生产行数 25,972 → 26,682，+710），需 Gate 2 明确批准。
- **非阻断语义**：显式 `evidence attach` 失败 fail-closed 非 0；`approve`/`check`/`pr`/`review` 钩子失败仅 WARN 不回滚主命令；`status --next` 告警为只读 WARN，不替代 Gate/change-quality/exact_review 权威，`05-evidence.md` 仍是 Git 证据权威。


### 14.7 Codex Round 1 独立审查闭环记录（2026-12-16）

- **审查对象**：精确 head `cd5ec7294a709f3f074fb41be73f484add53125c`（PR #228），Codex 评论 https://github.com/JustinIanAI/loopx-workflow/pull/228#issuecomment-7758110261 ，结论 `REQUEST_CHANGES`（3 P1 + 1 P2）。
- **本轮代码提交**：R1-F1/F2/F4 修复提交 `aa39d42efbb94d311ff019f80ab22528d859afb7`（`fix(evidence): close Codex R1 F1/F2/F4 projector defects`，该提交未修改冻结胶囊 `01~04`）；R1-F3 Gate1 契约修订、兼容映射修正与验收断言提交 `fed5a77e54766372ca6a6160a3110a843c9088a5`（`fix(evidence): close Codex R1 F3 with Gate1 dot source-id amendment`）；证据记录随后独立 docs commit 落盘；未 amend / force-push。
- **逐项闭环状态**：

| Finding | 原缺陷 | 修复/处置 | 回归证据 | 状态 |
|---|---|---|---|---|
| R1-F1（P1） | 无 PR 上下文的 `check`/`approve` 钩子调用 `buildOps` 时把既有 current PR/review 误降 `stale` | `buildOps` 增加 `hasPrContext`：仅解析出当前 PR 上下文时比较并降级旧 PR/review；无 PR 上下文保留既有 PR/review 不变 | `tests/unit/evidence-attach.test.js` 新增 `R1-F1: 无 PR 上下文钩子保留既有 current PR/review，不误降 stale`（`safeProjectEvidence({autoPr:false})` 后 `changed=false`、零写调用、pr.101 与 review 仍 `current`）；既有 AC-9 新 head 切换仍验证旧 PR/review 降 `stale` | 已闭环 |
| R1-F2（P1） | `--execute` 仅在 `ops.length > 0` 时读回校验脱敏，零操作重放放过既有裸 `source_ref` / `source_ref_redacted=false` | 列出来源后先对 feature 前缀全部既有来源执行脱敏断言；`--execute` 无论 ops 数量均执行完整读回与全量脱敏校验；检出未脱敏立即 fail-closed 并提示原生清理/迁移，不写不打印成功 | `tests/unit/evidence-attach.test.js` 新增 `R1-F2: 零操作 --execute 发现既有未脱敏 source 必须 fail-closed 且不打印成功结果`（覆盖裸 `source_ref` 与 `source_ref_redacted=false` 两种预置，均非 0、无 `"executed": true`、零新增写调用）；既有首轮泄漏测试保持通过 | 已闭环 |
| R1-F3（P1） | 原生落盘 `wf.<feature>.*` 与冻结 AC-8 `wf:<feature>:*` source-id 不一致；仅设计文档映射不能替代 Gate1 契约修订 | 已实测 LoopX 2.4.2 硬拒冒号：原生源码 `authority.py` 的 `AUTHORITY_SOURCE_ID_RE = ^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`，隔离临时目录实跑 `loopx ... register-authority-source --source-id 'wf:demo:prd' --dry-run --no-global-sync` 返回 `{"ok":false,...,"error":"source_id must start with an alphanumeric character and contain only letters, numbers, '.', '_' or '-'"}`（exit 1）。主人经飞书 Card 2.0 批准独立 Gate1 最小契约修订（`request_id=item22_pr228_r1_f3_gate1_amend_01`、`message_id=om_x100b7d14c014d0a4c48f24469d633ee`、`choice=approve_gate1_amend_dot_id`）：仅将 `04-contract.md` TR-6/AC-8 及对应 ADR-0036、`01-decisions.md` D4、`02-design.md` §5.2、PRD `REQ-EVIDENCE-1`、设计文档 §3.1/§8.2.4 中作为原生 source_id 的命名条款修订为合规点号 `wf.<feature>.<kind>`，明确点号原生 ID 规范与 §14.7 查询兼容；未改任何无关冻结条款。契约 SHA256 `49939a0db892a1d5cecfd7ada6496d4caeeebe0af6ce0c1419ba722d851a0c76` → `bf6e22f2df51636e018e63d743fecdd7d5b1e42e1c6f53462e1fa3564e36cbb4`；`sourceIds` 同步把后缀点号确定性映射为兼容冒号（review 兼容字段修正为 `wf:<feature>:review:<pr>:<head12>`），不修改原生 schema | 真实 LoopX 2.4.2 拒绝冒号实证（本文记录）；`evidence-attach.test.js` 断言六类原生 source_id 全部匹配 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$` 且 `logical_source_id` 与点号 ID 单向确定性对应；真实 LoopX 2.4.2 Canary 断言六个原生点号 ID 满足同一正则并经 `authority-sources`/canonical registry 读回一致；`node lib/contract-spec.js verify --contract specs/features/loopx-native-adaptation/04-contract.md --json` 输出 `ok=true` 0 errors | 已闭环（Gate1 最小修订授权 `item22_pr228_r1_f3_gate1_amend_01` / `om_x100b7d14c014d0a4c48f24469d633ee` / `approve_gate1_amend_dot_id`） |
| R1-F4（P2） | receipt 存在时 evidence revision 固定为 `receipt.head`，同 HEAD 修改 `05-evidence.md` 返回 `changed=false` 不刷新 revision | 保留 receipt head 作为 freshness 维度，revision 改为 `${receiptHead}:${sha256File(evidenceFile)}`，同 HEAD 文件字节变化即触发原生 update | `tests/unit/evidence-attach.test.js` 新增 `R1-F4: 同 HEAD 下 05-evidence 内容变更经 update 刷新 evidence revision`（`planned_changes=1`、action `update`、revision 新 `<head>:<newSha>`、freshness 仍 `current`、registry 写入 1 次）；`evidence-canary.test.js` 与 AC-8 默认 dry-run 断言同步更新 | 已闭环 |

- **R1-F3 Gate1 最小契约修订执行记录（已闭环，2026-12-16）**：
  - **授权凭据**：主人通过飞书 Card 2.0 一键批准（`request_id=item22_pr228_r1_f3_gate1_amend_01`；`message_id=om_x100b7d14c014d0a4c48f24469d633ee`；`choice=approve_gate1_amend_dot_id`），批准以 LoopX 原生点号约定 `wf.<feature>.<kind>` 完成 R1-F3 最小契约修订；worker 未自授权、未运行 `approve`/`release-approve`/`merge`。
  - **修订范围（仅 source_id 命名与查询兼容条款）**：`04-contract.md` TR-6/AC-8（旧 SHA `49939a0d...` → 新 SHA `bf6e22f2df51636e018e63d743fecdd7d5b1e42e1c6f53462e1fa3564e36cbb4`）；`docs/adr/0036-native-loopx-project-state-completeness.md` D3；`specs/features/loopx-native-adaptation/01-decisions.md` D4；`02-design.md` §5.2；`docs/prd/loopx-workflow.md` `REQ-EVIDENCE-1`；`docs/design/loopx-workflow-design.md` §3.1/§8.2.4。未修改任何无关冻结条款、Goal 绑定、AC 范围或其他胶囊内容。`node lib/contract-spec.js verify --contract specs/features/loopx-native-adaptation/04-contract.md --json`：`ok=true`、`errors=[]`。
  - **点号原生 ID 规范**：六类 artifact 原生 source-id 为 `wf.<feature>.prd`、`wf.<feature>.design`、`wf.<feature>.contract`、`wf.<feature>.evidence.<scope>`、`wf.<feature>.pr.<n>`、`wf.<feature>.review.<pr>.<head12>`，全部满足 LoopX 2.4.2 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`（首字符字母数字，仅允许字母数字、`.`、`_`、`-`，最长 80 字符）。
  - **查询兼容规则**：原生 `loopx authority-sources --goal-id <gid>` 返回 `id=wf.<feature>.*`；本仓命令 JSON 的 `logical_source_id` 暴露单向确定性映射 `wf:<feature>:<kind>[:<suffix>]`（原生点号 → 逻辑冒号，仅按已定义字段段解析，review 为 `wf:<feature>:review:<pr>:<head12>`）；无需修改原生 registry schema 或迁移真实 registry（真实 registry 未写入任何 Slice 3 source）。
  - **代码/测试/Canary 对齐**：`lib/workflows/evidence-builder.js#sourceIds` 以点号生成原生 `source_id`、以确定性冒号生成兼容 `logical_source_id`；`evidence-attach.test.js` 断言六类原生 ID 全部匹配上述正则及 `logical_source_id` 映射；`evidence-canary.test.js` 对真实 LoopX 2.4.2 读回的六个点号 ID 做同一正则断言并验证原生 CLI/canonical registry 一致；修订后的 AC-8/ADR-0036 与实现、单测、Canary 完全一致。
  - **后续复审**：R1-F3 由待决策更新为已闭环；未 amend / force-push，未自授权 Gate2、未 merge，由授权人按流程复审/决定。
- **R1 F1/F2/F4 修复后本地实跑（历史，干净树 `aa39d42efbb94d311ff019f80ab22528d859afb7`，对应证据 docs commit 前）**：
  - `LANG=en_US.UTF-8 npm run typecheck`：exit 0。
  - `LANG=en_US.UTF-8 npm run lint`：exit 0，12 项静态检查 PASS + `[L0-ratchet] 精简棘轮 PASS`；`node scripts/arch-guard.js`：0 boundary violations。
  - `LANG=en_US.UTF-8 npm run build`：exit 0，`Build verification passed`。
  - 定向 `LANG=en_US.UTF-8 node --test tests/unit/evidence-attach.test.js tests/unit/evidence-canary.test.js`：11 tests / 11 pass / 0 fail / 0 skipped（10 Fake CLI + 1 真实 LoopX 2.4.2 隔离 Canary，约 31.2s）。
  - 全量 `LANG=en_US.UTF-8 npm run test`：exit 0；前端/治理子套件 40 tests / 39 pass / 0 fail / 1 skipped；主单测 1376 tests / 1368 pass / 0 fail / 8 skipped；`verification-harness` bucket 24 tests / 24 pass / 0 fail / 0 skipped。
  - 显式 `LANG=en_US.UTF-8 node --test tests/unit/verification-harness*.test.js`：25 tests / 25 pass / 0 fail / 0 skipped。
  - 真实 registry 只读快照与本轮前一致（见 §14.5：真实项目 registry `76636ea1...` mtime `1797240190` size `15571`；global registry `9311db07...` mtime `1797324271` size `224653`；worktree 无 `.loopx/registry.json`），本轮未运行任何真实 registry 写入命令。
- **R1-F3 Gate1 修订后本地实跑（干净树 `fed5a77e54766372ca6a6160a3110a843c9088a5`，本证据最终 docs commit 前）**：
  - `LANG=en_US.UTF-8 npm run typecheck`：exit 0。
  - `LANG=en_US.UTF-8 npm run lint`：exit 0，12 项静态检查 PASS + `[L0-ratchet] 精简棘轮 PASS`；`node scripts/arch-guard.js`：0 boundary violations。
  - `LANG=en_US.UTF-8 npm run build`：exit 0，`Build verification passed`。
  - `node lib/contract-spec.js verify --contract specs/features/loopx-native-adaptation/04-contract.md --json`：exit 0，`ok=true`、`errors=[]`（修订后契约 SHA256 `bf6e22f2df51636e018e63d743fecdd7d5b1e42e1c6f53462e1fa3564e36cbb4`）。
  - 定向 `LANG=en_US.UTF-8 node --test tests/unit/evidence-attach.test.js tests/unit/evidence-canary.test.js`：11 tests / 11 pass / 0 fail / 0 skipped（10 Fake CLI + 1 真实 LoopX 2.4.2 隔离 Canary，约 31.1s）。
  - 全量 `LANG=en_US.UTF-8 npm run test`：exit 0；前端/治理子套件 40 tests / 39 pass / 0 fail / 1 skipped；主单测 1376 tests / 1368 pass / 0 fail / 8 skipped；`verification-harness` bucket 24 tests / 24 pass / 0 fail / 0 skipped。
  - 显式 `LANG=en_US.UTF-8 node --test tests/unit/verification-harness*.test.js`：25 tests / 25 pass / 0 fail / 0 skipped。
  - 真实 registry 只读快照与修订前一致：真实项目 registry SHA256 `76636ea18a2ed966d8c86666f50a962941191be125c06fc409ddd793369f8c75` / mtime `1797240190` / size `15571`；global registry SHA256 `9311db0795c0811b725fb2b061ebf4e04001186b0b4686c0f28e2e7031639932` / mtime `1797324271` / size `224653`；worktree 无 `.loopx/registry.json`，未运行任何真实 registry 写入命令。
