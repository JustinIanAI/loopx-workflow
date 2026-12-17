# Feature Contract & Tasks: packaging-onboarding-e2e

- **Contract-Status**: DRAFT（Phase 0 Spec Anchor；Gate1 待授权人审批冻结）
- **Feature Branch**: Phase 0 `feat/packaging-onboarding-e2e-spec`；实现切片使用 `feature/packaging-onboarding-e2e`（按 `loopx-flow` 约定）
- **LoopX Goal**: （Phase 0 未创建、未绑定；不写 registry；实现前按 Gate1 授权处理）
- **Primary ADR**: ADR 0037（Proposed；任务指定的带前缀 Proposed ADR 文件，登记于 `docs/adr/README.md` 的 Proposed 待决区；见 `01-decisions.md` D8）
- **Delivery Model**: Spec Anchor + 2 Slice PR（`ADR-0030`；Phase 0 本 PR 只交付规格锚点）
- **Gate 状态**: Owner 已批准 Phase 0 胶囊方案（2026-12-17，飞书 Card 2.0）；Gate1 契约授权待授权人在 PR 上完成；Worker 未运行 `approve`（仅只读 `--prepare` 模板）、`release-approve` 或 `merge`
- **最小目标**: 让外部用户通过标准 npm 分发包获得全局 `loopx-flow`，在轻量 Node/Python git 仓库中安全完成 `init` → `doctor` → Feature/L0 流程，外部仓 L0 零误报，且 `loopx-workflow` 自身治理、Gate、registry 与验证树不退化。
- **Allowed Write Scope**: `specs/features/packaging-onboarding-e2e/**`, `docs/adr/**`, `docs/prd/loopx-workflow.md`, `docs/design/loopx-workflow-design.md`, `package.json`, `bin/loopx-flow`, `lib/**`, `scripts/**`, `templates/**`, `README.md`, `docs/QUICKSTART.md`, `tests/**`, `slimming-baseline.json`

## 1. 结构化 Requirement

### 1.1 既有需求锚点（`docs/prd/loopx-workflow.md`，Phase 0 不改动）

- `REQ-FACADE-1`：场景操作通过 `bin/loopx-flow`；命令面以 `usage()` 为准（L0/L1/L2 三层）。
- `REQ-FACADE-2`：统一 facade 与命令入口契约（含 `init`/诊断/标准命令面）必须与文档和实际安装态一致。
- `REQ-CAPABILITY-1`：不 Pin LoopX 精确版本；按三层能力探针校验兼容性，`gh` 对 `pr`/`review`/`merge`/`issue`/`release-approve` BLOCK；实测兼容经隔离 Real-CLI Canary 验证。
- `REQ-CMD-CONTRACT-1`：命令契约、参数与失败条件可被用户和 Agent 预测；CLI 全局参数（`--version`/`--help`）需一致。
- `REQ-L0-PROTOCOL-1`：L0 命令遵守 Resolve→Validate→Execute→Validate→Persist→Commit Checkpoint→Return 语义，仅 SUCCESS 对应 exit 0；外部仓 L0 适用性不得伪造成功。
- `REQ-STATUS-NEXT-1`：`status --next` 只读、自描述 JSON、不写文件/不改 Goal/Todo/Lease/Gate；严格用真实 registry 投影，缺失显式 `not_verified`。
- `REQ-CAPSULE-1`、`REQ-CAPSULE-2`：Feature 胶囊结构与契约/证据字段完整性。
- `REQ-DOC-TIER-1`：文档分 L1 ADR / L2 契约 / L3 说明；普通 Feature/文档不单独立 ADR，L3 仅常规维护与静态链接检查。
- `REQ-DOCS-DELIVERY-1`：文档交付静态核验（ADR 元数据、交叉引用、Markdown 语法）。
- `REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`：证据正文以 `05-evidence.md` 为准；机器生成 proof 仅落运行时/CI 临时目录，不伪造收据。
- `REQ-ADR-LIFECYCLE-1`：ADR 状态/日期/索引与引用完整性。
- `REQ-FAILCLOSED-1`、`REQ-FAILCLOSED-2`：错误/歧义/无效输入必须 fail-closed，不静默降级或伪造成功。
- `REQ-ENV-1`、`REQ-ENV-2`、`REQ-ENV-3`：环境治理、运行时工件隔离、控制面路由与路径真相源。
- `REQ-AUTHORITY-1`：权威边界单一；不建第二套权威/registry 或影子判断。
- `REQ-CI-PROTECTION-1`：Gate2 依赖 CI 与分支保护语义；外部仓诊断需对齐 `gh` 信号。
- `REQ-SLIMMING-1`、`REQ-SHORTCUT-1`：精简护栏/棘轮与禁用短路（不以捷径牺牲治理）。
- `REQ-ORCHESTRATE-1`：编排层只做跨权威绑定、校验与投影；不私改上游 schema。

