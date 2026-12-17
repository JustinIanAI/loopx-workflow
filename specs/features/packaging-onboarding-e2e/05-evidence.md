# Quality & Verification Evidence: packaging-onboarding-e2e

> 本页记录 packaging-onboarding-e2e 的 Phase 0 Spec Anchor、Slice 1（§7/§8）与 Slice 2（§9）实现验证证据。本页不伪造 LoopX change-quality 收据、LoopX Gate 通过结论或未执行的测试结果；Phase 0 未运行 `loopx-flow approve` 实际批准（仅只读 `--prepare` 模板）、`release-approve`、`merge`，未写入真实/global registry，未改生产代码（历史事实）。Slice 1/2 均未自我批准、未运行 `release-approve`/`merge`、未写入真实/global registry、未归档胶囊。以下本地实测结果来自对应执行提交的干净工作树；其后回填本证据页属 docs-only 变更，不改变 `04-contract.md` 冻结字节、生产面或测试代码。

## 1. LoopX 质量凭据 (Change Quality Receipt)

- **Status**: `unverified`
- **原因**: Phase 0 仅含 6 文件 Feature 胶囊、Proposed ADR 与 ADR 索引登记；无生产代码，未运行 `loopx-flow check`，未生成/写入 LoopX 原生 change-quality 收据与 `user_gate`。
- **Review Engine**: 未运行（待 PR 创建后由 Reviewer 审查）
- **Receipt Chain**: `unverified (Phase 0 spec-only; no production code)`

## 2. 审计与设计证据（真实只读审计）

- **基线**: `origin/main` @ `24b1870c8a80e17acb155b95ace0d8158464d954`（v1.2.3）。
- **审计方式**: `/tmp` 隔离沙箱真实 `npm pack` + 隔离 `npm install`/`npm install -g --prefix`/`npx` + fresh 外部 git 仓 E2E；仓库只读，真实 `HOME`/global registry 未改；临时目录已清理。
- **关键实测（详见 `00-context.md`）**:
  - tarball：535 files；packed 1,519,348 bytes；unpacked 5,043,075 bytes；含 docs 63、specs 191、tests 155、evals 11、`.github` 5；根 `.gitignore` 缺失。
  - 隔离 `npm install --prefix` 无 `.bin`；`npm install -g --prefix` 无 shim；`npx --package <tgz> loopx-flow --help` exit 127。
  - `loopx-flow --version` exit 1（`未知命令: --version`）；`USAGE` 头 `v2.0` ≠ `package.json.version=1.2.3`。
  - PTY `init` rich 仓：自动 `git add -A`/忽略失败码的 `git commit` 在 `main` 上自阻断后仍 exit 0，留下 `A  loopx-workflow.config.json`；最小仓创建 9 个空目录且诊断被吞。
  - 外部仓 `pre-review --l0-only --json` exit 1，固定 2 条 `governance-invariants-lint` violations（缺 `lib/workflows/auth-gate.js` 的 `inspectApprovalAuthenticity` / `resolveReviewGate`）。
  - `runtime.js` 仅按 `PATH` 判定 `loopx` 可用性，与 `paths.js`/adapter/probe 的活动运行时解析分叉；`gh` 缺失在 preflight 为 ERROR、未认证为 WARN。
  - `README.md` 含 `./bin/loopx-flow` 与 `docs/adr/README.md` 链接；`docs/QUICKSTART.md` 写 `loopx >= 2.0.0` 与本地 `.loopx/registry.json`；`prove-surface.js` 硬编码复制 `WORKFLOW_ROOT/.gitignore`（安装态缺失会 ENOENT）。

## 3. Phase 0 本地验证（执行提交 `7e40c6d`，干净工作树实测）

- **执行时提交**: `7e40c6d43d38afcac718c0b9ff9d6c1cdeb5a0e0`
- **工作树**: `git status --porcelain` 为空（验证期间与验证后）
- **Node / npm**: `node v26.3.0` / `npm 11.16.0`
- **类型检查**: `LANG=en_US.UTF-8 npm run typecheck` → exit 0（`tsc --noEmit`，无错误输出）
- **Lint**: `npm run lint` → exit 0；12/12 项 PASS（Shell/JS 语法、入口权限、卫生、凭据边界、Agent 指令零漂移、架构边界、ADR 索引双向一致、tests cwd 隔离、治理不变量、审批真实性接线、VerifyTree 漂移守卫）+ `[L0-ratchet] 精简棘轮 PASS`
- **架构守卫**: `node scripts/arch-guard.js` → exit 0，`arch-guard: checked 9 pure domain/pr modules, 0 boundary violations`（说明：仓库未定义 `npm run arch-guard` npm script，故直接运行脚本）
- **构建**: `npm run build` → exit 0，`Build verification passed. (产物权限与 CLI 入口健康度 100% 确认)`；未产生 tracked 文件 mode/内容漂移
- **相关 contract/governance/ADR tests**:
  - 命令：`node --test tests/unit/acceptance-tree.test.js tests/unit/governance-invariants-lint.test.js tests/unit/adr-status-drift.test.js tests/unit/slimming-wave0-guardrails.test.js tests/unit/adr-0030-m1-contract-gate1.test.js tests/unit/param-contract.test.js tests/unit/env-governance.test.js`
  - 结果：tests 91 / suites 27 / pass 91 / fail 0 / cancelled 0 / skipped 0 / todo 0（含真实仓库 Active=12、Archive=23、ADR 状态零漂移、治理不变量零孤儿、真实 `governance-invariants-lint` PASS）
