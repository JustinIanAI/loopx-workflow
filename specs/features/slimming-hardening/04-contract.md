# Feature Contract & Tasks: slimming-hardening

- **Contract-Status**: FROZEN & APPROVED
- **Feature Branch**: `feature/slimming-hardening`
- **LoopX Goal**: `slimming-hardening-goal`
- **Primary ADR**: `ADR-0035`（Proposed）
- **Delivery Model**: Spec Anchor + Slice PR（ADR-0030）

## 1. 结构化 Requirement

- `REQ-SLIMMING-1`：生产面预算、单调棘轮、Never Cut、分阶段目标与 Slice 验收。
- `REQ-ADR-LIFECYCLE-1`：`Absorbed` 终态、`docs/adr/archive/`、Active ≤12、检查器同时扫描 archive。
- `REQ-SHORTCUT-1`：`// shortcut:` 的 `target`/`remove-by` 格式与 L0 阻断。
- `REQ-EVIDENCE-FRESH-1`（修订）：Wave 2 起只保留 `prove:freshness --verify-live`。
- `REQ-ISSUE-PIPELINE-1`（修订）：Wave 1 退役 `scripts/fast-fix-push.sh`。
- `REQ-REVIEW-5`（修订）：Wave 3 退役 `--async/--status/--resume`。
- 产品决策全部来自 `ADR-0035`；本契约不新增平行产品规格。

## 2. AC 矩阵

| AC | Story | 可核验断言 |
|---|---|---|
| AC-1 | `Story-W0-1` | `slimming-baseline.json` 存在且 L0 棘轮在任一模块行数/AST 计数上升时非 0；基线提交 `2211723` 为 32,457L；Wave 0 新增护栏代码（含测试）≤500L |
| AC-2 | `Story-W0-1` | 缺少 `target=ADR-NNNN` 或 `remove-by=Wave-N` 的 `// shortcut:` 触发 L0 失败；到期波次后仍存在同样失败 |
| AC-3 | `Story-W0-2` | 已合入 base 的本地分支、失效 worktree、超期 `loopx-workbench/*` 在严格模式被报告并阻断；`doctor` 的远端 squash 告警不阻断 |
| AC-4 | `Story-W0-3` | `buildSourceTemplate()` 只从 `git archive HEAD` 解包；脏工作树/并发运行不再改变快照；门禁/计时脚本任一子进程非 0 即整体非 0 |
| AC-5 | `Story-W0-4` | `docs-static-check.js` 接受 `Absorbed`；归档的 `Absorbed`/`Superseded` 不要求 `adr-accepted`；`ADR-NNNN` 引用同时校验顶层与 archive |
| AC-6 | `Story-W0-4` | `docs/adr/README.md` 拆为 Active（≤12）与 Archive；Wave 0 归档 20 份 `Absorbed` + `0016`/`0018` 后 Active 为 12，`0028` 仍为 Accepted |
| AC-7 | `Story-W1-1` | `scripts/fast-fix-push.sh` 删除；Issue R0/R1/R2 仅经 `loopx-flow issue --execute` + `loopx-flow pr create --issue` 完成；同名脚本回流被守卫阻断 |
| AC-8 | `Story-W2-1` | 无 `--verify-live` 调用退出 2 并给出修复指令；`npm run prove:freshness` 等价 `--verify-live`；退出码 `0/1/2` 与叶节点裁决不变 |
| AC-9 | `Story-W3-C1` | 原生 `loopx pr-review` packet/`--check-result` 调用参数与失败退出码在差分测试中逐项一致；deletions > insertions |
| AC-10 | `Story-W3-C2` | 同步 `review` 的五段式报告、verdict、锚定 head 与发布行为在差分测试中一致；deletions > insertions |
| AC-11 | `Story-W3-C3` | `--async/--status/--resume` 退出 2 并引导到 `--prepare/--submit` 或同步 `review`；`review-job.js`、`job-handle.js`、`.loopx/jobs/` 删除；ADR-0028 归档为 `Superseded by ADR-0035` |
| AC-12 | `Story-MID-1` | Wave 0–3 结束生产面 ≤23,000L；四门禁全绿；Real-CLI Canary 实际执行；墙钟基准不退化；安全断言零删除 |
| AC-13 | `Story-W4-6` | 只有 AC-12 通过后才规划 Wave 4–6；最终目标 ≤16,330L；未通过则明确停在中期 Gate |

## 3. Scope