### 1.2 Technical Requirements（本 Feature 新增，实现前同步 PRD/Design）

- **TR-1（标准分发包）**：`package.json` 移除 `private`，声明 `bin: { "loopx-flow": "bin/loopx-flow" }`、`license`、`repository`，`files` 采用 runtime-only 白名单（`bin`、`lib`、`scripts`、`skills`、`templates/gitignore.template`）；`npm pack` tarball 含全部 runtime 资产，零 `tests/`、`specs/`、`evals/`、`.github/`、`docs/`（npm 自动包含的 `package.json`、`README.md`、`LICENSE` 除外）与根 `.gitignore`。
- **TR-2（版本命令一致）**：`loopx-flow --version` 与 `-v` 输出对齐 `package.json.version` 并 exit 0；`USAGE` 版本头动态对齐，不再硬编码 `v2.0`；不发明/修改任何 semver 版本号。
- **TR-3（安装态可执行验证）**：真实 `npm pack` 产物在隔离前缀 `npm install` 生成 `.bin/loopx-flow`、`npm install -g --prefix` 生成 shim、`npx --package <tgz> loopx-flow --help` 可用；不执行 `npm publish`。
- **TR-4（安全外部仓 `init`）**：删除自动 `git add -A` 与 `git commit || true`；只写受控文件并打印显式 `git status`/人工提交指引；真实错误完整透传 stdout/stderr 且 fail-closed，失败零部分写入；首次非 TTY 授权确认继续 fail-closed。
- **TR-5（幂等 `.gitignore` 与轻量 preflight）**：默认幂等写入带标记的 `.gitignore` 管理块覆盖 `.loopx/`（`--no-gitignore` 可关闭，不覆盖用户内容）；`package.json`/四门禁缺失默认 WARN 可配置严格模式；停止创建空 `bin`/`scripts`/`skills` 目录；引导命令统一全局 `loopx-flow`。
- **TR-6（Scoped 外部 L0）**：`governance-invariants-lint` 仅在 `loopx-workflow` 源码仓自身或显式 scoped `WORKFLOW_ROOT` 运行；外部仓 `pre-review --l0-only --json` 仅跑 applicable L0，skipped 显式披露，零误报；源码仓治理严格性不弱化。
- **TR-7（统一 `loopx` 可用性）**：`lib/paths.js` 单一解析入口被 capability-probe、`FlowContext`、adapter、doctor 共用；`LOOPX_BIN` 无效一致 fail-closed；`PATH` 与活动运行时候选（`CONDA_PREFIX` 等）结果一致，消除探针通过但 runtime 判不可用的分叉。
- **TR-8（`gh` 严重级与基线一致）**：区分 `gh` 二进制缺失与未认证；缺失在 `init`/`doctor`/preflight 为 WARN、需要 GitHub 命令的能力矩阵仍 BLOCK；未认证统一 WARN 并给出 `gh auth login`；文档与诊断基线统一为实测 `loopx 2.3.0 / 2.4.2`。
- **TR-9（User + Agent 文档）**：重写 `README.md` 与 `docs/QUICKSTART.md`，覆盖安装/npx、先决条件、外部仓 Quickstart、全局命令面、环境变量、故障排查与 Agent 指引；README 零 `./bin/loopx-flow`、零 `docs/adr/` 链接/引用；不包含 `loopx >= 2.0.0` 或本地第二份 registry 声明。
- **TR-10（`prove-surface` 模板修复）**：`prove-surface.js` 与 `workflow-init.sh` 使用随包分发的 `templates/gitignore.template`，安装态 tarball 不再因缺根 `.gitignore` 而 ENOENT。
- **TR-11（永久 VerifyTree L0）**：新增 `package-metadata-guard`（包元数据/可执行/tarball 白名单）与 `user-docs-onboarding-guard`（README/QUICKSTART 规则）两个 L0 节点并接入 `npm run lint` / pre-review L0。
- **TR-12（永久 L1-Quick 与真实 Tarball E2E）**：新增 `packaging-and-onboarding` L1-Quick 节点与 `tests/unit/packaging-install-e2e.test.js`，在 `/tmp` 真实 `npm pack` → 隔离安装/全局安装/`npx` → fresh 外部 git 仓 E2E，覆盖全部外部用户旅程；CI Node 22 与 Node 25 四门禁通过。