- **完整单测**: `npm run test` → exit 0；单测汇总 tests 1376 / suites 115 / pass 1368 / fail 0 / cancelled 0 / skipped 8 / todo 0；验证 harness 汇总 tests 24 / pass 24 / fail 0 / skipped 0（干净工作树执行）
- **契约自检**: `node lib/contract-spec.js verify --contract specs/features/packaging-onboarding-e2e/04-contract.md --json` → exit 0，`ok=true`、`goal_id=""`、`story_ids=[]`、`zero_story=true`、`allowed_write_scopes` 非空（13 项：`specs/features/packaging-onboarding-e2e/**`, `docs/adr/**`, `docs/prd/loopx-workflow.md`, `docs/design/loopx-workflow-design.md`, `package.json`, `bin/loopx-flow`, `lib/**`, `scripts/**`, `templates/**`, `README.md`, `docs/QUICKSTART.md`, `tests/**`, `slimming-baseline.json`）
- **纯文档静态检查**: `node scripts/docs-static-check.js --base origin/main --head HEAD` → exit 0；`Scope: origin/main...HEAD (8 files, all docs/specs)`；`adr_metadata PASS`、`cross_refs PASS`、`markdown PASS`
- **边界 diff**: `git diff --name-only origin/main...HEAD` 共 8 个文件：`docs/adr/` 下任务指定的带 `ADR-` 前缀 Proposed ADR 文件、`docs/adr/README.md`、`specs/features/packaging-onboarding-e2e/{00-context,01-decisions,02-design,03-tasks,04-contract,05-evidence}.md`

## 4. Phase 0 边界与零污染证据

- **仓库状态**: 验证前后 `git status --porcelain` 干净；工作区仅新增胶囊与 `docs/adr/**`；无 `.loopx/registry.json`。
- **生产面变更（Phase 0 阶段）**: 零（当时 `package.json`、`bin/`、`lib/`、`scripts/`、`README.md`、`docs/QUICKSTART.md`、`tests/`、PRD/Design、`slimming-baseline.json` 均未修改）；Slice 1/2 实现已按契约在后续提交修改生产面、文档与测试（见 §7/§8/§9），不改变 Phase 0 的历史事实。
- **真实/global registry**: `~/.loopx/registry.global.json` 存在（224,653 bytes，mtime `2026-12-15T16:44:31Z`）；验证前后 SHA256 均为 `9311db0795c0811b725fb2b061ebf4e04001186b0b4686c0f28e2e7031639932`（未修改）；仓库内未创建 `.loopx/registry.json`。
- **Gate/合并**: 未运行 `approve contract` 实际批准、`release-approve`、`merge`；未自我批准；未触碰其它项目（`agent-lark-ui`/`Orca Bots`）。
- **Semver**: 未发明/修改任何版本号；未执行 `npm publish`。
- **ADR 规则说明**: Proposed ADR 按任务指定的带 `ADR-` 前缀路径落盘，在 `docs/adr/README.md` Proposed 待决区登记；Active 索引仍为 12/12、Archive 23；未移动既有 ADR、未修改 `lib/infra/acceptance-rules.js` 或任何测试/检查器（详见 `01-decisions.md` D8）。

## 5. Gate 1 只读 `--prepare` 模板与契约 SHA

- **`04-contract.md` raw SHA256（`shasum -a 256`）**: `72d87cf7432ed02e7cc708da6da601a55272e6ae5479693ebcdea409c637afe8`
- **`approve contract packaging-onboarding-e2e --prepare` 执行环境**: clean tracked tree @ `7e40c6d43d38afcac718c0b9ff9d6c1cdeb5a0e0` + 隔离 `LOOPX_TMP_DIR=$(mktemp -d /tmp/loopx-prepare-XXXXXX)`；exit 0；只读生成模板，未写入 contract/registry；临时目录已删除；`git status --porcelain` 保持为空。
- **prepared `contract_sha`（冻结后 temp SHA，与 raw SHA 不同）**: `94e6af187ec2ba5221aedc874a61ebca6c98680eac1b66c3af9f015b78f61f1a`
- **spec_commit**: `7e40c6d43d38afcac718c0b9ff9d6c1cdeb5a0e0`
- **approver**: `JustinIanAI`
- **Gate1 评论模板（供授权人参考，未发布/未自批）**:
  ```
  <!-- loopx-flow:gate1-authorization:packaging-onboarding-e2e@94e6af187ec2ba5221aedc874a61ebca6c98680eac1b66c3af9f015b78f61f1a -->
  gate=1;mode=single_owner;contract_sha=94e6af187ec2ba5221aedc874a61ebca6c98680eac1b66c3af9f015b78f61f1a;spec_commit=7e40c6d43d38afcac718c0b9ff9d6c1cdeb5a0e0;approver=JustinIanAI
  ```
- **说明**: 实际 Gate1 授权评论必须由授权人（`accepted_by`）在 PR 上发布；本 Phase 0 不运行实际 `approve`，不写授权状态、config 或 registry。模板基于执行提交生成；本页回填提交为 docs-only，`04-contract.md` raw SHA256 未变。

## 6. Slice 级验证计划指针（实现时回填）

- Slice 1 与 Slice 2 的真实 `/tmp` tarball 外部仓 E2E、L0 guard 夹具与验证结果已分别回填于 §7/§8 与 §9；Node 22/25 CI 结果随 PR 创建后核验；本页不以 Phase 0 页面冒充实现证据。
- `01-decisions.md` D8 的 ADR 命名/Active 索引偏离需在 Gate1 由授权人裁决；本 Phase 0 不改检查器/测试/既有 ADR。

## 7. Slice 1 实现与验证证据（执行提交 `e100408`）

