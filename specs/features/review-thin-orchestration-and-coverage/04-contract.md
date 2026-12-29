# Feature Contract & Tasks: review-thin-orchestration-and-coverage

- **Contract-Status**: DRAFT (Pending Approval)
- **Feature Branch**: `feature/review-thin-orchestration-and-coverage`
- **LoopX Goal**: `review-thin-orchestration-and-coverage-goal`
- **Spec Anchors**: `REQ-REVIEW-7`, `REQ-REVIEW-6`, `REQ-REVIEW-3`, `REQ-REVIEW-1`, `REQ-DOCS-DELIVERY-1`, `REQ-SLIMMING-1`, `ADR-0026`, `ADR-0034`, `ADR-0013`, `ADR-0030`, `ADR-0035`

## 1. 契约冻结 (TypeScript Interfaces & Invariants)

```typescript
export type RiskLane = 'fast_lane' | 'slow_lane' | 'all';
export type ReviewerModelFamily = 'gpt' | 'gemini' | 'claude' | 'deepseek' | 'qwen';
export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';

export interface ReviewStageTimings {
  schema_version: 'loopx_review_timings_v1';
  pr: number;
  head_oid: string;
  mode: 'prepare' | 'submit';
  diff_source: 'local_git' | 'gh_pr_diff';
  stages_ms: {
    pre_review_ms?: number;
    snapshot_ms?: number;
    diff_ms?: number;
    packet_ms?: number;
    prefilter_ms?: number;
    check_result_ms?: number;
    publish_ms?: number;
    readback_ms?: number;
    total_ms: number;
  };
}

export interface ReviewCoverageState {
  schema_version: 'loopx_review_coverage_v1';
  pr: number;
  head_oid: string;
  base_oid: string;
  /** 完整受审变更全集 U（不含已披露生成物，绝不豁免注释/README/AGENTS/skills/.github） */
  universe_units: string[];
  /** 仅限上轮已完成语义审查且文件/1-hop/base/策略均未漂移的有效复用单元 V（静态检查绝不计入 V） */
  verified_reuse_units: string[];
  /** required_units = (U - V) ∪ prior_uncovered ∪ invalidated ∪ open_findings ∪ cross_slice */
  required_units: string[];
  covered_units: string[];
  uncovered_units: string[];
  approval_gap: number;
}

export interface AnchorDriftFinding {
  file: string;
  line: number | null;
  status: 'valid' | 'anchor_gone';
  reason?: string;
}

export interface PrefilterDispatchResult {
  bound: boolean;
  status: 'ok' | 'degraded_unbound' | 'blocked';
  extension_id: 'loopx-ext-review-prefilter';
  error?: string;
}
```

### 核心不变量（Fail-Closed Invariants）

1. **Base-Trusted Profile 隔离**：`.loopx/pr-review-profile.json` 只能从可信 base ref 读取，绝不从 PR Head 或未提交工作区读取。
2. **静态不抵扣语义覆盖**：`static-pass-summary.md` 仅作防重复 lint 提示，绝不得写入 `verified_reuse_units`（`V`）。
3. **批准缺口硬禁令（全路径统一）**：`approval_gap > 0` 时，所有可发布 `APPROVE` 的语义审查路径（`--submit` 与同步 `lib/workflows/authentic-review.js`）均严禁发布 `APPROVE`（退出非 0 或按契约阻断/封顶 `REQUEST_CHANGES`）。
4. **敏感文档与注释零豁免**：`README.md`、`AGENTS.md`、`skills/**`、`.github/**` 及代码注释绝不进入 `docs_or_comment_only` 免审通道。
5. **已绑定扩展故障 Fail-Closed**：A1 协商检测到 `loopx-ext-review-prefilter` 已绑定时，调用失败/超时/非合法 JSON 必须返回 `BLOCK` 非 0，严禁静默跳过。
6. **100% 复用原生五段式**：不自造第二套审查报告模板或正则硬插章节；发布唯一准入条件仍为原生 `loopx pr-review --check-result` 返回 `ok === true`。

