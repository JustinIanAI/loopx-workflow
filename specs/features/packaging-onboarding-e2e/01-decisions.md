# Decisions: packaging-onboarding-e2e

- **Feature**: `packaging-onboarding-e2e`
- **Status**: PROPOSED
- **Phase**: Phase 0 Spec Anchor（Gate1 待授权人审批）
- **Proposed ADR**: ADR 0037（Proposed；任务指定的带前缀 ADR 文件，登记于 `docs/adr/README.md` 的 Proposed 待决区）
- **Owner 批准来源**: 2026-12-17 飞书 Card 2.0 决策卡片（`request_id=item30_packaging_plan_01`、`message_id=<feishu-message-id>`、`choice=approve_packaging_capsule`）批准 Phase 0 胶囊方案；不等于 Gate1 契约授权。
- **产品决策载体**: 本胶囊只记录实现决策；产品行为增量与 ADR 见 Proposed ADR 及实现前 PRD/设计修订（`REQ-DOC-TIER-1`）。本文件状态为 `PROPOSED`，Gate1 前不进入实现。

## D0 Phase 0 Spec Anchor 边界

1. 本 PR 只交付：`specs/features/packaging-onboarding-e2e/{00-context,01-decisions,02-design,03-tasks,04-contract,05-evidence}.md`、任务指定的带 `ADR-` 前缀 Proposed ADR 文件（位于 `docs/adr/`）与 `docs/adr/README.md` 索引登记。
2. **零生产代码变更**：不修改 `package.json`、`bin/`、`lib/`、`scripts/`、`README.md`、`docs/QUICKSTART.md`、`tests/`、`slimming-baseline.json`、`docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md`、`.github/`。
3. 不运行 `approve contract`（仅允许只读 `node bin/loopx-flow approve contract packaging-onboarding-e2e --prepare` 获取模板）、`release-approve`、`merge`；不自我批准、不合并、不写真实/global registry。
4. 不发明任何新 semver 版本号；不执行 `npm publish`、不创建 release tag。
5. 只操作 `JustinIanAI/loopx-workflow`；不触碰 `agent-lark-ui`、`Orca Bots`。

## D1 Standard Distributable Package

- 移除 `package.json` 的 `private: true`；增加 `bin: { "loopx-flow": "bin/loopx-flow" }`、`license`、`repository`。
- `files` 使用 runtime-only 白名单：`bin`、`lib`、`scripts`、`skills`、`templates/gitignore.template`；排除 `tests/`、`specs/`、`evals/`、`.github/`、`docs/`（npm 自动包含的 `package.json`、`README.md`、`LICENSE` 除外）。根 `.gitignore` 不进入 tarball。
- 模板化 `.gitignore` 资源路径定为 `templates/gitignore.template`；`prove-surface.js` 与 `workflow-init.sh` 统一读取该模板，不再依赖 `WORKFLOW_ROOT/.gitignore`。
- `bin/loopx-flow` 保持 755 与 `#!/usr/bin/env node`；CLI 新增 `--version`/`-v`，输出与 `package.json.version` 一致并以 0 退出；`USAGE` 版本头动态对齐 `package.json.version`，删除硬编码 `v2.0`。不修改/发明版本号。
- 验收以真实 `npm pack` + 隔离 `npm install` / `npm install -g` / `npx` 为准；本 Feature 不执行 `npm publish`。

## D2 Safe External-Repo `init`

- 删除 `scripts/workflow-init.sh` 中自动 `git add -A` 与自动 `git commit ... || true`；`init` 只写受控文件（授权配置、受控目录骨架、pre-commit hook、`.gitignore` 管理块），完成后打印显式 `git status` 与人工提交指引。
- 真实错误 fail-closed：子脚本/preflight/I/O 非零必须完整透传 stdout/stderr 诊断并使 `init` 非 0；失败不留下部分暂存/授权配置/空噪声目录；首次非 TTY 授权模式确认继续 fail-closed 且零写入。
- 默认幂等写入 `.gitignore` 管理块（稳定起止标记，覆盖 `/.loopx/` 等运行态），不覆盖用户既有规则、重复执行不重复追加；提供 `--no-gitignore` 关闭。只有确认 `.gitignore` 覆盖 `.loopx/` 后才宣称 `.loopx/tmp` 已 gitignore。
- 外部仓轻量 preflight：`package.json` 缺失或 `typecheck`/`lint`/`build`/`test` 四门禁缺失默认降级 WARN（可配置严格模式 `--strict` / `LOOPX_PREFLIGHT_STRICT=1`；`loopx-workflow` 自身保持严格），使轻量 Node/Python 仓（如 `agent-lark-ui` 场景，但不触碰该仓）干净接入；停止创建空 `bin/`、`scripts/`、`skills/` 噪声目录。
- `cmdInit` 完整透传诊断（含 preflight stdout/stderr），错误给出可操作修复命令；外部用户引导统一使用全局 `loopx-flow`，移除外部仓不存在的 `./scripts/preflight-check.sh` / `bash scripts/setup-branch-protection.sh` 默认提示。
- `init` 不切分支、不自动提交、不触碰远端；重复执行幂等。

