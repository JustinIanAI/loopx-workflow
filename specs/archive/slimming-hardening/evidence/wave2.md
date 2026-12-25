# Wave 2 退役 `scripts/prove-freshness.js` legacy 分支证据（AC-8 / Story-W2-1）

- 分支：`slimming-wave2-retire-prove-legacy`（基于 `origin/main` @ `a5c8e50`，Wave 1 已合入）
- 契约：`specs/features/slimming-hardening/04-contract.md`（Gate1 冻结，未修改）
- 决策：ADR-0035 D3.1（Wave 2 退役；不改任何 `docs/adr/*.md`）

## 1. 交付面

| 变更 | 内容 |
|---|---|
| 退役 legacy 分支 | 删除 `scripts/prove-freshness.js` 中读取入库 Proof 的 `evaluate()` 与全部解析/比较/打印 helper；仅保留 `--verify-live [--feature <name>] [--output-dir <dir>]`（脚本 649→386 物理行；L0 代码行 474→308，函数 35→18） |
| Fail-closed 入口 | 无 `--verify-live`（或喂入 legacy Proof 路径/未知参数）打印修复指令并退出 2；`--help` 退出 0 且只描述 live 路径 |
| 退出码与叶节点裁决 | 保留 `0`（`[FRESH-LIVE]`）/`1`（dirty，`[DIRTY]`）/`2`（indeterminate/fail-closed）；保留 `overall_status === 'passed'`、无 `failed`/`unavailable` 叶、`not_applicable` 必须带 reason/condition、`steps[]` 非空、`bound_head === HEAD` 与零 tracked Proof 断言 |
| 命令面收敛 | `package.json` 的 `prove:freshness` 改为 `node scripts/prove-freshness.js --verify-live`；`.github/workflows/proof-freshness.yml` 直接调用 live 路径；PRD/设计文档/skills 同步为单一路径 |
| 默认输出 | 未给 `--output-dir` 时落 `$LOOPX_TMP_DIR/cli-surface-proof`（Git-ignored 运行时目录），oracle 先在独立临时目录暂存、成功后复制，不污染 Git 工作树 |
| 死代码清理 | `lib/workflows/prove-surface.js` 删除 6 个无引用的 legacy scope-manifest 辅助函数（1764→1539 物理行；L0 代码行 1400→1200，函数 52→43）；测试 helper 删除无引用的 legacy 夹具函数 |
| 退役 Proof 守卫收紧 | `lib/infra/acceptance-rules.js` 的 `checkRetiredCommittedProof` 移除对 `scripts/prove-freshness.js` 的旧豁免；测试改为同时断言 `scripts/read-proof.js` 与 `scripts/prove-freshness.js` 读取退役路径会被拦截 |
| 回归/契约测试 | `verification-harness-freshness.test.js` 重写为测试 19–24（无 flag 退出 2 + 修复指令；命令面等价；默认输出不污染工作树；0/1/2 与叶节点矩阵；零 tracked Proof；L1 验证器矩阵）；`invariants-property.test.js` 改为直接对 live 验证器跑 120 seeded property |
| L0 基线 | `slimming-baseline.json` 以 `node scripts/l0-ratchet.js --update --wave 2` 重生成：`current_wave=2`，`scripts/prove-freshness.js` 474→308、`prove-surface.js` 1400→1200、`acceptance-rules.js` 417→416；保留 `reference_baseline_commit="2211723"` 与 `reference_baseline_total_lines=32457` |

## 2. 红→绿证据（TDD）

- 红（旧实现）：测试 19 失败——无 flag 运行退出 2 但输出旧的 committed Proof 缺失信息，不含 `--verify-live`/`npm run prove:freshness` 修复指令；测试 20 失败——`package.json` 的 `prove:freshness` 仍为 `node scripts/prove-freshness.js` 且无 `--verify-live`；测试 21 失败——`npm run prove:freshness` 因旧默认路径失败；测试 22 的 dirty 分支失败——oracle 拒绝脏工作区时旧实现返回 2 而非 `1`/`[DIRTY]`。
- 绿（本实现）：`node --test tests/unit/verification-harness-freshness.test.js tests/unit/invariants-property.test.js tests/unit/verify-tree-alignment-v121.test.js` → 60 tests、60 pass、0 fail；无 flag 实跑退出 2 并打印：
  ```
  [FAIL-CLOSED] legacy committed-Proof freshness mode is retired (ADR-0035 D3.1): --verify-live is required.
  Repair: npm run prove:freshness
  Or:     node scripts/prove-freshness.js --verify-live [--feature <name>] [--output-dir <dir>]
  ```
