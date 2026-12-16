# Design: packaging-onboarding-e2e

- **Feature**: `packaging-onboarding-e2e`
- **Phase**: Phase 0 Spec Anchor（设计文档；不落生产代码）
- **Primary ADR**: ADR 0037（Proposed；见 `docs/adr/README.md` Proposed 待决区）
- **关联**: `00-context.md`（实测事实）、`01-decisions.md`（D1–D7）、`04-contract.md`（AC 与写范围）
- **实现前置**: 按 `AGENTS.md` 在改行为前修订 `docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md`；Proposed ADR 经 Gate1 由授权人接受（并裁决 D8 命名/Active 迁移）后才启动 Slice 1。

## 1. 现状与断层（设计输入）

设计以 `00-context.md` 的实测事实为唯一输入，当前断层集中在五条链路：

1. **分发链路**：`package.json` 不声明 `bin`/`files`、`private: true`，真实 `npm pack` 产物不是可安装 CLI；`bin/loopx-flow` 没有版本命令；安装态缺少根 `.gitignore` 导致 `prove-surface` 模板复制失败。
2. **初始化链路**：`cmdInit → scripts/workflow-init.sh → scripts/preflight-check.sh` 三者职责耦合；脚本自动 `git add -A`/`git commit || true`、吞诊断、写 9 个空目录、强制 `package.json` 四门禁；`.loopx/tmp` 的 gitignore 声明不真实。
3. **准入链路**：`pre-review-check.js` 的 L0 节点集合未按目标树区分，把 `loopx-workflow` 自身治理不变量应用到任何目录。
4. **控制面发现链路**：`paths.js`/adapter/capability-probe/doctor 与 `runtime.js` 对 `loopx` 可用性存在两套判定；`gh` 缺失与未认证在 preflight/probe/doctor 严重级不一致。
5. **文档与验证链路**：README/QUICKSTART 仍面向仓库内开发；VerifyTree 无打包/安装态/外部仓回归护栏。

设计原则：单一真相源（`paths.js` 可用性、`package.json` 版本、`templates/gitignore.template`）、`delete-first`（删除自动提交与 runtime 第二套判定，不叠加开关层）、fail-closed 但不误伤外部仓（适用性 scoped、诊断透传）、所有行为变更由永久 VerifyTree 节点锁定。

## 2. Slice 1 设计

### 2.1 D1 标准分发包与版本命令

**`package.json`（Slice 1 目标形态示意，非本 Phase 0 改动）**

```json
{
  "name": "loopx-workflow",
  "version": "<保持现有 package.json.version，不发明新版本>",
  "description": "LoopX AI-Native long-running task workflow for coding and automated delivery",
  "license": "MIT",
  "repository": { "type": "git", "url": "git+https://github.com/JustinIanAI/loopx-workflow.git" },
  "bin": { "loopx-flow": "bin/loopx-flow" },
  "files": ["bin", "lib", "scripts", "skills", "templates/gitignore.template"],
  "engines": { "node": ">=22.22.3" }
}
```

- 移除 `private: true`；`license` 与仓库根 `LICENSE` 对齐（若现有许可证类型不是 MIT，以 `LICENSE` 实际文本为准，不臆造）。
- `files` 只列 runtime 资产；npm 自动包含 `package.json`、`README.md`、`LICENSE`。`docs/`、`specs/`、`tests/`、`evals/`、`.github/`、根 `.gitignore` 不打包。
- 新增 `templates/gitignore.template`：最小运行态忽略规则（至少 `/.loopx/`、`qa-acceptance/`、临时/缓存目录；以仓库当前 `.gitignore` 中运行态规则为准，不把仓库开发专用规则强加给用户）。它同时是 `prove-surface.js` 沙箱 `.gitignore` 与 `workflow-init.sh` 管理块的内容来源。
- **模板加载 helper**（例如 `lib/paths.js` 或 `lib/workflows/runtime.js` 中的 `readGitignoreTemplate()`）：优先读取 `path.join(WORKFLOW_ROOT, 'templates/gitignore.template')`；仅当模板缺失且源码树存在根 `.gitignore` 时回退并输出明确 WARN；两者皆无时 fail-closed 报错并指出缺失路径。`prove-surface.js` 两处 `copyFileSync` 与 `workflow-init.sh` 均改用该来源，安装态 tarball 不再 ENOENT。