## 2. AC 矩阵

| AC | 切片 | 关联 Requirement | 可观测验收标准 |
|---|---|---|---|
| AC-1 | Phase 0（本 PR） | TR-1..TR-12 / `REQ-CAPSULE-1`、`REQ-EVIDENCE-1`、`REQ-DOCS-DELIVERY-1` | Ready PR 仅含 `specs/features/packaging-onboarding-e2e/**`、`docs/adr/**`（Proposed ADR + `docs/adr/README.md` Proposed 登记）；无 `package.json`/`bin`/`lib`/`scripts`/`README.md`/`docs/QUICKSTART.md`/`tests/`/PRD/Design/slimming 改动；四门禁及 contract/governance/ADR tests 本地 exit 0；`docs-static-check` 纯文档三项 PASS；`contract-spec verify` `ok=true`；`git status --porcelain` 干净；真实/global registry 与其它项目未改；未运行 `approve` 实际批准/`release-approve`/`merge`；未发明 semver |
| AC-2 | Slice 1 | TR-1 / D1 | `package.json` 移除 `private` 并有 `bin`/`license`/`repository`/runtime-only `files`；`npm pack` 真实产物包含 `bin/loopx-flow`、`lib/`、`scripts/`、`skills/`、`templates/gitignore.template`、`package.json`、`README.md`、`LICENSE`，零 `tests/`/`specs/`/`evals/`/`.github/`/`docs/` 泄漏；隔离 `npm install` 有 `.bin/loopx-flow`，`npm install -g --prefix` 有 `bin/loopx-flow` shim，`npx --yes --package <tgz> loopx-flow --help` exit 0 |
| AC-3 | Slice 1 | TR-2 / D1 | `loopx-flow --version` 与 `loopx-flow -v` 均 exit 0 且输出与 `package.json.version` 一致；`loopx-flow --help` 版本头与 `package.json.version` 一致不再出现 `v2.0`；`package.json.version` 未被修改/未发明新版本 |
| AC-4 | Slice 1 | TR-4 / D2 | 外部 git 仓 `loopx-flow init`（TTY）后 HEAD 不变、无自动 `git add`/`git commit`、无暂存态；只写受控文件并打印显式 `git status` 与人工提交指引；重复 `init` 幂等；模拟子脚本失败时 `init` 非 0 且完整透传 stdout/stderr、不留部分写入；首次非 TTY 仍 fail-closed 零写入 |
| AC-5 | Slice 1 | TR-5 / D2 | 默认 `init` 幂等写入 `/ .loopx/` 的管理块（重复不追加、保留用户既有内容），`--no-gitignore` 跳过且不谎称已 gitignore；轻量 Node 仓（缺四门禁）与 Python-only 仓（无 `package.json`）`init`/`doctor` 不因缺门禁或空目录失败（WARN），严格模式（`--strict`/`LOOPX_PREFLIGHT_STRICT=1`）仍 fail-closed；不创建空 `bin`/`scripts`/`skills`；提示统一全局 `loopx-flow` |
| AC-6 | Slice 1 | TR-6 / D3 | 干净外部仓 `loopx-flow pre-review --l0-only --json` 合法 JSON、exit 0、零 `governance-invariants-lint` violations，且该节点显式 `skipped`/不适用原因；`loopx-workflow` 源码仓（或显式 `WORKFLOW_ROOT`）仍执行 governance invariants 并保留既有失败断言，既有治理测试未删除/弱化 |
| AC-7 | Slice 1 | TR-7、TR-8 / D4 | 矩阵测试证明 capability-probe 与 `FlowContext` 的 `loopx` 可用性同源：`PATH` 有 loopx、仅 `CONDA_PREFIX` 有 loopx、无 loopx、`LOOPX_BIN` 有效/无效四类场景两端一致（无效 `LOOPX_BIN` fail-closed）；`gh` 缺失 vs 未认证在 preflight/doctor/能力矩阵按设计分级一致；文档与诊断基线均为 `2.3.0`/`2.4.2` |
| AC-8 | Slice 2 | TR-9 / D5 | `README.md` 含安装、先决条件、外部仓 Quickstart、全局 `loopx-flow` 命令、环境变量、故障排查、Agent 指引；全文无 `./bin/loopx-flow`、无 `docs/adr/` 链接/引用、无 `loopx >= 2.0.0`；`docs/QUICKSTART.md` 同步为全局命令/`gh` 缺失与未认证/registry 全局真相源/兼容基线，不再宣称本地 `.loopx/registry.json` 默认或提示外部仓不存在的相对脚本 |
| AC-9 | Slice 1 | TR-10 / D5 | `lib/workflows/prove-surface.js` 两处 `.gitignore` 写入读取 `templates/gitignore.template`；源码树与安装态 tarball（缺根 `.gitignore`）运行相关路径不 ENOENT；缺模板时输出明确诊断 fail-closed |
| AC-10 | Slice 2 | TR-11 / D6 | VerifyTree 注册 L0 节点 `package-metadata-guard` 与 `user-docs-onboarding-guard`；节点 checker/input_refs/output_refs 两两不相交；`npm run lint` 与 `pre-review --l0-only` 均执行；注入回归夹具（重新 private/漏 bin/tarball 泄漏/README 含 `./bin/loopx-flow` 或 `docs/adr/`）时对应 L0 失败，正常树通过 |
| AC-11 | Slice 2 | TR-12 / D6 | VerifyTree 注册 L1-Quick 节点 `packaging-and-onboarding`，`unit_tests` 含 `tests/unit/packaging-install-e2e.test.js` 且反向映射/孤儿覆盖/漂移/L0 棘轮通过；该测试在 `/tmp` 隔离环境完成 pack→install→global install→npx→fresh 外部 git 仓 E2E（`--help`、`--version`、`init`、`doctor`、`pre-review --l0-only --json`、有/无 fake loopx 的 `feature` + `status --next`、clean `git status`），不写真实 HOME/registry、不创建本地 `.loopx/registry.json`、结束后清理；CI Node 22 与 Node 25 四门禁任务全绿 |
| AC-12 | Phase 0 + Slices | `REQ-FAILCLOSED-1`、`REQ-FAILCLOSED-2`、`REQ-AUTHORITY-1`、`REQ-SLIMMING-1`、`REQ-SHORTCUT-1` / D7 | 每片实现前已更新 PRD/Design 并完成授权 ADR 流程；每片独立 Gate2 并经 `loopx-flow merge` 合入；不删除/弱化既有安全/治理测试；不发明 semver、不执行 `npm publish`；不触碰 `agent-lark-ui`/`Orca Bots`；真实与 global registry 零污染；`npm run verify` 在 clean tree 全绿 |