## D3 Scoped External-Repo `pre-review` L0

- `governance-invariants-lint` 仅在目标仓是 `loopx-workflow` 源码仓自身（或显式 scoped 到 `WORKFLOW_ROOT`）时运行；判定基于真实目标树身份/路径，不“文件存在就静默跳过”。
- 外部用户仓运行 `pre-review --l0-only --json` 只执行 target-repo applicable L0，跳过仅为本仓库治理编写的节点；JSON 显式标注 `skipped`/不适用原因，不伪装为治理 PASS，零误报。
- `loopx-workflow` 自身 `governance-invariants-lint` 与既有严格判定保持不变；不改变 L1 双源门禁、receipt 与 exit code 语义。

## D4 Unified `loopx` Availability & Baseline

- 在 `lib/paths.js` 提供单一 `loopx` 可用性解析真相源（例如统一 `resolveLoopxExecutable` 语义），`capability-probe.js`、`FlowContext`（`runtime.js`）、`doctor.js` 及其它执行入口共用；删除 `FlowContext` 按 `PATH` 单独覆写 `available` 的第二套逻辑。
- 显式 `LOOPX_BIN` 无效时两端一致 fail-closed 不回退；`PATH` 与活动运行时（`CONDA_PREFIX`/`CONDA_EXE`/`VIRTUAL_ENV`/`MAMBO_ROOT_PREFIX`）给出一致可用性，消除“能力探针通过但 `feature` 静默降级本地模板”的分叉。
- 对齐 `gh` 严重级：区分“二进制缺失”与“已安装但未认证”。缺失在 `init`/`doctor`/preflight 为可操作 WARN（不阻断纯本地接入），`gh.cli` 对需要 GitHub 的命令保持 BLOCK；未认证统一 WARN 并提示 `gh auth login`。
- 兼容基线统一记录为实测 `loopx 2.3.0 / 2.4.2`（不 pin 精确版本、不推定未实测版本）；`capability-probe.js` 的 `ANCHOR`/`compatible` 为单一来源，文档与 doctor 文案引用同一基线。

## D5 User + Agent Docs Rewrite

- 重写 `README.md` 为实用 User + Agent manual：安装（全局安装/npx）、先决条件（Node >=22.22.3、git、npm、可选 `gh`/`loopx` 兼容基线）、快速开始（`loopx-flow --version`、`init`、`doctor`、`feature`、`status --next`、`pre-review --l0-only --json`）、全局 `loopx-flow` 命令面、环境变量（`LOOPX_BIN`、`LOOPX_REGISTRY`、`LOOPX_TMP_DIR` 等实际生效项）、故障排查（无 `loopx`、`gh` 未认证、preflight 警告、全局 bin PATH、`.loopx/` 运行态）。
- README 零 `./bin/loopx-flow` 调用方式、零 `docs/adr/` 链接或内部 ADR 引用（Owner 长期规则）；Agent 指引只使用全局 `loopx-flow` 与只读 JSON 投影，不指导越权自批/绕过 Gate。
- 同步重写 `docs/QUICKSTART.md`：修正 `gh` 缺失/未认证语义、`loopx` 基线、registry 语义（遵循全局 registry 真相源，不创建本地第二份 registry）、去除 `./bin/loopx-flow` 与外部仓不存在的脚本提示。
- 修复 `lib/workflows/prove-surface.js` 的 `.gitignore` 模板依赖：从随包分发的 `templates/gitignore.template` 读取，安装态 tarball 不再 ENOENT。
- 文档属 L3 层，不单独立 ADR（`REQ-DOC-TIER-1`）。

## D6 Permanent VerifyTree L0/L1 Anti-Regression