**CLI 版本命令（`lib/workflows/pipeline.js`）**

- 在全局参数解析阶段识别 `--version` / `-v`（位于命令分发之前，不触发 capability probe / registry gate），读取 `package.json.version`（`require('../package.json').version` 或等价只读加载），输出纯版本号或 `loopx-flow <version>` 并 exit 0；具体输出格式以现有 CLI 风格统一并在单测断言 `--version` 与 `-v` 输出一致且包含 `package.json.version`。
- `USAGE` 头版本由 `package.json.version` 动态拼接，删除硬编码 `v2.0`；不改变任何已有子命令参数契约。
- 安装态验证：`npm pack` → 隔离 `npm install --prefix`（检查 `.bin/loopx-flow`）/`npm install -g --prefix`（检查 `bin/loopx-flow` shim）/`npx --yes --package <tgz> loopx-flow --help` 与 `--version`；断言 `loopx-flow --version` 输出等于 `package.json.version`。不运行 `npm publish`。

### 2.2 D2 安全 `init` 与轻量 preflight

**调用边界（`lib/workflows/core.js#cmdInit`）**

```
cmdInit(ctx):
  1. requireGoalProjectRoot()
  2. 若 auth config 不存在：保持现有 TTY 授权确认（非 TTY fail-closed；零写入）
  3. 调用 workflow-init.sh（透传 --no-gitignore 等选项）
       - 使用 spawnSync/inherit 或收集 stdout+stderr 并原样输出
       - status !== 0 → 抛 FlowFailure，消息包含完整 stdout/stderr、退出码与修复提示
       - 不得在失败后继续写 .loopx 或声称初始化完成
  4. 仅在 init 成功且 .gitignore 实际覆盖 .loopx/（或显式 --no-gitignore 时输出提示）后
     创建 .loopx/tmp 并输出真实状态
  5. 若 loopx 可用：保持现有 bootstrap 连接行为与 fail-closed；不可用则输出
     “未检测到 loopx，命令将使用本地降级/只读模式”诊断（与 D4 单真相源一致）
  6. 输出显式下一步：git status 检查、人工 git add/commit 指引、loopx-flow doctor
```

**`scripts/workflow-init.sh` 目标行为**

1. 删除自动 `git add -A` 与 `git commit ... || true` 整段；不再修改 Git 暂存区/提交历史。
2. 受控写入清单限定为：
   - 授权配置由 `cmdInit` 写入（script 不越权写）。
   - 必要的规范目录骨架（仅确实被后续命令使用的目录；默认不再创建 `bin/`、`scripts/`、`skills/` 空目录；已有目录不删除）。
   - pre-commit 熔断 hook（仅在 `IS_GIT_REPO=1` 且模板存在时写入；保留原行为但失败时透传错误）。
   - `.gitignore` 幂等管理块（默认启用）：若目标仓无 `.gitignore` 则创建；若存在则在末尾追加带稳定标记的块：
     ```
     # >>> loopx-workflow >>>
     /.loopx/
     # <<< loopx-workflow <<<
     ```
     重复执行时若起止标记已存在且内容一致则跳过（幂等）；若标记存在但内容过期则仅替换标记块内部，不触碰块外用户内容。`--no-gitignore` 跳过并提示“`.loopx/` 运行态可能出现在 git status”。
   - 不再写 `skills` 软链（默认保持关闭；仅显式 `--link-global-skills` 时执行，且错误透传）。
3. 若任何步骤失败（缺少必需工具、权限、hook 复制失败等）：exit 非 0 并把诊断写到 stderr/stdout，由 `cmdInit` 原样透传；`set -euo pipefail` 保持 fail-closed。
4. 结尾不再提示 `./scripts/preflight-check.sh`，统一输出 `loopx-flow doctor` / `loopx-flow status --next <feature>` 等全局命令。
5. 保持首次非 TTY 拒绝静默默认授权模式（`cmdInit` 的 TTY 检查在写任何文件前）。

**`scripts/preflight-check.sh` 目标行为**

