# Lean PRD: status-next-readonly

> 本文件是本胶囊的需求切片，不另立产品正文。产品需求唯一来源：[docs/prd/loopx-workflow.md](../../../docs/prd/loopx-workflow.md)；本切片只引用既有 `REQ-*` 与 ADR。见 [ADR-0001](../../../docs/adr/0001-product-source-of-truth.md)。

- **Feature**: `status-next-readonly`
- **Goal**: `status-next-readonly-goal`
- **Branch**: `feature/status-next-readonly`（基线 `ee8fea1`）
- **产品依据**: `REQ-STATUS-NEXT-1`、`REQ-L0-PROTOCOL-1`、`REQ-AUTHORITY-1`、`REQ-CAPABILITY-1`
- **设计依据**: [ADR-0010](../../../docs/adr/0010-command-contracts-and-execution-protocol.md)、[ADR-0008](../../../docs/adr/0008-application-orchestration-layer.md)、[ADR-0011](../../../docs/adr/0011-evidence-traceability-and-quality.md)、[ADR-0015](../../../docs/adr/0015-todo-managed-execution-and-capability-probe.md)

## 1. 核心目标

把 `loopx-flow status --next` 从“读两个 Markdown 字符串并猜下一步”重构为**纯只读多权威聚合投影**：

- 读回并在七段视图中展示当前阶段、已完成、待办、阻塞、推荐命令与理由；
- 明确标注每类权威源的采集结果（`ok` / `absent` / `blocked` / `not_verified` / `not_applicable`）；
- 任一必需权威源不可读/不可解析时输出 `NOT_VERIFIED` 并非 0；
- 不执行操作、不写文件、不改 Goal/Todo/Lease/Gate；建议不等于授权。

## 2. 覆盖的产品需求

| REQ | 本切片如何覆盖 | 切片验收 |
|---|---|---|
| `REQ-STATUS-NEXT-1` | 七段视图返回阶段/已完成/待办/阻塞/推荐命令/理由；零写入；建议不执行 | 七段 JSON + 文本输出；前后快照零变化 |
| `REQ-L0-PROTOCOL-1` | 结果域取 L0 六结果中的五成员 `SUCCESS/FAILED/BLOCKED/NEEDS_HUMAN/NOT_VERIFIED`；只有 `SUCCESS` 退 0；`PARTIAL` 不在本命令结果域 | 退出码不变量；结果域每个成员至少一条测试 |
| `REQ-AUTHORITY-1` | 只做跨 Git/LoopX/GitHub 的绑定、校验与投影，不裁决 | 五权威源各自带 `query`/`observed_at`/`status`；不写第二状态 |
| `REQ-CAPABILITY-1` | 消费 LoopX JSON 统一走 `read_loopx_json`；schema 白名单外 `NOT_VERIFIED` | 注入未知/缺失 schema → 非 0 + 诊断 |
| `REQ-CHECKPOINT-1`（只读引用） | Gate1 状态复用 `cmd_gate` / `gate1_verify_authorization`，不重写授权 | 契约未冻结/缺失且其余四源可读 → `SUCCESS` 0 + `human_gate=gate1`，推荐 `approve contract`；其余源不可读 → `NOT_VERIFIED` 非 0；篡改/缺授权 → `BLOCKED` |

本切片**不**新增 `REQ-*`，**不**修改 PRD/Design，**不**创建 ADR。

## 3. 用户旅程（Conductor / Agent 视角）

1. Conductor 需要决定下一步，调用 `loopx-flow status --next <feature> --format json`。
2. 命令解析当前分支/feature，读回 Git 胶囊、Gate1、LoopX Task Graph、change-quality、GitHub PR、`pr-review`。
3. 若任一必需源不可读，返回 `NOT_VERIFIED` 非 0；Conductor 停机，不猜测“没有待办”。
4. 若全部可读，返回七段投影：
   - 契约未冻结/缺失且其余四源可读 → `SUCCESS` 退出码 0，推荐 `loopx-flow approve contract <feature>`，并标 `recommendation.human_gate=gate1`；其余任一必需源不可读 → `NOT_VERIFIED` 非 0；
   - 契约已批准但实现未完成 → 推荐 Todo/实现步骤；
   - 证据未形成/收据失效 → 推荐 `loopx-flow check`；
   - PR 未 Ready/未审查 → 推荐 `pr ready` / `review`；
   - 等待 Gate2 → `NEEDS_HUMAN`，推荐 `release-approve`（Mode B）或人工 Approve（Mode A）；
   - 已归档 → `SUCCESS`，`Next: none`。
