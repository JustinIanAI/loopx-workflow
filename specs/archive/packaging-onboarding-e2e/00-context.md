# Feature Context: packaging-onboarding-e2e

- **Feature**: `packaging-onboarding-e2e`
- **仓库**: `JustinIanAI/loopx-workflow`
- **Phase**: Phase 0 Spec Anchor（仅规格锚点，零生产代码）
- **基线**: `origin/main` @ `24b1870c8a80e17acb155b95ace0d8158464d954`（v1.2.3）
- **审计日期**: 2026-12-17
- **Proposed ADR**: ADR 0037（Proposed；任务指定的带前缀 ADR 文件，索引见 `docs/adr/README.md` 的 Proposed 待决区）
- **Owner 批准**: 2026-12-17 经飞书 Card 2.0 批准 Phase 0 胶囊方案（`request_id=item30_packaging_plan_01`、`message_id=<feishu-message-id>`、`choice=approve_packaging_capsule`）；Gate1 契约授权仍待授权人在 PR 上完成。

## 1. 目标用户与问题

| 用户 | 当前体验 | 目标体验 |
|---|---|---|
| 外部仓库的个人开发者 | 按 `README.md` 操作不可行：命令写成 `./bin/loopx-flow`，只对克隆了本仓库的人有效；`npm pack` 包不能安装出可执行 CLI；`init` 会偷偷 `git add -A` + `git commit` | `npm install -g` 或 `npx --package <tarball> loopx-flow` 即可获得 `loopx-flow`；在任何 git 仓库中安全 `init`、`doctor`、创建 Feature、跑 L0；失败时有完整诊断且不污染工作区 |
| 外部仓库的团队 / AI Agent | `pre-review --l0-only` 固定报 2 条与本仓库治理强绑定的误报；文档没有安装、先决条件、环境变量与排障；无 `loopx` 时行为提示不完整 | 外部仓只跑 applicable L0 且零误报；文档给出唯一权威的全局命令、兼容基线（`loopx 2.3.0 / 2.4.2`）、环境变量与排障；Agent 指引只使用全局命令与只读投影 |
| 重仓库维护者 / Reviewer | tarball 把 535 个文件全部打包（含 155 个 tests、191 个 specs）；安装态 `prove-surface` 复制 `.gitignore` 会 ENOENT；机械验证无法防止回归 | runtime-only 白名单分发包、`package-metadata-guard` / `user-docs-onboarding-guard` / `packaging-and-onboarding` 永久防回归；`loopx-workflow` 自身治理与 Gate 不被削弱 |

## 2. 审计方法与安全边界

2026-12-17 在 `/tmp` 隔离沙箱对当前 `main @ v1.2.3` 做严格只读审计：

- 仓库只读，审计前后 `git status --porcelain` 为空；未修改任何 tracked/untracked 文件。
- 所有 `npm pack`、`npm install --prefix`、`npm install -g --prefix`、`npx`、`HOME`、`LOOPX_REGISTRY`、`LOOPX_TMP_DIR` 均隔离在 `mktemp -d`；未运行真实 `npm install -g`、`npm link`，未改动 `~/.loopx/registry.global.json`，未触碰其它项目仓库（`agent-lark-ui` / `Orca Bots`）。
- 外部仓 E2E 以临时 git 仓库与 fake `loopx` stub 模拟，仅用于观察真实 CLI 行为；所有临时目录审计后清理。
- 本上下文只记录实测事实；未重新测量或推断的数字不写入。

## 3. 当前实测事实

### 3.1 打包与安装

- `package.json`：`name=loopx-workflow`、`version=1.2.3`、`private: true`、`engines.node>=22.22.3`；没有 `bin`、`files`、`dependencies`、`license`、`repository`。
- 真实 `npm pack` 产物 `loopx-workflow-1.2.3.tgz`：535 files；packed 1,519,348 bytes；unpacked 5,043,075 bytes；shasum `90811a76...`。文件分布含 docs 63、specs 191、tests 155、evals 11、`.github` 5、scripts 20、skills 17、lib 63、bin 1。
- 根 `.gitignore` 不在 tarball；仓库无 `.npmignore`，npm 使用 `.gitignore` 回退（产生警告）。
- `bin/loopx-flow`：457 bytes，`#!/usr/bin/env node`，mode 755；源码树 symlink 后 `--help` exit 0。
- `loopx-flow --version`：exit 1，输出 `未知命令: --version`；`USAGE` 头写 `loopx-flow v2.0`（`lib/workflows/pipeline.js`），与 `package.json.version=1.2.3` 不一致。
- 隔离 `npm install --prefix "$TMP_ROOT/prefix" "$TGZ"`：exit 0，但未生成 `node_modules/.bin`。
- 隔离 `npm install -g --prefix "$TMP_ROOT/global-prefix" "$TGZ"`：exit 0，但未生成 `loopx-flow` shim。
- `npx --yes --package "$TGZ" loopx-flow --help`：`sh: loopx-flow: command not found`，exit 127。
- `lib/workflows/prove-surface.js` 两处（`setupCliWorkspace` 与 real-loopx canary）直接 `fs.copyFileSync(path.join(WORKFLOW_ROOT, '.gitignore'), ...)`；安装态 tarball 缺根 `.gitignore` 时静态推断会 ENOENT。

