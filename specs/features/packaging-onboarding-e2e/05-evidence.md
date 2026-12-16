# Quality & Verification Evidence: packaging-onboarding-e2e

> Phase 0 Spec Anchor 证据页。本页不伪造 LoopX change-quality 收据、LoopX Gate 通过结论或未执行的测试结果；Phase 0 未运行 `loopx-flow approve`（仅只读 `--prepare` 模板）、`release-approve`、`merge`，未写入真实/global registry，未改生产代码。本地实测结果将在执行提交上回填；回填后的 docs-only 变更不改变 `04-contract.md` 冻结字节或生产面。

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
  - PTY `init` rich 仓：自动 `git add -A`/`git commit || true` 在 `main` 上自阻断后仍 exit 0，留下 `A  loopx-workflow.config.json`；最小仓创建 9 个空目录且诊断被吞。
  - 外部仓 `pre-review --l0-only --json` exit 1，固定 2 条 `governance-invariants-lint` violations（缺 `lib/workflows/auth-gate.js` 的 `inspectApprovalAuthenticity` / `resolveReviewGate`）。
  - `runtime.js` 仅按 `PATH` 判定 `loopx` 可用性，与 `paths.js`/adapter/probe 的活动运行时解析分叉；`gh` 缺失在 preflight 为 ERROR、未认证为 WARN。
  - `README.md` 含 `./bin/loopx-flow` 与 `docs/adr/README.md` 链接；`docs/QUICKSTART.md` 写 `loopx >= 2.0.0` 与本地 `.loopx/registry.json`；`prove-surface.js` 硬编码复制 `WORKFLOW_ROOT/.gitignore`（安装态缺失会 ENOENT）。

## 3. Phase 0 本地验证（待执行提交上回填）

- **执行时提交**: （提交后回填）
- **工作树**: （回填 `git status --porcelain` 结果）
- **Node / npm**: （回填本机版本；实际执行命令 `node -v` / `npm -v`）
- **类型检查**: `LANG=en_US.UTF-8 npm run typecheck` — （待回填）
- **Lint**: `npm run lint` — （待回填）
- **架构守卫**: `node scripts/arch-guard.js`（说明：仓库未定义 `npm run arch-guard` npm script）— （待回填）
- **构建**: `npm run build` — （待回填）
- **相关 contract/governance/ADR tests**: （待回填实际命令与 pass/fail/skip 计数）
- **完整单测**: `npm run test`（若执行）— （待回填 pass/fail/skip 计数）
- **契约自检**: `node lib/contract-spec.js verify --contract specs/features/packaging-onboarding-e2e/04-contract.md --json` — （待回填）
- **纯文档静态检查**: `node scripts/docs-static-check.js --base origin/main --head HEAD` — （待回填三项结果与 exit code）
- **边界 diff**: `git diff --name-only origin/main...HEAD` — （待回填文件清单）

## 4. Phase 0 边界与零污染证据

- **仓库状态**: 提交前 `git status --porcelain` 干净；工作区仅新增胶囊与 `docs/adr/**`；无 `.loopx/registry.json`。
- **生产面变更**: 零（`package.json`、`bin/`、`lib/`、`scripts/`、`README.md`、`docs/QUICKSTART.md`、`tests/`、PRD/Design、`slimming-baseline.json` 未修改）。
- **真实/global registry**: （回填 `~/.loopx/registry.global.json` 存在时的 sha256 前后对比与 mtime；若文件不存在如实说明；未创建/修改任何 registry）。
- **Gate/合并**: 未运行 `approve contract` 实际批准、`release-approve`、`merge`；未自我批准；未触碰其它项目（`agent-lark-ui`/`Orca Bots`）。
- **Semver**: 未发明/修改任何版本号；未执行 `npm publish`。

## 5. Gate 1 只读 `--prepare` 模板与契约 SHA

- **`04-contract.md` raw SHA256（`shasum -a 256`）**: （待回填）
- **`approve contract packaging-onboarding-e2e --prepare` 执行环境**: clean tracked tree + 隔离 `LOOPX_TMP_DIR=$(mktemp -d)`；只读生成模板，不写 contract/registry。
- **prepared `contract_sha`（冻结后 temp SHA，与 raw SHA 不同）**: （待回填）
- **spec_commit**: （待回填）
- **Gate1 评论模板（供授权人参考，未发布/未自批）**:
  ```
  （待回填实际输出）
  ```
- **说明**: 实际 Gate1 授权评论必须由授权人（`accepted_by`）在 PR 上发布；本 Phase 0 不运行实际 `approve`，不写 `loopx-workflow.config.json` 之外授权状态或 registry。

## 6. Slice 级验证计划指针（实现时回填）

- Slice 1 与 Slice 2 的测试矩阵、真实 `/tmp` tarball 外部仓 E2E、Node 22/25 CI 证据按 `04-contract.md` §4 执行后记录；不得以本 Phase 0 页面冒充实现证据。
- `01-decisions.md` D8 的 ADR 命名/Active 索引偏离需在 Gate1 由授权人裁决；本 Phase 0 不改检查器/测试/既有 ADR。
