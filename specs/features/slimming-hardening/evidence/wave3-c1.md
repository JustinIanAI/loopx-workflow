# Wave 3-C1 评审契约收敛证据（AC-9 / Story-W3-C1）

- 分支 `slimming-wave3-c1-review-contract`（`origin/main` @ `48e2fb6`）；`04-contract.md` 与 `docs/adr/*.md` 未改；ADR-0035 D3.3/D4。
- 黄金+差分：`tests/unit/review-native-contract-golden.test.js` 固定夹具锁定 packet / `--check-result` argv、退出码透传与 fail-closed、`pull_request_review_result_v1` 归一化、`--prepare`/`--submit`/`--verify-fixes` 边界；收敛前后 5 组断言逐项全等（0 漂移）。
## 1. 边界
| 切片 | 范围 | 本切片动作 |
|---|---|---|
| C1 | packet / `--check-result`、归一化、host delegation 边界 | 删除重复 JSON 解析/子进程/packet 装配/normalizer 重复逻辑与死导出，行为锁定 |
| C2 | `--async`/`--status`/`--resume` 与 job 生命周期 | 原样保留：`review-job.js`、`job-handle.js`、`.loopx/jobs/`、ADR-0028 未触碰 |
| C3 | 剩余死代码/冗余薄壳全面清理 | 不在本切片；`native-check.js`（9 行唯一 argv 点）与 `shell.js`（共享 spawn）保留 |
## 2. 剩余精简清单
- `host-delegation.js` 870 行、`verify-fixes.js` 收据/评论读取仍有合并空间；`pr-body.js` 与 `lib/pr/body-generator` 职责可再收拢。
- 净删：production `+116/−294`；整份 diff `+280/−294`（严格 `deletions > insertions`，净删 14 行）。
## 3. 门禁
- typecheck / lint（`[L0-ratchet] PASS`）/ build / 全量 `npm run test` 全绿；`prove:freshness`、`doctor`、Gate `slimming-hardening` 结果见 05-evidence。
