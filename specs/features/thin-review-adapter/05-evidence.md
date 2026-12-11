# Evidence: thin-review-adapter

> 本文件记录实现与验证的实际命令与观测结果（2026-12-11，worktree `kr4-wave1b-thin-review-adapter`）。

## TDD / 单测

- [x] `tests/unit/review-result-normalizer.test.js` — 16 pass（含 P2-5 五条边界）
- [x] `tests/unit/review-host-delegation.test.js` — 24 pass（含 P2-3 / P2-4 / P2-7 / P3-9 与 Round 2 P1/P3）
- [x] `tests/unit/review-goal-id-precedence.test.js` — 3 pass（Round 2 P2：显式 `--goal-id` > `loopx-meta` > 分支推导）
- [x] `tests/unit/review-bundled-runner.test.js` — 11 pass
- [x] `tests/unit/review-thin-adapter-wiring.test.js` — 4 pass（生产入口接线 + `<=600` 行 + 向后兼容）
- [x] `tests/unit/review-salvage-disclosure.test.js` — 6 pass（移植 #193@ef2316b）
- [x] `tests/unit/review-pipeline-stage-state.test.js` — 29 pass（owner.lock / 跨进程预算 / 收据）
- [x] `tests/unit/review-anchor-head.test.js` — 16 pass（收据投影 API 更新为 `{projected, source_file}`）
- [x] `tests/unit/review-retry-budget.test.js` — 4 pass（总预算按剩余额度裁剪）

定向合计：新增/修改套件全部通过（result-normalizer 16、host-delegation 24、goal-id precedence 3、bundled-runner 11、wiring 4）。全量：**1033 tests / 1032 pass / 0 fail / 1 skipped**（skipped 为“真实项目 registry 只读审计”：project registry 未 bootstrap 时按设计跳过）。

## 全量门禁

```bash
npm run typecheck && npm run lint && npm run build && npm run test
```

- `typecheck` → exit 0（`tsc --noEmit` 无输出）
- `lint` → exit 0（9/9 PASS，含 Agent 指令零漂移与分层架构边界）
- `build` → exit 0（构建产物与 CLI 入口完整性 100%）
- `test` → exit 0；全量 1033 tests / 0 fail（1 skipped: “真实项目 registry 只读审计”，project registry 未 bootstrap 时按设计跳过）

## 实时 Proof 与零残留

```bash
node scripts/prove-freshness.js --verify-live
git ls-files 'specs/**/cli-surface-proof.*'
git status --short
```

- `[FRESH-LIVE] live cli-surface Proof passed: feature=verification-harness head=20dffd7038d6 steps=5`，exit 0
  （实测于代码提交 `20dffd7`；其后仅 docs(evidence) 文档提交，不触碰 CLI 表面）
- `git ls-files 'specs/**/cli-surface-proof.*'` → 0 行
- `git status --short` → 0 行（提交后）

## Gate 模板探针（不签批）

```bash
./bin/loopx-flow approve contract thin-review-adapter --prepare
./bin/loopx-flow release-approve <PR> --prepare
```

（结果见交付报告；仅打印模板，不触发 Gate1/Gate2，不自批。）

## Round 1 复审修复（Codex P1/P2/P3）

- **P1-1/P1-2（薄编排器 + 真实调用）**：`authentic-review.js` 553 行；`main()` require 并调用
  `bundled-runner`（`planBundles`/`runBundledScan`/`microRepairLoop`）、`result-normalizer`
  （`normalizeResult`/`precheckResult`）、`host-delegation`（`publishReviewComment`）与 `native-check`。
  集成守卫：`tests/unit/review-thin-adapter-wiring.test.js`。
- **P2-3**：`--submit` Readback 缺 dep / 空体 / 缺 marker → `ok:false`，不写缓存（回归用例 2 条）。
- **P2-4**：`--submit` 远端 HEAD 失败/空 → `head_drift` fail-closed，不发布（回归用例 1 条）。
- **P2-5**：归一化/预检对齐 loopx 2.4.2 五条边界（见 `review-result-normalizer.test.js`）。
- **P2-6**：ADR-0034 / design / contract / 01-decisions 的端到端 `<2s` 承诺改为
  “本地确定性装配 `<2s`，端到端通常 5–30s，零 LLM 子进程”。
- **P2-7**：surface 归类改为**最长前缀**；`review.js` 只用 `L1-Quick` 表面；
  `lib/review/*` → `review-adapter`（回归用例 1 条）。
- **P3-8**：`owner.lock.reclaim.lock` 崩溃自愈（死 PID / >10s 宽限）；活进程持有回收权仍严格退回（回归用例 2 条）。
- **P3-9**：Upsert 检索统一 `gh api --paginate --slurp`（回归用例 1 条）。
- **P3-10**：`--prepare` + `--dry-run` 组合 fail-closed；packet 错误摘要保留 4000 字符根因。
- **P3-11**：ADR `isGitTrackedPath` 措辞改为 `git ls-files --error-unmatch`（Git 索引成员资格）；
  `skills/code-review/SKILL.md` 明确禁止在 Agent 会话内嵌套 `codex`/`claude` 子进程。

## Round 2 复审修复（Codex `#issuecomment-7622767769`：1×P1 + 1×P2 + 1×P3）