- **执行时提交**: `e10040849ce77dfafc713ac0dda28d3abd0df4c5`（`feat/packaging-onboarding-e2e-slice1`，基于 `origin/main` @ `8e50be2a994f1f7bac9d761db2120c73cbfa9d6c`）；验证时 `git status --porcelain` 为空，回填本节属 docs-only 变更。
- **实现范围**: 仅改动 Slice 1 契约内文件：`package.json`、`templates/gitignore.template`、`lib/paths.js`、`lib/adapters/loopx.js`、`lib/capability-probe.js`、`lib/workflows/{pipeline,core,runtime,doctor,pre-review-check,prove-surface,status,status-next,merge}.js`、`scripts/workflow-init.sh`、`scripts/preflight-check.sh`、`scripts/git-hooks/pre-commit`、`docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md`、`slimming-baseline.json`、`tests/unit/packaging-slice1.test.js`、`tests/unit/helpers/{copy-workflow-runtime,verification-harness-helper}.js`、以及 `tests/unit/{fail-closed-remediation,integrate-configure}.test.js` 的最小环境隔离（移除测试进程继承的活动 `CONDA_*`/`LOOPX_BIN`，不弱化断言）。未改冻结的 `01-decisions.md`、`02-design.md`、`04-contract.md`、Phase 0 ADR、`README.md`、`docs/QUICKSTART.md` 或 Slice 2 VerifyTree 节点。
- **本地四门禁 (`LANG=en_US.UTF-8 npm run verify`)**: exit 0。
  - `npm run typecheck` → exit 0（`tsc --noEmit`）。
  - `npm run lint` → exit 0；12/12 项 PASS（含治理不变量、审批真实性接线、VerifyTree 漂移守卫与精简棘轮 PASS）；`slimming-baseline.json` 已按实测生产面同步。
  - `npm run build` → exit 0（CLI 入口与产物权限校验通过）。
  - `npm run test` → exit 0：主单测 `tests 1402 / suites 123 / pass 1394 / fail 0 / cancelled 0 / skipped 8 / todo 0`；验证 harness `tests 24 / pass 24 / fail 0 / skipped 0`；附加套件 `tests 40 / pass 39 / fail 0 / skipped 1`。
  - 聚焦矩阵 `node --test tests/unit/packaging-slice1.test.js` → exit 0：`tests 26 / suites 8 / pass 26 / fail 0 / skipped 0`（覆盖 D1/D2/D3/D4 与 D5/status 边界）。
  - 契约自检 `node lib/contract-spec.js verify --contract specs/features/packaging-onboarding-e2e/04-contract.md --json` → exit 0，`ok=true`、`allowed_write_scopes` 13 项、`errors=[]`。
- **真实 `/tmp` 隔离分发包与外部仓 smoke（均在临时 HOME/cache/registry 隔离、无宿主 loopx/gh PATH、无 `npm publish`/宿主全局安装/真实 registry 写入）**:
  - `npm pack --dry-run --json`：105 files，packed 471,133 bytes，unpacked 1,575,924 bytes；实际 `npm pack` 产物 `loopx-workflow-1.2.3.tgz`（SHA256 `dec7b6a14d79e3b16e52a2e32ffd28c49911a614413f3bea850da43ee986a845`）含 `bin/loopx-flow`、`lib/**`、`scripts/**`、`skills/**`、`templates/gitignore.template`、`package.json`、`README.md`、`LICENSE`；零 `tests/`、`specs/`、`evals/`、`.github/`、`docs/` 与根 `.gitignore` 泄漏。
  - 隔离 `npm install --prefix`：生成可执行 `.bin/loopx-flow`；`--version` 与 `-v` 均输出 `1.2.3` 且 exit 0；`--help` 版本头 `loopx-flow v1.2.3`（无 `v2.0`）。
  - 隔离 `npm install -g --prefix`：生成 `bin/loopx-flow` shim；`--version` 输出 `1.2.3`；`--help` 版本头一致。
  - `npx --yes --package <tgz> loopx-flow --help`：exit 0，输出含 `loopx-flow v1.2.3`。
  - fresh Python-only 外部 git 仓（无 `package.json`）：非 TTY 首次 `init` exit 1、零写入且 HEAD 不变；预置 `independent` 授权配置后 `init` exit 0，HEAD 不变、暂存区为空、`.gitignore` 管理块含 `/.loopx/`、pre-commit hook 可执行、`.loopx/tmp` 创建、无 `.loopx/registry.json`、无空 `bin`/`scripts`/`skills`；重复 `init` 幂等（`unchanged`）且 HEAD 不变。
  - fresh 轻量 Node 外部 git 仓（有 `package.json` 缺四门禁）：`init` 保留用户 `.gitignore` 并追加管理块（`updated`），HEAD/暂存区不变，`.loopx/registry.json` 不存在；`init --no-gitignore` 不改 `.gitignore`、不创建 `.loopx` 并输出真实未覆盖提示。
  - 外部仓 `pre-review --l0-only --json --base main`：Python-only 与轻量 Node 均 exit 0、合法 JSON、`ok=true`、`status=passed`；`skipped_l0` 显式包含 `governance-invariants-lint` 与 `verify-tree-drift-guards`（`status=skipped`、原因 `external-target-repo:*`、零 violations），整体 violations 不含被跳过节点。
  - 外部仓 `doctor`（无 loopx/gh）：exit 1（loopx 缺失 fail-closed），无崩溃；输出外部仓轻量 preflight WARN（缺失 package.json/四门禁、未安装 gh），未因缺门禁或空目录提前阻断；`--strict`/`LOOPX_PREFLIGHT_STRICT=1` 路径在同仓单测中验证 fail-closed。
- **统一可用性与 `gh` 分级**: `tests/unit/packaging-slice1.test.js` D4 矩阵验证 `PATH` 有 loopx、仅 `CONDA_PREFIX` 有 loopx、无 loopx、有效 `LOOPX_BIN`、无效 `LOOPX_BIN` 五场景下 capability-probe 与 `FlowContext`/adapter 可用性同源（无效显式 bin fail-closed 不回退）；`gh` `missing`/`unauthenticated`/`ready` 在 preflight 与 doctor 按设计分级，doctor 对缺失/未认证均 WARN 并提示 `gh auth login`。
- **零污染与边界**: 真实全局 registry（`~/.loopx/registry.global.json`）执行前后 SHA256 均为 `9311db0795c0811b725fb2b061ebf4e04001186b0b4686c0f28e2e7031639932`、mtime 不变；仓库内无 `.loopx/registry.json`；`package.json.version` 保持 `1.2.3`；未运行 `npm publish`、未在真实宿主执行 `npm install -g`/`npm link`、未自我批准/合并/触碰其它项目；临时 `/tmp/pack-slice1` 已清理。

