# ADR 0037：标准可分发包与外部仓库安全接入

- **状态**：Proposed
- **日期**：2026-12-17
- **关联**：
  - [ADR-0001](0001-product-source-of-truth.md)（产品正文与增量决策）
  - [ADR-0008](0008-application-orchestration-layer.md)（应用编排层定位与权威边界）
  - [ADR-0010](0010-command-contracts-and-execution-protocol.md)（命令体系与场景操作契约）
  - [ADR-0030](0030-feature-object-model-and-multi-pr-delivery.md)（Feature 对象模型与多 PR 交付）
  - [ADR-0034](0034-acceptable-tree-and-thin-review-adapter.md)（VerifyTree 分层验证）
  - [ADR-0035](0035-slimming-guardrails-and-retirement.md)（精简护栏、ADR 生命周期与退役边界）
- **需求锚点**：`REQ-FACADE-1`、`REQ-FACADE-2`、`REQ-CAPABILITY-1`、`REQ-CMD-CONTRACT-1`、`REQ-L0-PROTOCOL-1`、`REQ-STATUS-NEXT-1`、`REQ-CAPSULE-1`、`REQ-CAPSULE-2`、`REQ-DOC-TIER-1`、`REQ-DOCS-DELIVERY-1`、`REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-ADR-LIFECYCLE-1`、`REQ-FAILCLOSED-1`、`REQ-FAILCLOSED-2`、`REQ-ENV-1`、`REQ-ENV-2`、`REQ-ENV-3`、`REQ-AUTHORITY-1`、`REQ-CI-PROTECTION-1`、`REQ-SLIMMING-1`、`REQ-SHORTCUT-1`
- **关联设计**：[详细设计](../design/loopx-workflow-design.md)
- **关联胶囊**：`specs/features/packaging-onboarding-e2e/`（Phase 0 Spec Anchor，待 Gate1 审批）
- **命名与索引说明**：本文件按 Phase 0 任务指定的带 `ADR-` 前缀文件名落盘。仓库机械校验只识别 `NNNN-短横线标题.md` 顶层文件，且 Active 热读索引当前 12/12 份已满；因此本 ADR 以 Proposed 状态单列于 `docs/adr/README.md` 的 Proposed 待决区，不计入 Active。Gate1 接受时须由授权人裁决 Active 名额与 `NNNN-` 迁移；Accepted 之前不进入实现，Phase 0 不移动既有 ADR、不修改测试或检查器。

## 背景

`loopx-workflow` 已形成完整的 LoopX 原生编排能力，但只作为仓库内的开发工具可用：它没有以标准 npm 可分发包交付，外部仓库用户按现有 `README.md` / `docs/QUICKSTART.md` 操作也无法得到干净、可解释、零误报的首次体验。2026-12-17 在 `/tmp` 隔离沙箱用真实 `npm pack` tarball 做的只读审计（未触碰真实全局环境）确认了 4 个 P0 阻断项与多项 P1/P2 缺口：

