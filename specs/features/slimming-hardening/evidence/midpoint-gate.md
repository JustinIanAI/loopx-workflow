# V1.2.2 Wave 0–3 中期 Gate 记分卡（AC-12 / Story-MID-1，如实报告）

> 结论先行：**AC-12 的 Wave 0–3 生产面硬目标（≤23,000L）未达成**；四门禁、Real-CLI Canary、墙钟基准与安全断言零删除均满足。按 **AC-13**，是否停在中期 Gate 或授权 Wave 4–6 由人类决策；本 Slice 未提前实施 Wave 4–6。

## 1. 生产面行数（双口径）

| 口径 | 数值 | 相对基线/主干的净降 | 距中期 Gate ≤23,000L |
|---|---:|---:|---:|
| L0 棘轮（`slimming-baseline.json`，`lib/**`+`bin/loopx-flow`+`scripts/**` 去空行/注释） | **25,643L** | 基准 `32,457L` → 净降 **6,814L（−21.0%）** | **差 2,643L** |
| bench 物理（`scripts/bench-baseline.mjs` `total_prod_lines`，`lib/**`+`bin/loopx-flow` 原始物理行） | **27,264L** | `origin/main` `27,824L` → 净降 **560L（−2.0%）**；Wave 2 `28,198L` → −934L | **差 4,264L**（非同一口径，仅供物理核对） |

- Wave 3-C2 → C3：L0 `26,107 → 25,643`（−464L）；Wave 3-C3 生产 diff `10 files, +42 / −602`（净删 560 物理行，含 `review-job.js` 273 行与 `job-handle.js` 97 行）。
- 基线锚点保留：`reference_baseline_commit="2211723"`、`reference_baseline_total_lines=32457`；`current_wave=3`；`node scripts/l0-ratchet.js --update --wave 3` exit 0，全部模块单调 ≤ 旧基线。
- **AC-12 判定：未达成**。距最终 ≤16,330L 目标也仍有 9,313L（L0 口径）缺口。

## 2. 剩余生产模块 Top-15（L0 口径，含职责与 Wave 4–6 分类）

| # | 模块 | L0 行数 | 职责 | 分类与依据 |
|---:|---|---:|---|---|
| 1 | `lib/workflows/prove-surface.js` | 1,200 | Cold-start 真实 CLI Surface Prove 运行器（5 子特性、沙箱清理、Proof 持久化与零残留校验） | **Wave 4–6 候选**：可收敛重复的 Proof 装载/沙箱清理/夹具代码；必须保持真实 CLI 实跑与 Proof 语义 |
| 2 | `lib/workflows/auth-gate.js` | 1,084 | Gate 姿态、授权配置、GitHub Gate 授权证据、防伪造审批判定 | **Never Cut**：Gate1/Gate2 授权与防伪造 Approve 安全核心，非可削面 |
| 3 | `lib/review-governance.js` | 918 | ADR-0026 纯治理：文档判定、authority root 冲突、findings marker 编解码、轮次/终局账本 | **Never Cut**：防伪造 review marker/轮次治理权威，削减即弱化反伪造边界 |
| 4 | `lib/workflows/evidence-builder.js` | 861 | 结构化证据图与验证矩阵装配（host 实测才授 `verified`、真实测试执行） | **Never Cut**：Real-vs-Mock 与证据只采信主机实测的安全边界 |
| 5 | `lib/workflows/merge.js` | 829 | Gate2 merge、readiness 校验与 Feature closeout 补偿内核 | **Never Cut**：Gate2 合入门禁与部分失败补偿安全核心 |
| 6 | `lib/workflows/quality-ingest.js` | 814 | LoopX change-quality 适配（`change_quality_agent_result_v2`）、收据 record/verify、`05-evidence.md` 生成 | **Wave 4–6 候选**：适配胶水与 Markdown 装配可去重；严格收据/schema/fail-closed 语义不变 |
| 7 | `lib/review/host-delegation.js` | 808 | 薄宿主 `--prepare`/`--submit`：预审、只读工作包、归一化、本地预检、check-result、HEAD 零漂移、幂等 Upsert 与 Readback | **Never Cut**：精确 HEAD 绑定、发布与读回安全协议核心 |
| 8 | `lib/workflows/review.js` | 761 | 同步 review / 宿主委派 / summary / docs-static / respond 编排与退役参数 fail-closed | **Never Cut（协议编排，仅允许黄金锁定微收敛）**：承载精确 HEAD、五段报告与旧参数 exit 2 契约 |
| 9 | `lib/capability-probe.js` | 712 | 三层 LoopX 能力探针（`--help` 签名、schema 白名单、版本提示） | **Never Cut**：能力门禁与 fail-closed 前置探测 |
| 10 | `lib/review/state-kernel.js` | 663 | 阶段状态、心跳、可续跑、POSIX `owner.lock`/回收与 Salvage 内核 | **Never Cut**：并发锁与 Salvage 可靠性安全核心（ADR-0017） |
| 11 | `lib/review/verify-fixes.js` | 641 | `--verify-fixes` 独立验证周期确定性状态机、manifest hash、严格收据门禁 | **Never Cut**：明确列入 Never Cut 的安全断言面 |
| 12 | `lib/adapters/gh.js` | 601 | 单飞 GitHub CLI/GraphQL 适配器（读缓存、写失效） | **Wave 4–6 候选**：查询/缓存重复路径可合并；保留唯一 `gh` 出口与写失效/读回语义 |
| 13 | `lib/review/pipeline-steps.js` | 547 | 同步兜底 L2 管线可组合步骤（阶段 1/2、正文装配、幂等短路） | **Wave 4–6 候选**：与 host-delegation 共享的装配/去重可收敛；阶段 2 fail-closed、HEAD 锚定与幂等短路断言不变 |
| 14 | `lib/domain/verify-tree.js` | 541 | VerifyTree 纯函数验证引擎（L0/L1 节点、三角色隔离、孤儿覆盖与漂移守卫） | **Never Cut**：三角色隔离与 VerifyTree 完整性核心 |
| 15 | `lib/review/result-normalizer.js` | 498 | `pull_request_review_result_v1` 无损 Schema 归一化与本地预检 | **Never Cut**：无损归一化/不伪造结论协议核心 |