## 2. AC 矩阵

| AC | Story | 可核验断言（Observable Oracle） |
|---|---|---|
| `AC-S1-1` | `Story-S1` | `review --prepare` 与 `--submit` 在运行目录产出合法 `timings.json`（`schema_version: loopx_review_timings_v1`），含各阶段毫秒耗时与 `diff_source`；单次调用内同一有效期的只读 `gh pr view`/check-runs 查询严格去重，**但 `--submit` 发布前的远端 HEAD 零漂移复核必须绕过缓存重新读取远端 HEAD**（反例单测：初始快照为 A、校验期间远端推进到 B 时必须拒绝发布）。 |
| `AC-S1-2` | `Story-S1` | 本地仓库为非浅克隆（`git rev-parse --is-shallow-repository === 'false'`）、对象库存在精确 `baseOid` 与 `headRefOid`、可解析共同祖先（`git merge-base` 成功）且本地三点 `git diff` 成功时，`packet.js` 走本地 `git diff`（`diff_source === 'local_git'`）且变更文件集与 `gh pr diff` 一致；任何浅克隆（含存在较早可见共同祖先的截断合并历史）、本地缺对象、无法解析共同祖先或本地 diff 失败时一律 fail-closed 透明回退 `gh pr diff`（`diff_source === 'gh_pr_diff'`，附浅克隆截断合并历史回退 `gh_pr_diff` 专项反例单测）。 |
| `AC-S1-3` | `Story-S1` | 仅从可信 base ref 读取 `.loopx/pr-review-profile.json`；当 PR Head 篡改该文件时，生效策略仍与 base ref 一致；`.gitignore` 与 `templates/gitignore.template` 采用 `!/.loopx/` + `/.loopx/*` + `!/.loopx/pr-review-profile.json`，`lib/paths.js`（`applyGitignoreBlock`/`gitignoreCoversLoopx`）兼容旧规则与新受限例外——保留既有管理块原位不迁移非 LoopX 规则，仅当旧项目在管理块**之后**保留 `.loopx/` 或 `/.loopx/` 时在文件末尾幂等追加最小 `.loopx` 三行白名单覆写尾块，覆盖默认 `loopx-flow init`、管理块前后旧 `.loopx/` 规则升级以及管理块后用户非 LoopX 忽略例外不被覆盖三类验收；`scripts/git-hooks/pre-commit` 与 `lib/packs/loopx-workflow/tools/lint-runner.js` 路径拦截仅豁免 `.loopx/pr-review-profile.json`（保留内容凭据扫描与其他 `.loopx/*` 运行态拦截），并验证特性分支上可实际暂存、提交该配置文件且其他 `.loopx/*` 运行态仍被忽略与拦截。 |
| `AC-S1-4` | `Story-S1` | 记录 5–10 真实 PR 的 `--prepare` / `--submit` 分阶段墙钟基线数据并写入 `05-evidence.md`（不伪造数据，离线或单测场景标注真实口径）。 |
| `AC-S2-1` | `Story-S2` | `lib/review/coverage.js` 精确计算 `U`、`V`、`required_units` 与 `approval_gap`；注入静态检查通过摘要时 `V` 不增加；修改 `README.md`/`AGENTS.md`/`skills/**`/`.github/**` 或代码注释时均落入 `U` 不免审。 |
| `AC-S2-2` | `Story-S2` | 构造双 P1（A/B）反例：首轮早退发 `REQUEST_CHANGES` 并持久化 `covered_units`/`uncovered_units`；次轮仅修复 A 时，B 仍在 `required_units` 中，若未审查 B 则 `approval_gap > 0`，无论次轮走 `--submit` 还是转走同步 `review`（`lib/workflows/authentic-review.js`）均必阻断 `APPROVE`。 |
| `AC-S2-3` | `Story-S2` | `REQUEST_CHANGES` 早退在存在 `unverified` 非阻断检查时不被错误拦截，高价值阻断意见可即时发布并保留完整覆盖集尾部标记。 |
| `AC-S2-4` | `Story-S2` | `lib/review/body-format.js` 已删除针对中文标题的正则硬插代码，五段式与 trailing HTML markers 100% 复用 `loopx-core` 原生契约，全部黄金契约测试与 `npm run verify` 通过。 |
| `AC-S3-1` | `Story-S3` | `review --prepare` 执行确定性 fast-fail（L0/L1 失败即停机不装配工作包），通过时在工作包写出 `static-pass-summary.md` 并显式标注「不抵扣语义覆盖 `V`」。 |
| `AC-S3-2` | `Story-S3` | `loopx-flow review` 解析并透传 `--risk-lane {fast_lane,slow_lane,all}`、`--reviewer-model-family {gpt,gemini,claude,deepseek,qwen}` 与 `suggested_reasoning_effort` 至原生 `loopx pr-review`；空值/非法值/控制字符 fail-closed 退出码 2。 |
| `AC-S3-3` | `Story-S3` | 经 `lib/negotiation/resolver.js`（A1）按需调用外部扩展 `loopx-ext-review-prefilter`：未绑定时显式输出 `degraded_unbound` 并继续原生 `--prepare`；已绑定但扩展非 0/超时/非法输出时 fail-closed 返回 `BLOCK` 非 0。 |
| `AC-S3-4` | `Story-S3` | `review --submit` 在 `check-result` 前执行 `anchor_gone` 锚点漂移预检，准确标记已失效的文件/行锚点，并与 `approval_gap` 门禁协同工作。 |
| `AC-S4-1` | `Story-S4` | 自动化测试套件完整覆盖 Q01–Q10 中归属 Goal 2 的反例（`README.md` 不免审、双 P1 早退次轮防漏审、静态不抵扣 `V`、`anchor_gone` 检出、原生五段式与 `2.x` 参数透传、已绑定扩展故障 `BLOCK`），全部全绿。 |
| `AC-S4-2` | `Story-S4` | 完成真实 PR 配对回放验证并记录对比证据至 `05-evidence.md`；`node scripts/l0-ratchet.js` 与 clean tree `npm run verify` 全绿。 |
| `AC-S4-3` | `Story-S4` | `S1`–`S4` 全部合入后，通过 `loopx-flow close review-thin-orchestration-and-coverage` 核验全部 8 项终验条件并归档胶囊。 |