## 3. Scope

- **In scope**：
  - Phase 0：6 文件 Feature 胶囊、Proposed ADR（任务指定的带前缀路径）与 `docs/adr/README.md` Proposed 登记。
  - Slice 1：D1 标准可分发包与 `--version`、D2 安全 `init`/轻量 preflight/全局引导、D3 scoped 外部 `pre-review` L0、D4 统一 `loopx` 可用性与 `gh` 严重级、D5 的 `prove-surface` `.gitignore` 模板修复，以及对应单测。
  - Slice 2：D5 的 `README.md` / `docs/QUICKSTART.md` 重写、D6 永久 VerifyTree L0/L1 节点与 `/tmp` 真实 tarball 外部仓 E2E、CI Node 22/25 验证与证据回填。
- **Out of scope**：
  - `npm publish`、发布流水线、semver 版本号发明/升级、release tag。
  - 修改 LoopX 上游（loopx/Workbench）schema/CLI/registry；强制同步 global registry；创建第二份 `.loopx/registry.json`；自定义 registry schema。
  - 修改 Gate1/Gate2 授权主体、评论签名、`contract_revision` 锁、`gate1VerifyAuthorization`、change-quality 严格收据、`loopx-flow merge` 权威语义；任何自我批准/绕过 Gate 的快捷方式。
  - 删除或弱化既有治理/安全测试、修改 `lib/infra/acceptance-rules.js` 放宽 ADR/治理规则、修改 `tests/unit/slimming-wave0-guardrails.test.js` 等真实仓库断言。
  - 触碰 `agent-lark-ui`、`Orca Bots` 或其它项目；在真实用户仓库执行自动暂存/提交；完整 Windows 安装器/Homebrew/IDE 插件/交互式配置向导。
