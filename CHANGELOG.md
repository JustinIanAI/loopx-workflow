# Changelog

本文件记录 LoopX 应用编排层的对外交付。格式参考 Keep a Changelog，版本号遵循语义化版本。

## [1.1.0] - 2026-12-13

V1.1.0 的唯一主线是「治理与顺滑合入」：把 `v1.0.0` 遗留的 Gate2 fail-open、命名漂移与 ADR 状态漂移一次性收口。全部改动以默认关闭（byte-identical off）为前提，开启后 fail-closed 覆盖所有可解析 Goal 的 PR；本版不新增任何未在 `docs/adr` 落档的治理规则。

### 治理

- **`ADR-0022` 合入前核验 change-quality 严格收据（PR #202，合并提交 `26b29156442742fca2479c7ecb3e7c55b6787898`）**：新增 `merge_require_quality_receipt`，默认关闭时逐字节回退；开启后统一覆盖 Feature 与 Issue R1/R2 全部可解析 Goal 的 PR，要求 `ok=true`、`status=valid`、收据与 head 绑定、`base_commit` 一致，封死 `v1.0.0` 唯一的 Gate2 fail-open。同步以结构化 `ADR_CHECK` 计划替代字符串协议（短 ADR ID 对 `docs/adr` 与 PR diff 做唯一匹配，消除 404），并支持标准英文 verdict 尾注且保持 fail-closed；落地 `REQ-QUALITY-4` / `REQ-ADR-REF-1` / `REQ-REVIEW-VERDICT-1`（supersedes #113，Refs #126）。
- **`ADR-0021` Gate2 授权复用 `gate2_rebind=patch_id`（PR #203，合并提交 `4e069972fef110675e22d11e13d56a52794223a3`）**：默认关闭时逐字节回退；开启后仅当 `signedHead` 是祖先、`signedHead..HEAD` 的首父链无新增非合并提交、每个合并提交的非第一父 `p2..pn` 全为目标 base 的祖先，且 post-image blob OID 与 `git patch-id --verbatim` 双指纹一致时复用既有 Gate2 授权；rebase、force-push、改码、`contract_sha` 或纪元漂移一律 fail-closed，12 项安全对抗零 fail-open。
- **`ADR-0020` 授权模式切换与纪元失效（PR #203）**：新增 `loopx-flow config set authorization-mode <single_owner|independent>`，显式确认 + 原子写保留其余配置；轮换 `authorization_mode_epoch` 使旧的 Gate1/Gate2/`adr-accepted` 立即失效，且切回原模式不复活旧授权；无纪元存量仓库保持 100% 兼容（Refs #126、#81，supersedes #110、#99）。
- **ADR 状态收口（PR #203）**：一次性将 `0017` / `0024` / `0025` / `0026` 置为 `Accepted`，连同本轮 `0020` / `0021` / `0022`，全仓 `doctor` 达到 0 条 ADR 漂移。

### 架构

- **`AcceptableTree → AcceptanceTree` 命名对齐（PR #201，合并提交 `f791486ea2951d99a8fef7c531d75205daffea39`）**：ADR-0034 内核迁移到 `lib/domain/acceptance-tree.js`，`lib/domain/acceptable-tree.js` 保留为薄兼容重导出（含 legacy 别名），历史导入不破；运行时收据目录与 JSON 收据字段不变。
- **新增 `merge-and-gate2` L1-Quick 节点（PR #201）**：覆盖 `merge.js` / `auth-gate.js` / `approve.js`，改动这些文件自动选中其 Gate2/补偿单测；`adr-0020/0021/0022` 通过存在性过滤的 glob 扩展，消灭「改 `merge.js` 选中 0 单测」倒挂。
- **`doctor` ADR 状态漂移 WARN（PR #201，Issue #148 AC-3）**：扫描 `docs/adr/NNNN-*.md`，对已合入但状态非 `Accepted`/`Superseded` 的 ADR 输出可见 WARN，且不改变 exit 0。

### 修复

- **`verdictFromBody` 尾注识别**：接受标准英文 verdict 尾注，PR #203 Round 2 实战中无需补 `review-summary` 即通过（PR #202）。

### 版本

- `package.json` 与 `package-lock.json` 版本由 `1.0.0` 升为 `1.1.0`，仅改两处版本字段，依赖解析不变；`tests/unit/fail-closed-hardening.test.js` 的版本断言同步至 `1.1.0`。
- 本次发版 PR（`release/v1.1.0-prep`）仅含版本与文档，**不包含任何新 ADR 变更**；Gate2 签批、Tag 与 GitHub Release 由 Owner 执行，本 PR 不自批、不合并、不打 Tag、不发 Release。
- 已关闭 `v1.1.0` 治理议题：#81、#126、#148、#122。