- 工具检查分级：
  - `git`、`node`（>=22.22.3）、`npm`：必需，缺失仍 ERROR（没有 git/node 无法完成本地工作流）。
  - `gh`：区分“二进制缺失”与“已安装未认证”。二进制缺失在 preflight 中降级 WARN（与 D4 一致），提示 `loopx-flow pr/review/merge` 等 GitHub 命令需要安装 `gh`；已安装但 `gh auth status` 失败为 WARN 并提示 `gh auth login`。
  - `loopx`：保持推荐工具 WARN（缺失不阻断纯本地接入；有 loopx 时执行现有 skill readiness 校验）。
- 四大门禁检查：
  - 默认（外部仓模式）：`package.json` 缺失或缺少 `typecheck`/`lint`/`build`/`test` 任一 → WARN，不增加 `ERRORS`；输出明确“缺少四门禁，`loopx-flow check` 的本地门禁收据不可用，但不阻断 init/pre-review L0”。
  - 严格模式：`--strict` 或环境变量 `LOOPX_PREFLIGHT_STRICT=1`（`loopx-workflow` 自身仓库的验证脚本/CI 使用严格语义）时保持原有 ERROR fail-closed；`loopx-flow doctor` 可在源码仓内传递严格模式，外部仓默认宽松。具体开关实现须在单测覆盖默认与严格两种结果。
- 目录骨架：
  - 只检查并（在 `--fix`/`init` 时）创建必要目录：`specs/features`、`specs/archive`（Feature 胶囊/归档实际使用）；`docs/design`、`docs/guides`、`tests/unit`、`tests/unit/issues` 等仅在确有需要时按项目类型创建或不强制；**不创建空 `bin/`、`scripts/`、`skills/`**。缺失目录从 ERROR 降为 WARN（`--fix` 可补必要目录），避免外部仓被强加仓库结构。
- 结尾修复提示使用全局 `loopx-flow init` / `loopx-flow doctor`；不再提示外部仓不存在的 `./scripts/preflight-check.sh --fix`（仅在 `loopx-workflow` 源码仓内可保留可选开发提示）。
- preflight 输出保持可读、包含每项检查 PASS/WARN/FAIL 与修复命令；`doctor.js` 显示 preflight stdout/stderr 的现有逻辑保持并确保失败时可见完整诊断。

### 2.3 D3 Scoped 外部仓 `pre-review` L0

**判定函数（建议放在 `lib/workflows/pre-review-check.js` 或 `lib/infra/acceptance-rules.js` 的纯 helper）**

```text
isWorkflowSourceTree(root, opts):
  - root 解析为真实路径（realpath）
  - 与 WORKFLOW_ROOT 真实路径相同，或 opts.workflowRoot 显式 scoped 到该 root
  - 且可识别源码仓治理面（docs/adr/README.md 与 lib/workflows/auth-gate.js 存在）
  → 仅此时 governance-invariants-lint 适用
```

- `runL0Checks(root, opts)` 保持返回每个 L0 节点的 `{ ok, violations }`；对不适用节点返回 `{ ok: true, skipped: true, reason: 'external-target-repo: governance-invariants-lint is loopx-workflow source-tree only' }`，或按现有 JSON schema 增加 `status: 'skipped'` 字段（不破坏既有消费方）。核心要求：不输出 violations，不把 skipped 记为治理 PASS。
- `governance-invariants-lint` 的调用条件改为 `isWorkflowSourceTree(root, opts)`；对 `loopx-workflow` 源码仓保持完全相同的不变量检查与失败语义。
- 其它 L0 节点按目标仓适用性复核：
  - `syntax-and-hygiene`、`arch-layer-boundary` 等只在目标文件存在时检查；外部仓无 `lib/` 时不得报假阳性。
  - `adr-and-context-index` 当前已在无 `docs/adr/README.md` 时跳过；保持。
  - `write-scope-guard` 在无冻结 Feature 胶囊时保持现有跳过/通过行为，不制造误报。
- `pre-review --l0-only --json` 输出必须仍为合法 JSON，包含节点结果与总体 `ok`；外部仓干净初始化后总体 `ok: true`（或仅真实 applicable 失败），零 governance violations。源码仓回归测试与 `governance-invariants-lint.test.js` 等既有断言不得修改或弱化。