- **Allowed Write Scope**（全 Feature）：`specs/features/packaging-onboarding-e2e/**`, `docs/adr/**`, `docs/prd/loopx-workflow.md`, `docs/design/loopx-workflow-design.md`, `package.json`, `bin/loopx-flow`, `lib/**`, `scripts/**`, `templates/**`, `README.md`, `docs/QUICKSTART.md`, `tests/**`, `slimming-baseline.json`
- **Phase 0 PR 例外（本 PR 实际写范围）**：仅 `specs/features/packaging-onboarding-e2e/**` 与 `docs/adr/**`（任务指定的带前缀 Proposed ADR 文件 + `docs/adr/README.md` Proposed 登记）；不改 `package.json`、`bin/**`、`lib/**`、`scripts/**`、`README.md`、`docs/QUICKSTART.md`、`tests/**`、`docs/prd/**`、`docs/design/**`、`slimming-baseline.json`；不移动既有 ADR；不创建/写入真实 registry。
- **分支说明**：Phase 0 按任务要求使用 `feat/packaging-onboarding-e2e-spec` 作为 PR head 指向 `main`；后续实现切片使用 `feature/packaging-onboarding-e2e` 并通过 Gate/merge 流程。

## 4. Verification Plan

### 4.1 Phase 0（本 PR 实际执行并回填 `05-evidence.md`）

