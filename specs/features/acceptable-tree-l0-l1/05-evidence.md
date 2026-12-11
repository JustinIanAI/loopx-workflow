# Evidence: acceptable-tree-l0-l1

- **状态**: `IMPLEMENTED` — 本地实现与四门禁实测全绿；`loopx-flow check` 尚未执行（被 Gate1 契约冻结前置阻断，见下）。
- **PR**: #194 `feature/acceptable-tree-l0-l1` → `main`
- **实测时间**: 2026-12-11（本机 macOS / Node v22.22.3 / loopx 2.3.0）

## 本地实测（可直接复现）

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | exit 0 |
| Lint（含 ADR 索引双向、tests cwd 卫生） | `npm run lint` | 9/9 PASS，exit 0 |
| 构建 | `npm run build` | exit 0 |
| 全量单测 | `npm run test` | 953 用例（889 + 40 + 24 分片），952 pass / 1 skip，0 fail |
| 并发 harness 5 轮 | `node --test --test-concurrency=4 tests/unit/verification-harness*.test.js` | 5/5 轮各 25/25，0 fail / 0 skip |
| 实时 cli-surface Proof | `node scripts/prove-freshness.js --verify-live` | exit 0，`[FRESH-LIVE] ... steps=5`，`bound_head === 当前 HEAD`，工作区保持干净 |
| Doctor 冷启动 | `/usr/bin/time -p ./bin/loopx-flow doctor` | `real 11.42s` |
| Doctor 热命中 | `/usr/bin/time -p ./bin/loopx-flow doctor` | `real 0.78s`（< 1.5s） |
| 增量单测 | `/usr/bin/time -p npm run test:quick` | `real 9.62s`，136 用例 0 fail |
| 预审准入 | `tests/unit/pre-review-check.test.js`（43 用例） | L0 五项实时执行、L1 双源、无 inert 后门、fail-closed 基线解析、逐条违规明细全部通过 |

## Round-1 复审发现项收敛（PR #194）

| 发现 | 修复 | 回归证据 |
|---|---|---|
| P1-1 review 入口自锁 | L0 五节点全部实时执行；L1 双源（本地同 HEAD/同源摘要收据 OR 远端 `Four Gates`+`Proof Freshness` 精确 HEAD 双绿）；删除「无 `.loopx/state` 即 inert」；`check` 缓存命中刷新绑定当前 HEAD 的收据 | `pre-review-check.test.js`「L0 未执行即阻断」「无任何状态 → fail-closed」「源 A/源 B」「摘要漂移」；`check-gate-receipt-refresh.test.js`「缓存命中刷新为绑定当前 HEAD 的新收据」 |
| P1-2 变更集 fail-open | `collectChangedFiles`/`resolveBaseRef` 失败即抛错，不再硬编码 `main`；默认分支缺失时以 root commit 为最保守基线 | `pre-review-check.test.js`「不存在的 baseRef → 抛错」「空 baseRef 直接拒绝」 |
| P2-3 checker 身份未入摘要 | `checker.id` + 归一化 `args` 折入 `computeNodeInputDigest` | `acceptable-tree.test.js` 摘要随 args/id 变化 |
| P2-4 `--syntax-only` 空转 | 真正执行 `node --check` / `bash -n` + tests cwd 卫生 | `lint-runner-syntax-only.test.js`（4 用例） |
| P2-5 摘要覆盖面不足 | 折入 `package-lock.json`、`.github/**`、`skills/**`；`skills/**/*.md` 非纯文档 | `gate-cache.test.js` 摘要覆盖与 lockfile 失效 |
| P2-6 quick 静默退出 0 | 非纯文档变更未命中专属测试时回退全量 | `run-unit-tests-quick.test.js`（4 用例） |
| P2-7 Proof 未绑定 HEAD | live 校验要求 `bound_head === 当前 HEAD` | `prove-freshness` live 运行 + harness 用例 7 |
| P2-8/P2-9/P2-10 | 摘要/收据/quick/cli-surface 回归；step-4 真实 hermetic 执行；仅豁免显式 `--output-dir` | `check-cli-surface-receipt.test.js`（3）、`verification-harness.test.js` 用例 18、`verification-harness-isolation.test.js` |
| P3-12/13/15/17 | 注册 `pre-review` 命令；`REVIEW_HELP` 记录 `--allow-unverified-gates`；HEAD 不可解析判 false；`--summary` 先于 L1 闸门 | `review-model-effort-passthrough.test.js`、`pre-review-check.test.js` |

## Round-2 复审发现项收敛（Codex `#issuecomment-7614308492`）

