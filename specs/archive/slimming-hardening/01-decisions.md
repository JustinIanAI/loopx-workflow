# Architecture Decisions: slimming-hardening

- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-12-14 16:34:38)
- **Feature**: slimming-hardening
- **Product decisions**: 见 [ADR-0035](../../../docs/adr/0035-slimming-guardrails-and-retirement.md)（Accepted）；本文件只记录该胶囊“怎么实现”。
- **Delivery model**: 见 [ADR-0030](../../../docs/adr/0030-feature-object-model-and-multi-pr-delivery.md)（Spec Anchor + Slice PR）。

## D1 预算与统计口径

- 采用与 `scripts/bench-baseline.mjs` 相同范围：`lib/**` + `bin/loopx-flow` + `scripts/**`。
- `slimming-baseline.json` 记录逐模块代码行（去空行/纯注释）与 AST 顶层/函数节点数；基线提交 `2211723` 为 32,457 行。
- 棘轮只允许下降；任何模块上升即 L0 失败。下降后在同一 PR 写回基线。
- 否决用 `wc -l` 直接判定：注释与空行会制造假下降，也不允许按行数拆分文件。

## D2 护栏挂载点

- L0 护栏挂在 `npm run lint`（`scripts/lint-runner.js`）与 `pre-review-check.js` 的确定性段，不进入运行时热路径。
- 护栏自身纳入同一预算；Wave 0 新增代码（含测试）≤500 行。
- 失败信息必须给出模块、当前值、基线值、到期波次与修复命令。

## D3 `// shortcut:` 的机械格式

- 固定格式：`// shortcut: <reason>; target=ADR-NNNN; remove-by=Wave-N`。
- L0 解析 `target` 与 `remove-by`；缺失任一即失败；到期波次后仍存在即失败。
- 允许在注释后续行补充说明，但机器只读首行键值。

## D4 worktree/分支守卫的离线边界

- L0 只用本地 Git 事实：`git branch --merged <base>`、`git worktree list --porcelain`、分支最后提交时间。
- 远端 squash-merged 需要 GitHub API，放在 `doctor` 做非阻断告警，不进入 L0 预算。
- 守卫默认只报告；`verify` 严格模式把命中转成非 0。

## D5 harness 快照确定性

- `verification-harness-helper.js` 的 `buildSourceTemplate()` 改为 `git archive HEAD` 解包到 `mkdtemp` 目录。
- 解包后只需 `git init` + 初始提交，不再从活动工作树复制，也不再受未跟踪文件影响。
- shell 门禁/计时脚本统一 `set -euo pipefail`；Node 计时脚本检查每个 `spawnSync` 的 `status`，非 0 立即失败。

## D6 ADR 归档的落地顺序

- 先升级检查器（`docs-static-check.js`、`acceptance-rules.js`、`doctor.js`），再移动文件；避免归档当天出现“合法状态被旧检查器拒绝”。
- `docs/adr/README.md` 先拆 Active/Archive 两段，再批量移动；移动后用双向索引校验兜底。
- Wave 0 归档 20 份 `Absorbed` + `0016`/`0018`；`0028` 在 `--async` 仍可用期间保持 Accepted，Wave 3 再归档为 `Superseded by ADR-0035`。
- 每份归档 ADR 的状态行写 `Absorbed by ADR-NNNN` 或 `Superseded by ADR-NNNN`，目标必须是 Active ADR（`0018` 保留既有 `Superseded by ADR-0019`，并在 Archive 索引注明最终锚点 `0020`）。

## D7 三条退役的先后依赖

- Wave 1 先退 `scripts/fast-fix-push.sh`：它只依赖 `issue`/`pr` 命令面，风险最低，且可先迁移测试断言。
- Wave 2 再退 `prove:freshness` legacy：先让 `npm run prove:freshness` 等价 `--verify-live`，再删除 legacy 读取分支。
- Wave 3 最后退 `--async`：必须先证明宿主委派覆盖长审查与续跑/状态查询，再删句柄与 worker。
- 任一波次未满足退役条件时停在当前波次，不用“先删后补”推进。

## D8 Slice 顺序与验收

- Wave 3 的 C1/C2/C3 各自独立 PR、独立 Gate 2；禁止合并成一个大 PR。
- 每个 Slice PR 必须满足 `deletions > insertions`、四门禁、Real-CLI Canary、墙钟基准不退化、原生 `review` 通过。
- 涉及原生 `loopx pr-review` 的删除，先加契约黄金测试与差分测试，再删除实现。
- 中期 Gate 以 ≤23,000L 为硬线；未达标不进入 Wave 4–6。

## D9 中期 Gate（AC-13）最终决策与 v1.2.2 收官（2026-12-15）

- 2026-12-15 主人经飞书 Card 2.0 一键决策（`approve_c3_and_release_v122`）：批准合入 Wave 3-C3（PR `#223`）后**诚实停在中期 Gate（AC-13）**，归档本胶囊并发布 `v1.2.2`。
- 事实依据：L0 生产面 `25,643L`（基线锚点 `32,457L`，累计净降 `6,814L` / `−21.0%`），距 AC-12 的 `≤23,000L` 硬线仍差 `2,643L`；剩余 Top-15 模块中 11 个（72%）为 `Never Cut` 的安全与协议核心，不以牺牲安全换取行数指标，不授权 Wave 4–6。
- 因此按 `ADR-0035` 中期 Gate 约定停止继续瘦身，将 `specs/features/slimming-hardening/` 整包归档至 `specs/archive/slimming-hardening/`，并以本胶囊全部 7 个已合入 PR 的实证发布 `v1.2.2`（详见 [evidence/midpoint-gate.md](evidence/midpoint-gate.md) 与 [docs/releases/v1.2.2.md](../../../docs/releases/v1.2.2.md)）。这符合契约 AC-13「未通过则明确停在中期 Gate」。