### 3.2 `init` 与 preflight

- `scripts/workflow-init.sh`（约 `:23-40`）先安装 pre-commit hook，随后（约 `:59-68`）执行 `git add -A -- . ':!.loopx' ':!.codex' ':!qa-acceptance'` 与 `git commit ... || true`。
- rich 仓 PTY 实测：在 `main` 上 `init` 的自阻断 commit 失败仍 exit 0，工作区留下 `A  loopx-workflow.config.json` 暂存态。
- `lib/workflows/core.js` 的 `cmdInit` 用 `execFileSync` 调 `workflow-init.sh`，失败只抛 `Command failed: bash ...`，preflight 的 stdout/stderr 被吞；首次非 TTY fail-closed（约 `:55`）。
- `cmdInit`（约 `:82-83`）创建 `.loopx/tmp` 并输出“已 gitignore”，但外部仓并未写入 `.gitignore`。
- `scripts/preflight-check.sh`：`REQUIRED_TOOLS=("git" "gh" "node" "npm")`、`RECOMMENDED_TOOLS=("loopx")`；强制 `package.json` 存在且含 `typecheck`/`lint`/`build`/`test` 四门禁；`--fix` 自动创建 9 个目录（`specs/features`、`specs/archive`、`docs/design`、`docs/guides`、`tests/unit`、`tests/unit/issues`、`scripts`、`skills`、`bin`）；结尾提示 `./scripts/preflight-check.sh --fix`。
- 沙箱 E2E：最小仓 `doctor` exit 1（缺三门禁/四门禁）；非 TTY `init` exit 1 零写入；PTY `init` 最小仓写 config 后失败但创建 9 个空目录且诊断被吞；rich 仓 PTY `init` exit 0 但留下自阻断暂存态。
- 缺 `loopx` 时 `doctor` exit 1 报 `[-] [FAIL-CLOSED] 未检测到 loopx CLI，流水线控制面不可用。`；`feature` exit 1（能力探针阻断）；`status --next demo-smoke --format json` exit 0 但 `terminal=unknown SUCCESS`。stub `loopx` 在 PATH 时 `doctor` exit 0（gh 未登录/分支保护 WARN）、`feature` exit 0 并调用 `loopx bootstrap ... --goal-id` + `sync-global`、`status --next` exit 1 `NOT_VERIFIED`；`status`/`change-quality verify` 出现空 `--goal-id` 参数。
- 多处诊断/提示硬编码仓库相对路径：`lib/workflows/doctor.js` 的 `scripts/preflight-check.sh --fix`、`doctor.js` 分支保护提示 `bash scripts/setup-branch-protection.sh`、`lib/workflows/merge.js` 与 `lib/workflows/core.js` 中同类相对路径。

### 3.3 外部仓 `pre-review --l0-only`

- `lib/workflows/pre-review-check.js` 的 `runL0Checks(root=projectRoot)` 无条件调用 `runGovernanceInvariants(root)`。
- `lib/infra/acceptance-rules.js` 的 `checkApprovalAuthenticityWiring(root)` 读取 `path.join(root, 'lib/workflows/auth-gate.js')`；外部仓无该文件时固定产生 2 条 violations：缺少 `inspectApprovalAuthenticity` 与 `resolveReviewGate`。
- 源码仓内 `runGovernanceInvariants(process.cwd(), { verifyTestFiles: false })` 返回 `ok: true, violations: []`。
- 外部最小仓（无 loopx / 有 stub loopx 两种状态）`pre-review --l0-only --json` 均 exit 1，且都是上述同一对 violations。

### 3.4 `loopx` 可用性与 `gh` 严重级

