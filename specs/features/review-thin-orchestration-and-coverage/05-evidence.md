# Quality & Verification Evidence: review-thin-orchestration-and-coverage

- **Status**: PHASE_0_SPEC_ANCHOR_READY
- **Feature**: `review-thin-orchestration-and-coverage`
- **LoopX Goal**: `review-thin-orchestration-and-coverage-goal`
- **Phase 0 Baseline**: `origin/main` @ `6c48354`（Goal 1 `S4` PR `#260` 已合入）

## 1. Phase 0 源码与上游实证

1. **前置依赖核验**：`git log -n 1 main` 确认 `6c48354 feat(thin-shell): S4 add P7/P3/P4 carriers, golden tests, and migrate mode-a test (#260)` 已合入主干，满足 Goal 2 启动硬前置。
2. **LoopX 原生能力实证**：本机 `loopx 2.4.4` 执行 `loopx pr-review --help` 确认已原生支持 `--risk-lane {fast_lane,slow_lane,all}`、`--reviewer-model-family {gpt,gemini,claude,deepseek,qwen}`、`--target-exact-head`、`--check-result`。
3. **现行代码核查**：
   - `lib/workflows/review.js`（991 行）：`parseReviewArgs` 尚未支持 `--risk-lane` / `--reviewer-model-family` 透传。
   - `lib/review/host-delegation.js`（1,002 行）：`--prepare` / `--submit` 尚无 `timings.json` 打点、`static-pass-summary.md`、`U − V` 覆盖集及 `anchor_gone` 预检。
   - `lib/review/body-format.js`（280 行）：仍存在中文标题正则硬插块（第 99、117 行）。
   - `.gitignore`：整目录忽略 `.loopx/`，尚未配置 `!.loopx/pr-review-profile.json` 白名单。
   - `docs/adr/README.md`：Active ADR 当前 10/12；本 PR 仅修订既有 `ADR-0026` 与 `ADR-0034`，不新增 ADR 编号，严守 `≤12` 上限。

## 2. Phase 0 验证矩阵（实测结果）

| 检查项 | 命令 | Real-vs-Mock | 状态 | 备注 |
|---|---|---|---|---|
| 环境与能力体检 | `./bin/loopx-flow doctor` | `real` | `passed` | Preflight 6/6 PASS、A1 能力目录 33 项可用、ADR 状态一致、Active 10/12 |
| L0 实时预审准入 | `./bin/loopx-flow pre-review --l0-only` | `real` | `passed` | VerifyTree 30 节点 + L0 全部 9 项守卫 PASS（受影响 L1 节点 0 个，纯文档 PR） |
| 静态四门禁（Typecheck/Lint/Build） | `npm run typecheck && npm run lint && npm run build` | `real` | `passed` | `tsc --noEmit`、`gate-lint.sh` 12/12 + `l0-ratchet`、`gate-build.sh` 全绿 |
| 本地全量单测（主工作区） | `npm run verify` | `real` | `failed` | 退出码 1：仅 2 项本机工作区状态隔离断言失败（`native-dispatch.test.js:255` 检出主工作区预存 4 个未跟踪图片，`packaging-install-e2e.test.js:758` 检出本机既有 `.loopx/registry.json`），其余单测全绿；见下行干净 CI 检出实测结果 |
| CI 干净检出全量门禁 | GitHub Actions `Four Gates` / `Four Gates (Node 25)` / `Proof Freshness` / `Reviewer Contract (loopx 2.4.4)` | `real` | `passed` | PR `#262` @ `c712a89`（及 `4fd4cde`）干净检出 4/4 CI Checks 全部 `SUCCESS`（rebase 至 `origin/main@b751267` 并推送修订后将由 CI 对新 HEAD 重跑复验） |
| 文档静态三项 | `node scripts/docs-static-check.js --base origin/main --head HEAD` | `real` | `blocked` | `[2/3] cross_refs PASS`、`[3/3] markdown PASS`；`[1/3] adr_metadata` 仅待 Owner 在 PR 上发布 `adr-accepted: docs/adr/0026-review-governance.md` 与 `adr-accepted: docs/adr/0034-acceptable-tree-and-thin-review-adapter.md`（预期人工断点） |
| Gate1 契约预检 | `./bin/loopx-flow approve contract review-thin-orchestration-and-coverage --prepare` | `real` | `passed` | `gate1SpecComplete` 通过，`contract_sha` 与 `spec_commit` 已锁定待 Owner 签批 `gate=1` |

## 3. 切片实测证据指针（S1–S4 实现阶段回填）

- **S1**：5–10 PR 分阶段墙钟基线表（`timings.json`）、本地可信 diff 与 `gh pr diff` 对齐结果
- **S2**：`U − V` 覆盖集双 P1 早退反例实测、`body-format.js` 净减行数与黄金契约测试
- **S3**：三切口集成测试、A1 外部扩展 `degraded_unbound` / `BLOCK` 实测、`anchor_gone` 检出证据
- **S4**：Q01–Q10 反例矩阵全绿报告、真实 PR 配对回放与 `loopx-flow close` 8 项终验摘要
