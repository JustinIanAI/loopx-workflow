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
| 全量单测 | `npm run test` | 846 用例，0 fail，`real 126.53s` |
| 并发 harness 5 轮 | `node --test --test-concurrency=4 tests/unit/verification-harness*.test.js` | 5/5 轮各 25/25，0 fail |
| 实时 cli-surface Proof | `node scripts/prove-freshness.js --verify-live` | exit 0，`[FRESH-LIVE] ... steps=5`，工作区保持干净 |
| Doctor 冷启动 | `/usr/bin/time -p ./bin/loopx-flow doctor` | `real 7.44s` |
| Doctor 热命中 | `/usr/bin/time -p ./bin/loopx-flow doctor` | `real 0.70s`（< 1.5s） |
| 增量单测 | `/usr/bin/time -p npm run test:quick` | `real 6.76s`，82 用例 0 fail |
| 预审聚合 | `runPreReviewCheck(ctx, { quiet: true })` | `55ms`，12 个受影响节点，0 违规 |
| 写范围核验 | `./bin/loopx-flow check ...` 首段 | `[✓] 写范围核验通过（contract_allowed_write_scope）` |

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
| AC-5 | 上述 5 轮并发 harness |
| AC-6 | `tests/unit/run-unit-tests-*.test.js` + `npm run test:quick` 基准 |
| AC-7 | doctor 冷/热基准 |
| AC-8 | `tests/unit/acceptable-tree.test.js`（23 用例） |
| AC-9 | `tests/unit/pre-review-check.test.js`（14 用例）+ 55ms 实测 |
| AC-10 | `tests/unit/gate-cache.test.js` + 全量四门禁 exit 0 |

## Real-vs-Mock

- `prove:freshness --verify-live` 使用本机真实 `loopx 2.3.0` 执行冷启动 Prove（`real_vs_mock: real`）；CI 使用锚定 `loopx==2.4.2` 的隔离 venv。
- 其余为确定性本地门禁（无模型调用、无网络）。