## 8. Codex Round 1 Findings 关闭证据（修复执行提交 `f2dfe34`）

- **执行时提交**: `f2dfe341da09a065484c763032b682af539f43cd`（`feat/packaging-onboarding-e2e-slice1`）；以下全量验证与真实 `/tmp` smoke 均在该干净工作树执行，本页回填属 docs-only 变更（不改变生产面、测试代码或冻结契约）。
- **TDD 红→绿**: 先在 `tests/unit/packaging-slice1.test.js` 为全部技术 findings 增加失败测试并确认红态（退出码 1），随后实现修复使聚焦套件转绿（`tests 34 / suites 9 / pass 34 / fail 0 / skipped 0`）；`tests/unit/issues/issue-11.test.js` 仅补齐测试进程活动运行时环境隔离（移除继承的 `LOOPX_BIN`/`CONDA_*`/`VIRTUAL_ENV`/`MAMBA_ROOT_PREFIX`，不弱化断言），套件 `tests 17 / pass 17 / fail 0`。
- **技术 Findings 关闭矩阵**:
  - **P1-1（源码仓/worktree 治理漏检）**: `lib/paths.js` 新增 `isLoopxWorkflowSourceTree(targetRoot)`（直接校验目标仓自身 `package.json.name === 'loopx-workflow'`、`bin/loopx-flow`、`lib/workflows/auth-gate.js`、`scripts/lint-runner.js`）；`pre-review-check.js` 与 `doctor.js` 改用该判定，`preflight-check.sh` 同步目标仓自身源码树检测。已安装运行时（`copy-workflow-runtime` 与真实 tarball）在源码 checkout 与 linked worktree 均执行 `governance-invariants-lint`/`verify-tree-drift-guards` 与严格 preflight，外部仓仍显式 skip 且不误报。
  - **P2-1（init 提交指引）**: `lib/workflows/core.js` 与 `scripts/workflow-init.sh` 指引在 `git add`/`git commit` 前输出 `git checkout -b feature/<name>`，避免在 main/master 被新 hook 自阻断。
  - **P2-2（bootstrap 失败回滚）**: `cmdInit` 在调用 `workflow-init.sh` 前快照 `.gitignore`（含 symlink 目标）、`specs/**` 新建目录、`git rev-parse --git-path hooks/pre-commit` hook（含父目录是否新建）、`.loopx/tmp`/`.loopx` 与配置创建标志；后续任一步失败（含 `loopx bootstrap` 失败）恢复所有已创建/修改工件并保留既有配置、HEAD 与暂存区。
  - **P2-3（hook 安装路径）**: `workflow-init.sh` 使用 `git rev-parse --git-path hooks/pre-commit` 解析安装路径并 `mkdir -p` 父目录，linked worktree 与自定义 `core.hooksPath`（如 `.githooks`）均安装可执行 hook。
  - **P2-4（统一 loopx 可用性）**: `issue.js` 与 `merge.js` 的 `probeCapabilitiesAsync` 调用传入 `loopxAvailable: ctx.loopx.available`，不可用时 `loopxBin` 为空，不再回退 host PATH 的 loopx。
  - **P3-1（.gitignore symlink）**: `applyGitignoreBlock` 检测 symlink 后解析 `realpath` 并对真实目标原子写+rename，保留 symlink；dangling/unresolvable symlink 以 `FAIL-CLOSED` 拒绝且不创建目标。
  - **P3-2（显式无效 LOOPX_BIN）**: `resolveLoopxAvailability` 在 env `LOOPX_BIN` 无效时返回 `source: 'EXPLICIT'`/`available: false`；`loopx-flow init` 前置 fail-closed 零写入（tree/HEAD/staged 不变）。
  - **P3-3（preflight loopx 解析一致性）**: `preflight-check.sh` 按统一顺序解析 `LOOPX_BIN`（显式无效 fail-closed 不回退）→ `PATH` → active runtime（`CONDA_PREFIX`/`CONDA_EXE`/`VIRTUAL_ENV`/`MAMBA_ROOT_PREFIX`）；`loopx-skill-readiness.js` 使用 `lib/paths.js` 统一 resolver 启动 `loopx doctor --format json`。
  - **P3-4（诊断重复打印）**: `cmdInit` 不再预先输出 `workflow-init.sh` stdout/stderr；成功时输出一次，失败时仅通过 `FlowFailure` 携带一次完整诊断。
- **全量验证 (`LANG=en_US.UTF-8 npm run verify`)**: exit 0（干净工作树）。
  - `npm run typecheck` → exit 0（`tsc --noEmit`）。
  - `npm run lint` → exit 0；12/12 项 PASS + `[L0-ratchet] 精简棘轮 PASS`；`slimming-baseline.json` 已同步本次变动的实测生产面。
  - `npm run build` → exit 0。
  - `npm run test` → 主单测 `tests 1410 / suites 124 / pass 1402 / fail 0 / cancelled 0 / skipped 8 / todo 0`；验证 harness `tests 24 / pass 24 / fail 0 / skipped 0`；附加套件 `tests 40 / pass 39 / fail 0 / skipped 1`。
  - 聚焦矩阵 `node --test tests/unit/packaging-slice1.test.js` → exit 0，`tests 34 / suites 9 / pass 34 / fail 0 / skipped 0`。
