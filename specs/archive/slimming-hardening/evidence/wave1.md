# Wave 1 退役 `scripts/fast-fix-push.sh` 证据（AC-7 / Story-W1-1）

- 分支：`slimming-wave1-retire-fast-fix`（基于 `origin/main` @ `5e90f22`）
- 契约：`specs/features/slimming-hardening/04-contract.md`（Gate1 冻结，未修改）
- 决策：ADR-0035 D3.2（Wave 1 退役；不改任何 `docs/adr/*.md`）

## 1. 交付面

| 变更 | 内容 |
|---|---|
| 退役脚本 | `git rm scripts/fast-fix-push.sh`（182 原始行 / 117 代码行） |
| 引用迁移 | PRD、设计文档改述为 `loopx-flow issue <id> --execute` + `loopx-flow pr create --issue <id>` 受控路径 |
| 测试清理 | `workflow.test.js`、`issues/issue-8.test.js` 移除旧脚本断言；不再要求脚本存在 |
| 壳/透传收敛 | `lib/workflows/issue.js` 复用 `compareImpactLevel`（204→203 行）；`lint-runner.js` 移除旧脚本语法目标 |
| 回归测试 | `tests/unit/fastpath-protection.test.js` 断言脚本不存在、同名回流 fail-closed、R0/R1/R2 仅经受控路径交付 |
| L0 守卫 | `scripts/l0-ratchet.js` 的 `checkShortcuts` 增加退役路径存在性检查，发现同名脚本即违规并指引受控命令 |
| 基线 | `slimming-baseline.json` 以 `--update --wave 1` 重生成：`current_wave=1`，移除旧模块，保留 `reference_baseline_commit=2211723` 与 `reference_baseline_total_lines=32457` |
| Agent 面 | `scripts/agent-context-audit.mjs` 仅把退役脚本路径加入 `evals/agent-context/agents/` 冻结快照豁免集，活跃文档死链检查不弱化 |

## 2. 红→绿证据（TDD）

- 红：改动前 `fastpath-protection.test.js` 期望 `scripts/fast-fix-push.sh` 不存在，实跑失败（脚本仍存在）；受控路径测试断言 R0/R1/R2 无需该脚本即可完成状态推进与 PR 创建。
- 绿：删除脚本并新增 L0 守卫后，`test 1` 断言仓库无脚本；临时夹具重建同名脚本时 `ratchet.runRatchet` 返回 `ok=false`，违规含 `loopx-flow issue` 与 `pr create --issue`，CLI `--root` 退出码 1。
- 绿：`test 1b` 在 m0 沙箱中以 fake `loopx`/`gh` 跑通 R0/R1/R2：R0 不建 Goal/分支，R1/R2 绑定 Goal + Receipt 准备，均经 `pr create --issue 77` 生成 `loopx-impact` 标记并通过 `auth.mergeImpactVerdict`（`OK R0/R1/R2`）；调用日志无 `release-approve`、`merge` 或 GitHub 网页 self-merge。

## 3. 命令与门禁结果

| 检查 | 命令 | 结果 |
|---|---|---|
| typecheck | `npm run typecheck` | exit 0 |
| lint | `npm run lint` | exit 0，12/12 PASS + `[L0-ratchet] 精简棘轮 PASS`（agent-context 零死链） |
| build | `npm run build` | exit 0 |
| ratchet | `node scripts/l0-ratchet.js` | exit 0，`violations: []`，基线零增长 |
| unit/full test | `npm run test` | exit 0，1398 tests、0 fail（8 项既有环境门控 SKIP） |
| freshness | `node scripts/prove-freshness.js --verify-live` | exit 0，5 sub-features live PASS，零 tracked Proof |
| doctor | `./bin/loopx-flow doctor` | exit 0，能力矩阵与 ADR 状态零漂移 |
| quick suite | `LC_ALL=en_US.UTF-8 npm run test:quick -- --from-git-diff` | exit 0，39 tests、0 fail |
| bench | `node scripts/bench-baseline.mjs --compare` | exit 0，`total_prod_lines` 28425→28424（-1）、`lib_bytes` -31；cli/单测采样噪声 +2.6%/+5.9% |
| contract | `./bin/loopx-flow gate verify contract slimming-hardening` | exit 0，冻结 SHA256 一致 |
| VerifyTree | `node scripts/lint-runner.js --verify-tree-guards` | exit 0，术语/退役 Proof/ADR 引用/反孤儿 PASS |
| Real-CLI Canary | 隔离 `LOOPX_TMP_DIR`/`LOOPX_REGISTRY` 下 `loopx pr-review --target-exact-head` / `./bin/loopx-flow review --prepare` | exit 0，packet `ok=true`，prepare `status=prepared`（未 `--submit`） |

## 4. 边界

- 未修改 `04-contract.md`、任何 `docs/adr/*.md`、`scripts/prove-freshness.js` legacy、Wave 3 的 `--async/--status/--resume`、`review-job.js`、`job-handle.js`。
- 未删除或弱化 Gate1/Gate2、Receipt、写范围、fail-closed、运行时目录隔离等安全断言。
- 未升版、未打 Tag、未自审 `--submit`、未自批 Gate2、未合并 PR、未直推 main。
- 历史归档 `specs/archive/**`、`docs/plans/**`、`docs/research/**`、`docs/adr/**` 未触碰。