1. `LANG=en_US.UTF-8 npm run typecheck` exit 0。
2. `npm run lint` exit 0（含 ADR 索引、governance invariants、ADR status drift、L0 slimming 等；Proposed ADR 命名/Active 索引说明见 D8）。
3. `node scripts/arch-guard.js`（仓库无 `npm run arch-guard` script，如实记录）exit 0。
4. `npm run build` exit 0（不产生 tracked 模式/内容漂移）。
5. 相关 contract/governance/ADR 测试：`node --test tests/unit/acceptance-tree.test.js tests/unit/governance-invariants-lint.test.js tests/unit/adr-status-drift.test.js tests/unit/slimming-wave0-guardrails.test.js tests/unit/adr-0036-doc-governance.test.js`（及完整 `npm run test`；记录 pass/fail/skip 实际数字）。
6. `node lib/contract-spec.js verify --contract specs/features/packaging-onboarding-e2e/04-contract.md --json` 返回 `ok: true` 且 `allowed_write_scopes` 非空。
7. `node scripts/docs-static-check.js --base origin/main --head HEAD`（纯文档 diff）三项 PASS；ADR 状态/日期、相对链接、ADR/REQ 引用与 Markdown 均通过。
8. 边界核验：`git diff --name-only origin/main...HEAD` 仅含胶囊与 `docs/adr/**`；`git status --porcelain` 为空；仓库无 `.loopx/registry.json`；真实/global registry 文件哈希与 mtime 前后一致；未运行实际 `approve`/`release-approve`/`merge`；未修改其它项目。
9. `shasum -a 256 specs/features/packaging-onboarding-e2e/04-contract.md` 记录 raw SHA256；在 clean tracked tree 上以隔离 `LOOPX_TMP_DIR` 运行只读 `node bin/loopx-flow approve contract packaging-onboarding-e2e --prepare`，记录 Gate1 评论模板与 prepared `contract_sha`/`spec_commit`（不写 contract/registry）；结束后清理临时目录。

### 4.2 Slice 1（实现 PR 执行）

- 单测（至少）：
  - package 元数据/`files` 白名单/`npm pack --dry-run`；`--version`/`-v`/`--help` 版本头。
  - `init` 安全矩阵：TTY/非 TTY、成功不提交、重复幂等、子脚本失败透传与零部分写入、`.gitignore` 管理块幂等/保留用户内容/`--no-gitignore`。
  - preflight：轻量 Node（缺门禁）、Python-only（无 package.json）、严格模式、`gh` 缺失 vs 未认证、空目录不创建。
  - scoped L0：外部仓零 governance violations + skipped 披露；源码仓 governance 仍失败于注入违规夹具；既有 `governance-invariants-lint` 测试保持。
  - availability 矩阵：PATH / 仅 `CONDA_PREFIX` / 无 loopx / `LOOPX_BIN` 有效/无效，capability-probe 与 `FlowContext` 一致；`gh` 分类矩阵。
  - `prove-surface` 模板优先/缺失诊断，以及安装态 tarball 场景不 ENOENT。
- 真实 `/tmp` 隔离安装冒烟：`npm pack` → `npm install --prefix` / `npm install -g --prefix` / `npx` → `--version`/`--help`/`init`/`doctor`/`pre-review --l0-only --json`。
- 清洗环境测试（清除 `CONDA_PREFIX`/`VIRTUAL_ENV` 等泄漏变量、隔离 `HOME`/`LOOPX_REGISTRY`/`LOOPX_TMP_DIR`/`npm_config_cache`）；干净工作树运行 `LANG=en_US.UTF-8 npm run typecheck`、`npm run lint`、`npm run build`、`npm run test`（或 `npm run verify`），全部 exit 0 并回填实际计数。

### 4.3 Slice 2（实现 PR 执行）

- L0 guards 正反夹具测试：`package-metadata-guard`（重新 private、缺 bin、files 泄漏 tests/specs/evals/.github、缺模板、可执行位/sha bang 失败各类）、`user-docs-onboarding-guard`（README 出现 `./bin/loopx-flow`、`docs/adr/` 引用、缺章节、QUICKSTART 过时声明）必须失败；真实仓库通过。
- `tests/unit/packaging-install-e2e.test.js` 全流程（见 `02-design.md` §3.2）：真实 `npm pack` → 隔离 `npm install`/`npm install -g`/`npx` → fresh 外部 git 仓 E2E；含轻量 Node 仓与 Python-only 仓、TTY `init` 安全断言、重复 `init`、`doctor`、`pre-review --l0-only --json`、无 loopx 与 fake loopx 的 `feature`/`status --next`、`git status` 干净/受控、清理与隔离断言（不写真实 HOME/registry、无本地 `.loopx/registry.json`）。
- VerifyTree 验证：节点两两不相交、`unit_tests` 文件存在、L0 棘轮、`npm run lint`/`npm run pre-review` 相关路径、`npm run verify`；CI Node 22 与 Node 25 四门禁任务通过（含新 E2E）；不修改既有测试断言逃避失败。
- 文档文档静态检查：`node scripts/docs-static-check.js --base origin/main --head HEAD` 对纯文档改动（如单独 docs PR）三项 PASS；README/QUICKSTART grep 断言与 L0 guard 一致。