### 后续版本边界

- **V1.1.1**（紧接本版单独立项）：打通 `close` 自动归档，并清理 13 个历史胶囊。
- **V1.2**：30 秒可读证据与精准复审闭环。
- **V1.3+**：待 LoopX 底座成熟后再对齐重型双树。

## [1.0.0] - 2026-12-12

V1.0.0 是 LoopX 应用编排层的首个正式版本：纯 Node L0 编排引擎取代全部 Shell 工作流，审查与门禁改为投影同一 HEAD 的收据，`AcceptableTree` 分层验证与薄宿主 Review 适配器落地，版本号统一为 `1.0.0`。

### 架构

- 纯 Node L0 编排引擎落地，Shell 工作流全面退役；`bin/loopx-flow` 统一走 `lib/workflows/*`，`lib/cli.js` 退役，`lib/paths.sh`（293 行）仅保留给残余 shell 门禁（`scripts/preflight-check.sh`、`scripts/run-ocr-audit.sh`、`scripts/workflow-init.sh` 仍 `source` 它），不再新增 shell 工作流（#189）。
- `ADR-0034` 架构落地：退役 Git 入库的 `cli-surface-proof.{json,md}`，改由 CI `Proof Freshness` 现场验证；新增纯函数 `lib/domain/acceptable-tree.js` 的 `AcceptableTree` L0/L1 门禁与同 HEAD 门禁收据缓存；`check` 并行执行 typecheck/lint/build 并短路 test；`doctor` 热路径通过指纹缓存降到 1.5s 以内（#194）。
- 薄宿主 Review 适配器 `--prepare / --submit` 与双模式 L2 落地；`authentic-review.js` 由 `6558a08` 的 2984 行降到 `ceb9913`（#196 合入提交）的 553 行，状态/锁/抢救/prompt/body/cache/模型子进程/packet 下沉 `lib/review/*`，`module.exports` 保持 100% 向后兼容；补齐 submit 读回、远端 HEAD fail-closed、normalizer 与 LoopX 2.4.2 对齐等 4 项可靠性加固（#196）。

### 性能

- 单测提速与并发分桶基建：静态只读分发器与 sidecar、APFS copy-on-write 沙箱、内容指纹 sidecar、按 AcceptableTree surface 选择单测（`--tier quick --from-git-diff`）、`verification-harness` 与其余单测并行分桶（#190）。

### 修复

- `gh.js` 分支名回落快照补全 `number,url`，解除 Gate1 「没有可读的 PR」误阻断（#195）。
- `pr create` 读回既有 open PR 并幂等返回 0；`release-approve` 按 PR diff 推断 `adr-accepted:` 行，不再强制要求 `loopx-impact` marker（#191）。
- `loopx-review-findings` 解析加固：字符串感知的花括号边界扫描、重复键（含 `\uXXXX` 等价与嵌套）fail-closed、注释定界符编码与回写自校验（#192）。
- 能力探针 `choices` 归属改为「同一 usage 段落」，修复 80 列折行 help 导致的误判（Closes #84，#197）。
- `feature-closeout` 与 `status --next` 共享 `isTodoTerminal` 谓词，统一 Todo 终态口径并去除共享文档漂移（#199）。
- 测试 Hermetic 隔离收口：runner 子进程注入临时 `HOME / LOOPX_REGISTRY / LOOPX_RUNTIME_ROOT / LOOPX_TMP_DIR`，根治 `gates-hardening.test.js` 沙箱化 flake（#198）。

### 治理

- `ADR-0027`（linked worktree 绑定 canonical 项目 registry）状态置为 `Accepted`，随本版本发版 PR 提请 Owner 在 Gate2 以 `adr-accepted:` 正式签批（Refs #148：覆盖 AC-1/AC-2；AC-3「ADR 已合入但状态仍非 Accepted」的漂移告警检查尚未实现，留待 V1.1+ 在 Issue #148 继续跟进，本 PR 不关闭该 Issue）。
- 项目版本号由 `2.0.0` 统一为 `1.0.0`（`package.json` 与 `package-lock.json` 同步，依赖解析不变）。
- 本次发版准备由 PR #200 承载：版本统一、ADR-0027 状态翻转与 `CHANGELOG.md` / `docs/releases/v1.0.0.md` 的实证取证；该 PR 自身在 Round 1 审查后完成行数口径与 Issue 关闭范围校准。
- 历史胶囊 `specs/features/fail-closed-hardening/01-decisions.md` 与 `03-stories.md` 记录的是 ADR-005 时期「升级至 `2.0.0`」目标；本版按 Owner 2026-12-10 决定统一为 `1.0.0`，历史胶囊保留原文，以本 CHANGELOG 与 Release Notes 为最新版本口径（supersedes），不回写历史记录。