5. 命令不执行推荐的任何命令；Conductor 重新读回状态后显式调用。

## 4. 切片验收（可观察的 before → after）

| 场景 | Before（现码） | After（本切片目标） |
|---|---|---|
| 五源齐全、Gate1 已批准 | 仅依据 `FROZEN & APPROVED` + `PASSING` 文本给建议 | 七段投影，权威源逐项 `ok`，推荐命令带权威引用 |
| 契约未冻结/缺失且其余四源可读 | 返回 0，建议 approve | 保持 `SUCCESS` 0，建议 approve，明确 `human_gate=gate1`；其余源不可读则 `NOT_VERIFIED` 非 0 |
| 契约被篡改 | 仍因文本含 `FROZEN & APPROVED` 而通过 | `gate1_contract=blocked`，整体 `BLOCKED` 非 0 |
| LoopX status 不可解析 | 无感知 | `loopx_status_task_graph=not_verified`，整体 `NOT_VERIFIED` 非 0 |
| change-quality `ok=false` | 只看 `05-evidence` 是否含 `PASSING` | `change_quality_verify=blocked`，整体 `BLOCKED` 非 0；`enforcement_applied=false`/`status=disabled` → `not_applicable`，不冒充已核验 |
| 分支尚无 PR | 进入 `pr ready && review` 建议 | `github_pr=absent`、`pr_review=not_applicable`，按阶段推荐创建 Draft PR |
| 已归档 | `Archived (delivered)`, 0 | 保持 `SUCCESS` 0，`Next: none` |
| 任意权威查询失败 | 当作“空状态” | 显式 `NOT_VERIFIED` 非 0，绝不伪造空段 |

## 5. 承重假设与反驳矩阵

| 假设 | 潜在证伪 | 缓解 |
|---|---|---|
| A1：五权威源都能以只读方式取得 | 某个 `loopx`/`gh` 子命令实际会写状态，或旧版本无该子命令 | fake CLI 记录 argv，断言只出现只读子命令；真实 canary 在隔离 registry 比较快照；能力/schema 探针失败即 `NOT_VERIFIED` |
| A2：复用 `cmd_gate` 不会产生持久写入 | `gate1_user_gate_evidence` 会在 `.loopx/tmp` 建临时文件 | 既有 `wf_run_dir` 的 cleanup trap 在子 shell 退出时删除；测试比较前后 `.loopx` 树哈希为净零 |
| A3：区分“合法缺失”和“查询失败”不会让命令失效 | 早期阶段没有 PR/收据，若一律 `NOT_VERIFIED` 则投影无用 | 权威源状态含 `absent`/`not_applicable`；只有命令失败/解析失败/schema 漂移才是 `not_verified`；`change-quality disabled` 是 `not_applicable` |
| A4：`pr-review` 不传 `--goal-id` 仍能给出 readiness | readiness 依赖 Goal-specific review 配置 | W8 明确禁传；readiness 的权威是 LoopX 返回的 `ready`/`blocking_reasons`，投影只展示不裁决 |
| A5：归档/未知保持 0 与结果域语义不冲突 | 归档态没有五权威源 | 归档/未知是完整终态投影，权威源标 `not_applicable`，整体 `SUCCESS` |
| A6：`status --next` 不成为 resume | 有人把推荐命令直接执行 | 命令只打印；不调用 `approve/check/pr/review/merge`；测试断言无写命令 argv |

## 6. 非目标

- 不实现 `resume` 或自动执行推荐命令。
- 不新增 `status --next` 子命令或修改 L0/L1 分层。
- 不修改 `cmd_gate` / `gate1_verify_authorization` 的授权判断。
- 不修改 Gate1/Gate2 流程、不改 PRD/Design/ADR、不改 `scripts/**` 或 `skills/**`。
- 不在本阶段写实现代码；本胶囊止于 Stage 1–4 与 Gate1 材料。
