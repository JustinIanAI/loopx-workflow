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

- Slice 1（Goal 身份 Resolver）：`unverified`（尚未实现；Gate1 后独立 PR，完成后补齐 resolver 单测、硬编码清零与完整元数据读回证据）。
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