| 发现 | 修复 | 回归证据 |
|---|---|---|
| F1（P1）PR 模板反引号示例被当成第二个 `loopx-meta` | `runPrStructuredCheck` 扫描前先剥离围栏代码块与行内反引号片段（`stripMarkdownCode`），模板第 6 条示例不再误判，顶层真实重复/非法 JSON 仍阻断 | `pre-review-check.test.js`「模板检查表第 6 条的反引号示例 + 顶层真实 loopx-meta → 放行」「围栏代码块内的示例标记不误判」「顶层真正的重复标记仍阻断」「顶层非法 JSON 仍阻断」 |
| F2（P1）`gh pr checks --json ...,headSha` 字段不存在，`sourceB` 恒 null | 改用 `gh api repos/<owner>/<repo>/commits/<headOid>/check-runs`，仅当该精确 HEAD 上 `Four Gates`（含 Node 25 变体）与 `Proof Freshness` 全部 completed/success 才放行；漂移/红灯/in_progress/缺失/gh 失败一律不放行 | `review-remote-gate-evidence.test.js`（9 用例：双绿、HEAD 漂移、红灯、in_progress、缺失、gh 失败、repo 缺失、空 head、非法 JSON） |
| F3（P1）`digest=null`、缺 `source_digest`、未知 `status` 仍 `ok` | `digest === null → unavailable`；缺 `source_digest` 或未知枚举 `status → unverified`；默认阻断（`--allow-unverified-gates` 仍只豁免 unverified/unavailable） | `pre-review-check.test.js`「digest === null + 旧 passed 回执 → ok=false」「回执缺少 source_digest → ok=false」「未知 receipt.status → ok=false」 |
| F4（P2）`sourceA` 只绑本地 HEAD，可为另一 head 的 PR 放行 | `readFourGateReceipt(root, expectedHead)` 与被审目标对齐；`evaluatePreReview` 的 `sourceA` 要求 `gate.head === currentHead` 或 `source === 'source-digest'` | `pre-review-check.test.js`「本地 head 收据不能为另一个远端 head 的 PR 放行」「同源摘要…仍放行」「gate.head 与 currentHead 一致 → 放行」「传入被审目标 head 不同 → sameHead 不放行」 |
| F5（P3）check 缓存命中刷新无单测 | **口径校准**：F5 不是「先红后绿」的缺陷修复，而是 Round-2 补齐的**覆盖补齐测试**；`cmdCheck` 的缓存命中刷新行为在加入该用例时已正确，用例在 `e4fe6e0` 提交时即转绿。 | `check-gate-receipt-refresh.test.js`「缓存命中刷新为绑定当前 HEAD 的新收据（cache_hit/cached_from/源摘要）」（覆盖补齐，非缺陷回归） |

## Round-3 复审发现项收敛（Codex `#issuecomment-7615668599`，0×P0 / 0×P1）

