# Architecture Decisions: review-thin-orchestration-and-coverage

- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-12-29 06:32:40)
- **Feature**: `review-thin-orchestration-and-coverage`
- **LoopX Goal**: `review-thin-orchestration-and-coverage-goal`
- **关联产品 ADR**: [ADR-0026](../../../docs/adr/0026-review-governance.md)（r4 Proposed Amendment）、[ADR-0034](../../../docs/adr/0034-acceptable-tree-and-thin-review-adapter.md)（Wave 2 Proposed Amendment）、[ADR-0013](../../../docs/adr/0013-align-review-architecture-with-loopx-philosophy.md)、[ADR-0030](../../../docs/adr/0030-feature-object-model-and-multi-pr-delivery.md)、[ADR-0035](../../../docs/adr/0035-slimming-guardrails-and-retirement.md)

> 本文件仅记录 Goal 2 胶囊的实现层取舍，不另立产品级 ADR（严守 Active ADR `≤12` 护栏，产品行为变更已直接修订 `ADR-0026`、`ADR-0034`、`docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md`）。

## D1. 墙钟基线、请求去重与可信本地 Diff（S1）

- **选择**：
  1. 在 `lib/review/host-delegation.js` 与 `lib/workflows/review.js` 中为单次 `--prepare` / `--submit` 调用注入轻量的请求级上下文缓存（仅限同一有效期内的只读等价查询，缓存同一 PR 的初始 `gh pr view` 快照与精确 HEAD check-runs），避免同一命令生命周期内重复请求 GitHub API；**显式豁免 `--submit` 发布前的远端 HEAD 零漂移复核（必须绕过缓存重新读取远端 HEAD）**，防止校验期间新推提交被缓存遮蔽。
  2. 在 `lib/review/packet.js` 中增加可信本地 `git diff` 路径：仅当本地仓库为非浅克隆（`git rev-parse --is-shallow-repository === 'false'`）、`git rev-parse --verify <baseOid>^{commit}` 与 `<headRefOid>^{commit}` 均在本地对象库存在且精确匹配、**且 `git merge-base <baseOid> <headRefOid>` 可解析共同祖先、且 `git diff --no-ext-diff <baseOid>...<headRefOid>` 成功执行**时走本地 diff（`diff_source === 'local_git'`）；任何浅克隆（防止截断历史误算较早共同祖先导致漏审）、缺失任一提交对象、无法解析共同祖先或本地 diff 失败时一律 fail-closed 透明回退 `gh pr diff`（`diff_source === 'gh_pr_diff'`）。
  3. 仅通过 `git show <trustedBaseRef>:.loopx/pr-review-profile.json` 读取 base-trusted 审查配置文件，**严禁**从不受信任的 PR Head 或未提交工作树读取策略配置；同步将 `.gitignore`（原 `.loopx/`）与 `templates/gitignore.template`（原 `/.loopx/`）调整为 `!/.loopx/` + `/.loopx/*` + `!/.loopx/pr-review-profile.json`（先显式放行根目录遍历再忽略其下运行态子项并仅放行配置文件），并同步适配 `lib/paths.js`（`applyGitignoreBlock` / `gitignoreCoversLoopx` 兼容旧规则与新受限例外；保留既有管理块原位不迁移非 LoopX 规则，仅当旧项目在管理块**之后**存在 `.loopx/` 或 `/.loopx/` 时在文件末尾幂等追加最小 `.loopx` 白名单覆写尾块 `!/.loopx/` + `/.loopx/*` + `!/.loopx/pr-review-profile.json`，避免覆盖用户在管理块之后定义的非 LoopX 忽略例外）、`scripts/git-hooks/pre-commit` 与 `lib/packs/loopx-workflow/tools/lint-runner.js`（路径拦截仅豁免 `.loopx/pr-review-profile.json`，保留内容凭据扫描与其他 `.loopx/*` 运行态拦截），确保新配置文件可在特性分支正常暂存、提交并过 L0 门禁交付到可信 base。
  4. 分阶段墙钟耗时统一写入运行目录 `.loopx/tmp/review-pr<pr>-<head10>/timings.json`，用于 5–10 真实 PR 基线对比。
- **否决**：直接读工作区 `.loopx/pr-review-profile.json`（PR Head 可篡改策略绕过审查）；无校验直接取本地 `HEAD` diff（本地分支可能落后或偏离 PR 精确 `headRefOid`）。

## D2. `U − V` 语义覆盖集与 `REQUEST_CHANGES` 早退保真（S2）