- `lib/paths.js` 的 `resolveLoopxExecutable(env)` 依次检查显式 `LOOPX_BIN`（无效即 fail-closed、不回退）、`PATH`、活动运行时候选（`CONDA_PREFIX/bin/loopx`、`CONDA_EXE` 同目录、`VIRTUAL_ENV`、`MAMBA_ROOT_PREFIX`）。
- `lib/adapters/loopx.js` 以 `resolveLoopxExecutable` 判定 `available`；`lib/capability-probe.js` 用传入 `loopxBin` 执行 `--version` 与 help 探针；`lib/workflows/doctor.js` 以 `resolveLoopxExecutable(process.env).ok` 判定 `hasLoopx`。
- 但 `lib/workflows/runtime.js` 的 `FlowContext`（约 `:99-117`）在无显式 `--loopx-bin`/`LOOPX_BIN` 时只以 `findOnPath('loopx', env.PATH)` 决定 `available`，缺失时强制覆写为 `false`。当本机 `CONDA_PREFIX` 存在且 `loopx` 仅在 conda `bin` 而不在 `PATH` 时，能力探针可发现/通过，而 `FlowContext` 判不可用，`feature` 等命令落入降级/本地模板分支，形成双真相源分叉。
- `gh`：preflight 把 `gh` 放入 `REQUIRED_TOOLS`（缺失即 ERROR），但 `gh auth status` 失败仅 WARN；能力探针只探测 `gh --version`（`gh.cli` BLOCK 于 `pr/review/merge/issue/release-approve`），不区分缺失与未认证；`doctor` 未认证为 WARN，缺 `gh` 时经 preflight 变成 FAIL-CLOSED。严重级不一致。
- 当前本机环境（审计时）：Node v26.3.0、npm 11.16.0；`loopx` 位于 `<loopx-runtime-root>/bin/loopx`；仓库内 `loopx-flow` 不在 PATH。

### 3.5 文档

- `README.md`：约 `:17` 链接 `docs/adr/README.md`（违反 Owner “README 不链接内部 ADR”规则）；约 `:54-94` 全部命令写 `./bin/loopx-flow`，外部仓/全局安装不可执行；缺少安装、先决条件、环境变量、故障排查章节。
- `docs/QUICKSTART.md`：约 `:12-13` 写 `gh 已登录` 与 `loopx >= 2.0.0`（与能力探针实测兼容基线 `2.3.0`/`2.4.2` 及 `gh` 缺失/未认证语义不符）；约 `:20` 宣称支持 Python 仓但 preflight 强制 `package.json` 四门禁；约 `:37` 描述本地 `.loopx/registry.json` 与当前全局 registry 语义漂移；`:46,58,66,69,82,93,103-105` 使用 `bin/loopx-flow`。
- `scripts/workflow-init.sh` 结尾提示 `./scripts/preflight-check.sh`；`lib/workflows/core.js` / `doctor.js` / `merge.js` 多处同类相对路径提示。

## 4. P0 Blockers

| ID | 阻断问题 | 实测证据 | 目标决策 |
|---|---|---|---|
| P0-1 | tarball 不可作为标准 CLI 包分发安装 | `private: true`、无 `bin`/`files`/`license`/`repository`；`npm install` 无 `.bin`、`install -g` 无 shim、`npx` exit 127；tarball 535 文件含 tests/specs/evals/.github；`--version` 未实现且版本头 `v2.0` ≠ `1.2.3` | D1、D7（Slice 1） |
| P0-2 | `init` 破坏外部仓且吞诊断 | `git add -A` + 忽略失败码的 `git commit` 在 `main` 上留下暂存态；`cmdInit` 吞 stdout/stderr；`.loopx/tmp` 未真正 gitignore；强制四门禁与 9 个空目录；提示外部仓不存在的相对脚本 | D2、D7（Slice 1） |
| P0-3 | 外部仓 `pre-review --l0-only` 固定 2 条治理误报 | `runL0Checks` 无条件运行 `governance-invariants-lint`，读取外部仓不存在的 `lib/workflows/auth-gate.js` | D3、D7（Slice 1） |
| P0-4 | 用户文档与真实安装态/基线脱节，安装态 `prove-surface` 缺 `.gitignore` 模板 | README `./bin/loopx-flow` + `docs/adr/` 链接 + 缺安装/排障；QUICKSTART 过时版本/registry 声明；`prove-surface.js` 复制 `WORKFLOW_ROOT/.gitignore` | D5、D7（Slice 1 + Slice 2）；D6 永久门禁 |

## 5. P1 / P2 Gaps