| 发现 | 修复 | 回归证据 |
|---|---|---|
| P2-(a) `cmdReview` 未校验本地 HEAD 与 PR `headRefOid` | 在调用 `runPreReviewCheck` 之前比对 `git rev-parse HEAD` 与 `headRefOid`；不一致或无法解析时 fail-closed（不可被 `--allow-unverified-gates` 豁免），避免错位工作树以空变更集误放行 | 新增 `review-head-binding.test.js`（4 用例）：不一致 → 拒绝且 `runPreReviewCheck` 调用数为 0；一致 → 正常进入预审；HEAD 不可解析 → 拒绝；`--allow-unverified-gates` 不豁免 |
| P2-(b) `SUCCESSFUL_RECEIPT_STATUS` 误含 `recorded` | 收紧为仅 `passed`；`check.js:324` 在 Proof `overall_status !== 'passed'` 时写入的 `recorded`（design.md §8.2.3「保留待裁决」）现按 `unverified` 阻断 | `pre-review-check.test.js`「status: 'recorded'（Proof partial）+ 摘要匹配 → 仍 ok=false」 |
| P2-(c) `checkRunState` 聚合同名历史 run，失败重跑转绿后永久 FAILURE | 改为按每个 `check_run.name` 取最新一次 run（`completed_at`/`started_at` → `id`；无排序信息时按最坏状态 fail-closed 合并） | `review-remote-gate-evidence.test.js`「旧 failure + 新 success → SUCCESS」「旧 success + 新 failure → FAILURE」「按 completed_at 不依赖数组顺序」「较大 id 的 in_progress → PENDING」「无时间戳/id 冲突 → FAILURE」等 |
| P3-(d) `stripMarkdownCode` 行内反引号可跨行吞噬后续真实标记 | 行内反引号配对限制在单行 `[^`\n]`，孤立反引号不再吞掉下一行的顶层 `<!-- loopx-meta -->` | `pre-review-check.test.js`「未配对反引号不跨行吞噬后续真实 loopx-meta（重复仍阻断）」「未配对反引号 + 单个合法顶层标记 → 仍放行」 |
| P3-(e) 证据口径 | 将 Round-2 F5 如实标注为覆盖补齐（非先红后绿），并新增本 Round-3 实测记录 | 本文件 |

### Round-3 实测（2026-12-11，本机 macOS / Node v22.22.3）

| 项 | 命令 | 结果 |
|---|---|---|
| 聚焦回归（P2-a） | `node --test tests/unit/review-head-binding.test.js` | 4/4 pass，0 fail |
| 聚焦回归（P2-c） | `node --test tests/unit/review-remote-gate-evidence.test.js` | 16/16 pass，0 fail |
| 聚焦回归（P2-b / P3-d） | `node --test tests/unit/pre-review-check.test.js` | 43/43 pass，0 fail |
| 全量四门禁 | `npm run verify` | exit 0；953 用例（889 + 40 + 24），952 pass / 1 skip，0 fail |

> 说明：新增 14 条用例（P2-a 4 + P2-c 7 + P2-b 1 + P3-d 2），与全量从 939 → 953 的增量一致。
> 因 P2-a 守卫要求 `review` 本地 HEAD 与被审 `headRefOid` 对齐，Round-3 同步把 `delivery-review-merge-lock`、`review-governance-cli`、`review-async-executor`、`review-model-effort-passthrough` 的 mock PR head 改为夹具真实 HEAD；`native-dispatch`、`todo-managed-execution` 依赖干净工作树，须在提交后执行全量门禁。


## `loopx-flow check` 阻断记录（Gate1 前置，未伪造收据）

按 OKR 计划的命令执行时被两道前置门禁阻断，均属授权人职责，Worker 不得自行绕过：

1. `./bin/loopx-flow check --goal-id acceptable-tree-convergence-goal`
   → `change-quality 资格 UNKNOWN`：`goal_id not found in registry: acceptable-tree-convergence-goal`（该 Goal 尚未在 LoopX 控制面注册）。
2. `./bin/loopx-flow check --goal-id verification-harness-goal`
   → `[FAIL-CLOSED] 契约门禁未通过`：`04-contract.md` 仍为 `Contract-Status: DRAFT (Pending Approval)`，且注册表未锁定 `contract_revision`。

因此 `05-evidence.md` 不含 `check` 生成的 change-quality 严格收据与 `cli-surface` 运行时回执。Gate1 授权人完成 `loopx-flow approve contract acceptable-tree-l0-l1`（锁定契约指纹并登记 Gate1 `gate=1` 评论）后，应执行：

```bash
./bin/loopx-flow check --goal-id acceptable-tree-l0-l1-goal
```

以写入上述两类收据；在此之前本文件只声明已实测的事实。

## 覆盖矩阵（AC → 证据）

| AC | 证据 |
|---|---|
| AC-1 | `git ls-files 'specs/**/proofs/cli-surface-proof.*'` 为空；`.gitignore` 含 `specs/**/proofs/cli-surface-proof.*` |
| AC-2 | `docs/adr/0034-acceptable-tree-and-thin-review-adapter.md` 为 `Accepted`；`npm run lint` 的 `[8/9] ADR 索引双向一致` PASS |
| AC-3 | `.github/workflows/proof-freshness.yml` 保持 `name: Proof Freshness`；CI 该 Job 已在 PR #194 通过；本地 `--verify-live` exit 0 |
| AC-4 | `tests/unit/hermetic-large-diff.test.js`（3 用例） |
| AC-5 | 上述 5 轮并发 harness（各 25/25，0 Flake） |
| AC-6 | `tests/unit/run-unit-tests-*.test.js` + `npm run test:quick` 基准（9.62s） |
| AC-7 | doctor 冷/热基准（热命中 0.78s < 1.5s） |
| AC-8 | `tests/unit/acceptable-tree.test.js`（26 用例，含 checker id/args 摘要） |
| AC-9 | `tests/unit/pre-review-check.test.js`（40 用例：L0 实时、L1 双源、fail-closed、逐条违规明细、F1/F3/F4 Round-2 反例） |
| AC-10 | `tests/unit/gate-cache.test.js`（5 用例）+ 全量四门禁 exit 0 |

## Real-vs-Mock

- `prove:freshness --verify-live` 使用本机真实 `loopx 2.3.0` 执行冷启动 Prove（`real_vs_mock: real`）；CI 使用锚定 `loopx==2.4.2` 的隔离 venv。
- 其余为确定性本地门禁（无模型调用、无网络）。
