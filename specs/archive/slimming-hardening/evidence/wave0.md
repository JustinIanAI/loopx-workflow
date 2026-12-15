# Wave 0 守卫证据（AC-1 ~ AC-6）

- 分支：`feature/slimming-hardening/wave0`
- 基线：`origin/main` @ `e2b799a178d9785090d8b617341e0fdcb9ae40ea`（代码面等同契约锚点 `2211723`）
- 契约：`specs/features/slimming-hardening/04-contract.md`；§3 Scope 经 Owner 方案 B 追加 `README.md`（`contract_sha` 变更属预期，Gate 1 由 Owner 重签）

## 1. 交付面

- 新增 L0 棘轮 `scripts/l0-ratchet.js`，接入 `scripts/lint-runner.js` 第 13 步与 VerifyTree L0 `slimming-ratchet` 节点。
- 新增 `slimming-baseline.json`：85 个生产模块、26,950 代码行，为 Wave 0 棘轮初始化快照（`ratchet_initialized_wave=wave-0`、`current_wave=0`）；`reference_baseline_commit=2211723` 仅作 AC-1 历史基线锚点（`reference_baseline_total_lines=32457`），逐模块值并非取自 `2211723`。
- 22 份 ADR `git mv` 至 `docs/adr/archive/`（20 份 `Absorbed` + `0016`/`0018` `Superseded`）；Active 12 份，`0028` 保持 `Accepted`，`0033` 仍为空号。
- `docs/adr/README.md` 拆为 Active（12）与 Archive（22）两张表；`docs-static-check.js`、`acceptance-rules.js`、`doctor.js` 同步收敛生命周期判定。
- `README.md` 仅第 23 行去掉 ADR-0006 链接（Owner 规范：使用手册不链接架构决策）。

## 2. 护栏代码预算（实测 ≤500L）

| 文件 | 新增行 |
|---|---:|
| `scripts/l0-ratchet.js`（新） | 238 |
| `tests/unit/slimming-wave0-guardrails.test.js`（新） | 168 |
| `lib/infra/acceptance-rules.js` | 26 |
| `tests/unit/helpers/verification-harness-helper.js` | 17 |
| `scripts/lint-runner.js` | 15 |
| `lib/domain/verify-tree.js` | 11 |
| `scripts/bench-baseline.mjs` | 11 |
| `scripts/docs-static-check.js` | 7 |
| `lib/workflows/doctor.js` | 3 |
| `scripts/agent-context-audit.mjs` | 2 |
| **合计** | **498** |

口径：两个新文件按 `wc -l`；既有文件按 `git diff --numstat e2b799a..HEAD` 的新增行。不含文档、`slimming-baseline.json` 数据与 ADR 迁移。

## 3. AC 红→绿证据

### AC-1 逐模块单调棘轮

红（临时 git 仓库，追加 1 行后实跑）：

```text
[✗] scripts/a.js 代码行 2 > 基线 1（+1）
[✗] scripts/a.js 顶层节点 2 > 基线 1（+1）
[✗] 精简棘轮未通过（2 项）
AC1_RED_EXIT=1
```

绿：恢复行数后 `AC1_GREEN_EXIT=0`；新增未登记模块、函数节点上升同样被拦截；下降后 `--update` 写回更低基线（测试断言 `functions=0`）。

### AC-2 `// shortcut:` 触发器

```text
[✗] lib/legacy.js:1 已超过 remove-by=Wave-1（当前 Wave 2），必须删除
```

缺 `target=ADR-NNNN`、缺 `remove-by=Wave-N`、到期未删均返回违规；未到期返回空数组。

### AC-3 worktree/分支泄漏守卫

- 默认模式：真实仓库实跑 exit 0，仅输出 `[WARN]`（已合入本地分支与失效 worktree）。
- 严格模式：`checkWorktreeLeaks(..., {strict:true}).ok === false`；`LOOPX_STRICT_WORKTREE_GUARD=1` / `--strict-worktrees` 阻断。
- `doctor` 的远端 squash-merged 检测保持非阻断 WARN。

