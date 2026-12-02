# Architecture Decisions: review-async-job

- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-12-02 14:35:57)
- **Feature**: review-async-job
- **ADR Refs**: [ADR-0028 异步执行](../../../docs/adr/0028-async-review-execution.md)（异步作业：句柄、状态机、detach 边界——产品级决策正文）, [ADR-0017 可靠性](../../../docs/adr/0017-review-pipeline-reliability.md)（审查管线 D1–D5 复用）, ADR-0013（审查架构与两阶段解耦）, ADR-0011（证据追溯）, ADR-0014（临时工件沙箱）, ADR-0010（命令契约）
- **PRD Refs**: REQ-REVIEW-1/2/5, REQ-FACADE-1/2, REQ-CAPABILITY-1, REQ-FAILCLOSED-1, REQ-CHECKPOINT-1, REQ-CAPSULE-1, REQ-PR-BODY-1

> 产品行为（句柄 schema、状态机、完成标记、detach 边界、命令语义、GC 规则）的唯一正文在 ADR-0028 异步执行与 PRD `REQ-REVIEW-5` / 设计 §8.4。本文件只记录**本胶囊怎么实现**这些行为。

## 1. 实现范围（对应 ADR-0028 异步执行的落点）

- `bin/loopx-flow review`：新增 `--async` / `--status` / `--resume` 分支；默认同步路径保持不变。
- `skills/code-review/scripts/authentic-review.js`：新增内部 `--job <handle>` worker 模式，复用既有 `main()`、`reviewStateDir`、`runStageWithState`，只在关键节点写句柄 phase/state。
- `lib/paths.js`：新增 `resolveReviewJobsDir` / `gcReviewJobs`，并扩展 `gcWorkspaceArtifacts` 的 jobs 报告。
- `--help`：Modes 与 POSIX detach 边界文案；`REVIEW_ASYNC_MODE` 仅作为 test-only 短路。
- 单测 + E2E（fake `gh`/`loopx`/`codex`）+ 四门禁。

## 2. 方案对比（实现路径，≥2 选项）

### 选项 A: 文件句柄 + fork detached 子进程 + 内部 `--job` worker 模式（推荐）

- **设计**：`--async` 分支同步做便宜的 fail-closed 校验，落 `queued` 句柄，fork 子进程执行 `node authentic-review.js --pr --repo --job <handle> ...`，stdio 重定向到 `log_file`，父进程立即退出。worker 复用同一套 `main()`。`--status` 聚合 `*.state.json` 与 `pipeline.log` 尾部。`--resume` 校验 resumable + 产物后 re-fork。
- **代价**：需处理 logFd 打开、spawn 脚本临时文件、`child.unref()` 时机、`process.exit` 猴子补丁、句柄原子写、spawn 失败回退。
- **风险**：detach 在容器/沙箱无效（`--help` 披露）；同 head 并发重入需去重；logFd 若用 pipe 会拖住父进程（必须 `['ignore', logFd, logFd]`）。
- **寿命/可逆**：逆向只需删 jobs 目录与新增分支，不影响同步链路；句柄 schema 可追加字段。
- **证据/测试**：单测 schema/load/save/resumable/stall 判定；E2E 验证 async 秒级返回、父退出 worker 继续、status 聚合 stage 细节、resume 不重跑 stage1、crash 不发布、stdout 全落 log、gc 清理。

### 选项 B: 队列 + 后台常驻 runner + 文件锁（备选，不推荐）

- **设计**：引入独立 runner 轮询 `.loopx/jobs/queue/*.json`，文件锁抢占，worker 由 runner spawn。
- **代价**：常驻进程生命周期、锁竞争、队列清理、心跳超期策略，等于引入第二套状态机与 runner 契约。
- **风险**：违反 ADR-0028 异步执行 决策 6 的「不建第二套」与零外部依赖；runner 崩溃导致队列堆积；单进程锁在 NFS/容器下不可靠。
- **结论**：排除。

### 选项 C: 把整个 review 放进 CI job / 外部任务系统（禁止）

- 违反 ADR-0028 异步执行 决策 4 的零平台依赖边界；仓库不得引用或感知上层编排/项目管理工具。排除。

## 3. 推荐方案与实现取舍

选择 **A**：

- 与 ADR-0028 异步执行 决策 1–7 精确对齐：复用既有阶段状态、预算与完成标记，句柄只聚合。
- 实现边界最小：三文件改动（`bin/loopx-flow` 分支 + `authentic-review.js` 内部 `--job` + `lib/paths.js` jobs/gc），符合 delete-first 反熵增。
- 与 PR #73 已合入 main 的 stage state 能力兼容（`reviewStateDirForResume` 发现既有目录）。

## 4. 契约影响（Contract Impact）

