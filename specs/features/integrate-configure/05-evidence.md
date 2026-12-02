# 检查记录与质量收据状态

Status: pending Gate1 re-authorization (contract revised at this head)

本文件为当前 head 的实际命令记录。第 1 轮 Gate1（`spec_commit=78db32c`，`contract_sha=b9d28256…`）之后，契约补入了「`integrate configure` 行为迁移」声明并把四门禁/收据从 AC7 移到 Verification Plan，`04-contract.md` 哈希变为 `5383f14d7087b54d70c7d5bf7ec2844a61ac81be3ffe7bfea59e0b165e8fb2e8`，因此 `Contract-Status` 退回 DRAFT，需在新 head 上重新授权。未运行 ingest，未生成或伪造 Receipt ID。

### 验证矩阵

| 检查 | 状态 | 实际结果 |
| --- | --- | --- |
| `./scripts/preflight-check.sh` | passed | exit 0，六项全绿 |
| `loopx integration-branch configure --help` | passed | exit 0，确认全部六个选项 |
| TDD red（实现前，第 1 轮记录） | passed | exit 1；47 tests、0 pass、47 fail，实际调用为旧 sync |
| `node --test tests/unit/integrate-configure.test.js` | passed | exit 0；50 tests、50 pass、0 fail |
| `node --test tests/unit/native-dispatch.test.js` | passed | exit 0；7 tests、7 pass、0 fail（旧 integrate preview/execute/status 回归） |
| `npm run typecheck` | passed | exit 0 |
| `npm run lint` | passed | exit 0，五步静态扫描全绿 |
| `npm run build` | passed | exit 0 |
| `npm run test` | passed | exit 0；672 tests / 41 suites，671 pass、0 fail、1 skipped |
| `npm run prove:freshness` | passed | `[FRESH]`，Proof 与当前 source scope 一致 |
| `bin/loopx-flow gate verify contract integrate-configure` | blocked | 契约 DRAFT，待新一轮 Gate1；按设计在此停止 |
| `bin/loopx-flow check integrate-configure` | blocked | 同上，在四门禁与 ingest 前停止 |
| strict change-quality Receipt | blocked | 无 Receipt ID；须 Gate1 通过后重新 check 由 ingest 生成 |
| 最新 head 独立 `loopx-flow review <pr>` | deferred | 由独立审查 Agent 执行并在 GitHub 留痕 |
| Gate2 / merge | deferred | 当前不合并 |

### 合并 main 后的对齐修正

- `92fae92` 上 `tests/unit/fastpath-protection.test.js` 3 个用例失败，原因是分支落后于 main（保护检查实现已更新），合入最新 main 后恢复 6/6 通过。
- 合入 main 后 ADR-0024 将显式 registry 缺失的诊断改成「显式指定的 LoopX registry 不存在」，`integrate-configure.test.js` 的 AC6 断言同步接受两种措辞，行为仍为 exit 1 且零原生调用。
- 本 PR 改动 `bin/loopx-flow`，Proof 按 #147 的 freshness 约定重新生成并提交（`scope_fingerprint=2887edaa…`）。

## AC / Test 追溯

- REQ-FACADE-1 / REQ-FACADE-2 / Story S1 / AC1,AC2,AC6 → `tests/unit/integrate-configure.test.js` 实际 NUL 分隔 argv，目标 repo 含空格并从子目录调用，独立/组合可选项、乱序及元字符。
- REQ-FAILCLOSED-1 / Story S2 / AC3,AC4,AC5 → 同一测试文件的缺项/缺值/空白/重复/未知参数零调用、native exit 7/42/127、无 CLI 和无 registry。
- REQ-NATIVE-1 / Story S3 / AC7 → 同文件 help 覆盖及 `tests/unit/native-dispatch.test.js` 旧 preview/execute/status 回归；四门禁与 Receipt 属 Verification Plan 的交付证据，不再计入 AC。

四门禁在干净工作区上整体执行，退出码均为 0；`git diff --cached --check` exit 0。

## 原生降级披露（既有门面能力缺口）

为取得真实 check 的阻断结果，仅在本 worktree 私有 `.loopx/registry.json` 注册本地 Goal，不同步共享全局 registry：

```bash
loopx --registry "$PWD/.loopx/registry.json" bootstrap --project "$PWD" \
  --goal-id integrate-configure-goal --display-name "Feature: integrate configure" \
  --state-file .loopx/goals/integrate-configure-goal/ACTIVE_GOAL_STATE.md --no-global-sync
loopx --registry "$PWD/.loopx/registry.json" configure-goal \
  --goal-id integrate-configure-goal --change-quality-enabled --change-quality-strict-receipt --execute
bin/loopx-flow check integrate-configure
```

前两条 exit 0；第三条 exit 1。原因：feature 门面尚未暴露 change-quality 配置及 no-global-sync；对应 GitHub #6 第 1/6 项，本交付 out_of_scope。未使用 `check --goal-id` 绕过契约检查。运行态、测试沙箱、依赖均不入 Git。

## 审核后续

契约已按 review 意见修订：显式声明行为迁移（旧 `integrate configure` 不再退化为 sync）、AC7 只保留文档一致性与旧命令回归。请在当前 head 上执行 `bin/loopx-flow approve contract integrate-configure --prepare`，由 `JustinIanAI` 在 PR 贴 gate=1 评论后运行 `approve contract` 锁定新 SHA，再执行 `check` 由 ingest 写严格 Receipt。独立审查必须绑定届时最新 head；Gate2 未完成前不宣称已交付。
