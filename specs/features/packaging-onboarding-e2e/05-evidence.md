# Quality & Verification Evidence: packaging-onboarding-e2e

> Phase 0 Spec Anchor 证据页。本页不伪造 LoopX change-quality 收据、LoopX Gate 通过结论或未执行的测试结果；Phase 0 未运行 `loopx-flow approve` 实际批准（仅只读 `--prepare` 模板）、`release-approve`、`merge`，未写入真实/global registry，未改生产代码。以下本地实测结果来自执行提交 `7e40c6d43d38afcac718c0b9ff9d6c1cdeb5a0e0` 的干净工作树；其后回填本证据页属 docs-only 变更，不改变 `04-contract.md` 冻结字节、生产面或测试代码。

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
- **生产面变更**: 零（`package.json`、`bin/`、`lib/`、`scripts/`、`README.md`、`docs/QUICKSTART.md`、`tests/`、PRD/Design、`slimming-baseline.json` 未修改）。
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

- Slice 1 与 Slice 2 的测试矩阵、真实 `/tmp` tarball 外部仓 E2E、Node 22/25 CI 证据按 `04-contract.md` §4 执行后记录；不得以本 Phase 0 页面冒充实现证据。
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
