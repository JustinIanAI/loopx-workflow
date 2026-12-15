# Wave 3-C3 异步审查作业轨退役与 ADR-0028 归档证据（AC-11 / Story-W3-C3）

- 分支 `slimming-wave3-c3-retire-async`（基于 `origin/main` @ `e1aceb2`，Wave 3-C2 PR #222 已合入），工作树干净；PR #223。
- `specs/features/slimming-hardening/04-contract.md` 零改动（Gate1 冻结 SHA `c60e7ca4d6f0b862df30b6a137677f8a508548837b3407994dd5a24c2300753d`，`loopx-flow gate verify contract slimming-hardening` exit 0）。
- ADR 改动边界：仅 `docs/adr/0028-async-review-execution.md` 以 `git mv` 归档至 `docs/adr/archive/`（状态 `Superseded by ADR-0035`，相对链接修正）与 `docs/adr/README.md`（Active 11 / Archive 23）；未改其他 ADR 文件；`README.md` 未新增 ADR 链接。
- Wave 4–6 零实施；未按行数硬切文件；未删除或弱化 Gate1/Gate2、防伪造 Approve、Receipt、写范围守卫、fail-closed、运行时目录隔离、精确 HEAD 绑定、`--verify-fixes` 等安全断言。

## 1. 退役范围与净删

| 范围 | 改动 |
|---|---|
| 入口退役（fail-closed exit 2） | `lib/workflows/review.js`：`parseReviewArgs` 对 `--async`/`--status`/`--resume`（含无 PR 与参数后置）抛出 `retiredReviewFlag`，在能力探针前退出 2，打印 `已退役（ADR-0035 D3.3）` 与 `--prepare`/`--submit` 或同步 `review` 指引；重写 `REVIEW_HELP` 移除旧参数与 ADR-0028 宣传；删除 `runReviewJob`、`jobs` require、status/job 分支与互斥校验。`lib/review/cli.js`：standalone CLI 同样拒绝旧参数 exit 2，删除 `--job` 与帮助行。 |
| 能力探针简化 | `lib/workflows/pipeline.js`：`review.localValidate` 统一走 `parseReviewArgs`（旧参数先 exit 2）；删除 `reviewStatus` 对 `--status` 的能力探针豁免。 |
| 删除后台作业轨 | 删除 `lib/workflows/review-job.js`（273 行）与 `lib/review/job-handle.js`（97 行）；`lib/workflows/authentic-review.js` 删除 `job-handle`/`getReviewCacheDir`/`stageStatePath` 依赖、`initJobWorker`、全部 `jobPhase`/`jobPatch`/`markPublished` 回调与 `readJobHandle`/`writeJobHandle` 导出；`lib/review/pipeline-steps.js` 删除 `jobPhase` 参数、`getReviewCacheDir`、`markPublished`/`jobPatch` published 写入；`lib/paths.js` 删除 `resolveReviewJobsDir`、`REVIEW_JOB_TERMINAL_STATES`、`gcReviewJobs`、`jobs` 报告字段与 exports。 |
| L0 防回流守卫 | `scripts/l0-ratchet.js` 的 `checkShortcuts` 新增退役路径守卫：`lib/workflows/review-job.js` 或 `lib/review/job-handle.js` 重新出现即 fail-closed（消息含 `ADR-0035`、`--prepare`、`--submit`）；`slimming-baseline.json` 由 `node scripts/l0-ratchet.js --update --wave 3` 写回更低基线，保留 `reference_baseline_commit="2211723"`、`reference_baseline_total_lines=32457`。 |
| VerifyTree | `lib/domain/verify-tree.js` 移除退役 `review-job.js` 输入引用，更新节点标题与说明，把 `tests/unit/review-async-retirement.test.js` 纳入 `review-pipeline-stage-state` 单元测试；VerifyTree 0 orphan、三角色隔离与漂移守卫 PASS。 |
| 文档清理 | `docs/prd/loopx-workflow.md`（REQ-REVIEW-5 标注退役与 ADR 归档、REQ-REVIEW-6 仅保留 `--summary` 互斥并说明旧参数 exit 2）；`docs/design/loopx-workflow-design.md`（§3.1 review 行、§8 薄宿主/关系说明、§8.4 改为退役记录、§9 删除 `.loopx/jobs/` 资产、§10 失败矩阵改为旧参数 exit 2、§13 状态与退役边界表）；`skills/code-review/SKILL.md`（迁移与禁止嵌套说明）；历史归档与 ADR 背景保留客观语境。 |