- **架构守卫与打包**:
  - `node scripts/arch-guard.js` → exit 0，`checked 9 pure domain/pr modules, 0 boundary violations`。
  - `npm pack --dry-run --json`：105 files，packed 473,598 bytes，unpacked 1,584,599 bytes。
  - 真实 `/tmp` 隔离 tarball（SHA256 `0ee63b964fa4f6eaa06a4aa75dee6ae52b70d779f8b8cd60d4df89f4e38d953c`，473,598 bytes；隔离 HOME/cache/registry、PATH 无宿主 loopx/gh、无 `npm publish`/宿主全局安装/真实 registry 写入）smoke **27/27 PASS**：tarball 白名单无 `tests/`/`specs/`/`docs/`/`evals/`/`.github/`/根 `.gitignore`；隔离 `npm install --prefix` `.bin/loopx-flow`、隔离 `npm install -g --prefix` shim、`npx --package <tgz>` 的 `--version`/`--help` 均正确输出 `1.2.3` 且无 `v2.0`；fresh 外部 Python-only 仓非 TTY 首次 init 零写入 fail-closed、预置配置 init 成功且 HEAD/暂存区不变、`.gitignore`/hook/`.loopx/tmp` 正确且幂等；外部 `pre-review --l0-only --json` exit 0 且显式 skip governance/drift；安装态 CLI 在源码 checkout fixture 中不 skip governance/drift；bootstrap 失败回滚 `.gitignore`/hook/`specs`/`.loopx`、保留既有配置与 HEAD 且诊断仅打印一次；临时目录已清理。
- **零污染**: 真实 `~/.loopx/registry.global.json` 验证前后 SHA256 均为 `9311db0795c0811b725fb2b061ebf4e04001186b0b4686c0f28e2e7031639932`、mtime 均为 `1797324271536.6765`（未修改）；仓库内无 `.loopx/registry.json`；`package.json.version` 保持 `1.2.3`；未自我批准/合并、未触碰其它项目。
- **P2-5 Scope Transparency（不修改冻结 `04-contract.md`，需 Gate2 明确知悉）**: `lib/workflows/status-next.js`、`lib/workflows/issue.js`、`lib/workflows/status.js`、`scripts/git-hooks/pre-commit`、`scripts/loopx-skill-readiness.js`、`scripts/preflight-check.sh`、`scripts/workflow-init.sh`、`specs/features/packaging-onboarding-e2e/05-evidence.md` 与测试文件均落在本 Feature 的 `Allowed Write Scope` 内（`lib/**`、`scripts/**`、`specs/features/packaging-onboarding-e2e/**`、`tests/**`）；其中 `status-next.js`/`issue.js`/`git-hooks/pre-commit`/`05-evidence.md` 并非窄文件名清单的逐项点名，但属于 Feature-level 宽域允许范围，且未改动冻结的 `01-decisions.md`、`02-design.md`、`04-contract.md`（三者相对 `origin/main` diff 文件数为 0，`04-contract.md` raw SHA256 保持 `72d87cf7432ed02e7cc708da6da601a55272e6ae5479693ebcdea409c637afe8`，prepared `contract_sha` 保持 `94e6af187ec2ba5221aedc874a61ebca6c98680eac1b66c3af9f015b78f61f1a`）。

## 9. Slice 2 实现与验证证据（执行提交 `fb440c9`）

- **执行时提交**: `fb440c96c9a3e66d729757b00be6b641ae17b5d0`（含实现提交 `aa02094b90b754e3e157466481cdcd4ab91c7ae1`；分支 `feat/packaging-onboarding-e2e-slice2`，基于 `origin/main` @ `b4dcd16f1a0b7cf74d05bae30ffb50a6a9eaaf1f`）；全量验证与聚焦测试均在干净工作树执行，回填本节属 docs-only 变更。未修改冻结的 `01-decisions.md`、`02-design.md`、`04-contract.md`（三者相对 `origin/main` diff 文件数为 0；`04-contract.md` raw SHA256 保持 `72d87cf7432ed02e7cc708da6da601a55272e6ae5479693ebcdea409c637afe8`，prepared `contract_sha` 保持 `94e6af187ec2ba5221aedc874a61ebca6c98680eac1b66c3af9f015b78f61f1a`）。
- **实现范围**:
  - `README.md`、`docs/QUICKSTART.md`：User + Agent manual 重写（安装/升级/卸载、先决条件 Node >=22.22.3/git/bash/兼容 loopx 2.3.0/2.4.2、gh 缺失与未认证区分、外部仓全局 `loopx-flow` Quickstart、命令与 Gate1/Gate2 授权人边界、环境变量、Agent 指南、故障排查；零 `docs/adr` 链接、零 `./bin/loopx-flow`/`bin/loopx-flow`、无 `loopx >= 2.0.0` 过期口径、无本地 `.loopx/registry.json` 正向默认）。
  - 新增永久 L0 guard：`scripts/package-metadata-guard.js`（package 元数据、可执行入口权限/shebang、`npm pack --dry-run` 运行时白名单与泄漏拒绝；PATH npm 输出异常时回退 node 同目录真实 npm CLI）、`scripts/user-docs-onboarding-guard.js`（README/QUICKSTART 必需章节关键词、全局命令/兼容基线与禁止本地 registry 正向表述）。
  - VerifyTree/pre-review/lint 接线：`lib/domain/verify-tree.js` 新增 L0 节点 `package-metadata-guard` / `user-docs-onboarding-guard` 与 L1-Quick 节点 `packaging-and-onboarding`；`lib/workflows/pre-review-check.js` 在源码树执行两 L0 guard，外部仓返回非 skipped 的 `applicable:false` 干净裁决以保持既有 `skipped_l0` 两节点契约；`scripts/lint-runner.js` 在 `[12/12]` 后执行两 guard（部分夹具缺脚本且无 `package.json` 时 SKIP，真实仓缺脚本 fail-closed）并保留既有计数行。
  - `slimming-baseline.json`：仅同步本次实际变动的 5 个生产模块实测行数/函数节点（`lib/domain/verify-tree.js`、`lib/workflows/pre-review-check.js`、`scripts/lint-runner.js`、`scripts/package-metadata-guard.js`、`scripts/user-docs-onboarding-guard.js`）。
  - 测试：新增 `tests/unit/packaging-slice2-guards.test.js`、`tests/unit/packaging-install-e2e.test.js`；`tests/unit/acceptance-tree.test.js` 仅将 no-intersection 夹具路径由 `README.md` 改为 `UNMAPPED.md`（因 README 现按设计映射到 `packaging-and-onboarding`，断言强度不变）。
  - **Scope transparency（不修改冻结契约，需 Gate2 知悉）**：`scripts/lint-runner.js`、`lib/workflows/pre-review-check.js`、`slimming-baseline.json`、`tests/unit/acceptance-tree.test.js` 均落在本 Feature `Allowed Write Scope` 内；其中 lint-runner/pre-review-check 为契约要求的接线披露对象，acceptance-tree 为必要的既有夹具路径更新，均未弱化断言。
