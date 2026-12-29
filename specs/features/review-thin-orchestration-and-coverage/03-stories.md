# User Stories & Sizing: review-thin-orchestration-and-coverage

- **Feature**: `review-thin-orchestration-and-coverage`
- **LoopX Goal**: `review-thin-orchestration-and-coverage-goal`
- **交付模式**: 多 PR 顺序切片（`Story-S1` → `Story-S2` → `Story-S3` → `Story-S4`），共享同一 Feature Goal，每片独立 Gate2，全部合入后由 `loopx-flow close` 终验。每条 Story 均在 `04-contract.md` 的 AC 矩阵中对应可观察验收标准（AC）。

---

## Story-S1: 墙钟基线打点、请求去重、可信本地 Diff 与 Base 可信配置面

- **目标**：为 `--prepare` / `--submit` 建立分阶段墙钟基线（5–10 PR），消除单次调用内的冗余 GitHub API 请求，优先使用经精确 SHA 核验的本地 `git diff`，并安全接入 base-trusted `.loopx/pr-review-profile.json`。
- **关键改动面**：
  - `lib/review/host-delegation.js`、`lib/workflows/review.js`：引入同一有效期内的请求级只读 snapshot / check-runs 缓存（显式豁免 `--submit` 发布前的远端 HEAD 零漂移独立复核）与 `timings.json` 分阶段打点。
  - `lib/review/packet.js`：增加本地可信 `git diff`（核验非浅克隆 `is-shallow-repository === false`、`baseOid` 与 `headRefOid` 存在、`git merge-base` 可解析共同祖先且本地三点 diff 成功时走 `local_git`；任何浅克隆、缺对象、无共同祖先或本地 diff 失败一律 fail-closed 透明回退 `gh pr diff`）及 base-trusted `.loopx/pr-review-profile.json` 读取器（仅读 `origin/<baseRef>`，拒绝 PR Head）。
  - `.gitignore`、`templates/gitignore.template`、`lib/paths.js`、`scripts/git-hooks/pre-commit`、`lib/packs/loopx-workflow/tools/lint-runner.js`：调整为 `!/.loopx/` + `/.loopx/*` + `!/.loopx/pr-review-profile.json`（先放行根目录遍历以兼容旧项目管理块外既有 `.loopx/`），同步适配 `init` 模板校验与 `gitignoreCoversLoopx`（兼容旧规则与新受限例外），并在提交钩子与 L0 跟踪面守卫中仅豁免 `.loopx/pr-review-profile.json` 路径（保留内容扫描与其他 `.loopx/*` 拦截）。
- **关联 AC**: `AC-S1-1`、`AC-S1-2`、`AC-S1-3`、`AC-S1-4`

---

## Story-S2: `U − V` 语义覆盖集追踪、`REQUEST_CHANGES` 早退保真与模板纯净复用

- **目标**：引入确定性 `U − V` 语义覆盖集计算与批准缺口门禁，保障早退复审零漏审，并清理 `body-format.js` 中文标题正则硬插以 100% 复用 `loopx-core` 原生五段式模板与 trailing HTML markers。
- **关键改动面**：
  - `lib/review/coverage.js`（新增纯模块）：实现 `U`、`V`（静态检查不抵扣 `V`）、`required_units`、`approval_gap` 计算与尾部结构化标记序列化/解析。
  - `lib/review/host-delegation.js`、`lib/workflows/authentic-review.js`：在 `--prepare` 输出覆盖集工作项清单；在**所有可发布 `APPROVE` 的语义审查路径**（`--submit` 与同步 `authentic-review.js`）共享同一覆盖校验，强制 `approval_gap === 0` 方可 `APPROVE`，并在 `REQUEST_CHANGES` 早退时持久化 `covered_units` / `uncovered_units`。
  - `lib/review/body-format.js`：delete-first 清理对中文标题的正则硬插，对齐 `loopx-core` 原生五段式与 trailing HTML markers。
- **关联 AC**: `AC-S2-1`、`AC-S2-2`、`AC-S2-3`、`AC-S2-4`

---

## Story-S3: 三薄切口落地（`--prepare` Fast-Fail / 原生参数透传 + A1 扩展 / `--submit` 锚点漂移预检）

- **目标**：落地路线图 §2.3 定义的编排壳三处薄切口——`--prepare` 确定性 fast-fail 与 `static-pass-summary.md`、透传 `loopx-core` 原生 `--risk-lane` / `--reviewer-model-family` / `suggested_reasoning_effort` 并按 A1 协商调用外部扩展 `loopx-ext-review-prefilter`、`--submit` 锚点漂移（`anchor_gone`）预检。
- **关键改动面**：
  - `lib/workflows/review.js`：扩展 `parseReviewArgs` 与帮助文案，透传 `--risk-lane`、`--reviewer-model-family` 与 `suggested_reasoning_effort`（非法值 fail-closed 退出码 2）。
  - `lib/review/host-delegation.js`、`lib/review/packet.js`：`--prepare` 产出 `static-pass-summary.md` 并经 `lib/negotiation/resolver.js` 按 A1 协商调用 `loopx-ext-review-prefilter`（已绑定扩展故障 fail-closed `BLOCK`）；`--submit` 执行 `anchor_gone` 锚点漂移预检。
- **关联 AC**: `AC-S3-1`、`AC-S3-2`、`AC-S3-3`、`AC-S3-4`

---

## Story-S4: Q01–Q10 自动化反例套件、真实 PR 配对回放与 Feature 终验关闭

- **目标**：补全覆盖路线图 Q01–Q10 反例矩阵的自动化单测与真实 PR 配对回放验收（零 P0/P1 漏审、零错批、墙钟基线实测对比），聚合证据并完成 `loopx-flow close review-thin-orchestration-and-coverage`。
- **关键改动面**：
  - `tests/unit/review/**`、`tests/fixtures/review/**`：Q01–Q10 反例回归与真实 PR 配对回放验证套件。
  - `specs/features/review-thin-orchestration-and-coverage/05-evidence.md`：汇总 S1–S4 实测墙钟、L0 棘轮前后对比与验收证据。
- **关联 AC**: `AC-S4-1`、`AC-S4-2`、`AC-S4-3`