### 1.1 生产面 diff（10 files, +42 / −602）

- `lib/workflows/review-job.js`（−273）、`lib/review/job-handle.js`（−97）、`lib/paths.js`（−77 有效）、`lib/workflows/review.js`（+25/−95 级）、`lib/workflows/authentic-review.js`、`lib/review/pipeline-steps.js`、`lib/review/cli.js`、`lib/workflows/pipeline.js`、`scripts/l0-ratchet.js`、`lib/domain/verify-tree.js`。
- 测试收敛（8 files, +152 / −477）：新增 `tests/unit/review-async-retirement.test.js`（125 行、5 tests）；删除 `tests/unit/paths.test.js`（72 行，纯旧异步路径/GC）；收敛 `tests/unit/review-async-executor.test.js`（550→216 行，保留 ADR-0017 阶段 1 异步事件循环/续跑/预算/wait-out/心跳测试，删除 ADR-0028 Stage 2/CLI/status/resume 块）；`tests/unit/authentic-review-pipeline.test.js` 删除 ADR-0028 worker `--job` 块；`tests/unit/l0-pipeline.test.js` 将旧 `--status` 作业句柄断言改为退役 exit 2 + 迁移指引；`tests/unit/slimming-wave0-guardrails.test.js` 更新 Active=11/Archive=23 与 0028 Superseded 断言；`review-thin-adapter-wiring` 移除已删除导出；`review-host-delegation` 移除已删除 fixture 前缀。
- 全仓测试对 `review-job`/`job-handle`/`readJobHandle`/`writeJobHandle`/`resolveReviewJobsDir`/`gcReviewJobs` 的引用为 0（仅退役回归测试在伪造 fixture 中写入路径字符串用于验证 L0 守卫）。

## 2. 指标（L0 棘轮 + bench 物理）

- L0 生产代码行（`slimming-baseline.json` modules 求和，去纯空行/纯注释）：Wave 3-C2 `26,107` → **`25,643`**（−464）；相对基线锚点 `32,457` 累计净降 `6,814`（**−21.0%**）；距中期 Gate `≤23,000L` 仍差 **2,643L**（AC-12 未达标，见 `evidence/midpoint-gate.md`）。
- bench 物理 `total_prod_lines`（`lib/**` + `bin/loopx-flow` 原始物理行，与 `scripts/bench-baseline.mjs` 同口径）：`origin/main` `27,824` → **`27,264`**（−560 / −2.0%）；`lib_bytes` `1,273,056`（`--save` 当前基线）；相对 Wave 2 证据 `28,198` 净降 934 行。
- 全部改动模块 `lines/top_level/functions` ≤ 旧基线，`[L0-ratchet] 精简棘轮 PASS`。

## 3. 测试与门禁（干净 HEAD `16043eb` 实跑；最终 HEAD 仅加证据 Markdown）

