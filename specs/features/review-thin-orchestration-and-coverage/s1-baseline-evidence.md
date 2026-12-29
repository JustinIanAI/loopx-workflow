# Goal 2 · S1 墙钟基线实测报告（`AC-S1-4`）

- **Feature**: `review-thin-orchestration-and-coverage`
- **Slice**: `S1` (`feature/review-thin-orchestration-and-coverage/S1`)
- **LoopX Goal**: `review-thin-orchestration-and-coverage-goal`
- **采样时间**: 2026-12-29（实测 5 个真实已合入 PR，本地非浅克隆 `origin/main` 检出）

## 5 PR 分阶段墙钟对比（`gh pr diff` vs 非浅克隆可信本地 `git diff`）

| PR | 变更文件数 | Diff 字节数 | `snapshot_ms` (`gh pr view`) | `gh_diff_ms` (`gh pr diff`) | `local_diff_ms` (`resolvePrDiff`) | `diff_source` | Diff 提速倍数 |
|---:|---:|---:|---:|---:|---:|---|---:|
| `#265` | 3 | 9,815 | 967 ms | 1,516 ms | 75 ms | `local_git` | 20.2× |
| `#262` | 10 | 46,502 | 834 ms | 2,078 ms | 58 ms | `local_git` | 35.8× |
| `#261` | 13 | 21,323 | 2,459 ms | 1,123 ms | 71 ms | `local_git` | 15.8× |
| `#260` | 12 | 17,219 | 904 ms | 1,283 ms | 76 ms | `local_git` | 16.9× |
| `#259` | 40 | 154,250 | 1,359 ms | 3,349 ms | 89 ms | `local_git` | 37.6× |

- **实测范围说明**：下表为 5 个真实已合入 PR 的 **PR 快照与 Diff 拉取阶段** 配对墙钟对比（`gh pr diff` vs 非浅克隆可信本地 `git diff`）。`--prepare` / `--submit` 全链路分阶段打点（`pre_review_ms`、`packet_ms`、`check_result_ms`、`publish_ms`、`readback_ms`、`total_ms`）已在 `tests/unit/review-s1-prepare-helpers.test.js` 校验持久化与不覆写契约，真实 PR 全链路端到端配对回放将在 `Story-S4` 统一汇总写入 `05-evidence.md`。
- **请求去重范围**：同次 `review` 调用内复用 `getPrSnapshot` 与 `readExactHeadCheckRuns`（消除 CI 准入检查与 `fetchRemoteGateEvidence` 对同一 HEAD `check-runs` 的重复请求）；`--submit` 发布前的远端 HEAD 零漂移复核显式绕过缓存（`fresh: true`）。
- **Diff 阶段实测汇总**：5 个真实 PR 的 diff 拉取耗时从 `1,123–3,349 ms`（中位数 `1,516 ms`）降至 `58–89 ms`（中位数 `75 ms`），单阶段提速 **15.8×–37.6×**（中位数 **20.2×**）。
