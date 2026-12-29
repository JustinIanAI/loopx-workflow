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

- **汇总**：5 个真实 PR 的 diff 拉取耗时从 `1,123–3,349 ms`（中位数 `1,516 ms`）降至 `58–89 ms`（中位数 `75 ms`），单阶段提速 **15.8×–37.6×**（中位数 **20.2×**）；叠加请求级 `getPrSnapshot` 与 `check-runs` 去重（消除同次调用内 3–4 次冗余远端 API 往返，`--submit` 发布前远端 HEAD 零漂移复核保持显式绕过缓存），实现可量化单调提速。