- **TDD 红→绿**：
  - 先落盘 guard/E2E 测试矩阵并运行；初始红态：guard 套件因 `packaging-and-onboarding` 节点引用的 `tests/unit/packaging-install-e2e.test.js` 尚未落盘及 tarball 泄漏夹具预期未覆盖而失败（2 项），E2E 首轮暴露 git porcelain 前导空格与外部仓 `.gitignore` 未跟踪状态断言缺口；补齐实现与夹具后两套件全绿。
  - 负向夹具（红）：package-metadata-guard 拒绝 `private:true`、缺失/错误 bin、错误 engines、缺失 license/repository、`files` 白名单泄漏 `tests/`/`docs/`/`specs/`、缺失 runtime 文件清单、缺失 `templates/gitignore.template`、非 755 权限与错误 shebang；user-docs-onboarding-guard 拒绝 README 注入 `./bin/loopx-flow`、`docs/adr/`、`loopx >= 2.0.0`、缺失 Troubleshooting 章节，拒绝 QUICKSTART 注入本地 `.loopx/registry.json` 正向默认、仓库相对入口与旧版本口径；pre-review 注入失败 guard 裁决时 fail-closed 阻断并带前缀 violations。
  - 正向夹具（绿）：真实仓库与最小运行时 fixture 均通过两 guard（含 CLI exit 0）；VerifyTree 节点注册/layer/checker/input_refs/unit_tests 文件存在、`validateNode` 与 `testsForChangedFiles` 映射正确；源码树 `runL0Checks` 两 guard 执行且非 skipped；外部仓两 guard 非 skipped 且 `skipped_l0` 仍精确为 governance/drift 两项。
- **聚焦测试结果（执行提交 `fb440c9` 干净树）**：
  - `node --test tests/unit/packaging-slice2-guards.test.js` → exit 0：`tests 15 / suites 3 / pass 15 / fail 0 / cancelled 0 / skipped 0`。
  - `node --test tests/unit/packaging-install-e2e.test.js` → exit 0：`tests 13 / suites 6 / pass 13 / fail 0 / cancelled 0 / skipped 0`。
  - 回归聚焦 `baseline-hygiene-guards` + `delivery-review-merge-lock` + `pipeline-pr` + 上述两套件 → exit 0：`tests 50 / suites 11 / pass 50 / fail 0 / cancelled 0 / skipped 0`。
- **真实 `/tmp` 隔离 E2E 覆盖（无宿主 loopx/gh PATH、隔离 HOME/registry/npm cache、无 `npm publish`/真实全局安装/真实 registry 写入）**：
  - 分发：真实 `npm pack` tarball → 隔离 `npm install --prefix`（`.bin/loopx-flow`）、`npm install -g --prefix`（`bin/loopx-flow`）、`npx --yes --offline --package <tgz> loopx-flow` 全部可执行且 `--version` 输出 `1.2.3`、`--help` 版本头 `loopx-flow v1.2.3` 无 `v2.0`；pack 清单仅 runtime 白名单文件，必需文件齐备且零 `tests/`/`specs/`/`evals/`/`.github/`/`docs/`/根 `.gitignore`。
  - 安全 init：非 TTY 首次 init fail-closed 零写入（tree/HEAD/stage/无 `.loopx`）；预置配置后轻量 Node 仓 init 只更新受控 `.gitignore` 管理块（无自动 add/commit，HEAD/stage 不变，pre-commit hook 可执行，无空 `bin/scripts/skills`，无 `.loopx/registry.json`），二次 init 幂等（`unchanged`）且字节/状态/HEAD 不变；`--no-gitignore` 不改 `.gitignore` 且不创建 `.loopx`/空目录。
  - 外部仓 doctor/L0 pre-review：轻量 Node、Python-only、rich 四门禁三夹具 init 成功且 HEAD 不变；doctor 无 loopx exit 1（fail-closed）且输出各夹具真实 preflight WARN（缺 package.json/门禁、gh missing）；pre-review `--l0-only --json --base main` exit 0、合法 JSON、`ok=true`、`status=passed`、`skipped_l0` 精确为 governance/drift 两项、零 governance violations、git status 仅受控 `.gitignore`；fake loopx 无 gh 时 doctor exit 0 + gh WARN + 调用 `doctor --format json`。
  - feature/status：无 loopx 时 `feature` exit 非 0、零写入、HEAD 仍在 main；`status --next --json` exit 1、`result=NOT_VERIFIED`、loopx/cq authority `not_verified`、含 `loopx-flow doctor` 指引；有 fake loopx+gh 与隔离 `LOOPX_REGISTRY` 时 `status --next` exit 0、两 authority `ok`、todos `t1`，`feature demo` 创建 `feature/demo` 与 6 胶囊文件且 HEAD/stage 不变、无 `.loopx/registry.json`、fake log 含 bootstrap + sync-global。
  - 安装态治理范围：安装的 CLI 在源码 checkout fixture 与 linked worktree 执行 pre-review 时 `package-metadata-guard`/`user-docs-onboarding-guard` 等 L0 节点存在且非 skipped、`skipped_l0` 不含 governance；外部仓仍显式 skip governance/drift。
  - 零污染：真实 `~/.loopx/registry.global.json` 在执行前后 SHA256 均为 `9311db0795c0811b725fb2b061ebf4e04001186b0b4686c0f28e2e7031639932`、size/mtime 不变；仓库与夹具无 `.loopx/registry.json`；`package.json.version` 保持 `1.2.3`；本地/全局安装前缀均位于临时目录并在测试后清理。