- 绿：stub oracle 差分测试覆盖 0（certifiable live Proof）/1（oracle 拒绝脏工作区 → `[DIRTY]` + `prove:freshness` 指引）/2（`bound_head` 失配、failed 叶、unavailable 叶、无理由 `not_applicable`、缺 `steps[]`、缺/错 `overall_status`、未知叶状态）以及临时 Git 仓库存在 tracked Proof 时先行退出 2。

## 3. 命令与门禁结果

| 检查 | 命令 | 结果 |
|---|---|---|
| typecheck | `npm run typecheck` | exit 0 |
| lint | `npm run lint` | exit 0，12/12 PASS + `[L0-ratchet] 精简棘轮 PASS`（agent-context 零死链） |
| build | `npm run build` | exit 0 |
| unit/full test | `npm run test` | exit 0，1398 tests（1390 pass / 0 fail / 8 skipped，含既有环境门控） |
| npm live | `npm run prove:freshness` | exit 0，`[FRESH-LIVE]`（5 sub-features），输出 `.loopx/tmp/cli-surface-proof/cli-surface-proof.json`，不改工作树 |
| direct live | `node scripts/prove-freshness.js --verify-live` | exit 0，`[FRESH-LIVE]`（5 sub-features），同上 |
| no-flag fail-closed | `node scripts/prove-freshness.js` | exit 2，打印 `npm run prove:freshness` / `--verify-live` 修复指令 |
| tracked Proof | `git ls-files -- '*cli-surface-proof.json' '*cli-surface-proof.md'` | 0 个 tracked；`git status --porcelain` 对两文件为空 |
| ratchet | `node scripts/l0-ratchet.js` | exit 0，`[✓] 精简棘轮 PASS`，基线零增长 |
| doctor | `./bin/loopx-flow doctor` | exit 0，能力矩阵与 ADR 零漂移 |
| contract | `./bin/loopx-flow gate verify contract slimming-hardening` | exit 0，冻结 SHA256 `c60e7ca4d6f0b862df30b6a137677f8a508548837b3407994dd5a24c2300753d` |
| VerifyTree | `node scripts/lint-runner.js --verify-tree-guards` | exit 0，术语/退役 Proof/ADR 引用/反孤儿 PASS |
| quick suite | `LC_ALL=en_US.UTF-8 npm run test:quick -- --from-git-diff` | exit 0，6 tests、0 fail |
| bench save/compare | `node scripts/bench-baseline.mjs --save` + `--compare`（基线取自干净 `origin/main` @ `a5c8e50`） | exit 0：`total_prod_lines` 28424→28198（-226）、`lib_bytes` 1318571→1308592（-9979）、`total_orchestration_and_skills_bytes` 1522164→1498645（-23519）；`cli_sample_median_ms` 2751→1861（-32.4%）、`unit_test_ms` 189534→186637（-1.5%），无回退 |
| Real-CLI Canary | 隔离 `LOOPX_TMP_DIR`/`LOOPX_REGISTRY` 下 `loopx pr-review --target-exact-head <PR>@<HEAD> --format json` 与 `./bin/loopx-flow review <PR> --prepare` | 见 PR 验证矩阵与最终报告（不执行 `--submit`） |

## 4. 边界

- 未修改 `specs/features/slimming-hardening/04-contract.md`（SHA256 不变）、未修改任何 `docs/adr/*.md`（0 条 `adr-accepted`）。
- 未触碰 Wave 3：`--async/--status/--resume`、`lib/workflows/review-job.js`、`lib/review/job-handle.js`、`.loopx/jobs/`、ADR-0028 均未变更。
- 未删除或弱化 Gate1/Gate2、Receipt、写范围守卫、fail-closed、运行时目录隔离、零 tracked `cli-surface-proof.*` 等既有安全断言。
- 未升版、未打 Tag、未自审 `--submit`、未自批 Gate2、未合并 PR、未直推 main；未修改 `specs/archive/**`、`docs/plans/**`、`docs/research/**`。