### 2.4 D4 统一 `loopx` 可用性与 `gh` 严重级

**单一解析入口（`lib/paths.js`）**

- 以 `resolveLoopxExecutable(env)` 作为唯一真相源（必要时增加薄 wrapper `resolveLoopxAvailability(env)` 返回 `{ available, bin, source, error }`）：
  1. 显式 `LOOPX_BIN`（或 `--loopx-bin` 传入的 bin）存在且可执行 → 可用；无效 → `available: false` + fail-closed error，不回退。
  2. 否则 `PATH` 查找 `loopx` → 可用（source=PATH）。
  3. 否则活动运行时候选（`CONDA_PREFIX/bin/loopx`、`CONDA_EXE` 同目录、`VIRTUAL_ENV`、`MAMBA_ROOT_PREFIX`）→ 可用（source=runtime）。
  4. 否则不可用，error 指出设置 `LOOPX_BIN` 或激活环境。
- `lib/workflows/runtime.js` 的 `FlowContext` 删除“仅按 `findOnPath('loopx', env.PATH)` 覆写 `available`”的代码；直接采用 `resolveLoopxExecutable(this.env)` 结果设置 `this.loopx.bin` 与 `this.loopx.available`。当测试显式注入 `opts.loopxBin` 时仍以该值为准（与现有单测兼容），但可用性判定逻辑与 adapter 一致。
- `lib/adapters/loopx.js` 的构造与 `available` 赋值复用同一 helper，删除重复 `Boolean(found.ok) || Boolean(findOnPath(...))`。
- `lib/capability-probe.js` 的入口（含 CLI `--loopx-bin` 与默认）在未显式传 bin 时先经同一 resolver 得到 executable；`doctor.js`、`core.js`、`status` 等以 `ctx.loopx.available` 为准。结果：`CONDA_PREFIX` 下 `loopx` 不在 `PATH` 时能力探针与 `FlowContext` 一致判可用（或一致不可用），不再出现探针通过而 `feature` 静默本地模板；`LOOPX_BIN` 无效时两端一致 fail-closed。

**`gh` 缺失 vs 未认证**

- 新增/复用一个分类 helper（例如 `lib/workflows/runtime.js` 或 `lib/paths.js`）返回：
  - `missing`：`findOnPath('gh', env.PATH)` 为空；
  - `unauthenticated`：二进制存在但 `gh auth status` 非 0；
  - `ready`：二进制存在且已认证。
- 显示规则：
  - `preflight-check.sh`：`missing` → WARN（“未安装 gh；本地 init/doctor/feature/pre-review L0 仍可用，pr/review/merge/issue/release-approve 需要 gh”）；`unauthenticated` → WARN（提示 `gh auth login`）。
  - `doctor.js`：同口径输出 WARN 与修复建议；不再因缺 `gh` 使 preflight 失败阻塞 doctor。
  - `capability-probe.js` 的 `gh.cli`：`gh --version` 失败仍按 BLOCK（对 `pr/review/merge/issue/release-approve`），与 `REQ-CAPABILITY-1` 一致；未认证不改变 capability matrix 的 `gh.cli` 可用性，但 doctor 的 gh_auth 检查报 WARN。
- 文档与诊断基线：兼容版本字符串只引用 `capability-probe.js` 的 `ANCHOR.version`/`ANCHOR.compatible`（当前 `2.4.2` / `['2.3.0','2.4.2']`）；README/QUICKSTART/doctor 文案都写实测兼容 `2.3.0` 与 `2.4.2`，不写 `>= 2.0.0`。

### 2.5 `prove-surface.js` `.gitignore` 模板修复（D1/D5 的 Slice 1 部分）

- 在 `setupCliWorkspace` 与 real-loopx canary 两处（当前约 `:559`、`:1295`）用 `readGitignoreTemplate()` 的返回值 `fs.writeFileSync(path.join(repoDir, '.gitignore'), template)` 替代直接复制；模板读取失败时 fail-closed 并给出模板路径诊断。
- 源码树与安装态 tarball 都从 `templates/gitignore.template` 成功读取；单测覆盖临时包安装态路径或对 `readGitignoreTemplate()` 的模板优先/缺失错误分支。