1. **tarball 不是可分发、可安装的 CLI 包**：`package.json` 标记 `private: true`，没有 `bin`、`files`、`license`、`repository`。真实 `npm pack` 得到 535 个文件（packed 1,519,348 bytes，unpacked 5,043,075 bytes），把 `docs/`、`specs/`、`tests/`、`evals/`、`.github/` 一并打入；根 `.gitignore` 不在包内。tarball 在隔离 prefix 下 `npm install` 没有生成 `node_modules/.bin`，`npm install -g --prefix` 没有生成 `loopx-flow` shim，`npx --yes --package <tgz> loopx-flow --help` 得到 `command not found`（exit 127）。`bin/loopx-flow` 本身权限 755、shebang 正确、symlink 后 `--help` 可用；但 `--version`/`-v` 未实现（exit 1，输出 `未知命令: --version`），`USAGE` 头写 `loopx-flow v2.0` 而包版本是 `1.2.3`。
2. **`init` 会替外部仓库做破坏性、不可预期的事**：`scripts/workflow-init.sh` 在选定的仓库上执行 `git add -A -- . ...` 与 `git commit ... || true`；PTY 实测在 `main` 上被 pre-commit 熔断后仍 exit 0，留下 `A  loopx-workflow.config.json` 暂存态。`lib/workflows/core.js` 用 `execFileSync` 执行该脚本，失败时只抛 `Command failed: bash ...`，吞掉 preflight 的 stdout/stderr，用户看不到真实诊断。它宣称 `.loopx/tmp` 已 gitignore，但外部仓库实际没有写入 `.gitignore`；还会无条件创建 9 个规范目录（包括空的 `bin/`、`scripts/`、`skills/`）。`scripts/preflight-check.sh` 强制 `package.json` 的 `typecheck`/`lint`/`build`/`test` 四门禁，使轻量 Node/Python 仓（例如外部仓库场景）无法干净通过；结尾还提示外部仓并不存在的 `./scripts/preflight-check.sh`。非 TTY 下首次 `init` 仍应 fail-closed，但失败时不得写任何文件。
3. **外部仓库运行 `pre-review --l0-only --json` 出现固定误报**：`lib/workflows/pre-review-check.js` 的 `runL0Checks` 无条件运行 `governance-invariants-lint`，后者读取 `lib/workflows/auth-gate.js` 并检查本仓库治理接线。外部仓库没有该文件时固定产生 2 条 violations（缺少 `inspectApprovalAuthenticity` / `resolveReviewGate`），使外部仓库无法把 L0 当作可信准入门禁。
4. **用户文档与真实安装态、真实校验语义脱节**：`README.md` 依赖仓库内 `./bin/loopx-flow`（外部仓/全局安装后不可用），含指向 `docs/adr/README.md` 的内部架构链接（违反 Owner 的 README 零 ADR 链接规则），缺少安装、先决条件、环境变量与故障排查。`docs/QUICKSTART.md` 写 `loopx >= 2.0.0`（能力探针实测兼容基线为 `2.3.0` / `2.4.2`）、把 `gh` 未登录仅记为 WARN 却未区分缺失/未认证、描述本地 `.loopx/registry.json` 与当前全局 registry 语义不一致。`lib/workflows/prove-surface.js` 还直接复制 `WORKFLOW_ROOT/.gitignore`，在安装态 tarball 中该文件不存在，静态推断会 ENOENT。

其余 P1/P2 缺口：`loopx` 可用性在两处出现真相源分叉（能力探针/adapter 通过 `resolveLoopxExecutable` 可发现 `CONDA_PREFIX` 等运行时路径，而 `FlowContext` 只按 `PATH` 覆写 `available=false`）；`gh` 二进制缺失在 preflight 为 ERROR、在能力矩阵/认证检查中语义不一致；`doctor`/`merge`/`core` 多处提示仓库相对脚本路径；外部仓库没有原生 LoopX 时 `feature` 会落入本地模板分支但提示不完整；`status --next` / `change-quality verify` 在未解析 Goal 时出现空 `--goal-id` 参数。

本决策把“可分发包”“外部仓安全接入”“可信外部 L0”“统一 `loopx` 可用性与文档”“永久防回归验证树”一次冻结为可独立分片交付的行为边界，不通过削弱本仓库既有治理或绕过 Gate 来换取外部体验。

## 决策

### D1 Standard Distributable Package

1. 将 `loopx-workflow` 定位为标准 npm 可分发包：移除 `package.json` 的 `private: true`；增加 `bin: { "loopx-flow": "bin/loopx-flow" }`；增加 `license`、`repository` 元数据；`files` 采用 runtime-only 白名单：`bin`、`lib`、`scripts`、`skills` 与模板化 `.gitignore` 资源（`templates/gitignore.template`）。npm 自动包含的 `package.json`、`README.md`、`LICENSE` 之外，不打包 `docs/`、`specs/`、`tests/`、`evals/`、`.github/` 与根 `.gitignore`。
2. `bin/loopx-flow` 保持 755 与 `#!/usr/bin/env node`，作为唯一可执行入口。CLI 接受 `--version` 与 `-v`，输出与 `package.json.version` 完全一致的版本号并以 0 退出；`--help` 的版本头与 `package.json.version` 对齐，不再硬编码 `v2.0`。本决策不发明、不修改任何 semver 版本号。
3. 验收必须以真实 `npm pack` 产物为准：在 `/tmp` 隔离前缀中验证 `npm install`/`npm install -g` 生成的 `loopx-flow` 可执行入口，以及 `npx --package <tgz> loopx-flow --help` 可用；同时断言 tarball 清单仅含白名单 runtime 资产且零 `tests/`、`specs/`、`evals/`、`.github/` 泄漏。本 Feature 不执行 `npm publish`，不新增发布流水线。
4. `lib/workflows/prove-surface.js` 与 `scripts/workflow-init.sh` 对 `.gitignore` 的复制/块写入改为读取随包分发的 `templates/gitignore.template`，源码检出与安装态 tarball 均可解析；不得再假设 `WORKFLOW_ROOT/.gitignore` 存在。