| ID | 缺口 | 证据 | 处置决策 |
|---|---|---|---|
| P1-1 | `loopx` availability 双真相源 | `runtime.js` 按 `PATH` 覆写，`paths.js`/adapter/probe/doctor 用 `resolveLoopxExecutable`（含活动运行时）；`CONDA_PREFIX` 场景静默降级 | D4（Slice 1） |
| P1-2 | `gh` 缺失 vs 未认证严重级不一致 | preflight 缺 `gh` ERROR、未认证 WARN；probe 仅 `gh --version`；doctor 未区分 | D4（Slice 1） |
| P1-3 | 外部仓轻量接入被 `package.json` 四门禁与空目录噪声阻断 | `preflight-check.sh` 强制四门禁并 `mkdir` 9 个目录 | D2（Slice 1） |
| P1-4 | `doctor`/`merge`/`core` 引导相对脚本路径 | 外部仓无 `scripts/preflight-check.sh`、`scripts/setup-branch-protection.sh` | D2（Slice 1） |
| P1-5 | 安装态 `prove-surface` `.gitignore` 模板缺失 | tarball 无根 `.gitignore`，源码硬编码复制 | D1/D5（Slice 1） |
| P1-6 | `status --next` / `change-quality verify` 空 `--goal-id` 参数 | stub loopx E2E 观测到空参数 | 后续实现审计（不扩大本 Feature 范围；如影响外部仓 `status --next` 语义则在 Slice 1 验证并记录） |
| P2-1 | 无真实 npm 发布与 CI 打包 E2E 护栏 | 现有 CI 仅四门禁/Node 22 & 25，无打包安装测试 | D6（Slice 2） |
| P2-2 | 文档无永久防回归护栏 | 无 L0 文档/包元数据守卫 | D6（Slice 2） |

## 6. 最小目标与成功标准

**最小目标**：让外部用户在干净环境中用标准 npm 分发包获得全局 `loopx-flow`，在任意轻量 Node/Python git 仓库中安全完成 `init` → `doctor` → Feature/L0 流程，且 `loopx-workflow` 自身治理、Gate 授权、registry 权威与验证树不退化。

成功标准（由 `04-contract.md` AC-1..AC-11 固化）：

1. Phase 0 只落 6 文件胶囊、Proposed ADR 与 ADR 索引，零生产代码/零测试/零全局 registry 变更。
2. 真实 `npm pack` + 隔离安装/全局安装/`npx` 可执行；`--version` 对齐；tarball 白名单无泄漏。
3. 外部仓安全 `init`：无自动暂存/提交、完整诊断透传、幂等 `.gitignore` 管理块、轻量仓库可接入、缺 `loopx`/`gh` 时行为清晰。
4. 外部仓 `pre-review --l0-only --json` 零治理误报，源码仓治理严格性不变。
5. `loopx` 可用性单真相源；`gh` 缺失/未认证严重级一致；文档基线 `2.3.0 / 2.4.2`。
6. README/QUICKSTART 面向全局安装与外部用户；README 零 `docs/adr/` 链接；安装态 `prove-surface` 不再缺模板。
7. VerifyTree 永久 L0/L1 防回归 + `/tmp` 真实 tarball 外部仓 E2E 在 Node 22 & 25 通过。

## 7. 约束与非目标

- 严格单项目：只改 `JustinIanAI/loopx-workflow`；不触碰 `agent-lark-ui`、`Orca Bots`。
- Phase 0 零生产代码：不改 `package.json`、`bin/`、`lib/`、`scripts/`、`README.md`、`docs/QUICKSTART.md`、`tests/`、`slimming-baseline.json`、PRD/设计。
- 不运行 `approve contract`（仅允许只读 `--prepare` 模板）、`release-approve`、`merge`；不自我批准、不合并；不写真实 registry/global registry。
- 不发明任何新 semver 版本号；不执行 `npm publish`。
- 保持既有 Gate/审批真实性/change-quality/写范围守卫不弱化；不删除既有治理测试。
- ADR 命名/索引机械冲突透明记录，由 Gate1 授权人裁决，不在 Phase 0 改检查器/测试。

## 8. 事实来源

- 本胶囊 `01-decisions.md`（D1–D7 锁定决策与 Phase 0 边界）、`02-design.md`（实现设计）、`03-tasks.md`（任务拆分）、`04-contract.md`（AC/Scope/Verification/Dependency Order）、`05-evidence.md`（实际执行证据）。
- Proposed ADR：任务指定的带 `ADR-` 前缀 Proposed ADR 文件（位于 `docs/adr/`，索引见 `docs/adr/README.md` Proposed 待决区）。
- 仓库基线：`origin/main` @ `24b1870c8a80e17acb155b95ace0d8158464d954`；当前分支 `feat/packaging-onboarding-e2e-spec`。