## 3. Slice 2 设计

### 3.1 D5 用户与 Agent 文档

**`README.md` 结构（目标）**

1. 标题与一句话定位（LoopX 应用编排层 CLI；不链接 `docs/adr/`，不出现 `./bin/loopx-flow`）。
2. **Install**：`npm install -g loopx-workflow`；验证 `loopx-flow --version`；`npx --yes --package loopx-workflow loopx-flow --help`；全局 bin PATH 提示。
3. **Prerequisites**：Node >=22.22.3、git、npm；可选 `gh`（未安装/未认证的区别与影响）与 `loopx`（实测兼容 `2.3.0` / `2.4.2`，缺失时本地能力受限/明确提示，不伪造成功）。
4. **Quickstart（外部仓库）**：`cd <your-repo>` → `loopx-flow init`（说明写入受控文件、不自动提交、`--no-gitignore`）→ `git status` 审核 → 按提示人工提交 → `loopx-flow doctor` → `loopx-flow feature <name>` → `loopx-flow status --next <name>` → `loopx-flow pre-review --l0-only --json`。
5. **Commands**：全局 `loopx-flow` 命令面（`help`、`--version`、`init`、`doctor`、`feature`、`approve contract`、`status --next`、`pre-review`、`check`、`pr`、`review`、`merge` 等）与 Gate1/Gate2 仅授权人触发的提醒。
6. **Environment Variables**：`LOOPX_BIN`（显式可执行路径；无效 fail-closed）、`LOOPX_REGISTRY`（显式 registry 路径，不创建本地第二份 `.loopx/registry.json`）、`LOOPX_TMP_DIR`（运行工件目录）、`LOOPX_AGENT_ID` 等实际读取项；不列出未实现变量。
7. **Agent Guide**：只使用全局 `loopx-flow`；只读投影 `status --next --format json`；不自行 `approve`/`release-approve`/`merge`；输出证据以命令真实结果为准。
8. **Troubleshooting**：`loopx-flow: command not found`（npm 全局 prefix/PATH）、缺 `loopx`（安装/`LOOPX_BIN`/兼容基线）、`gh` 未认证 vs 缺失、preflight WARN 含义、`.loopx/` 运行态与 `--no-gitignore`、权限/EACCES（npm prefix）。
9. 全文 grep 断言：无 `./bin/loopx-flow`、无 `docs/adr` 引用/链接、无 `loopx >= 2.0.0` 过时声明。

**`docs/QUICKSTART.md` 同步**：与 README 共用同一事实：全局命令、外部仓快速开始、`gh` 缺失/未认证 WARN、`loopx 2.3.0/2.4.2`、registry 全局真相源（不创建本地 `.loopx/registry.json`）、无外部仓不存在的相对脚本提示。可保留简明分步，不重复整本 README。

### 3.2 D6 永久 VerifyTree L0/L1 护栏

**新 L0 节点 `package-metadata-guard`**

- checker：`scripts/package-metadata-guard.js`（新增；纯本地、无网络）。
- 输入：`package.json`、`bin/loopx-flow`、`templates/gitignore.template`（checker 自身路径不得同时出现在 input_refs，满足 VerifyTree 两两不相交）。
- 输出收据：`.loopx/state/verify-tree/package-metadata.json`（经 `receipt('package-metadata')` 或等价集中定义）。
- 断言：
  - `private` 不为 `true`；`bin['loopx-flow'] === 'bin/loopx-flow'`；`files` 为 runtime-only 白名单且非空；`license`、`repository` 存在；`engines.node` 保持 `>=22.22.3`。
  - `bin/loopx-flow` 存在、首行 shebang `#!/usr/bin/env node`、可执行位 755。
  - 执行 `npm pack --dry-run --json`（隔离 `npm_config_cache`/临时 cwd 或只读方式，不写工作区）解析文件清单：必须包含 `bin/loopx-flow`、`lib/`、`scripts/`、`skills/`、`templates/gitignore.template`、`package.json`、`README.md`、`LICENSE`；必须不含 `tests/`、`specs/`、`evals/`、`.github/`、`docs/` 前缀与根 `.gitignore`。
  - 失败时输出可操作的 diff 级诊断（缺哪个字段/泄漏哪个前缀）。

