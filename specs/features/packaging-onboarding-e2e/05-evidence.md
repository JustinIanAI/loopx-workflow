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