### D2 Safe External-Repo `init`

1. 删除 `scripts/workflow-init.sh` 中任何自动 `git add -A` 与自动 `git commit ... || true`。`loopx-flow init` 只写受控文件（授权配置 `loopx-workflow.config.json`、可选的受控目录、受控 pre-commit hook 与 `.gitignore` 管理块），完成后打印显式 `git status` 与下一步人工提交指引；绝不替用户暂存、提交或创建提交。
2. 真实错误 fail-closed：子脚本/preflight 的非零退出、I/O 错误或权限错误必须原样透传完整 stdout/stderr 诊断并使 `init` 非 0；失败时不得留下任何新写入（至少不得留下部分暂存/部分授权配置/空噪声目录）。首次非 TTY 的授权模式确认继续 fail-closed，不静默默认。
3. 默认在目标仓根 `.gitignore` 写入幂等管理块（带稳定起止标记与 `/.loopx/` 等运行态规则），重复 `init` 不重复追加、不覆盖用户既有规则；提供 `--no-gitignore` 关闭写入。只有实际写入/确认 `.gitignore` 覆盖 `.loopx/` 后才允许宣称 `.loopx/tmp` 已 gitignore。
4. 外部仓轻量化：`scripts/preflight-check.sh` 对 `package.json` 缺失或四门禁 `typecheck`/`lint`/`build`/`test` 缺失默认降级为 WARN（可配置严格模式，例如 `--strict` 或 `LOOPX_PREFLIGHT_STRICT=1`，`loopx-workflow` 自身仓库仍保持严格），使只有 Python 或轻量 Node 的仓库也能干净接入；停止自动创建空的 `bin/`、`scripts/`、`skills/` 噪声目录；保留真实需要的目录骨架，且目录缺失不伪造项目能力。
5. `cmdInit` 不得吞诊断：收集或透传 `workflow-init.sh` 的完整 stdout/stderr（含 preflight 输出），错误信息包含可操作的修复命令。所有面向外部用户的引导命令统一为全局 `loopx-flow`（如 `loopx-flow doctor`、`loopx-flow pre-review --l0-only --json`），不得再提示外部仓不存在的 `./scripts/preflight-check.sh` 或 `bash scripts/setup-branch-protection.sh` 作为默认路径；外部仓需要时给出显式可选说明。
6. `init` 成功路径不得自动把仓库切换到 `feature/*`、不得自动提交、不得触碰远端；对已有配置/已有 `.gitignore` 块/重复执行保持幂等。

### D3 Scoped External-Repo `pre-review` L0

1. `governance-invariants-lint` 只对 `loopx-workflow` 源码仓自身（或显式 scoped 到 `WORKFLOW_ROOT` 的评估）运行：判定必须基于真实目标树身份/路径，而不是“文件存在就静默跳过”；对 `loopx-workflow` 自身仓库（含 `docs/adr/README.md` + `lib/workflows/auth-gate.js` 的源码树）保持现有严格检查，不得删除或弱化任何 invariant。
2. 外部用户仓库运行 `loopx-flow pre-review --l0-only --json` 时，只执行对目标仓 applicable 的 L0 节点（语法/卫生、架构边界等适用项），跳过仅为本仓库治理编写的节点，并在 JSON 输出中显式标注该节点 `skipped`/不适用原因；不得把“不适用”伪装成 PASS 的治理结论，也不得输出假阳性 violations。
3. 外部仓库在干净初始化后（含无 `gh` 登录、无 `loopx`、无 `package.json` 等情况）`pre-review --l0-only --json` 必须能给出零误报的本仓适用结果；本仓库自身的 `governance-invariants-lint` 回归测试与既有严格判定不得被绕过。
4. 不改变 `pre-review` 的 L1 双源门禁、receipt、exit code 与现有安全语义；仅收敛 L0 节点的适用范围与报告语义。

