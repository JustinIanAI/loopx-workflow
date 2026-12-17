# Tasks: packaging-onboarding-e2e

- **Feature**: `packaging-onboarding-e2e`
- **Phase**: Phase 0 Spec Anchor（本 PR 只完成任务 T0；Slice 1/2 仅在 Gate1 通过后启动）
- **决策**: 见 `01-decisions.md` D0–D9；合同见 `04-contract.md`

## Phase 0：Spec Anchor（本 PR）

- [ ] **T0-1** 创建 6 文件胶囊 `specs/features/packaging-onboarding-e2e/{00-context,01-decisions,02-design,03-tasks,04-contract,05-evidence}.md`，覆盖真实审计 4 个 P0 blocker、P1/P2 gaps、D1–D7 锁定决策、设计、任务、AC/Scope/Verification/Dependency Order。
- [ ] **T0-2** 创建 Proposed ADR（任务指定的带前缀路径）并登记到 `docs/adr/README.md` Proposed 待决区；不移动既有 ADR、不修改 `lib/`/`tests/`/`scripts/`、不发明新 semver。
- [ ] **T0-3** 本地验证（Phase 0，不落生产代码）：`LANG=en_US.UTF-8 npm run typecheck`、`npm run lint`、`node scripts/arch-guard.js`、`npm run build`、相关 contract/governance/ADR tests（及 `npm run verify`/`npm run test` 在可用时）；`docs-static-check` 对纯文档 PR；`node lib/contract-spec.js verify --contract ... --json`。
- [ ] **T0-4** 计算 `04-contract.md` raw SHA256；在 clean tracked tree 上用隔离 `LOOPX_TMP_DIR` 运行只读 `node bin/loopx-flow approve contract packaging-onboarding-e2e --prepare` 获取 Gate1 评论模板（不运行实际 approve、不写 registry/contract）。
- [ ] **T0-5** commit/push `feat/packaging-onboarding-e2e-spec`，开 Ready PR 到 `main`，PR 描述含 Why / What / Verification / Rollback & Gate 1 Contract SHA；检查 `gh pr checks`；`git status --porcelain` 干净；零生产代码/零全局 registry 变更。

## Slice 1：Packaging + Safe Init + Scoped L0 + Unified Availability（Gate1 后）

> 前置：先按 `AGENTS.md` 修订 `docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md`；处理 ADR 接受/命名迁移（D8）后立独立实现分支/PR。

