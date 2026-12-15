# User Stories & Sizing: slimming-hardening

本 Feature 采用 Technical Story；每个 Story 至少关联一条可观察 AC（见 [04-contract.md](04-contract.md) 的 AC 矩阵）。

| Story ID | 内容 | AC 关联 | 波次 |
|---|---|---|---|
| `Story-W0-1` | 建立 `slimming-baseline.json` 与 L0 单调棘轮；实现 `// shortcut:` 检查；护栏新增代码（含测试）≤500L | AC-1、AC-2 | Wave 0 |
| `Story-W0-2` | 实现本地 worktree/分支泄漏守卫，严格模式阻断，远端 squash 判定留在 doctor 告警 | AC-3 | Wave 0 |
| `Story-W0-3` | `verification-harness-helper.js` 改用 `git archive HEAD` 快照；门禁/计时脚本启用 `pipefail` / 子进程退出码传播 | AC-4 | Wave 0 |
| `Story-W0-4` | 升级 `docs-static-check.js` / `acceptance-rules.js` / `doctor.js` 支持 `Absorbed` 与 archive；拆分 README 为 Active/Archive；归档 20 份 `Absorbed` + `0016`/`0018` | AC-5、AC-6 | Wave 0 |
| `Story-W1-1` | 收敛壳/透传；删除 `scripts/fast-fix-push.sh`，迁移测试与文档到 `loopx-flow issue` + `loopx-flow pr create --issue` | AC-7 | Wave 1 |
| `Story-W2-1` | `prove` 面合一；`npm run prove:freshness` 等价 `--verify-live`；删除 legacy 无入库 Proof 分支，退出码语义不变 | AC-8 | Wave 2 |
| `Story-W3-C1` | 审查合一切片 C1：在不改变原生 `loopx pr-review` 契约的前提下收敛重复装配 | AC-9 | Wave 3 |
| `Story-W3-C2` | 审查合一切片 C2：继续收敛重复装配，保持同步 `review` 行为不变 | AC-10 | Wave 3 |
| `Story-W3-C3` | 审查合一切片 C3：删除 `--async/--status/--resume`、`review-job.js`、`job-handle.js` 与 `.loopx/jobs/`；ADR-0028 归档为 Superseded | AC-11 | Wave 3 |
| `Story-MID-1` | 中期 Gate：Wave 0–3 结束 ≤23,000L；四门禁、Real-CLI Canary、墙钟基准与安全断言零退化 | AC-12 | 中期 Gate |
| `Story-W4-6` | 可选 Wave 4–6：仅在中期 Gate 放行后规划，最终 ≤16,330L | AC-13 | 中期 Gate 之后 |

## AC 关联说明

- 每个 Story 的 AC 都要求可观察的 before → after，不接受“代码已改”作为证据。
- 删除类 Story 的 AC 必须同时包含 `deletions > insertions` 与原生契约黄金测试/差分测试。
- 中期 Gate 的 AC 必须给出实际行数、墙钟数据与安全断言清单。