### D4 Unified `loopx` Availability & Baseline

1. 统一 `loopx` 可用性真相源：由 `lib/paths.js` 提供单一解析入口（例如 `resolveLoopxAvailability` / 现有 `resolveLoopxExecutable` 的统一语义），`lib/capability-probe.js`、`FlowContext`（`lib/workflows/runtime.js`）、`doctor` 与其它执行入口共用同一判定；删除 `FlowContext` 中按 `PATH` 单独覆写 `available` 的第二套逻辑。判定规则对显式 `LOOPX_BIN`（无效即 fail-closed，不回退）、`PATH` 与活动运行时（`CONDA_PREFIX`/`CONDA_EXE`/`VIRTUAL_ENV`/`MAMBO_ROOT_PREFIX`）给出一致结果。
2. 当 `loopx` 仅存在于活动运行时路径而不在 `PATH` 时，能力探针与 `FlowContext` 必须一致判定可用或一致判定不可用，不允许出现“能力探针通过但 runtime 判不可用、`feature` 静默降级到本地模板”的分叉；`LOOPX_BIN` 无效时必须两端一致 fail-closed。
3. 对齐 `gh` 缺口严重级：区分“`gh` 二进制缺失”与“`gh` 已安装但未认证”。二进制缺失在 `init`/`doctor`/preflight 中为可操作的 WARN（不阻断纯本地接入），`gh.cli` 对需要 GitHub 的命令（`pr`/`review`/`merge`/`issue`/`release-approve`）仍按 `REQ-CAPABILITY-1` BLOCK；未认证在所有诊断面统一为 WARN 并给出 `gh auth login` 修复提示，不得误报为缺失或静默忽略。
4. 文档与诊断中的兼容基线统一为已实测的 `loopx 2.3.0` / `2.4.2`（不 pin 精确版本，不把未实测的 2.4.0/2.4.1 推定为兼容）；`capability-probe.js` 的 `ANCHOR`/`compatible` 保持单一来源，文档与 doctor 文案引用同一基线。

### D5 User + Agent Docs Rewrite

1. 重写 `README.md` 为实用的 User + Agent manual，至少包含：安装（全局安装命令与 `npx` 用法）、先决条件（Node >=22.22.3、git、npm、可选 `gh` 与 `loopx` 兼容基线）、快速开始（外部仓库从 `loopx-flow --version`、`loopx-flow init` 到 `doctor`/`feature`/`status --next`/`pre-review --l0-only --json`）、全局 `loopx-flow` 命令面、环境变量（`LOOPX_BIN`、`LOOPX_REGISTRY`、`LOOPX_TMP_DIR` 等实际生效项）、故障排查（含无 `loopx`、`gh` 未认证、preflight 警告、全局 bin PATH、`.loopx/` 运行态）。README 中禁止出现 `./bin/loopx-flow` 调用方式，禁止任何指向 `docs/adr/` 的链接或内部 ADR 引用（Owner 长期规则）；Agent 指引同样只使用全局 `loopx-flow` 与只读 JSON 投影，不指导越权自批或绕过 Gate。
2. 同步重写 `docs/QUICKSTART.md`：修正 `gh` 与 `loopx` 版本/严重级事实、registry 语义（遵循全局 registry 真相源，不在本地创建第二份 registry）、会话目录与命令示例；去除所有 `./bin/loopx-flow`、外部仓不存在的脚本提示与过时声明。
3. 修复 `lib/workflows/prove-surface.js` 的 `.gitignore` 模板依赖：从随包分发的 `templates/gitignore.template` 读取内容，保证安装态 tarball 运行 `prove-surface` 不再 ENOENT；源码树行为保持一致。
4. 文档属 L3 说明层：不为其单独新立 ADR（`REQ-DOC-TIER-1`）；本次行为变更的决策统一收在本 ADR 与后续 PRD/设计修订中。

### D6 Permanent VerifyTree L0/L1 Anti-Regression