- [ ] **S1-1 PRD/Design 修订**：写入分发包与 `--version`（`REQ-FACADE-1`/`REQ-CMD-CONTRACT-1`）、安全 `init`/轻量 preflight（`REQ-L0-PROTOCOL-1`/`REQ-FAILCLOSED-1`/`REQ-FAILCLOSED-2`）、外部 L0 适用性（`REQ-AUTHORITY-1`）、统一 `loopx` 可用性与 `gh` 严重级（`REQ-CAPABILITY-1`/`REQ-ENV-1..3`）、`prove-surface` 模板与文档基线（`REQ-DOCS-DELIVERY-1`/`REQ-EVIDENCE-FRESH-1`/`REQ-SLIMMING-1`）。
- [ ] **S1-2 分发元数据与模板**：`package.json` 去 `private`、增 `bin`/`license`/`repository`/runtime-only `files`；新增 `templates/gitignore.template`；`npm pack` 清单断言无 `tests/`/`specs/`/`evals/`/`.github/`/`docs/` 泄漏。
- [ ] **S1-3 CLI 版本**：`lib/workflows/pipeline.js` 支持 `--version`/`-v` 对齐 `package.json.version`，`USAGE` 动态版本头删除 `v2.0`；单测覆盖 `--help`/`--version`/`-v`。
- [ ] **S1-4 安全 `init` + 轻量 preflight**：`scripts/workflow-init.sh` 删除自动 `git add -A`/`git commit || true`；受控写入、显式 `git status` 指引、完整诊断透传、错误 fail-closed、零部分写入；幂等 `.gitignore` 管理块 + `--no-gitignore`；`scripts/preflight-check.sh` 门禁缺失默认 WARN/可配置严格、停止创建空 `bin/scripts/skills`、缺 `gh` 为 WARN 且区分未认证；全局 `loopx-flow` 引导；`lib/workflows/core.js` 透传 stdout/stderr 与真实 `.loopx/tmp` 状态。
- [ ] **S1-5 Scoped 外部 L0**：`lib/workflows/pre-review-check.js` 仅在 `loopx-workflow` 源码仓/显式 `WORKFLOW_ROOT` 运行 `governance-invariants-lint`；外部仓 skipped 披露且零误报；源码仓治理不变量与既有测试不弱化。
- [ ] **S1-6 统一 `loopx` 可用性与 `gh` 严重级**：`lib/paths.js` 单入口被 `lib/workflows/runtime.js`、`lib/adapters/loopx.js`、`lib/capability-probe.js`、`lib/workflows/doctor.js` 共用；消除 `CONDA_PREFIX` vs `PATH` 分叉；`LOOPX_BIN` 无效一致 fail-closed；`gh` 缺失/未认证语义一致；基线文档 `2.3.0/2.4.2`。
- [ ] **S1-7 `prove-surface` 模板**：`lib/workflows/prove-surface.js` 两处 `.gitignore` 复制改为 `templates/gitignore.template`；安装态 tarball 无 ENOENT。
- [ ] **S1-8 Slice 1 测试与门禁**：新增/更新单测（打包元数据/版本、init 安全幂等、preflight 轻量/严格、外部 L0 scope、availability/gh 矩阵、prove-surface 模板）；在 clean tree 上跑 `npm run typecheck`/`lint`/`build`/`test`（或 `npm run verify`）并回填证据；不触碰真实 registry。

## Slice 2：User + Agent Docs + Permanent VerifyTree Guards + Tarball E2E（Slice 1 合入后）

- [ ] **S2-1 `README.md` 重写**：User + Agent manual（安装/npx、先决条件与 `loopx 2.3.0/2.4.2`、外部仓 Quickstart、全局命令面、环境变量、故障排查）；零 `./bin/loopx-flow`、零 `docs/adr/` 链接/引用、无 `loopx >= 2.0.0`。
- [ ] **S2-2 `docs/QUICKSTART.md` 同步**：全局命令、`gh` 缺失/未认证 WARN、registry 全局真相源（无本地第二份 registry）、轻量仓说明；去除外部仓不可执行脚本提示。
- [ ] **S2-3 永久 L0 守卫**：新增 `scripts/package-metadata-guard.js` 与 `scripts/user-docs-onboarding-guard.js`；在 `lib/domain/verify-tree.js` 注册 L0 节点 `package-metadata-guard`、`user-docs-onboarding-guard`（checker/input_refs/output_refs 两两不相交；`npm pack --dry-run` 清单断言；README/QUICKSTART 断言）。
- [ ] **S2-4 永久 L1-Quick 与 `/tmp` tarball 外部仓 E2E**：注册 `packaging-and-onboarding` 节点与 `tests/unit/packaging-install-e2e.test.js`；真实 `/tmp` `npm pack` → 隔离 `npm install`/`npm install -g`/`npx` → fresh 外部 git 仓 E2E（`--help`/`--version`/`init`/`doctor`/`pre-review --l0-only --json`/有/无 fake `loopx` 的 `feature` + `status --next`/clean `git status`/无真实 registry 写入/清理）。
- [ ] **S2-5 门禁与 CI 证据**：VerifyTree 映射/孤儿/漂移/L0 棘轮通过；`npm run verify`；CI Node 22 与 Node 25 四门禁通过；证据回填 `05-evidence.md`；不发明 semver、不执行 `npm publish`。

## 任务完成定义（DoD）

- 每个 Slice 的 `04-contract.md` AC 全满足且证据在 `05-evidence.md` 可复核；Gate1/Gate2 仅授权人触发，合入只走 `loopx-flow merge`。
- 无生产行为变更未先更新 PRD/Design/ADR；无既有治理/安全测试被删除或弱化；无真实 registry 污染；临时测试目录清理。