- `bin/loopx-flow` 新增 `review --async/--status/--resume` 分支，`--help` 扩展 Modes 与 POSIX 边界。
- `authentic-review.js` 新增内部 `--job <path>` worker 模式（非用户公开 flag）。
- `lib/paths.js` 新增 `resolveReviewJobsDir` / `gcReviewJobs`，扩展 gc report。
- 不新增持久化状态机、不引用外部平台、不新增超时规则。

## 5. 验证计划

- 单测：`resolveReviewJobsDir` / `gcReviewJobs` / job schema 读写 / stall 派生 / resumable 判定 / artifact 指向完成标记。
- 本地四门禁：`npm run typecheck/lint/build/test` 全绿。
- E2E（fake `gh`/`loopx`/`codex`）：async 秒级返回句柄 + 父退出 worker 继续 + status 聚合 stage 细节 + resume 不重跑 stage1 + crash 不发布 + stdout 全落 `log_file`。
- Gate1：`loopx-flow approve contract review-async-job` 按 `single_owner` 校验 `accepted_by` 的 gate=1 评论 + SHA256 锁 + `user_gate`。

## 6. 风险与缓解

| 风险 | 缓解 |
|---|---|
| detached 在容器/沙箱无效 | `--help` 写明边界，不宣称通用；E2E 只在本机 POSIX 验证 |
| logFd 未重定向导致父挂起 | 强制 `['ignore', logFd, logFd]`，code-review 检查项 |
| head_oid 解析错误污染句柄文件名 | `gh pr view --jq .headRefOid` plain 返回，失败回退 gh JSON + 独立 jq；单测覆盖 |
| 同 head 并发重入 | `--status` 发现 running 未过期时拒绝新 `--async`，提示 `--resume` |
| spawn 脚本裸 mktemp 触发 lint | 使用 `$LOOPX_TMP_DIR` 前缀（ADR-0014） |

## 7. 回滚

- 删除 `.loopx/jobs/` 句柄与日志。
- `bin/loopx-flow` 移除 async/status/resume 分支，恢复同步唯一路径。
- `authentic-review.js` 移除 `--job` 模式与 job hooks。
- `lib/paths.js` 移除 jobs dir/gc 函数。
- 不影响既有同步 review 链路。

## 8. 依赖与决策链

- 依赖 ADR-0028 异步执行（Accepted）与 `REQ-REVIEW-5`。
- 依赖 PR #73 已合入 main 的 `<stage>.state.json` / `pipeline.log` / `REVIEW_TIMEOUT_MS` / heartbeat 能力。
- 依赖 `loopx pr-review --help` 含 `--check-merge-readiness --check-result --print-policy-revision` 能力探针。

## 9. 落款

`APPROVED BY HUMAN` 落款由 `loopx-flow approve contract` 在 Gate1 人工授权通过后写入文首（不作 Gate1 前置，按 ADR-0025 / #109 修复）。

## 10. 契约修订记录

- **2026-12-02（第二次冻结）**：补全完成判据，把 `cache.schema_version === "loopx_flow_review_cache_v1"` 加入不变量与 AC2.5，与 `REQ-REVIEW-5`、design §8.4、ADR-0028 决策 3 及 `loadReviewArtifact` 对齐；同步修正「`spawnSync` 仍阻塞」的过时背景、§5 依赖顺序、单测存量的表述，并删除无调用方的 `reviewJobs?` 兼容别名。SHA 因此变化，Gate1 授权需重新签发。
- **2026-12-02（第三次冻结，复审 #2 后）**：`GcWorkspaceReport` 接口按实际返回值（`repoRoot/days/force/cache/jobs/tmp/*Count`）校正，消除契约与实现的字段命名偏差；t4/t5 按事实勾选。代码侧另行修复：`--resume` 不再追加 `--force-recheck`（阶段 1 真正复用，AC3.4），幂等短路退出写 `published` 而非 `failed`，`--async/--resume` 增加 `O_EXCL` claim 互斥与活跃 pid 门禁（复审 P2 并发窗口）。
- **2026-12-02（第四次冻结，复审 #3 后）**：`stage_state_dir` 的契约注释改为实际路径 `$LOOPX_TMP_DIR/review-pr<pr>/<pid>-<rand>/`（默认 `.loopx/tmp`），消除 `--status` 消费方的路径误导。代码侧：claim 的 owner 改为调用方 bash pid（原 `node -e` 短命 pid 会让第二个 `--async` 直接抢锁），降载三件套（`REVIEW_SHORTCIRCUIT/DEBOUNCE_SECONDS/UPSERT_PUBLISH`）的 `export` 前移到作业分支之前，使 detached worker 继承 upsert/短路；补齐 AC3.1/3.2/3.3/2.6 与并发复用用例（27 条用例全绿）。