## 3. Scope

- **In scope**：
  - `lib/review/**`（`host-delegation.js`、`packet.js`、`body-format.js`、`result-normalizer.js` 及新增纯模块 `lib/review/coverage.js` 等）
  - `lib/workflows/review.js`、`lib/workflows/authentic-review.js`、`lib/paths.js`
  - `scripts/git-hooks/pre-commit`、`lib/packs/loopx-workflow/tools/lint-runner.js`
  - `.gitignore`、`templates/gitignore.template`
  - `slimming-baseline.json`（按 `REQ-SLIMMING-1` 有界写权，仅登记/调整本 Feature 实改模块精确行）
  - `tests/unit/**`、`tests/fixtures/**`（审查薄编排、覆盖集与 Q01–Q10 反例单测）
  - `specs/features/review-thin-orchestration-and-coverage/**`
  - `docs/adr/0026-review-governance.md`、`docs/adr/0034-acceptable-tree-and-thin-review-adapter.md`、`docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md`
- **Out of scope**：
  - Goal 3 写域：`lib/workflows/quality-ingest.js`、`lib/domain/verify-tree.js`、`lib/infra/acceptance-rules.js`、`lib/workflows/doctor.js`、`lib/workflows/merge.js`、`lib/workflows/evidence-builder.js`
  - Goal 4 写域：沙箱 V2（`runDir/repo`）、独立 `adversary` 视角、`run-ocr.sh` 退役
  - Goal 5 外部仓：`loopx-ext-review-prefilter` 本体实现（主仓只通过 A1 协议调用）
  - 路线图否决项 R1–R4（不建 6-Stage 框架、不硬编码私有仓/Lark/模型 ID、不免审敏感文档/注释、不新立 ADR 编号）