### 4.4 安全与边界断言（所有 Slice）

- Gate1/Gate2 授权与评论签名、`contract_revision` 锁、`gate1VerifyAuthorization`、change-quality 严格收据、`loopx-flow merge`、写范围守卫与 fail-closed 的既有测试不得删除或弱化。
- 零真实 registry 写入：所有测试使用隔离 `LOOPX_REGISTRY`/`LOOPX_TMP_DIR`/临时仓库；断言真实项目/全局 registry 文件哈希/mtime 不变（若存在），仓库内不创建 `.loopx/registry.json`。
- 所有 E2E 临时目录在测试结束与人工验证后清理；不触碰 `agent-lark-ui`、`Orca Bots`。
- 不发明 semver；不执行 `npm publish`；不自我批准/不合并。

## 5. 依赖顺序 (Dependency Order)

`Phase 0 Spec Anchor（本 PR）` → `Gate1 授权人冻结契约（DRAFT → FROZEN & APPROVED）并裁决 ADR 命名/Active 迁移（D8）` → `Slice 1（D1 + D2 + D3 + D4 + prove-surface 模板 + 单测）` → `Gate2 + loopx-flow merge` → `Slice 2（README/QUICKSTART + VerifyTree L0/L1 + 永久 tarball E2E + 证据）` → `Gate2 + loopx-flow merge` → `Feature 终验/归档（按 ADR-0030 流程）`。

- 任何后序 Slice 在前序未通过独立 Gate2 并合入前不得启动或预写实现（Phase 0 仅写本胶囊与 ADR）。
- 实现前必须按 `AGENTS.md` 先修订 `docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md`，并完成 Proposed ADR 的 Gate1 接受/命名迁移裁决；不得在未接受 ADR 前落实现。
- Gate1 bootstrap 边界：Phase 0 未创建/绑定 LoopX Goal、未写 registry；本 PR 仅通过只读 `approve contract --prepare` 生成评论模板，由授权人决定实际 Gate1 授权记录方式；不得用写真实 registry、伪造 Goal 或手改 `APPROVED` 绕过。
- 若实现中发现需变更冻结契约（如新增文件、改变版本策略、改变 L0 跳过语义），按 ADR-0030 另开 Spec 修订 PR 并重新过 Gate1。

## 6. 多 PR 切片边界