- **全量四门禁 (`LANG=en_US.UTF-8 npm run verify`，执行提交 `fb440c9` 干净工作树)**：exit 0。
  - `npm run typecheck` → exit 0（`tsc --noEmit`）。
  - `npm run lint` → exit 0：12/12 项 PASS + `[L0-guard] package-metadata-guard PASS` + `[L0-guard] user-docs-onboarding-guard PASS` + `[L0-ratchet] 精简棘轮 PASS`（仅既有 branch-leak WARN）。
  - `npm run build` → exit 0（CLI 入口与产物权限健康度校验通过）。
  - `npm run test` → exit 0：主单测 `tests 1438 / suites 133 / pass 1430 / fail 0 / cancelled 0 / skipped 8 / todo 0`；验证 harness `tests 24 / pass 24 / fail 0 / skipped 0`；附加套件 `tests 40 / pass 39 / fail 0 / skipped 1`。
- **静态检查与 CI**：
  - `node scripts/arch-guard.js` → exit 0：`arch-guard: checked 9 pure domain/pr modules, 0 boundary violations`。
  - `node scripts/docs-static-check.js --base origin/main --head HEAD` → exit 3（预期：本分支为混合代码+文档实现 PR，`不是纯文档 diff（11 个文件，含非 docs/specs Markdown）`；该脚本仅用于纯 docs/specs PR，完整门禁/CI 已运行；回填本证据页的纯文档提交单独校验）。
  - `.github/workflows/ci.yml` 矩阵含 Node 22 `Four Gates`、Node 25 `Four Gates (Node 25)`、`Proof Freshness`（Node 22）与 `Reviewer Contract (loopx 2.4.2)`（Node 22）；PR 创建后以 `gh pr checks` 核验 4/4 PASS（不在本页预填未执行结果）。
- **零副作用**：未运行 `npm publish` 或真实宿主 `npm install -g`/`npm link`；未触碰 `~/.loopx/registry.global.json` 或 Workbench dev registry；未归档胶囊；未自我批准/合并；未触碰 `agent-lark-ui`/`Orca Bots`。

## 10. Codex Round 1 Findings 关闭证据（修复执行提交 `e0e8289`）

- **审查输入**: PR #232 @ `1abdb67369e491322265b9314ebe78ec3cc4cde4`，Codex Round 1（`#issuecomment-7794061285`）`REQUEST_CHANGES`：`0 P0/P1`、`4 P2`、`3 P3`；本 Round 全部 7 项已用 TDD 红→绿关闭。
- **执行时提交**: `e0e8289032cbe815e16df3051b972b991dc7a9c1`（分支 `feat/packaging-onboarding-e2e-slice2`；无 amend/force-push）；全量验证与聚焦测试在干净工作树执行，其后回填本节属 docs-only 变更。冻结的 `01-decisions.md`、`02-design.md`、`04-contract.md` 未修改（相对 `origin/main` diff 文件数均为 0；`04-contract.md` raw SHA256 保持 `72d87cf7432ed02e7cc708da6da601a55272e6ae5479693ebcdea409c637afe8`，prepared `contract_sha` 保持 `94e6af187ec2ba5221aedc874a61ebca6c98680eac1b66c3af9f015b78f61f1a`）。
- **发现关闭矩阵**:
  - **P2-1（不支持的 `--strict` CLI 口径）**：`README.md`、`docs/QUICKSTART.md` 移除 `loopx-flow doctor/init` 的 `--strict` 说法，仅记录实际支持的 `LOOPX_PREFLIGHT_STRICT=1` 环境变量；守卫套件新增断言两文档无 `--strict` 且均含 `LOOPX_PREFLIGHT_STRICT=1`。
  - **P2-2（外部仓误印 guard PASS）**：`lib/workflows/pre-review-check.js` 外部仓不再返回非 skipped 的“干净 PASS”裁决，改为显式 `{ ok: true, skipped: true, status: 'skipped', applicable: false, reason: 'external-target-repo: package-metadata-guard is loopx-workflow source-tree only' | 'external-target-repo: user-docs-onboarding-guard is loopx-workflow source-tree only', violations: [] }`；`evaluatePreReview` 输出 `[i] L0 <id>: skipped (external-target-repo: ...)` 并纳入 `skipped_l0`（外部仓 4 个 skipped），保持非阻断、零 violations，且绝不打印 `[✓] L0 ...`。同步更新 `tests/unit/packaging-slice2-guards.test.js`、`tests/unit/packaging-install-e2e.test.js`、`tests/unit/packaging-slice1.test.js` 的 skipped/line/`skipped_l0` 断言；README/QUICKSTART 故障排查同步说明。
  - **P2-3（README 环境变量表失实）**：删除“未列出的变量不会被本工具解释”的错误声明；表头改为“主要稳定环境变量”，并如实说明工具还读取内部/高级覆盖变量（举例 `LOOPX_ALLOW_UNVERIFIED_GATES`、`LOOPX_GATE_CACHE`、`LOOPX_CAPABILITY_CACHE_BY_CONTENT`、`LOOPX_STRICT_WORKTREE_GUARD`、`LOOPX_KEEP_TMP`、`LOOPX_REVIEW_MODEL`/`LOOPX_REVIEW_PROVIDER` 等，不承诺稳定接口）及标准路径发现变量；`LOOPX_AGENT_ID` 行明确 Gate1/Gate2 默认 `loopx-flow-agent`、`todo` 租约路径在 Goal 有多个已注册 Agent 时必须设置唯一值否则 fail-closed，并可用 `todo --agent-id`（兼容 `--owner`）覆盖。守卫套件新增文档准确性断言。
  - **P2-4（文档守卫覆盖不足）**：`scripts/user-docs-onboarding-guard.js` 的 `checkCommon` 同时检查 `README.md` 与 `docs/QUICKSTART.md`：禁止本地 `.loopx/registry.json` 正向默认宣称（保留否定式说明白名单），并拒绝过期的仓库相对脚本命令（`bash scripts/preflight-check.sh`、`./scripts/preflight-check.sh` 等，原因 `禁止仓库相对脚本命令`）。新增 README/QUICKSTART 双向负向反事实测试（注入即 fail-closed）及否定式 local-registry 两文档正向接受测试。
  - **P3-1（init 写入清单漏 config）**：`README.md` 的 `init` 受控写入清单补入 `loopx-workflow.config.json`（首次 TTY 确认 `authorization_mode` 时写入，已有配置保留），并同步 `docs/QUICKSTART.md`；守卫套件断言 README init 块包含该文件。
  - **P3-2（源码 fixture 治理断言偏弱）**：`tests/unit/packaging-install-e2e.test.js` 扩展为真实合法的源码 fixture（完整可发布 package 元数据、可执行 bin、合法 README/QUICKSTART、runtime scripts/templates/skills 与含结构化接口的 `auth-gate.js`），在源码 checkout 与 linked worktree 实测 `pre-review --l0-only --json` exit 0、`ok=true`、`skipped_l0=[]`，且 `package-metadata-guard`/`user-docs-onboarding-guard` 实际 `ok=true`、`violations=[]` 并输出 `[✓] L0 ...` PASS 行；新增失败注入测试：`private:true` 或 README 注入仓库相对入口时 pre-review 非 0、对应守卫 `ok=false` 且产生带前缀 violations。
  - **P3-3（`templates/**` 白名单过宽）**：`scripts/package-metadata-guard.js` 将 `ALLOWED_FILES_ENTRY`、新增 `ALLOWED_PACK_EXACT`/`ALLOWED_PACK_PREFIX` 收紧为仅允许精确 `templates/gitignore.template`（其余 `templates/**` 既不能被 `files` 声明也不能进入 pack 清单）；新增 `templates/extra.txt` 拒绝回归测试。