- **选择**：
  1. 将覆盖集计算收口为纯确定性模块 `lib/review/coverage.js`（零外部写入、可独立单测）。
  2. 严格区分**静态检查摘要**（`static-pass-summary.md`）与**语义审查覆盖集 `V`**：静态检查通过只用于提示模型免做重复 lint/格式扫描，**绝不计入 `V`**；`V` 仅包含上轮已完成语义审查且本轮对应文件、1-hop 依赖、base commit、审查策略均未漂移的有效单元。
  3. 计算 `required_units = (U − V) ∪ prior_uncovered_applicable ∪ invalidated_units ∪ open_findings_units ∪ cross_slice_checks`；**所有可发布 `APPROVE` 的语义审查路径**（包括 `--submit` 与同步 `lib/workflows/authentic-review.js`）共享同一覆盖校验，只要 `approval_gap = |required_units \ covered_this_round| > 0` 即拒绝 `APPROVE`（fail-closed 或封顶为 `REQUEST_CHANGES`）。
  4. 首轮发现高价值 P0/P1 时允许 `REQUEST_CHANGES` 早退，但必须在尾部结构化标记中持久化本轮 `covered_units` 与 `uncovered_units`，次轮自动合并进 `required_units`，确保双 P1（A/B）首轮早退、次轮仅修 A 时仍必检出 B。
- **否决**：将静态 lint/测试通过视为已覆盖 `V`（违反安全边界，导致全仓语义审查被静默跳过）；早退时不落未审清单（导致次轮失忆漏审）。

## D3. 100% 复用 `loopx-core` 五段式与尾部 HTML Markers（S2）

- **选择**：
  - 清理 `lib/review/body-format.js` 中对中文标题的正则硬插块（如 `/(^|\n)(#+\s*动机[\s\S]*?)(?=\n#+\s*改动思路)/` 与基于标题字符串拼接的脆弱插入逻辑），保留纯确定性元数据头/尾包装与原生 `check-result` 唯一裁决。
  - 五段式章节完整性与正文契约 100% 交由 `loopx-core` 原生 `review_template` 与 `pr-review --check-result` 校验，不维护第二套格式解析器。
- **否决**：继续在 `body-format.js` 叠加正则补丁以修补模型漏段（脆弱且与上游 `review_template` 演进冲突）。

## D4. 三处薄切口、原生参数透传与 A1 扩展调度（S3）

- **选择**：
  1. **切口 1（`review --prepare`）**：基于 `pre-review-check` 的确定性结果执行 fast-fail，并写出 `static-pass-summary.md` 到工作包目录；**不修改** `lib/workflows/pre-review-check.js` 以保持与 Goal 3 写域 100% 正交。
  2. **切口 2（原生参数透传 + A1 扩展调用）**：在 `lib/workflows/review.js` 的 `parseReviewArgs` 与 `lib/review/packet.js` 中透传 `loopx pr-review` 原生支持的 `--risk-lane {fast_lane,slow_lane,all}`、`--reviewer-model-family {gpt,gemini,claude,deepseek,qwen}` 及 `suggested_reasoning_effort`（非法值 fail-closed 退出码 2）；通过 `lib/negotiation/resolver.js`（A1）探测外部扩展 `loopx-ext-review-prefilter`，若已绑定且调用失败则 fail-closed `BLOCK`，若未绑定则显式披露降级并继续走本地确定性工作包路径。
  3. **切口 3（`review --submit`）**：在调用 `pr-review --check-result` 之前执行 `anchor_gone` 锚点漂移预检（核对 findings/carryover 引用的文件路径与行范围是否在当前 PR diff/head 中仍有效）与 `approval_gap` 门禁。
- **否决**：在 `loopx-workflow` 内建 6-Stage 重型审查框架或自研模型调度器（R1）；硬编码私有仓名、Lark 通知或固定模型 ID（R2）；在 `docs_or_comment_only` 中跳过代码注释/`README.md`/`AGENTS.md`/`skills/**`/`.github/**`（R3）。

## D5. 写域正交与 L0 精简棘轮自律

- **写域正交**：Goal 2 仅触碰 `lib/review/**`、`lib/workflows/review.js`、`lib/workflows/authentic-review.js`、`lib/paths.js`、`scripts/git-hooks/pre-commit`、`lib/packs/loopx-workflow/tools/lint-runner.js`、`.gitignore`、`templates/gitignore.template`、对应测试与 `slimming-baseline.json` 中本切片实改行；不触碰 Goal 3 写域（`lib/workflows/quality-ingest.js`、`lib/domain/verify-tree.js`、`lib/infra/acceptance-rules.js`、`lib/workflows/doctor.js`、`lib/workflows/merge.js`、`lib/workflows/evidence-builder.js`），确保 Wave 2 双轨零冲突并行。
- **L0 棘轮自律**：遵循 `REQ-SLIMMING-1`，新增纯逻辑模块（如 `lib/review/coverage.js`）按实测值零余量登记，同时在 S2 清理 `body-format.js` 正则硬插并在 S1–S4 严控净行数与函数增长，保证每切片 `npm run verify` 与 `node scripts/l0-ratchet.js` 全绿。