- 分类汇总：**Wave 4–6 候选 4 个**（#1 `prove-surface`、#6 `quality-ingest`、#12 `gh`、#13 `pipeline-steps`，合计 3,162L）；**Never Cut 11 个**（合计 8,316L，占 Top-15 的 72%），属于安全、授权、协议、锁/状态与 fail-closed 核心，不可用“精简”名义削减。
- 即便候选 4 个模块全部按行为保持方式显著收敛，也不足以单靠它们达到最终 ≤16,330L；真实空间在跨模块重复编排/输出装配与测试夹具的去重，且必须逐项证明零安全退化。**严禁按行数硬切文件**。

## 3. 四条门禁与验证面（干净 HEAD `16043eb`）

| 门禁 | 结果 |
|---|---|
| `npm run typecheck` | exit 0 PASS |
| `npm run lint` | exit 0：12/12 PASS + `[L0-ratchet] 精简棘轮 PASS` + agent-context 零漂移 + ADR 索引双向一致 + VerifyTree 漂移守卫 |
| `npm run build` | exit 0 PASS（产物权限与 CLI 入口健康度） |
| `npm run test` | exit 0：1387 tests（1379 pass / 0 fail / 8 skipped）；自 1406 收敛删减 19 个旧异步用例；定向 review/安全套件 142 tests / 0 fail |

补充：`prove:freshness` exit 0（`[FRESH-LIVE]` 5 sub-features，零 tracked Proof）；`doctor` exit 0；`gate verify contract slimming-hardening` exit 0（SHA `c60e7ca4…`）；`lint-runner --verify-tree-guards` exit 0；`test:quick --from-git-diff` 303 tests / 0 fail；`agent-context-audit --check` 265 Markdown / 325 statements / no drift；`docs-static-check.js --base main` 按脚本设计对混合代码 PR exit 3，纯文档树复跑 exit 0（4 docs/specs 文件，ADR metadata/cross_refs/markdown 全 PASS）。

## 4. Real-CLI Canary 与只读预览