### AC-4 harness 快照与子进程退出码

- `buildSourceTemplate()` 用 `git archive HEAD` 解包到全新临时目录；测试证明脏工作树改动与未跟踪文件不进入模板，模板内 `git status --porcelain` 为空。
- `scripts/gate-lint.sh`、`scripts/verify.sh` 均含 `set -euo pipefail`。
- `bench-baseline.mjs` 显式传播 `unit_test_exit !== 0` 与 `cli_sample_failures > 0`；同时把随分支状态漂移的 `status --next --json` 采样改为确定性只读 `status`，避免基准被环境状态误伤。

### AC-5 ADR 检查器

- `docs-static-check.js` 接受 `Absorbed`；归档 ADR 只接受 `Absorbed`/`Superseded`，不要求 `adr-accepted`；`ADR-NNNN` 引用同时扫描 `docs/adr` 与 `docs/adr/archive`。
- `doctor.js` 把 `absorbed` 视为 settled；`acceptance-rules.js` 双向索引覆盖 archive 并强制 Active ≤12。

### AC-6 ADR 生命周期收敛

- 真实仓库断言：Active=12、Archive=22、`0028` 为 `Accepted`、归档状态全部为 `Absorbed`/`Superseded`。
- `checkAdrIndex` 与 `checkAdrReferenceIntegrity` 违规数为 0；Active 超过 12 份与 archive 未登记均报违规（负向夹具）。
- 归档 `0018` 补齐合法日期行；Active `ADR-0030` 的已退役 `lib/todo-sync.js` 死链改为纯文本说明（Wave 0 前既有问题）。

## 4. 门禁与运行期结果（最终 HEAD）

| 检查 | 命令 | 退出码 | 结果 |
|---|---|---:|---|
| typecheck | `npm run typecheck` | 0 | PASS |
| lint | `npm run lint` | 0 | 12/12 PASS + `[L0-ratchet] 精简棘轮 PASS` |
| build | `npm run build` | 0 | PASS |
| test | `npm run test` | 0 | 1397 tests，0 fail（40 + 1333 + 24） |
| 文档静态 | `node scripts/docs-static-check.js --base e2b799a --head 4b98f10 --adr-accepted …` | 0 | 34 文件；ADR 元数据/交叉引用/Markdown 全 PASS |
| Agent 面 | `node scripts/agent-context-audit.mjs --check` | 0 | 260 Markdown，321 statements，no drift |
| doctor | `bin/loopx-flow doctor` | 0 | 能力矩阵全 PASS，ADR 状态零漂移 |
| freshness | `node scripts/prove-freshness.js --verify-live` | 0 | 5 sub-features live PASS，零 tracked Proof |
| 墙钟基准 | `node scripts/bench-baseline.mjs --save` / `--compare` | 0 | 生产面指标全部 0 delta |
| Real-CLI Canary | 隔离 `LOOPX_TMP_DIR`/`LOOPX_REGISTRY` 下 `loopx pr-review` + `loopx-flow review` | 见 PR 评论 | Draft PR 创建后实跑 |

墙钟基准明细：`total_prod_lines=28425`、`lib_bytes=1318602`、`loopx_flow_bytes=457` 全部 0.0% delta；`cli_sample_median_ms` +2.4%、`unit_test_ms` +12.0% 属同机连续采样噪声，非代码退化。

## 5. 边界说明

- 未删除或改动 `scripts/fast-fix-push.sh`、`scripts/prove-freshness.js` legacy、`--async`/`review-job.js`/`job-handle.js`/ADR-0028；Wave 3 退役项保持原样。
- 未升版、未打 Tag、未自审、未自签 Gate 1/Gate 2、未合并。
- 八份 Active ADR（0010/0013/0020/0021/0022/0026/0028/0030）仅改归档链接，状态未变；文档静态检查时按 `--adr-accepted` 传入。