**新 L0 节点 `user-docs-onboarding-guard`**

- checker：`scripts/user-docs-onboarding-guard.js`（新增；纯本地）。
- 输入：`README.md`、`docs/QUICKSTART.md`；输出收据 `.loopx/state/verify-tree/user-docs-onboarding.json`。
- 断言：
  - `README.md` 不包含 `./bin/loopx-flow`；不包含指向 `docs/adr` 的链接或路径引用（覆盖裸路径/相对链接；注意不要在检查器自身中引入违规字符串，可用拼接构造检测 needle）。
  - `README.md` 包含必需章节/关键词（Install/安装、Prerequisites/先决条件、Quickstart/快速开始、Environment Variables/环境变量、Troubleshooting/故障排查、Agent）。
  - `README.md` 与 `docs/QUICKSTART.md` 均包含全局 `loopx-flow` 用法与兼容基线 `2.3.0`/`2.4.2`；不包含 `loopx >= 2.0.0` 或 `./bin/loopx-flow`。
  - `docs/QUICKSTART.md` 不宣称创建本地 `.loopx/registry.json` 作为默认。
  - 允许中英文标题匹配（例如按语义关键词集合检查），避免脆弱精确标题耦合，但必须拒绝回退到仓库相对入口和内部 ADR 链接。

**新 L1-Quick 节点 `packaging-and-onboarding` 与永久 E2E**

- VerifyTree 节点：`layer: L1-Quick`，checker `{ id: 'lint-runner', paths: ['scripts/lint-runner.js'], args: [] }`；`input_refs` 至少覆盖 `package.json`、`bin/loopx-flow`、`templates/gitignore.template`、`scripts/workflow-init.sh`、`scripts/preflight-check.sh`、`lib/workflows/pipeline.js`、`lib/workflows/core.js`、`lib/workflows/runtime.js`、`lib/workflows/pre-review-check.js`、`lib/workflows/prove-surface.js`、`lib/paths.js`、`README.md`、`docs/QUICKSTART.md`（与 checker `scripts/lint-runner.js` 不相交）；`output_refs` 使用专属收据；`unit_tests` 至少包含 `tests/unit/packaging-install-e2e.test.js` 以及 Slice 1 新增的单元测试（如 `tests/unit/packaging-init.test.js`、`tests/unit/packaging-pre-review-scope.test.js`、`tests/unit/loopx-availability.test.js`，具体文件名以实现时为准并在节点中登记）。
- `tests/unit/packaging-install-e2e.test.js` 场景（全部在 `/tmp` 隔离目录，结束清理；禁止写真实 HOME 或真实 registry）：
  1. `npm pack --pack-destination <tmp>` 生成 tarball（不联网）；断言清单白名单/无泄漏。
  2. 隔离 `HOME`、`LOOPX_REGISTRY`、`LOOPX_TMP_DIR`、`npm_config_cache`；`npm install --prefix <tmp>/prefix <tgz>` 后断言 `node_modules/.bin/loopx-flow` 可执行且 `--help` exit 0；`npm install -g --prefix <tmp>/global-prefix <tgz>` 后断言 shim 存在并可 `--version`；`npx --yes --package <tgz> loopx-flow --help` exit 0。
  3. 新建 fresh 外部 git 仓库（非 git 用户配置可用 `-c user.name/email` 或局部配置；至少一个初始提交），运行全局 shim `loopx-flow --version` 等于 `package.json.version`；`loopx-flow init`（PTY 或注入 TTY 模式/非交互测试接口）后：不产生新 commit（HEAD 不变）、不自动 `git add`、生成 `.gitignore` 管理块覆盖 `.loopx/`、无空 `bin/scripts/skills` 噪声（若未存在）、重复 `init` 幂等；`git status --porcelain` 只含受控文件。
  4. 外部轻量 Node 仓（含 `package.json` 但缺四门禁）与 Python-only 仓（无 `package.json`）：`loopx-flow doctor` 不因缺失门禁/缺 `gh` 崩溃或 fail-closed 阻断（以 WARN 呈现，exit 状态按设计断言）；`init` 成功且无自动提交；`loopx-flow pre-review --l0-only --json` exit 0 且零 `governance-invariants-lint` violations（显式 skipped）。
  5. 无 `loopx`（清理 `CONDA_PREFIX`/`VIRTUAL_ENV` 等并隔离 PATH 不含 loopx）与 fake `loopx`（PATH 中 stub，支持 `--version`/`bootstrap`/`sync-global` 等最小输出）两种环境：`feature <name>` 与 `status --next <name> --format json` 行为与诊断符合 D4（无 loopx 明确提示；有 loopx 时能力探针与 runtime 一致，不静默降级）；`git status` 清理验证。
  6. 环境隔离断言：不创建 `.loopx/registry.json`；真实 `~/.loopx/registry.global.json` 哈希/ mtime 不变（当文件存在）；临时目录清理无残留。