- **In scope**：`docs/**`、`specs/features/slimming-hardening/**`、`slimming-baseline.json`、`lib/**`、`scripts/**`、`bin/loopx-flow`、`package.json`、`tests/**`、`skills/**`、`.github/workflows/**`、`README.md`。
- **Out of scope**：任何外部产品功能；Gate1/Gate2 授权主体与签名方式；LoopX 原生状态权威；Wave 4–6 的具体范围。
- **Allowed Write Scope**: `docs/**`, `specs/features/slimming-hardening/**`, `slimming-baseline.json`, `lib/**`, `scripts/**`, `bin/loopx-flow`, `package.json`, `tests/**`, `skills/**`, `.github/workflows/**`, `README.md`
- **Spec Anchor PR 例外**：本 PR 只改 `docs/**` 与 `specs/features/slimming-hardening/**`；不改 `lib/`、`scripts/`、`tests/`，不移动现有 ADR 文件。

## 4. Verification Plan

- **四门禁**：`npm run typecheck`、`npm run lint`、`npm run build`、`npm run test`，全部 exit 0。
- **Real-CLI Canary**：在隔离 `LOOPX_TMP_DIR` 与 `LOOPX_REGISTRY` 下实际调用 `loopx pr-review`（packet、`--check-result`）与 `loopx-flow review`；禁止只跑 mock。
- **契约黄金测试**：固定原生调用 argv、schema 归一化、失败退出码与五段式发布行为。
- **差分测试**：删除前后对固定 fixtures 对比输出；任何行为差异必须显式记录并解释。
- **墙钟基准**：`node scripts/bench-baseline.mjs --save` 与 `--compare`；每个 Slice PR 的墙钟不得退化。
- **文档静态核验**：`node scripts/docs-static-check.js --base main` 零死链、ADR 元数据合法、`REQ-*` 可解析。
- **安全断言**：Gate1/Gate2、Receipt、写范围守卫、fail-closed、运行时目录隔离的既有测试不得删除或弱化。

## 5. 依赖顺序 (Dependency Order)

`Story-W0-1` → `Story-W0-2` → `Story-W0-3` → `Story-W0-4` → `Story-W1-1` → `Story-W2-1` → `Story-W3-C1` → `Story-W3-C2` → `Story-W3-C3` → `Story-MID-1` → `Story-W4-6`（可选）。

- Wave 0 必须先完成护栏与 ADR 归档，再进入任何删除。
- Wave 1/2/3 各自独立 Slice PR、独立 Gate 2；后一波不得在前一波未合入时启动。
- Wave 3 的 C1/C2/C3 是 3 个独立 Slice PR，不得合并。

## 6. 多 PR 切片边界

| 切片 | 允许修改 | 禁止修改 |
|---|---|---|
| Spec Anchor（本 PR） | `docs/**`、`specs/features/slimming-hardening/**` | `lib/**`、`scripts/**`、`tests/**`、现有 ADR 文件移动 |
| Wave 0 | 护栏代码、`slimming-baseline.json`、ADR archive 与检查器 | 不删除三条退役轨 |
| Wave 1 | `scripts/fast-fix-push.sh` 退役及相关测试/文档 | 不动 `--async` 与 `prove-freshness` legacy |
| Wave 2 | `scripts/prove-freshness.js` legacy 退役与命令面 | 不动 `--async` |
| Wave 3-C1/C2/C3 | 各自声明的审查收敛文件 | 不互相抢改同一文件；C1/C2 不删 `--async`，C3 才删 |

## 7. 硬约束

- Wave 0 新增代码预算 ≤500L（含测试）。
- ADR 34 → Active 11（≤12）提前在 Wave 0 落地；Wave 0 后 Active 暂为 12（含仍在现行的 `0028`），Wave 3 后稳定 11。
- Wave 0–3 结束 ≤23,000L（约 -30%）是中期 Gate 硬线；最终目标 ≤16,330L（约 -50%）。
- 每个 Slice PR：`deletions > insertions` + 四门禁 + Real-CLI Canary + 墙钟基准不退化 + 原生 `review` + 独立 Gate 2。
- `prove:freshness` legacy / `fast-fix-push.sh` / `--async` 的退役边界严格按 ADR-0035 D3 执行，不得提前或绕过条件。

## 8. 任务清单 (Tasks)

- [ ] t1: Wave 0 护栏与基线棘轮
- [ ] t2: Wave 0 worktree/分支守卫与 harness 快照
- [ ] t3: Wave 0 ADR 归档与检查器升级
- [ ] t4: Wave 1 `fast-fix-push.sh` 退役
- [ ] t5: Wave 2 `prove:freshness` legacy 退役
- [ ] t6: Wave 3-C1 审查合一切片
- [ ] t7: Wave 3-C2 审查合一切片
- [ ] t8: Wave 3-C3 审查合一切片与 `--async` 退役
- [ ] t9: 中期 Gate 复核与 Wave 4–6 决策