| 检查 | 命令 | 退出码 | 结果 |
|---|---|---:|---|
| typecheck | `npm run typecheck` | 0 | PASS |
| lint | `npm run lint` | 0 | 12/12 PASS（含 ADR 双向索引、Agent context 零漂移、VerifyTree 漂移守卫）+ `[L0-ratchet] 精简棘轮 PASS` |
| build | `npm run build` | 0 | PASS |
| test | `npm run test` | 0 | 1387 tests（1379 pass / 0 fail / 8 skipped；自 1406 删减 19 个旧异步用例） |
| 退役回归 | `node --test tests/unit/review-async-retirement.test.js` | 0 | 5/5：旧参数 exit 2 + 迁移指引、standalone CLI 拒绝旧参数与帮助清理、已删除模块/API 不存在、L0 防回流守卫 fail-closed、同步/`--prepare`/`--submit`/`--verify-fixes` 契约保留 |
| 定向 review/安全套件 | native golden + sync golden + retirement + approve-authenticity + verify-fixes-133 + thin-adapter + host-delegation | 0 | 142 tests / 0 fail（黄金测试与安全断言全绿） |
| Agent context | `node scripts/agent-context-audit.mjs --check` | 0 | 265 Markdown / 325 audited statements / no drift |
| 文档静态（分支） | `node scripts/docs-static-check.js --base main` | 3 | 脚本按设计对非纯文档 diff 返回 3（本地 main 锚点 `2211723` / `origin/main` `e1aceb2` 均含代码改动）；非文档错误 |
| 文档静态（纯文档树复跑） | 临时 repo `--base base --head HEAD`（4 docs/specs Markdown） | 0 | ADR metadata PASS（2 个 ADR）、cross_refs PASS（零死链/REQ 可解析）、markdown PASS |
| freshness | `npm run prove:freshness` | 0 | `[FRESH-LIVE]` 5 sub-features；零 tracked `cli-surface-proof.*` |
| doctor | `./bin/loopx-flow doctor` | 0 | 能力矩阵 PASS、ADR 状态零漂移、授权配置合法 |
| contract gate | `./bin/loopx-flow gate verify contract slimming-hardening` | 0 | 阶段 4 双重锚定 PASS，SHA256 `c60e7ca4…` |
| VerifyTree guards | `node scripts/lint-runner.js --verify-tree-guards` | 0 | PASS（术语/退役 Proof/ADR 引用/反孤儿） |
| quick suite | `LC_ALL=en_US.UTF-8 npm run test:quick -- --from-git-diff` | 0 | 303 tests / 0 fail |
| bench save/compare | `node scripts/bench-baseline.mjs --save` / `--compare` | 0 | 结构指标全部 0 delta；`total_prod_lines=27264`、`lib_bytes=1273056`；墙钟采样见 midpoint-gate |
| Real-CLI Canary | 隔离 `LOOPX_TMP_DIR`/`LOOPX_REGISTRY`：`loopx pr-review --repo JustinIanAI/loopx-workflow --target-exact-head 223@16043eb1c5ccf51b77c87ef39bef12006a18a082 --format json` | 0 | `ok=true`，`schema_version=loopx_pr_review_command_response_v0`，packet 真实返回 |
| Real-CLI Canary | 隔离 `LOOPX_TMP_DIR`/`LOOPX_REGISTRY`：`./bin/loopx-flow review 223 --prepare` | 0 | 只读物化 `.loopx/tmp/review-pr223-16043eb1c5`（零模型、未执行 `--submit`） |
| release-approve 只读预览 | `./bin/loopx-flow release-approve 223 --goal-id slimming-hardening-goal --prepare` | 0 | 打印 Gate2 模板，未写授权评论；**0 条 `adr-accepted` 行**（归档 Superseded ADR 不要求） |
| change-quality check | `./bin/loopx-flow check --goal-id slimming-hardening-goal` | 0 | 四门禁 + 代码审查 + 严格收据记录成功（`16043eb`，`receipt_id=cqr_a45c94c09d1893667dcd`） |
| change-quality verify | `loopx change-quality verify --goal-id slimming-hardening-goal --format json` | 0 | 立即复验 `ok=true / status=valid`，head `16043eb`，零 `stale_receipt` |
| remote CI | GitHub Actions on `16043eb` | — | 4/4 success：Four Gates / Four Gates (Node 25) / Proof Freshness / Reviewer Contract (loopx 2.4.2) |

> 最终交付 HEAD 仅新增/更新证据 Markdown（`evidence/wave3-c3.md`、`evidence/midpoint-gate.md`、`05-evidence.md`）；在该最终 HEAD 上重新执行 check→verify、Real-CLI Canary、release-approve 只读预览与 CI 4/4，结果记录在 PR #223 验证矩阵与执行报告。

## 4. 零安全断言删除证明

- 未触碰 Contract、Gate1/Gate2 授权与合并路径、防伪造 Approve（`approve-authenticity-hardening.test.js` 全绿）、Receipt（`change-quality` 严格收据 PASS）、写范围守卫、fail-closed、运行时目录隔离、精确 HEAD 绑定与 `--verify-fixes`（`verify-fixes-133.test.js` 全绿）。
- 测试 diff 删除的 434 行断言全部属于已退役的 ADR-0028 异步作业面（句柄 schema/状态机/worker `--job`/`--status`/`--resume`/旧 jobs GC）或数量/索引/已删导出断言；同步/宿主委派/黄金测试、`review-thin-adapter-wiring` 主体与 `review-host-delegation` 主体保留并通过。新退役回归测试对旧参数 fail-closed、删除资产不存在、L0 回流阻断给出正向断言。
- ADR-0028 归档前为现行决策、归档后 `Superseded by ADR-0035`；归档目录状态仅 `Absorbed`/`Superseded`；`checkAdrIndex`/`checkAdrReferenceIntegrity` 违规 0。
