# Wave 3-C2 同步 review 契约与静默收敛证据（AC-10 / Story-W3-C2）

- 分支 `slimming-wave3-c2-sync-review`（基于 `origin/main` @ `8b17870`，Wave 3-C1 PR #220 已合入）；`04-contract.md` 与 `docs/adr/*.md` 未改（0 条 `adr-accepted`）；ADR-0035 D3.3/D4。
- 黄金+差分：`tests/unit/review-sync-contract-golden.test.js` 固定夹具锁定五段式中文报告 + English verdict、精确 HEAD 绑定、`--prepare`/`--submit` 共享上下文/评论渲染/receipt 缓存、精确 HEAD check-runs 最新运行选择与 fail-closed 退出码；重构前基线实跑 3/3 PASS，收敛后同测试 3/3 PASS（断言逐项全等，零行为漂移）。
## 1. 收敛范围（全部为同步 review 共享层）
| 模块 | 收敛内容 |
|---|---|
| `lib/workflows/review.js`、`lib/review/verify-fixes.js` | check-run 最新运行排序与分页解析收敛为单一实现，删除重复 request/branch 分叉；`cmdRespond` 复用单次生成结果 |
| `lib/review/host-delegation.js`、`lib/review/state-kernel.js` | 合并重复拒绝/日志/状态写入路径（`reject`/`saveStage`/`createStateDir`/`readJsonObject`），删除冗余 helper 与空锁 helper |
| `lib/review/result-normalizer.js`、`pipeline-steps.js`、`body-format.js`、`prompt-builder.js`、`model-runner.js`、`receipt-store.js`、`cache-store.js`、`lib/workflows/authentic-review.js` | 合并重复 require/解析/章节插入/路径判定，删除死导出、未用参数与重复上下文装配 |
| 边界保持 | `--async/--status/--resume`、`review-job.js`、`job-handle.js`、`.loopx/jobs/`、ADR-0028 原样未动；异步测试保持通过 |
## 2. 净删与中期 Gate 缺口
- 生产面 diff：`12 files changed, +226 / -422`（净删 196 行物理 diff；`slimming-baseline.json` 以 `node scripts/l0-ratchet.js --update --wave 3` 写回，保留 `reference_baseline_commit="2211723"`、`reference_baseline_total_lines=32457`）。
- L0 生产代码行：`26,279 → 26,107`（净降 172 行），全部改动模块 code lines / top_level / functions 均 ≤ 基线；`[L0-ratchet] PASS`。
- 距中期 Gate `≤23,000L` 仍差 `3,107L`。Wave 3-C3 退役 `--async/--status/--resume`（直接删 `review-job.js` 213L + `job-handle.js` 78L + review/worker 调用点与配置引用）预计实际释放约 `400–480L` 生产代码；即使全部计入，中期门仍余约 `2,630–2,710L` 缺口，AC-12 需如实标未达标，不得伪造达成。
## 3. 门禁
- 目标证据：typecheck / lint（含 L0 棘轮）/ build / 全量 `npm run test`、`prove:freshness`、`doctor`、Gate `slimming-hardening`、VerifyTree、`test:quick --from-git-diff`、bench save/compare 均见 Slice PR 验证矩阵与最终执行报告（本文件仅记录 Wave 3-C2 静态证据事实）。
