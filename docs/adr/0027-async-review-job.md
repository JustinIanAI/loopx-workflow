# ADR-0027：审查异步作业——句柄、状态机与 detach 边界（已迁移至 ADR-0017）

- **状态**：Superseded by ADR-0017
- **日期**：2026-12-01
- **迁移说明**：本文件为 Feature 分支 `feature/review-async-job` 期间的临时递增编号；Stage3（TRE-156）按父单要求落库为 `0017-async-review-execution.md`（Accepted 版本），本文件保留仅作追溯，权威正文以 `0017-async-review-execution.md` 为准。
- **关联**：[ADR-0017 异步执行（Accepted 正文）](0017-async-review-execution.md)、[ADR-0017 可靠性前置](0017-review-pipeline-reliability.md)

权威内容已迁移至 `docs/adr/0017-async-review-execution.md`，包含：

- 作业句柄 `loopx_flow_review_job_v1` Schema：`.loopx/jobs/review-<pr>@<head10>.json` + 配对 `.log`
- 状态机：`queued/running/published/failed`，`stalled` 派生，`resumable/resume_from`
- 完成标记读取约定：`.loopx/cache/reviews/<pr>@<head>.json` + `native_check.ok === true` + `result_payload.schema_version === "pull_request_review_result_v1"`，`artifact` 指向完成标记绝对路径
- detach 边界：POSIX 本机可靠，容器/沙箱下应把审查当作 CI job，`--help` 诚实披露
- 命令语义：`--async/--status/--resume` + GC 边界

## 修订

- PRD：`REQ-REVIEW-5`
- 设计：§3.1 / §8.4 / §9 / §10