- 新增 L0 节点 `package-metadata-guard`：校验 `package.json` 的 `bin`/`files`/非 `private`、`bin/loopx-flow` 755+shebang、`npm pack --dry-run` 必含 runtime 资产（含 `templates/gitignore.template`）且零 `tests/`/`specs/`/`evals/`/`.github/` 泄漏。
- 新增 L0 节点 `user-docs-onboarding-guard`：校验 `README.md` 无 `./bin/loopx-flow`、无 `docs/adr/` 链接/引用、含安装/先决条件/故障排查章节；`docs/QUICKSTART.md` 与统一后的命令/基线一致。
- 新增 L1-Quick 节点 `packaging-and-onboarding` 及 `tests/unit/packaging-install-e2e.test.js`：`/tmp` 真实 `npm pack` → 隔离 `npm install`/`npm install -g`/`npx` → 全新外部 git 仓库 E2E，覆盖 `--help`、`--version`、`init`、`doctor`、`pre-review --l0-only --json`、有/无 fake `loopx` 时 `feature`/`status --next`、clean `git status`；所有状态隔离在 `HOME`/`LOOPX_REGISTRY`/`LOOPX_TMP_DIR` 与临时前缀并清理。
- E2E 必须在 CI Node 22 与 Node 25 四门禁任务通过；新节点遵守 VerifyTree `checker`/`input_refs`/`output_refs` 两两不相交与反向单测映射；L0 slimming 棘轮通过；不删除/弱化既有治理测试。

## D7 Delivery Slices & No Semver Invention

- **Slice 1**：D1 分发包与版本、D2 安全 `init`/轻量 preflight、D3 scoped 外部 L0、D4 统一 `loopx` 可用性与 `gh` 严重级、D5 中 `prove-surface.js` 模板修复，以及对应单测/四门禁。实现前先修订 PRD/Design 并按 `AGENTS.md` 立 Accepted ADR（或由授权人处理 Proposed ADR 命名/Active 迁移）。
- **Slice 2**：D5 用户文档重写（README/QUICKSTART）、D6 永久 VerifyTree L0/L1 节点与 `/tmp` tarball 外部仓 E2E、CI Node 22/25 验证与证据回填。
- 每片独立过 Gate2 并经 `loopx-flow merge` 合入；不发明任何新 semver 版本号；不执行 `npm publish`；Phase 0 不改生产代码/测试、不运行 `approve`（除只读 `--prepare`）或 `merge`。

## D8 ADR 命名与 Active 索引合规说明

- 仓库规范与机械校验（`lib/infra/acceptance-rules.js`、`scripts/docs-static-check.js`、`tests/unit/slimming-wave0-guardrails.test.js`、`tests/unit/adr-status-drift.test.js`）只识别 `docs/adr/NNNN-*.md`；Active 热读索引上限 12 份当前已满（12/12），真实仓库测试断言 Active 计数与 `checkAdrIndex` 结果。
- 本 Phase 0 任务明确指定 Proposed ADR 路径为带 `ADR-` 前缀的 `docs/adr/` 新文件，且禁止修改 `tests/`、`lib/`、`scripts/`。按字面新增 `NNNN-` 文件会导致 Active 变 13、`adr-status-drift`（Proposed 状态）与 `slimming-wave0-guardrails` 失败。
- 因此本 PR 按任务指定路径落盘 Proposed ADR，在 `docs/adr/README.md` 新增独立“Proposed 待决区（不计入 Active 上限 12 份）”登记；不移动既有 ADR、不修改检查器/测试/上限、不在文档中使用会触发“不存在编号”误报的字面编号引用（正文使用 “ADR 0037” 与编码锚点）。Gate1 接受时由授权人裁决 Active 名额与 `NNNN-` 迁移；此前不进入实现。

## D9 Gate 与验证纪律

- 本 Phase 0 只运行本地静态/单测验证与只读 `approve contract --prepare` 模板生成；不运行 `approve contract` 实际批准（即使 `--prepare` 也不写 contract/registry）、不运行 `release-approve`、`merge`。
- 本地结果诚实记录在 `05-evidence.md`；不伪造 LoopX change-quality 收据、Gate 通过结论或未执行测试结果。
- `04-contract.md` 在本 PR 中保持 `DRAFT`；Gate1 冻结与评论模板由授权人触发。实现 PR 仅在 Gate1 批准后启动，且遵守 `npm run verify`、dirty tree 风险控制（测试在 clean tree 上运行）。