1. 新增永久 L0 节点 `package-metadata-guard`：校验 `package.json` 的 `bin`/`files`/非 `private`、`bin/loopx-flow` 的 755 与 shebang、`npm pack --dry-run` 产物必含 runtime 资产（含 `templates/gitignore.template`）且零 `tests/`、`specs/`、`evals/`、`.github/` 泄漏；任何回归（重新 private、漏 bin、白名单泄漏测试/规范文件）必须使 L0 失败。
2. 新增永久 L0 节点 `user-docs-onboarding-guard`：校验 `README.md` 不含 `./bin/loopx-flow`、不含 `docs/adr/` 链接/引用、包含安装/先决条件/故障排查等必需章节，且 `docs/QUICKSTART.md` 与统一后的命令/基线一致；防止文档退回仓库内相对路径或泄露内部 ADR 链接。
3. 新增永久 L1-Quick 节点 `packaging-and-onboarding` 及 `tests/unit/packaging-install-e2e.test.js`（纳入 VerifyTree 映射与节点测试清单）：在 `/tmp` 真实执行 `npm pack` → 隔离前缀 `npm install` / `npm install -g` / `npx` → 全新外部 git 仓库 E2E，覆盖 `--help`、`--version`、`init`、`doctor`、`pre-review --l0-only --json`、有/无假 `loopx` 时的 `feature` 与 `status --next`、以及 clean `git status`；所有状态隔离在 `HOME`/`LOOPX_REGISTRY`/`LOOPX_TMP_DIR` 与临时前缀，结束后清理。
4. E2E 必须在 CI 的 Node 22 与 Node 25 四门禁任务中通过；新增节点遵守 VerifyTree 的 `checker`/`input_refs`/`output_refs` 两两不相交约束和反向单测映射，L0 slimming 棘轮保持通过，不通过删除/弱化既有治理测试换取绿灯。

### D7 Delivery Slices & No Semver Invention

1. **Slice 1**：标准分发包元数据与 tarball 白名单、CLI `--version`/`-v` 与版本头对齐、安全 `init`（无自动提交、幂等 `.gitignore` 块、完整诊断、外部仓轻量 preflight、全局 `loopx-flow` 引导）、scoped 外部 `pre-review` L0、统一 `loopx` 可用性真相源与 `gh` 严重级、`prove-surface.js` 的 `.gitignore` 模板修复，以及对应单测与本地四门禁。
2. **Slice 2**：`README.md` 与 `docs/QUICKSTART.md` 重写、永久 VerifyTree L0 节点（`package-metadata-guard`、`user-docs-onboarding-guard`）、L1-Quick 节点 `packaging-and-onboarding` 与 `/tmp` tarball 外部仓库 E2E 测试、CI Node 22/25 验证与证据回填。
3. 每个 Slice 按 `AGENTS.md` 在改行为前先修订 `docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md`，经独立 Gate2 与 `loopx-flow merge` 合入；Phase 0 仅交付本胶囊与 Proposed ADR，不改生产代码、不改 `tests/`、不运行 `approve`（除只读 `--prepare` 模板）、不运行 `release-approve`/`merge`。
4. 不发明任何新的 semver 版本号（不写 `1.3.0` 等），不改 `package.json.version`、不创建 release tag、不发布到 npm；分发包验证只针对当前版本的真实 `npm pack` 产物。

## 否决

