# ADR-0031：审查四门禁改为投影同一 head 的收据

- **状态**：Absorbed by ADR-0013
- **日期**：2026-12-06
- **关联**：[ADR-0013](../0013-align-review-architecture-with-loopx-philosophy.md)（两阶段解耦；本 ADR 修订其决策 2 中「审查主机实测四门禁」）、[ADR-0008](../0008-application-orchestration-layer.md)（编排层不另建权威）、[ADR-0011](0011-evidence-traceability-and-quality.md)（证据与 head 绑定）、[ADR-0028](../0028-async-review-execution.md)（异步作业；本 ADR 不改模型超时）

## 背景

审查 worker 在模型启动前用 `spawnSync` 重跑 `npm test`，600 秒到点被杀掉，证据写成 `FAILED (exit null)`。`validation_matrix:test` 因此变成未解决失败，并拖垮 `repository_required_checks`。这是等待时长，不是测试断言结果。全量套件已由 `loopx-flow check` 写入带 `head` 的 `loopx_flow_gate_results_v0`。

ADR-0013 决策 2 要求主机把四门禁退出码装进 `validation_matrix`。该句把「主机实测」理解成审查进程再跑一遍全量套件。本 ADR 把证据来源改成同一 head 的收据投影。

## 决策

审查主路径不再调用 `gates()`。四门禁行按 `gate_evidence_path` 的顺序投影：先看 `gate-results-<scope>.json`（scope 为 feature 或 goal，文件名只保留 `A-Za-z0-9._-`），再看其它 scoped 文件，最后看 `.loopx/state/gate-results.json`。只采用 `head` 与被审 `headRefOid` 大小写不敏感相等的收据。多份收据对同一 head 的投影不一致时不采用。

- 收据 `passed` 且 `exit_code === 0`：行 `passed`。
- 收据 `failed` 且退出码是数字：行 `failed`，保留该退出码。
- 收据缺失、head 不一致、`not_run`、`FAILED (exit null)` 或命令超时：行 `unverified` / `NOT_RUN`，不写 `exit_code: 1`，不附 `failure_attribution.disposition = unresolved`。
- 模型点名的已有测试文件仍由主机执行 `node --test`，单文件预算 600 秒。超时记 `ETIMEDOUT`；`SIGKILL` 记 `HOST_KILLED`；其它信号记 `HOST_SIGNAL`；没有数字退出码且没有信号记 `HOST_INCOMPLETE`。这些都是行 `unverified`，进程 `NOT_VERIFIED` 退出，不调用 `gh`，不写审查缓存。
- 只有同一 head 收据里的未跑门禁，才允许在点名测试已通过且没有数字失败时改为 `required: false`，并写明 `skip_or_failure_reason`。没有收据时这些行保持 `required: true`。
- 远端 CI 失败是 `required: true` 的 `failed` 行。其余远端状态仍是 `required: false` 的诊断行。
- `--no-publish` 是本地预览：不写 GitHub 评论、不计复审轮次，报告写入 `.loopx/tmp/local-review-<pr>-<head10>.md`。
- `--diff-file` 只允许在本地 `HEAD` 与被审 `headRefOid` 一致且文件可读时使用；否则 fail-closed，不静默回退 GitHub diff。
- `REVIEW_TIMEOUT_MS` 仍只约束模型进程。`--generate-pr-body` 不在本决策范围。

## 否决

不把 600 秒加长。不把超时标成 `external_unrelated`。不并入 ADR-0017 或 ADR-0028。

## 修订

- PRD：`REQ-REVIEW-2` 第 2、5 点
- 设计：§8.2.1 现状增加四门禁投影；目标态不再把审查主路径的 `gates()` 重跑写成待实现
- 退役：无

## 不做什么

不改 LoopX `check-result`。不让审查 Agent 跑测试。不把 CI 结论冒充四门禁。