- **Allowed Write Scope**: `lib/review/**`, `lib/workflows/review.js`, `lib/workflows/authentic-review.js`, `lib/paths.js`, `scripts/git-hooks/pre-commit`, `lib/packs/loopx-workflow/tools/lint-runner.js`, `.gitignore`, `templates/gitignore.template`, `slimming-baseline.json`, `tests/unit/**`, `tests/fixtures/**`, `specs/features/review-thin-orchestration-and-coverage/**`, `docs/adr/0026-review-governance.md`, `docs/adr/0034-acceptable-tree-and-thin-review-adapter.md`, `docs/prd/loopx-workflow.md`, `docs/design/loopx-workflow-design.md`

## 4. 五维 Verification Plan

- **Surface**：`./bin/loopx-flow review --help` 与新增透传参数（`--risk-lane`、`--reviewer-model-family`）及退出码契约（非法参数 exit 2）一致；`./bin/loopx-flow doctor` 全绿。
- **Run**：`npm run verify`（`typecheck` + `lint` + `build` + `test:unit`）+ 覆盖 `Story-S1`～`Story-S4` 与 Q01–Q10 反例的 hermetic 单元测试与故障注入（含扩展故障 `BLOCK`、PR Head 篡改 profile、双 P1 早退次轮防漏审）。
- **Drive**：隔离 `LOOPX_TMP_DIR` 下运行真实 `loopx pr-review` CLI 金丝雀与 5–10 PR 配对回放，验证 `timings.json`、本地可信 diff 与原生 `check-result ok === true`。
- **Observe**：`05-evidence.md` 记录六状态与真实命令输出、`timings.json` 基线对比表及 `l0-ratchet.js` 双账本（主仓实测行数变化）。
- **Isolate**：除白名单 `!.loopx/pr-review-profile.json` 外，`.loopx/` 运行态与 `timings.json` 严禁入 Git；不污染主 checkout `~/.loopx/registry.global.json`；与 Goal 3 写域 100% 零交集。

## 5. 依赖顺序 (Dependency Order)

`Story-S1` → `Story-S2` → `Story-S3` → `Story-S4`

## 6. 任务清单 (Tasks)

- [x] 【✓】t1: 阶段 1 架构决策落实（`01-decisions.md` + `ADR-0026`/`ADR-0034` 修订）
- [x] 【✓】t2: 阶段 2 精益 PRD 与承重假设证伪矩阵（`02-prd.md` + `docs/prd/loopx-workflow.md` `REQ-REVIEW-7`）
- [x] 【✓】t3: 阶段 3 四切片 Story 拆解（`03-stories.md` + `docs/design/loopx-workflow-design.md` §8.5）
- [x] 【✓】t4: 阶段 4 契约冻结（`04-contract.md`：TypeScript 契约 / AC 矩阵 / 正交写范围 / 五维验证计划 / 依赖顺序）与 Gate1 `--prepare`
- [ ] 【 】t5: 阶段 5 `Story-S1` 切片 PR（墙钟基线打点 + 请求去重 & 本地可信 diff + base-trusted `.loopx/pr-review-profile.json`）
- [ ] 【 】t6: 阶段 5 `Story-S2` 切片 PR（`U − V` 语义覆盖集 + `REQUEST_CHANGES` 早退保真 + 清理 `body-format.js` 正则硬插）
- [ ] 【 】t7: 阶段 5 `Story-S3` 切片 PR（`--prepare` fast-fail + `static-pass-summary.md` + 原生参数透传 + A1 扩展调用 + `--submit` `anchor_gone` 预检）
- [ ] 【 】t8: 阶段 6/7 `Story-S4` 切片 PR（Q01–Q10 反例 + 真实 PR 配对回放）与 `loopx-flow close review-thin-orchestration-and-coverage` 终验