- **否决保留 `private: true` + 文档教用户 clone 后 `./bin/loopx-flow`**：外部仓库无法在全局安装/`npx` 场景使用，且复制整个仓库无法解决 CLI 可执行入口与 runtime 资产依赖。
- **否决用 `.npmignore` 黑名单补救打包**：黑名单会随仓库新增目录持续泄漏；采用 runtime-only `files` 白名单并在 L0 机械验证 tarball 清单。
- **否决保留 `git add -A && git commit || true` 作为“方便初始化”**：它会替用户提交到当前分支（包括 `main`）、吞掉 preflight 诊断并留下脏暂存态，破坏外部仓信任；改为受控写入 + 显式人工提交指引 + 错误 fail-closed。
- **否决为了外部仓绿灯而删除或全局关闭 `governance-invariants-lint`**：本仓库的治理不变量必须继续严格；按目标树身份 scoped，外部仓显式跳过并披露原因，不掩盖为 PASS。
- **否决在 `FlowContext` 与能力探针各自维护 `loopx` 判定**：双真相源已被实测证明会产生“探针通过但命令静默降级”的分叉；统一到 `lib/paths.js` 单入口。
- **否决在本地创建 `.loopx/registry.json` 作为外部仓默认路径**：与全局/项目级 registry 语义冲突（见 [ADR-0008](0008-application-orchestration-layer.md) 与归档 ADR-0027，后者结论已并入 ADR-0008）；保持现有 registry 权威来源，不在 repo 内新增第二份 registry。
- **否决在 Phase 0 顺手改 `package.json`/`lib`/`scripts`/`README`/`tests` 或移动既有 ADR 来让索引计数通过**：Phase 0 的价值是可审阅的契约锚点；任何机械规则冲突透明记录并由 Gate1 授权人裁决，不用越界改动掩盖。

## 修订

- **PRD**：实现前按 `AGENTS.md` 在 `docs/prd/loopx-workflow.md` 增补/修订需求锚点：可分发安装与 `--version` 契约（锚定 `REQ-FACADE-1`/`REQ-CMD-CONTRACT-1`）、外部仓安全 `init` 与轻量 preflight（锚定 `REQ-L0-PROTOCOL-1`/`REQ-FAILCLOSED-1`/`REQ-FAILCLOSED-2`）、外部仓 L0 适用性（锚定 `REQ-L0-PROTOCOL-1`/`REQ-AUTHORITY-1`）、统一 `loopx` 可用性与兼容基线（`REQ-CAPABILITY-1`/`REQ-ENV-1..3`）、用户/Agent 文档与 README 零 ADR 链接（`REQ-DOC-TIER-1`/`REQ-DOCS-DELIVERY-1`）、永久 VerifyTree L0/L1 防回归（`REQ-EVIDENCE-1`/`REQ-EVIDENCE-FRESH-1`/`REQ-SLIMMING-1`）。删除/改写与新行为冲突的旧句子（如 README 仅使用 repo 内 `./bin/loopx-flow`、本地 `.loopx/registry.json` 作为外部仓默认、`loopx >= 2.0.0` 的过时兼容声明）。
- **设计**：实现前修订 `docs/design/loopx-workflow-design.md` 对应章节：CLI 分发与版本、`init`/preflight 流程、L0 适用范围、`paths.js` 可用性解析、`prove-surface` 模板加载、VerifyTree 节点表与 E2E 边界。
- **退役**：废弃 `README.md` / `docs/QUICKSTART.md` 中仓库内 `./bin/loopx-flow`、本地 `.loopx/registry.json` 默认、外部仓不存在的 `./scripts/preflight-check.sh` / `bash scripts/setup-branch-protection.sh` 默认提示；不删除历史 ADR。
- **ADR 命名迁移**：Gate1 接受本 ADR 时，由授权人决定是否将本文件迁移为 `NNNN-短横线标题.md` 并处理 Active ≤12 名额；迁移前保持 Proposed 单列，不在实现 PR 中偷偷扩张 Active 上限。

## 不做什么

- 不执行 `npm publish`、不新增 registry 发布流水线、不发明或修改任何 semver 版本号、不创建 release tag。
- 不改变 Gate1/Gate2 授权主体、评论签名、`contract_revision` 锁、`gate1VerifyAuthorization`、change-quality 严格收据与 `loopx-flow merge` 权威语义；不提供任何自我批准或绕过 Gate 的快捷方式。
- 不修改 LoopX 上游（loopx / Workbench）schema、CLI 或 registry 结构；不把项目状态强制同步到 global registry；不创建第二份 `.loopx/registry.json`。
- 不删除、弱化或重写既有治理测试/不变量来换取外部仓绿灯；不通过修改 `lib/infra/acceptance-rules.js` 放宽 ADR/治理规则。
- 不触碰 `agent-lark-ui`、`Orca Bots` 或其它项目仓库；不在真实用户仓库运行自动 `git add`/`git commit`。
- 不把本 Feature 扩展为完整的 Windows 安装器、Homebrew 分发、IDE 插件或交互式配置向导；这些可在未来独立 ADR 评估。