- **P1（create 路径解析 `commentId`）**：首次创建改走
  `gh api -X POST repos/<owner>/<repo>/issues/<pr>/comments -F body=@-`（原生 JSON `{id, html_url}`），
  并兼容 `gh pr comment` 纯 URL 的 `#issuecomment-(\d+)`；两者都拿不到 id 时按 marker
  `gh api --paginate --slurp` 回查，**绝不再发一次 POST**。首次 `--submit` 单趟完成
  `create → Readback ok=true → cache written`。
  回归 4 条（`review-host-delegation.test.js`）：`gh api` JSON、`gh pr comment` URL 兼容、
  marker 兜底回查、真实 create/readback 底座下的单趟提交。
- **P2（显式 `--goal-id` 优先）**：`review.js` 抽出 `resolveGoalId`，两条审查路径统一为
  **显式 CLI `--goal-id` > PR 正文 `loopx-meta.goal_id` > 分支推导**；显式值不再被正文覆盖。
  回归 3 条（`review-goal-id-precedence.test.js`；其中“显式覆盖 meta”对旧逻辑先红后绿）。
- **P3（`--prepare` 去重 `gh pr diff`）**：`partitionPrDiffEvidence` 只复用指向**同一 PR** 的纯
  `gh pr diff`（裸命令 / `--patch`）；`--name-only`、`--stat`、其他 PR 或其他 repo 一律保留原命令。
  复用证据写入 `evidence-output.md` 并在 `--prepare` 结果中披露 `reused_evidence_commands`。
  回归 2 条：命令归类 + prepare 只拉取一次 diff 且 `runEvidence` 不再收到重复命令。
- 测试替身同步覆盖新 create 调用面：`review-pipeline-throttle`、`authentic-review-pipeline`、
  `delivery-review-merge-lock`（mock `gh api -X POST .../comments` 读取 stdin 正文）。

## Round 3 复审修复（Codex `#issuecomment-7624407707`：1×P1 + 1×P2 + 1×P3）

- **P1-2（宿主委派绕过 3 轮上限）**：`review.js` 在 `--prepare`/`--submit` 分流**之前**执行
  `assertReviewRoundBudget`，复用 `prReviewRounds`/`reviewMaxRounds` 同一口径：
  当前精确 head 已有 `loopx-flow:review:<pr>@<head>` marker 时允许同 head 幂等准备/提交；
  新 head 且历史不同 head 轮次已达 `review.max_rounds` 时 fail-closed（退出码 2），
  引导 `review <pr> --summary`。回归 3 条（`review-host-delegation-gates.test.js`）：
  3 个不同 head 时 `--prepare`/`--submit` 均拒批且不拉 diff，同 head 幂等放行。
- **P2-2（findings 标记发射与 carryover 恢复）**：`submitReview` 在发布前复用
  `review-governance.buildFindingsMarker` 追加 `<!-- loopx-review-findings: ... -->`
  （P0–P2 → `findings`，P3 → `p3`），草稿已带合法标记时不重复追加，`loopx-flow:review`
  仍由 `publishReviewComment` 末尾追加（顺序 findings → review，与 standalone 一致）；
  `readPriorFindings` 改为优先解析 PR 评论历史 `loopx-review-findings`（最新一轮、排除当前
  head、仅未闭环 P0–P2），再兼容合并 `review-carryover.json` 并保持 `index` 连续。
  回归 4 条：发布体双标记与顺序、已有标记不重复、评论恢复 + 文件合并、`--prepare`
  写出真实 `prior-findings.json`。
- **P3-2（宿主 fetchDiff 超时与 `--name-only` 复用）**：宿主 `fetchDiff` 显式
  `timeout: 120000`（与 standalone 一致，消除 30s `GhClient` 偶发 ETIMEDOUT）；
  `partitionPrDiffEvidence` 新增 `--name-only` 推导通道：同一 PR 的
  `gh pr diff <pr> --name-only` 直接由已拉取 diff 头部提取文件清单，不再发第二次远端请求
  （`--patch`/`--stat`/其他 PR/其他 repo 仍保留原命令）。回归 4 条：超时参数、
  `--name-only` prepare 复用与文件清单、命令归类（含 `--stat`/`--patch` 保持原样）。

## 规模与边界（如实记录）

- 新增/下沉：`lib/review/` 下 18 个模块（`result-normalizer.js` 517、`host-delegation.js` 782、
  `bundled-runner.js` 235、`state-kernel.js` 879、`packet.js` 377、`prompt-builder.js` 379、
  `receipt-store.js` 342、`model-runner.js` 289、`body-format.js` 283、`pipeline-steps.js` 575、
  `cache-store.js` 208、`pr-body.js` 111、`job-handle.js` 96、`budget.js` 72、`shell.js` 32、
  `native-check.js` 17、`cli.js` 72）。
- `lib/workflows/authentic-review.js` 已从 **3600 行** 收敛为 **553 行** 薄编排器
  （`<=600` 目标达成）：`main()` 真实 require 并调用 `planBundles` / `runBundledScan` /
  `normalizeResult` / `precheckResult` / `microRepairLoop` / `hostDelegation.publishReviewComment`；
  `module.exports` 59 个符号与改造前逐一对齐（由 `review-thin-adapter-wiring.test.js` 锁定）。
- 零重复实现：发布/读回底座、surface 归类（最长前缀）、原生 check-result 调用均只有一份实现；
  `bundled-runner` 已复用 `host-delegation.surfaceForFile`。
- 未修改 LoopX 上游协议；未自批 Gate1/Gate2；未合并；未推送 `origin/main`。