- CI：现有四门禁 Node 22 与 Node 25 会运行 `npm run test`（unit 自动发现新测试文件）；CI 不修改阈值。若 `run-unit-tests.mjs` 需要显式登记 tier，则按现有机制登记为 quick/full 适用并验证 Node 22/25。

## 4. 兼容性、风险与回滚设计

- **兼容性**：`--version`/`-v` 是新增全局参数；原有子命令与参数不变。`pre-review --l0-only --json` 对 skipped 节点增加字段应为增量兼容（既有调用方若只读 `ok`/`violations`，skipped 节点 `ok: true, violations: []` 保持不阻塞；同时保留 `skipped` 说明防止误读为治理 PASS）。`FlowContext` 可用性对齐可能使原本“假不可用”的环境变为可用（符合预期），“假可用”的无效 `LOOPX_BIN` 变得更严格（fail-closed，符合既有语义）。`init` 变成不自动提交；这是刻意破坏旧便利行为的安全变更，README/QUICKSTART 同步说明并提供 `git status` 指引。
- **风险与缓解**：
  - 真实 `npm pack`/`npm install` 受 npm cache/网络影响：E2E 使用本地 tarball 与隔离 cache，`npx` 加 `--offline` 或使用本地 tarball 路径测试（实现时确认 npm 行为；不得在测试中访问公共 registry）。
  - `workflow-init.sh` 写 `.gitignore` 标记块可能误改用户文件：使用严格标记边界、幂等检测与单测覆盖“已有内容保留/块替换/重复执行”。
  - scoped L0 可能被误用为关闭治理：判定必须有源码仓取证（真实路径 + 治理文件存在/显式 scope），源码仓测试强制 `governance-invariants-lint` 仍生效；外部仓输出显式 skipped 原因。
  - `prove-surface` 在缺模板时的回退：保留源码树 `.gitignore` 兼容回退但输出 WARN；安装态只依赖模板，L0 `package-metadata-guard` 锁定模板在包内。
  - ADR 命名/Active 上限冲突：Phase 0 透明记录于 `01-decisions.md` D8；实现前由 Gate1 授权人裁决，避免实现 PR 被治理检查卡住或绕开。
- **回滚**：每个 Slice 独立 PR/独立 Gate2；若回归，按 `git revert` 回退对应 Slice（文档/测试/脚本均为独立提交边界）；不在 Phase 0 触碰生产代码，因此本 PR 回滚只移除新增胶囊/ADR 索引行。无 registry 迁移、无 schema 变更、无数据不可逆操作。

## 5. ADR 命名/索引设计说明（D8）

仓库机械规则以 `NNNN-短横线标题.md` 统计 Active（上限 12，当前已满）并校验 `ADR-NNNN` 引用完整性；真实仓库测试 `slimming-wave0-guardrails.test.js` 断言 Active 数量与 `docs/adr/README.md` 双向索引。Phase 0 任务指定 Proposed ADR 使用带 `ADR-` 前缀文件名且禁止改 `tests/`/`lib/`/`scripts/`。设计在 `docs/adr/README.md` 增加独立“Proposed 待决区（不计入 Active 上限 12 份）”表格登记该文件，文档正文使用 “ADR 0037” 与编码锚点避免触发“不存在编号”机械误报；实现前 Gate1 授权人决定是否迁移为 `NNNN-` 并处理 Active 名额。不得在 Phase 0 修改 `acceptance-rules.js`、测试或上限来掩盖冲突。