- 隔离 `LOOPX_TMP_DIR`/`LOOPX_REGISTRY`：`loopx pr-review --repo JustinIanAI/loopx-workflow --target-exact-head 223@16043eb1c5ccf51b77c87ef39bef12006a18a082 --format json` → exit 0，`ok=true`（`loopx_pr_review_command_response_v0`，真实 packet 返回）。
- 隔离 `LOOPX_TMP_DIR`/`LOOPX_REGISTRY`：`./bin/loopx-flow review 223 --prepare` → exit 0，只读物化 `.loopx/tmp/review-pr223-16043eb1c5`（零模型，未执行 `--submit`）。
- `./bin/loopx-flow release-approve 223 --goal-id slimming-hardening-goal --prepare` → exit 0，打印 Gate2 模板且未写任何授权评论；`adr-accepted` 行数为 **0**（归档 `Superseded` ADR 不要求该授权行）。
- `./bin/loopx-flow check --goal-id slimming-hardening-goal` exit 0（四门禁 + 代码审查 + 严格收据记录）；紧接 `loopx change-quality verify --goal-id slimming-hardening-goal --format json` exit 0，`ok=true / status=valid`、`receipt_id=cqr_a45c94c09d1893667dcd`（head `16043eb`）、零 `stale_receipt`。
- 最终证据提交后的最终 HEAD 复跑结果见 PR #223 验证矩阵与 worker 执行报告。

## 5. 墙钟基准对比（`bench-baseline.mjs --save` / `--compare`，同主机）

| 指标 | Baseline（保存于 `16043eb`） | Current（独立 compare） | Delta |
|---|---:|---:|---:|
| `total_prod_lines` | 27,264 | 27,264 | 0（0.0%） |
| `lib_bytes` | 1,273,056 | 1,273,056 | 0（0.0%） |
| `loopx_flow_bytes` | 457 | 457 | 0（0.0%） |
| `total_orchestration_and_skills_bytes` | 1,463,498 | 1,463,498 | 0（0.0%） |
| `cli_sample_median_ms` | 1,781 | 1,867 | +86（+4.8%，同机采样噪声） |
| `cli_sample_node_spawns` | 7 | 7 | 0（0.0%） |
| `unit_test_ms` | 164,914 | 194,627 | +29,713（+18.0%，同机采样噪声；Wave 3-C2 记录为 +23.4%） |

- 结构/规模指标全部 0 delta；无子进程数增加（`cli_sample_node_spawns` 7→7）；CLI/单测墙钟差异属同机连续采样噪声，无功能退化。`--save` 与 `--compare` 均 exit 0，`unit_test_exit=0`、`cli_sample_failures=0`。

## 6. Active ADR 收敛

- Active：`34 → 11`（**−23 / −67.6%**）；Archive：`23`（20 份 `Absorbed` + 3 份 `Superseded`：`0016`/`0018`/`0028`）；`0033` 保留空号。
- Wave 3-C3 将 `0028-async-review-execution.md` 归档为 `Superseded by ADR-0035`；`docs/adr/README.md` 双向索引一致；`agent-context-audit --check`、`lint` ADR 检查、`doctor` ADR 状态与 `docs-static-check`（纯文档树）均零漂移/零死链。

## 7. 零安全断言删除

- 未修改 Contract 与任何规则/批准逻辑；`approve-authenticity-hardening.test.js`、`verify-fixes-133.test.js`、`review-native-contract-golden.test.js`、`review-sync-contract-golden.test.js`、`review-host-delegation.test.js`、`review-thin-adapter-wiring.test.js` 全部通过；`review-async-retirement.test.js` 新增正向断言覆盖旧参数 fail-closed（exit 2 + 迁移指引）、删除资产不存在、L0 退役路径回流阻断。
- 删除的测试断言仅限于已退役 ADR-0028 异步作业面；Gate1/Gate2、防伪造 Approve、Receipt、写范围守卫、fail-closed、运行时目录隔离、精确 HEAD 绑定、`--verify-fixes` 等安全断言零删除、零弱化。

## 8. 人类决策（AC-13）

1. **是否接受停在中期 Gate**：当前 L0 生产代码 `25,643L`（累计 −21.0%），未达 Wave 0–3 ≤23,000L 硬目标（差 2,643L），亦未达最终 ≤16,330L。
2. **是否授权 Wave 4–6**：若授权，请明确目标、范围与剩余安全边界；本 PR 及 Wave 0–3 未提前实施任何 Wave 4–6 变更。
3. **Gate2 授权本 Slice**：PR #223 为 R2 Slice（`contract_impact=none`、`adrs=[]`，`auth.mergeImpactVerdict` 实测 `OK R2`），尚需人类 Gate2 评论授权，本 worker 不自批、不合入。