| 切片 | 允许修改（精确边界） | 禁止修改 |
|---|---|---|
| Phase 0 Spec Anchor（本 PR） | `specs/features/packaging-onboarding-e2e/**`、`docs/adr/**`（任务指定的带前缀 Proposed ADR 文件 + `docs/adr/README.md` Proposed 登记） | 所有生产代码、测试、`package.json`、`bin/**`、`lib/**`、`scripts/**`、`README.md`、`docs/QUICKSTART.md`、PRD/Design、`slimming-baseline.json`、真实/global registry、其它 ADR 移动、其它项目 |
| Slice 1 Packaging/Init/L0/Availability | `package.json`、`bin/loopx-flow`、`lib/paths.js`、`lib/adapters/loopx.js`、`lib/capability-probe.js`、`lib/workflows/{pipeline,core,runtime,doctor,pre-review-check,prove-surface,status,merge}.js`、`scripts/workflow-init.sh`、`scripts/preflight-check.sh`、`templates/gitignore.template`、对应新增/更新单测、必要的 `docs/prd/loopx-workflow.md`/`docs/design/loopx-workflow-design.md` 修订（若要求先修订则随实现 PR 或独立文档 PR 记录）、`slimming-baseline.json`（仅棘轮写回） | Slice 2 文档重写与 VerifyTree L0/L1 节点（除非实现需要最小接线且在契约内说明）、`npm publish`、Gate/审批权威语义、既有治理/安全测试删除或弱化、真实/global registry、其它项目 |
| Slice 2 Docs + VerifyTree + Tarball E2E | `README.md`、`docs/QUICKSTART.md`、`scripts/package-metadata-guard.js`、`scripts/user-docs-onboarding-guard.js`、`lib/domain/verify-tree.js`（新节点与映射）、`tests/unit/packaging-install-e2e.test.js` 及必要 L0 guard 单测、`05-evidence.md` 回填、PRD/Design 对应章节修订 | 未在 Slice 1 稳定的 CLI 行为契约、Gate/审批权威语义、`npm publish`/semver 发明、既有治理/安全测试删除或弱化、真实/global registry、其它项目 |

## 7. 硬约束与上游边界

1. **协议纪律**：遵循 `AGENTS.md`：先读代码查证；改行为前先改 `docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md` 并立 ADR；替换旧逻辑用 `delete-first`；Gate1/Gate2 只能授权人触发；合入只走 `loopx-flow merge`；改代码前跑 `loopx-flow doctor`，提交前跑 `npm run verify`。
2. **Phase 0 零生产面**：本 PR 严格只改文档/胶囊；不通过改 `lib/infra/acceptance-rules.js` 或 `tests/unit/slimming-wave0-guardrails.test.js` 来解决 ADR Active 计数；ADR 命名冲突按 D8 透明登记并交由 Gate1 授权人裁决。
3. **单一权威**：LoopX 是控制面事实权威；`loopx-workflow` 只做绑定、校验、投影。不新建第二 registry、不把项目状态强制同步 global、不私改上游 schema（`REQ-AUTHORITY-1`、`REQ-ORCHESTRATE-1`）。
4. **安全不变量不变**：Gate1 评论签名/契约锁/`gate1VerifyAuthorization`、Gate2 授权、change-quality 严格收据与 merge 锁保持原样；不提供外部用户自批/绕过路径。
5. **不臆造版本与发布**：不写任何新 semver；`package.json.version` 保持现状；不运行 `npm publish`；分发包验收只对真实 `npm pack` 当前版本产物。
6. **隔离与范围**：单项目 `JustinIanAI/loopx-workflow`；不触碰 `agent-lark-ui`、`Orca Bots`；所有测试/验证使用 `/tmp` 隔离 `HOME`/`LOOPX_REGISTRY`/`LOOPX_TMP_DIR`/`npm_config_cache` 并清理；仓库内不留下 `.loopx/registry.json` 或未跟踪工件。
7. **上游边界**：loopx / Workbench 的 CLI/schema/registry 行为不由本仓修改；若上游能力缺失，明确 WARN/NOT_VERIFIED 降级而不伪造通过。

## 8. 任务清单（与 `03-tasks.md` 对应）

- [ ] Phase 0：六件套 + Proposed ADR + ADR 索引 Proposed 登记 + 本地验证 + 只读 `--prepare` 模板 + Ready PR（停在 Gate1 前）
- [ ] Slice 1：D1 分发包与 `--version`、D2 安全 `init`/轻量 preflight、D3 scoped 外部 L0、D4 统一 `loopx` 可用性与 `gh` 严重级、D5 `prove-surface` 模板、单测与四门禁
- [ ] Slice 2：D5 README/QUICKSTART、D6 永久 VerifyTree L0/L1 + `/tmp` tarball 外部仓 E2E、Node 22/25 CI 与证据回填