- **TDD 红→绿**:
  - 红态（先落盘测试后运行）：`packaging-slice2-guards.test.js` 5 项失败（任意 `templates/**` 未拒绝、README local-registry/相对脚本未拒绝、QUICKSTART 相对脚本未拒绝、文档 `--strict`/env/config 断言失败、外部仓仍报非 skipped）；`packaging-install-e2e.test.js` 4 项失败（三仓外部 skipped 断言与源码 fixture 实际 pass 断言）。
  - 绿态（实现后干净树）：`node --test tests/unit/packaging-slice2-guards.test.js` → exit 0：`tests 19 / suites 3 / pass 19 / fail 0 / skipped 0`；`node --test tests/unit/packaging-install-e2e.test.js` → exit 0：`tests 14 / suites 6 / pass 14 / fail 0 / skipped 0`。
- **关联聚焦回归**: `packaging-slice2-guards` + `packaging-install-e2e` + `packaging-slice1` + `pre-review-check` → exit 0：`tests 110 / pass 110 / fail 0`（执行提交 `e0e8289` 干净树前的同源修改验证；全量见下）。
- **全量四门禁 (`LANG=en_US.UTF-8 npm run verify`，执行提交 `e0e8289` 干净工作树)**: exit 0。
  - `npm run typecheck` → exit 0（`tsc --noEmit`）。
  - `npm run lint` → exit 0：12/12 项 PASS + `[L0-guard] package-metadata-guard PASS` + `[L0-guard] user-docs-onboarding-guard PASS` + `[L0-ratchet] 精简棘轮 PASS`；`slimming-baseline.json` 已同步本次变动的 3 个生产模块（`lib/workflows/pre-review-check.js`、`scripts/package-metadata-guard.js`、`scripts/user-docs-onboarding-guard.js`）实测行数/顶层节点。
  - `npm run build` → exit 0。
  - `npm run test` → exit 0：主单测 `tests 1443 / suites 133 / pass 1435 / fail 0 / cancelled 0 / skipped 8 / todo 0`；验证 harness `tests 24 / pass 24 / fail 0 / skipped 0`；附加套件 `tests 40 / pass 39 / fail 0 / skipped 1`。
- **静态检查与打包**:
  - `node scripts/arch-guard.js` → exit 0：`arch-guard: checked 9 pure domain/pr modules, 0 boundary violations`。
  - `node scripts/docs-static-check.js --base origin/main --head HEAD` → exit 3（预期：混合代码+文档实现 PR，当前 13 个文件含非 docs/specs Markdown；证据回填 docs-only 提交单独跑纯文档范围校验）。
  - `npm pack --dry-run --json --ignore-scripts` → exit 0：107 files，packed 481,230 bytes，unpacked 1,610,698 bytes；`templates/` 仅含 `templates/gitignore.template`。
- **Scope Transparency / 零副作用**: 本轮修改均在 Feature `Allowed Write Scope` 内（`README.md`、`docs/QUICKSTART.md`、`lib/workflows/pre-review-check.js`、`scripts/package-metadata-guard.js`、`scripts/user-docs-onboarding-guard.js`、`slimming-baseline.json`、`tests/unit/**`、`specs/features/packaging-onboarding-e2e/05-evidence.md`）；无 `--strict` 文档残留、无冻结契约改动。未运行 `npm publish`、真实宿主 `npm install -g`/`npm link`、未写真实/global registry（`~/.loopx/registry.global.json` SHA256 `9311db0795c0811b725fb2b061ebf4e04001186b0b4686c0f28e2e7031639932`、size 224653、mtime `1797324271536.6765` 未变）；未归档胶囊、未自我批准/合并、未触碰其它项目。
