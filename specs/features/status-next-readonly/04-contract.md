# Feature Contract & Tasks: status-next-readonly

- **Contract-Status**: FROZEN & APPROVED
- **Feature**: `status-next-readonly`
- **Feature Branch**: `feature/status-next-readonly`（基线 `ee8fea1`）
- **LoopX Goal**: `status-next-readonly-goal`
- **产品追溯**: [`REQ-STATUS-NEXT-1`](../../../docs/prd/loopx-workflow.md)（只读投影 + 建议）、[`REQ-L0-PROTOCOL-1`](../../../docs/prd/loopx-workflow.md)（L0 结果语义）、[`REQ-AUTHORITY-1`](../../../docs/prd/loopx-workflow.md)（跨权威绑定/投影）、[`REQ-CAPABILITY-1`](../../../docs/prd/loopx-workflow.md)（能力与 schema Fail-Closed）
- **设计追溯**: [ADR-0010](../../../docs/adr/0010-command-contracts-and-execution-protocol.md)（`status --next` 只读、L0 六结果、只有 SUCCESS=0）、[ADR-0008](../../../docs/adr/0008-application-orchestration-layer.md)（不建第二权威状态）、[ADR-0011](../../../docs/adr/0011-evidence-traceability-and-quality.md)（change-quality 唯一质量裁决）、[ADR-0015](../../../docs/adr/0015-todo-managed-execution-and-capability-probe.md)（三层探针）
- **冻结说明**: 本文件内容在提交时冻结；Gate1 人工授权通过后，`loopx-flow approve contract status-next-readonly` 才会把 `Contract-Status` 改写为批准落款并锁定 SHA。Gate1 前不得修改本文件。
- **命令面**: `loopx-flow status --next [feature] [--format text|json]`（`feature` 缺省时从 `feature/<name>` 分支解析；不新增子命令）。

## 1. 契约不变量 (Invariants)

- **Inv-1 只读**: 命令只读五类权威源并输出投影；不执行推荐命令，不写 Git 工作树、胶囊、`.loopx` 持久文件、Registry、Goal/Todo/Lease/Gate。
- **Inv-2 七段固定**: JSON 投影恰好包含 `identity`、`stage`、`completed`、`pending`、`blocked`、`recommendation`、`authorities` 七段；文本输出来自同一投影对象。
- **Inv-3 缺失不伪造**: 任一必需权威源查询失败、载荷不可解析或 `schema_version` 漂移时，该源 `status="not_verified"` 且 `data=null`；整体 `result="NOT_VERIFIED"`，不得输出空段冒充“无待办”。
  - **Inv-3a `absent` 前提（仅 Gate1）**: `gate1_contract=absent`（Gate1 未冻结/契约缺失）只有在其余四个权威源（`loopx_status_task_graph`、`change_quality_verify`、`github_pr`、`pr_review`）均可读且非 `not_verified` 时才视为合法缺失，整体 `SUCCESS` 退 0，推荐 `approve contract` 并标 `human_gate=gate1`；若其余任一必需源不可读，仍按 Inv-3 输出 `NOT_VERIFIED` 非 0。本前提只适用于 Gate1，不适用于 Gate2 等人工门。
- **Inv-4 退出码**: `exit_code === 0` 当且仅当 `result === "SUCCESS"`；其余结果一律非 0。结果域成员不是多个数字退出码。
- **Inv-5 权威源固定**: `authorities` 恰好包含五个键：`gate1_contract`、`loopx_status_task_graph`、`change_quality_verify`、`github_pr`、`pr_review`；不得新增第二套权威。
- **Inv-6 Gate1 单实现**: Gate1 结论必须来自既有 `cmd_gate verify contract` / `gate1_verify_authorization` 路径；不得在 `cmd_status_next` 内重写 SHA256、`contract_revision` 或 `user_gate` 判断。
- **Inv-7 pr-review 无 Goal 绑定**: `pr-review` 调用禁止携带 `--goal-id`；readiness 由调用点校验 `ok`/`ready`/`blocking_reasons`。
- **Inv-8 终态兼容**: `Archived (delivered)` 与 `Unknown feature` 是完整投影，整体 `SUCCESS` 且退出码 0；五权威源标 `not_applicable`。
- **Inv-9 无 PARTIAL**: L0 协议六结果包含 `PARTIAL`，但本命令的 `StatusNextResult` 不暴露该成员；纯只读命令没有部分副作用，任何路径都不得输出 `result="PARTIAL"`。
- **Inv-10 确定性展示**: `observed_at` 使用 UTC ISO-8601；`completed`/`pending`/`blocked` 项按稳定键排序（source 优先级 + id），保证同一权威状态下输出可复现。

## 2. 输出接口 (TypeScript)

```typescript
/**
 * `loopx-flow status --next [feature] --format json`
 * 纯只读多权威聚合投影。schema_version 固定为 loopx_flow_status_next_v1。
 */

export type StatusNextResult =
  | "SUCCESS"
  | "FAILED"
  | "BLOCKED"
  | "NEEDS_HUMAN"
  | "NOT_VERIFIED";

// 说明：L0 协议六结果包含 PARTIAL；本命令为纯只读投影，
// 永不产生部分副作用，故结果域不暴露 PARTIAL。

export type StatusNextAuthoritySource =
  | "gate1_contract"
  | "loopx_status_task_graph"
  | "change_quality_verify"
  | "github_pr"
  | "pr_review";

export type StatusNextAuthorityStatus =
  | "ok"              // 查询成功，权威结论可用
  | "absent"          // 查询成功，但该阶段尚无此工件（合法缺失，不是查询失败）
  | "blocked"         // 查询成功，权威结论明确为不通过/不可继续
  | "not_verified"    // 查询失败、载荷不可解析或 schema 漂移；data 必须为 null
  | "not_applicable"; // 归档/未知终态，或该阶段不适用

export interface StatusNextAuthority<T> {
  source: StatusNextAuthoritySource;
  status: StatusNextAuthorityStatus;
  observed_at: string;   // ISO-8601 UTC
  query: string;         // 实际只读命令/选择器，用于审计；不得含 secret/token
  detail: string | null; // 诊断摘要；status=not_verified 时必须说明原因
  data: T | null;        // status=not_verified 时必须为 null
}

export interface Gate1AuthorityData {
  approved: boolean;
  contract_sha256: string | null; // 复用 contract_sha_for 的只读哈希
  authorization_mode: "single_owner" | "independent" | null;
  principal: string | null;       // 配置投影（accepted_by），不是本命令的裁决
  reason_code:
    | "approved"
    | "contract_missing"
    | "contract_not_frozen"
    | "contract_tampered"
    | "goal_not_found"
    | "contract_revision_missing"
    | "user_gate_missing"
    | "user_gate_unreadable"
    | "probe_error";
}

export interface StatusNextTodo {
  todo_id: string;
  status: "open" | "done" | "blocked" | "deferred" | "unknown";
  role: string | null;
  task_class: string | null;
  owner: string | null;
  unblocks: string[];
}

export interface StatusNextLease {
  todo_id: string;
  owner: string | null;
  state: "active" | "expired" | "released" | "unknown";
  expires_at: string | null;
}

export interface StatusNextTaskGraphNode {
  todo_id: string;
  depends_on: string[];
  blocked_by: string[];
}

export interface LoopxStatusAuthorityData {
  goal_id: string;
  goal_status: string | null;
  lifecycle_phase: string | null;
  projection_schema_version: string;        // loopx_projection_envelope_v0
  todo_index_schema_version: string | null; // todo_index_v0
  task_graph_schema_version: string | null; // task_graph_projection_v0 或 null（无图）
  todos: StatusNextTodo[];
  leases: StatusNextLease[];
  task_graph: StatusNextTaskGraphNode[];
  next_action: string | null;
}

export interface ChangeQualityAuthorityData {
  goal_id: string;
  ok: boolean;
  schema_version: string | null; // change_quality_receipt_verification_v2
  qualification_status: "enabled" | "disabled" | "unknown";
  enforcement_applied: boolean;
  base_ref: string | null;
  scope_fingerprint: string | null;
}

export interface GithubPrAuthorityData {
  present: boolean;
  selector: string; // branch 或 PR number
  number: number | null;
  url: string | null;
  state: "OPEN" | "CLOSED" | "MERGED" | "NONE";
  is_draft: boolean | null;
  head_ref_oid: string | null;
  review_decision: string | null;
  mergeable: string | null;
}

export interface PrReviewAuthorityData {
  target: string; // <pr>@<headRefOid>
  ok: boolean | null;
  ready: boolean | null;
  blocking_reasons: string[];
  schema_version: string | null; // 该来源不走白名单；由调用点判定字段
}

export type StatusNextStage =
  | "0_preflight"
  | "1_decisions"
  | "2_slicing"
  | "3_stories"
  | "4_contract"
  | "gate1"
  | "5_implementation"
  | "6_evidence"
  | "7_review"
  | "gate2"
  | "delivered"
  | "unknown";

export interface StatusNextIdentitySegment {
  feature: string;
  goal_id: string;
  branch: string | null;
  capsule_path: string | null;
  archive_path: string | null;
  terminal: "active" | "archived" | "unknown";
  authorization_mode: "single_owner" | "independent" | null;
}

export interface StatusNextStageSegment {
  stage: StatusNextStage;
  label: string;
  authority: StatusNextAuthoritySource | "git_capsule";
  reason: string;
}

export interface StatusNextItem {
  id: string;
  summary: string;
  authority: StatusNextAuthoritySource | "git_capsule";
  ref: string | null;
}

export interface StatusNextRecommendationSegment {
  command: string | null;
  human_gate: "gate1" | "gate2" | null;
  skill: string | null;
  reason: string;
}

export interface StatusNextAuthorityLedger {
  gate1_contract: StatusNextAuthority<Gate1AuthorityData>;
  loopx_status_task_graph: StatusNextAuthority<LoopxStatusAuthorityData>;
  change_quality_verify: StatusNextAuthority<ChangeQualityAuthorityData>;
  github_pr: StatusNextAuthority<GithubPrAuthorityData>;
  pr_review: StatusNextAuthority<PrReviewAuthorityData>;
}

export interface StatusNextProjection {
  schema_version: "loopx_flow_status_next_v1";
  feature: string;
  goal_id: string;
  branch: string | null;
  capsule: {
    active_path: string | null;
    archive_path: string | null;
    terminal: "active" | "archived" | "unknown";
  };
  result: StatusNextResult;
  exit_code: number; // Inv-4: exit_code === 0 <=> result === "SUCCESS"
  read_only: true;
  segments: {
    identity: StatusNextIdentitySegment;
    stage: StatusNextStageSegment;
    completed: StatusNextItem[];
    pending: StatusNextItem[];
    blocked: StatusNextItem[];
    recommendation: StatusNextRecommendationSegment;
    authorities: StatusNextAuthorityLedger;
  };
}
```

## 3. 七段字段含义

| 段 | 字段 | 含义 | 权威来源 |
|---|---|---|---|
| `identity` | `feature` / `goal_id` / `branch` / `capsule_path` / `archive_path` / `terminal` / `authorization_mode` | 本次投影的对象与胶囊位置；`terminal` 为 `active`/`archived`/`unknown` | Git 胶囊 + `loopx-workflow.config.json`（配置投影） |
| `stage` | `stage` / `label` / `authority` / `reason` | 当前研发阶段；由 Git 胶囊文件与权威源状态推导，不持久化 | Git 胶囊 + 下表中的权威源 |
| `completed` | `StatusNextItem[]` | 已完成的里程碑（Story done、Gate1 通过、收据通过、PR 已审查/已合入等） | LoopX Task Graph / change-quality / GitHub / Gate1 |
| `pending` | `StatusNextItem[]` | 仍需完成的动作（未完成 Todo、未形成的证据、未 Ready 的 PR 等） | LoopX Task Graph / change-quality / GitHub |
| `blocked` | `StatusNextItem[]` | 已核实的阻塞（契约篡改、缺授权、收据失败、readiness 不通过、冲突等） | 五权威源 |
| `recommendation` | `command` / `human_gate` / `skill` / `reason` | 推荐的下一条命令、是否人工 Gate、建议加载的 Skill 与理由；**建议不等于授权** | 由前六段推导，不写入任何权威 |
| `authorities` | 五源 ledger | 每个权威源的查询命令、时间、状态、数据与诊断；缺一不可 | 五权威源自身 |

文本输出（`--format text`，默认）必须包含稳定标签：`Result:`、`Feature:`、`Stage:`、`Completed:`、`Pending:`、`Blocked:`、`Next:`、`Reason:`、`Authorities:`；归档/未知必须保留 `Archived (delivered)` / `Unknown feature` 与 `Next: none` / `Next: loopx-flow feature <feature>`；活跃未授权必须保留 `Next: loopx-flow approve contract <feature>`。

## 4. 五权威源：采集 / 解析 / 缺失状态

| source | 只读采集命令 | 解析字段 | Schema / 契约 | 缺失或失败时的状态 |
|---|---|---|---|---|
| `gate1_contract` | 隔离子 shell 执行既有 `cmd_gate verify contract <feature>`，捕获 stdout/stderr/rc；SHA 展示复用 `contract_sha_for` | `approved`（rc=0）、`reason_code`（稳定诊断标记）、`contract_sha256`、`authorization_mode`、`principal` | 复用 `cmd_gate` + `gate1_verify_authorization`；不新增 SHA/授权解析 | 契约缺失/未冻结 → `absent`，整体仍 `SUCCESS` 0，推荐 `approve contract` 并标 `human_gate=gate1`；篡改/Goal 缺失/缺 revision/缺 `user_gate`/`user_gate` 不可读 → `blocked`；探针本身不可执行或映射未知 → `not_verified` |
| `loopx_status_task_graph` | `loopx --format json status --goal-id <gid> --include-task-graph`，经 `read_loopx_json status` | `run_history.goals[0].status` / `lifecycle_phase`（无 run history 时为 null）；`attention_queue.items[0].goal_channel_projection.user_todos` + `.agent_todos`（fallback `todo_index.items`）；`goal_channel_projection.active_leases`；`run_history.goals[0].explore_graph`（当 `--include-task-graph` 提供时）；`goal_channel_projection.next_action` | `projection_envelope.schema_version=loopx_projection_envelope_v0`；`todo_index.schema_version=todo_index_v0`；任务图若有则 `task_graph_projection_v0` | 命令非 0、JSON 不可解析或信封 schema 漂移 → `not_verified`；`run_history.goals[0]` 缺失但 `attention_queue.items[0].goal_id` 匹配当前 Goal → 仍为 `ok`（`goal_status=null`、`lifecycle_phase=null`、`task_graph=[]`）；两处都无法证明当前 Goal → `not_verified`；`explore_graph=null`/无任务图 → `task_graph=[]` 且 `task_graph_schema_version=null`（合法缺失，不是失败） |
| `change_quality_verify` | `loopx --format json change-quality verify --goal-id <gid> --repo-path <root> [--base-ref <ref>]`，经 `read_loopx_json change-quality.verify` | `ok`（严格布尔）、`status`（`enabled`/`disabled`/其他）、`enforcement_applied`、`scope_fingerprint` | `change_quality_receipt_verification_v2` | 载荷不可解析/schema 漂移 → `not_verified`；`status=disabled` 或 `enforcement_applied=false` → `not_applicable`（该 Goal 未启用质量收据，不冒充已核验）；`enforcement_applied=true && ok=true` → `ok`；`enforcement_applied=true && ok=false` → `blocked`（退出码非 0 但载荷有效时仍按载荷判定，不直接算 `not_verified`） |
| `github_pr` | `gh pr list --head feature/<feature> --state all --limit 30 --json number,state,isDraft,url,headRefOid,reviewDecision,mergeable,author,reviews`（head 固定为参数给定的 feature 分支，不随当前 checkout 变化；`--limit 30` 取回历史列表后按 PR 号倒序，优先 OPEN，有 OPEN 取最大号，无 OPEN 取最大号）；已知 PR 号时可 `gh pr view <n> --json ...`；若 `loopx-flow status --next` 与 `loopx-flow review` 不一致，以 `loopx-flow review` 的 `headRefOid` 为准 | `present`、`number`、`state`、`is_draft`、`head_ref_oid`、`review_decision`、`mergeable` | GitHub JSON 无版本；逐字段类型校验 | `gh` 缺失、命令非 0、JSON 不可解析或字段类型错误 → `not_verified`；查询成功但无 PR → `absent`（`present=false`） |
| `pr_review` | `loopx --format json pr-review --check-merge-readiness <pr>@<headRefOid> --format json`，**禁止携带 `--goal-id`** | `schema_version`、`ok`、`ready`、`blocking_reasons`、`merge_state`、`review_decision` | 不在 `schema_version` 白名单；调用点判定字段类型与枚举（`pull_request_merge_readiness_v0`） | 无 PR/head → `not_applicable`；载荷不可解析/字段类型错误 → `not_verified`；**载荷有效时即使退出码非 0 也按载荷判定**：`ready=true` → `ok`，`ready=false` → `blocked`（仅剩 Gate2 等其他人工授权时可为 `NEEDS_HUMAN`） |

### 4.1 Gate1 reason_code 映射（只读取既有稳定标记）

| 既有诊断标记（`cmd_gate` / `gate1_verify_authorization`） | `reason_code` | authority status |
|---|---|---|
| 退出码 0 / `[GATE PASS] 阶段 4 契约双重锚定核验通过` | `approved` | `ok` |
| `未找到契约文件` | `contract_missing` | `absent` |
| `阶段 4 契约未冻结或未批准` | `contract_not_frozen` | `absent` |
| `CONTRACT_TAMPERED` / `契约已被篡改` | `contract_tampered` | `blocked` |
| `GOAL_NOT_FOUND` | `goal_not_found` | `blocked` |
| `MISSING_LOCKED_CONTRACT_REVISION` | `contract_revision_missing` | `blocked` |
| `缺少当前 SHA 对应的 user_gate approve 授权记录` | `user_gate_missing` | `blocked` |
| `读取 user_gate 授权记录失败` | `user_gate_unreadable` | `blocked` |
| 其他无法映射的非 0 / `cmd_gate` 无法执行 | `probe_error` | `not_verified` |

`contract_sha256` 只用于展示，必须来自既有 `contract_sha_for`；`authorization_mode` / `principal` 只来自既有 `auth_mode` / `auth_accepted_by` 配置投影。它们都不构成第二套 Gate1 判断。

## 5. 结果域与退出码（L0 六结果中的五成员）

| 结果 | 退出码 | 触发条件 | 投影要求 |
|---|---|---|---|
| `SUCCESS` | `0` | 五源均成功查询/解析；无 `not_verified`、无 `blocked`。若唯一待办是 Gate1 未冻结/契约缺失，且**其余四源可读**（Inv-3a），仍为 `SUCCESS` | 七段完整；`Next: loopx-flow approve contract <feature>`（`human_gate=gate1`）或下一条非 Gate 命令或 `Next: none` |
| `NEEDS_HUMAN` | 非 `0` | 投影完整；唯一未满足项是 Gate2 等其他人工授权（Mode B 待 `release-approve`、Mode A 待人工 Approve）；**不含 Gate1 未冻结** | `recommendation.human_gate` 必须为 `gate2`；命令为对应审批/准备命令 |
| `BLOCKED` | 非 `0` | 投影完整；存在已核实的阻断事实（契约篡改、缺授权记录、change-quality `ok=false`、`pr-review ready=false`、CI/冲突） | `blocked[]` 必须列出可追溯的权威项；推荐修复命令 |
| `NOT_VERIFIED` | 非 `0` | 任一必需权威源查询失败、JSON 不可解析、schema 漂移、必需字段缺失 | 对应 authority `status="not_verified"`、`data=null`；不得把缺失当空 |
| `FAILED` | 非 0 | 无法解析 feature/branch，或投影计算本身失败 | 输出最小诊断；不得伪造七段 |

- L0 协议六结果包含 `PARTIAL`；本命令为纯只读投影，永不产生部分副作用，故 `StatusNextResult` 不暴露 `PARTIAL`，任何路径都不得输出该值。
- Gate1 未冻结/契约缺失在**其余四源可读**时不改变退出码（Inv-3a）：`gate1_contract=absent`、整体 `SUCCESS`、`exit_code=0`、推荐 `loopx-flow approve contract <feature>` 且 `recommendation.human_gate="gate1"`；其余任一必需源不可读时仍为 `NOT_VERIFIED` 非 0。
- 只有 Gate2 等其他人工门是 `NEEDS_HUMAN` 非 0。
- 优先级：`NOT_VERIFIED` > `BLOCKED` > `NEEDS_HUMAN` > `SUCCESS`。
- `exit_code === 0` 当且仅当 `result === "SUCCESS"`；不为结果域成员分配不同数字退出码（ADR-0010 决策 6 / `REQ-L0-PROTOCOL-1`）。
- `Archived (delivered)` 与 `Unknown feature` 属于完整终态/缺失事实投影：`result="SUCCESS"`、`exit_code=0`、五源 `not_applicable`。
- `pr-review` 与 `change-quality verify` 的**退出码不能单独决定结果**：载荷有效时按 `ready`/`ok`/`enforcement_applied` 判定（例如 `pr-review` 在 `ready=false` 时可能返回 1）；只有载荷缺失、不可解析或 schema 漂移才是 `NOT_VERIFIED`。

## 6. 零写入不变量 (Zero-Write Invariant)

`status --next` 必须在返回前后保持以下对象逐字节一致（净零）：

1. Git 工作树与索引：`git status --porcelain=v1 --untracked-files=all` 输出一致；`git rev-parse HEAD` 一致。
2. 项目 `.loopx/`：文件集合与内容哈希一致（允许既有 `wf_run_dir` 在 `.loopx/tmp/` 建临时目录，但必须在返回前由 cleanup trap 删除）。
3. 生效 Registry：`LOOPX_REGISTRY_PATH` 文件哈希一致；不新增/修改 Goal。
4. LoopX Goal/Todo/Lease：不调用 `bootstrap`、`configure-goal`、`todo add/claim/complete/update`、`task-lease *`、`register-agent`。
5. Gate：不写 `user_gate`，不改 `Contract-Status`，不调用 `approve`、`release-approve`、`gate verify` 的写入路径。
6. GitHub：不调用 `gh pr comment/review/merge/create/edit`；只调用 `gh pr list` / `gh pr view` / `gh repo view`。

实现约束：

- 临时工件只允许写入 `.loopx/tmp/`；不得使用固定系统临时路径；状态输出只走 stdout/stderr。
- 复用 `cmd_gate` 时必须在隔离子 shell 中执行（其 `exit` 不泄漏到父进程）；其内部 `wf_run_dir` 临时目录由既有 trap 清理。
- 若未来某个权威源必须写临时文件，必须在 P5 前回到本契约重新审批；Gate1 后不得静默扩大写入面。

## 7. Gate1 复用约束

- **必须复用**: `cmd_gate verify contract <feature>` 与 `gate1_verify_authorization` 是 Gate1 的唯一判断实现。
- **必须共享（仅限同文件）**: 若 P5 为结构化 reason_code 抽取只读 helper，只允许在 `bin/loopx-flow` 同文件内抽取函数，`cmd_gate` 与 `status --next` 必须调用同一函数；不得抽到 `lib/`，不得出现两份 SHA/`contract_revision`/`user_gate` 解析。
- **禁止**: 在 `cmd_status_next` 内 `node -e` 重算 `sha256`、直接 `JSON.parse` registry 取 `progress_review.contract_revision`、或自行过滤 `todo list --role user` 的 `user_gate` 记录。
- **验证**: 静态守卫扫描 `cmd_status_next` 函数体，断言不含 `sha256`/`contract_revision`/`user_gate` 解析；运行时测试断言 Gate1 结论与 `loopx-flow gate verify contract` 一致。

## 8. AC 矩阵 (Acceptance Criteria)

| Story | AC ID | Given / When / Then | REQ / ADR | Oracle（可复跑断言） |
|---|---|---|---|---|
| `Story-S1` | `AC-S1-1` | Given 五权威源均可读，When `status --next <feature> --format json`，Then 输出合法 `loopx_flow_status_next_v1`，恰好七段，`read_only=true` | `REQ-STATUS-NEXT-1`、ADR-0010 | JSON parse + 段键集合/`read_only` 断言 |
| `Story-S1` | `AC-S1-2` | Given 默认文本模式，When 五源可读，Then 文本含 `Result/Feature/Stage/Completed/Pending/Blocked/Next/Reason/Authorities` 标签 | `REQ-STATUS-NEXT-1` | stdout 正则断言 |
| `Story-S2` | `AC-S2-1` | Given Gate1 已批准，When 投影运行，Then `gate1_contract.status=ok`、`approved=true`、`reason_code=approved`，整体 `SUCCESS` 退出 0 | `REQ-STATUS-NEXT-1`、`REQ-CHECKPOINT-1`、ADR-0010 | fake registry/user_gate + 与 `gate verify contract` 退出码对齐 |
| `Story-S2` | `AC-S2-2` | Given 契约含批准标记但被篡改/缺 `user_gate`，When 投影运行，Then `gate1_contract.status=blocked`，整体 `BLOCKED` 非 0 | `REQ-STATUS-NEXT-1`、ADR-0010 | fake 契约 SHA 漂移/空 `user_gate`；断言非 0 |
| `Story-S2` | `AC-S2-3` | Given 契约未冻结/缺失且其余四源可读（Inv-3a），When 投影运行，Then `gate1_contract.status=absent`，整体 `SUCCESS` 退出码 0，`Next: loopx-flow approve contract <feature>`，`human_gate=gate1`；若其余任一必需源不可读，则整体 `NOT_VERIFIED` 非 0 | `REQ-STATUS-NEXT-1`、`REQ-CHECKPOINT-1`、ADR-0010 | 未冻结/缺失契约 + 四源可读断言 0；再注入一源失败断言非 0 |
| `Story-S2` | `AC-S2-4` | Given 实现完成，When 静态扫描 `cmd_status_next`，Then 无新增 SHA256/`contract_revision`/`user_gate` 解析，且 Gate1 路径调用 `cmd_gate`/共享 helper | ADR-0010、ADR-0008 | 源码静态断言 |
| `Story-S3` | `AC-S3-1` | Given `loopx status` 返回信封 + task graph，When 投影运行，Then `todos`/`leases`/`task_graph` 映射到七段并带 authority 引用 | `REQ-STATUS-NEXT-1`、`REQ-AUTHORITY-1` | fake LoopX JSON 字段断言 |
| `Story-S3` | `AC-S3-2` | Given `status` 命令失败/JSON 损坏/schema 漂移，When 投影运行，Then `loopx_status_task_graph=not_verified`，整体 `NOT_VERIFIED` 非 0 | `REQ-STATUS-NEXT-1`、`REQ-CAPABILITY-1`、ADR-0015 | 注入损坏载荷；断言 `data=null` + 非 0 |
| `Story-S3` | `AC-S3-3` | Given `change-quality verify` 返回 `enforcement_applied=true && ok=true`/`ok=false`/`status=disabled`/载荷不可解析，When 投影运行，Then 分别为 `ok`/`blocked`/`not_applicable`/`not_verified` | `REQ-STATUS-NEXT-1`、ADR-0011 | 四态 fake 载荷断言；退出码不单独决定结果 |
| `Story-S4` | `AC-S4-1` | Given 分支有 PR，When 投影运行，Then 投影 number/state/isDraft/headRefOid/reviewDecision/mergeable | `REQ-STATUS-NEXT-1`、`REQ-AUTHORITY-1` | fake `gh` JSON 断言 |
| `Story-S4` | `AC-S4-2` | Given 分支无 PR，When 投影运行，Then `github_pr=absent`、`pr_review=not_applicable`，不因合法缺失变成 `NOT_VERIFIED` | `REQ-STATUS-NEXT-1` | fake `gh` 空数组；断言 `present=false` |
| `Story-S4` | `AC-S4-3` | Given `gh` 失败或 PR JSON 损坏，When 投影运行，Then `github_pr=not_verified`，整体 `NOT_VERIFIED` 非 0 | `REQ-STATUS-NEXT-1`、`REQ-CAPABILITY-1` | fake `gh` 非 0/坏 JSON |
| `Story-S4` | `AC-S4-4` | Given `pr-review` 调用，When 投影运行，Then argv 不含 `--goal-id`，且 `ready`/`blocking_reasons` 缺失或类型错误 → `not_verified` | `REQ-STATUS-NEXT-1`、ADR-0010 | fake `loopx` argv 记录 + 字段类型断言 |
| `Story-S5` | `AC-S5-1` | Given 结果域各场景，When 投影运行，Then `exit_code===0 <=> result==="SUCCESS"`，`NOT_VERIFIED` 必非 0 | `REQ-L0-PROTOCOL-1`、ADR-0010 | 参数化退出码断言 |
| `Story-S5` | `AC-S5-2` | Given 运行前后，When 投影结束，Then Git/HEAD/`.loopx` 树/Registry 哈希一致，fake CLI argv 仅含只读子命令 | `REQ-STATUS-NEXT-1`、ADR-0010 T1 | 前后快照 + argv 白名单 |
| `Story-S5` | `AC-S5-3` | Given 归档/未知/活跃未授权且其余四源可读（Inv-3a），When 投影运行，Then 三者均 `SUCCESS` 退出码 0；活跃未授权带 `human_gate=gate1` 并推荐 `approve contract` | `REQ-STATUS-NEXT-1`、`REQ-CHECKPOINT-1`、ADR-0010 | 现有归档/未知/活跃未授权用例保持 0 断言；活跃用例须注入 fake 四源可读 |
| `Story-S5` | `AC-S5-4` | Given 任意路径，When 投影运行，Then 输出永不包含 `result="PARTIAL"` | ADR-0010 | 全场景 stdout/JSON 扫描 |

## 9. Scope

### 9.1 In Scope

- `bin/loopx-flow` 的 `cmd_status_next` 与其 dispatch 参数解析（`--format text|json`、可选 feature）。
- 复用 `cmd_gate` / `gate1_verify_authorization` 的只读 Gate1 probe；必要时仅做“抽取共享只读实现”的重构，不改变判断语义。
- `tests/unit/status-next-readonly.test.js`（新增）与 `tests/unit/status-next-archive.test.js`（既有活跃未授权 0 退出码断言保持）。
- 七段投影、五权威源 ledger、结果域语义（L0 六结果中的五成员）、零写入不变量。

### 9.2 Out of Scope

- 不实现 `status --next` 的自动执行/resume；不新增子命令。
- 不修改 `cmd_gate` / `gate1_verify_authorization` 的 SHA、`contract_revision`、`user_gate` 判断。
- 不修改 Gate1/Gate2 授权流程、PRD/Design/ADR、`docs/adr/**`、`docs/prd/**`、`scripts/**`、`skills/**`。
- 不实现 W7 Conductor、W10 `todo sync`、W11/W11b 的其余收口项。
- 不改变 LoopX `change-quality`、`pr-review`、`status` 的上游 Schema。
- 不在 Gate1 前写实现代码。

## 10. Verification Plan

| 层 | 内容 | 命令 / 证据 |
|---|---|---|
| 单测 | 七段 JSON/文本、五源 ok/absent/blocked/not_verified、Gate1 复用、GitHub 有/无 PR、pr-review 无 `--goal-id`、结果域退出码、`PARTIAL` 禁止 | `npm run test -- --test-name-pattern="status-next"` |
| 只读快照 | 运行前后 `git status --porcelain=v1 --untracked-files=all`、`git rev-parse HEAD`、`.loopx` 树哈希、registry 文件 SHA256 一致 | 单测内断言 + `.loopx/tmp` 隔离 |
| argv 白名单 | fake `loopx`/`gh` 记录 argv；只允许 `status`、`change-quality verify`、`pr-review --check-merge-readiness`、`gh pr list/view`、`gh repo view` 等只读子命令 | fake CLI 日志断言 |
| Schema 负向 | 缺失/未知 `schema_version`、坏 JSON、字段类型错误 → `NOT_VERIFIED` 非 0 | fake 载荷断言 |
| Gate1 对齐 | 同一 feature 下 `status --next` 的 Gate1 结论与 `loopx-flow gate verify contract <feature>` 退出码一致 | 集成断言 |
| 现有回归 | 归档/未知/活跃未授权均保持 `SUCCESS` 0；活跃未授权推荐 `approve contract` 且 `human_gate=gate1`，既有断言保持 0。**不得修改该用例的 0 断言**；P5 需为其注入 fake `loopx status`/registry（或等价隔离），使活跃用例的其余四源可读，满足 Inv-3a | `tests/unit/status-next-archive.test.js` |
| 四大门禁 | 交付前全绿 | `npm run typecheck && npm run lint && npm run build && npm run test` |
| 真实 canary（P6） | 在 `.loopx/tmp` 隔离 registry 运行本机真实 `loopx`/`gh`，比较项目快照；主仓库 `.loopx/registry.json` 0 残留 | P6 证据，不阻塞 Gate1 |

说明：本阶段（Stage 1–4）只冻结验证计划，不执行实现测试；P5 完成后按上表生成 `05-evidence.md`。

## 11. 依赖顺序 (Dependency Order)

| 顺序 | Story / 任务 | 依赖 | 说明 |
|---|---|---|---|
| 1 | `Story-S1` 投影骨架与输出契约 | — | 先定义七段对象、文本/JSON 渲染与 feature 解析 |
| 2 | `Story-S2` Gate1 权威源 | `Story-S1` | 只读复用 `cmd_gate`；可与 S3/S4 并行 |
| 3 | `Story-S3` LoopX Task Graph + change-quality | `Story-S1` | 只读解析；可与 S2/S4 并行 |
| 4 | `Story-S4` GitHub PR + pr-review | `Story-S1` | 只读解析；可与 S2/S3 并行 |
| 5 | `Story-S5` 结果域/零写入回归 | `Story-S1`–`Story-S4` | 跨 Story 语义与不变量收口 |

Gate1 前只允许规格包与测试计划；Gate1 通过后才进入 P5 实现。Gate1 后本契约不得修改；若必须变更，停止并回到人工重新审批路径。

## 12. 失败矩阵（投影语义）

| 条件 | authority 状态 | 整体结果 | 行为 |
|---|---|---|---|
| `loopx` 不存在 / `status` 非 0 | `loopx_status_task_graph=not_verified` | `NOT_VERIFIED` | 非 0；不伪造空 Todo |
| `status` JSON 损坏 / schema 漂移 | `loopx_status_task_graph=not_verified` | `NOT_VERIFIED` | 非 0；输出诊断摘要 |
| `change-quality` 命令失败/不可解析 | `change_quality_verify=not_verified` | `NOT_VERIFIED` | 非 0；不把失败当“无收据” |
| `change-quality ok=false` | `change_quality_verify=blocked` | `BLOCKED` | 非 0；推荐 `loopx-flow check` |
| 契约未冻结/缺失（其余四源可读） | `gate1_contract=absent` | `SUCCESS` | 0；推荐 `approve contract`，`human_gate=gate1` |
| 契约未冻结/缺失且任一其余必需源不可读 | `gate1_contract=absent` + 该源 `not_verified` | `NOT_VERIFIED` | 非 0；Inv-3 优先于 Inv-3a |
| 契约篡改/缺 `user_gate` | `gate1_contract=blocked` | `BLOCKED` | 非 0；提示重新授权/还原 |
| 分支无 PR | `github_pr=absent`、`pr_review=not_applicable` | 按阶段 `SUCCESS`/`NEEDS_HUMAN`（`NEEDS_HUMAN` 仅限 Gate2 等人工门） | 不因合法缺失变 `NOT_VERIFIED` |
| `gh` 失败/PR JSON 损坏 | `github_pr=not_verified` | `NOT_VERIFIED` | 非 0；不猜 PR 状态 |
| `pr-review` 失败/字段不符 | `pr_review=not_verified` | `NOT_VERIFIED` | 非 0；不猜 readiness |
| `pr-review ready=false` | `pr_review=blocked` | `BLOCKED`（仅剩 Gate2 等人工授权时 `NEEDS_HUMAN`） | 非 0；展示 `blocking_reasons` |
| 已归档 | 五源 `not_applicable` | `SUCCESS` | 0；`Next: none` |
| 未知 feature | 五源 `not_applicable` | `SUCCESS` | 0；`Next: loopx-flow feature <feature>` |

## 13. 任务清单 (Tasks)

- [ ] `t1`（`Story-S1`）实现七段投影对象、feature/branch 解析、文本与 `--format json` 渲染。
- [ ] `t2`（`Story-S2`）接入 Gate1 只读 probe，复用 `cmd_gate` / `gate1_verify_authorization`，实现 reason_code 映射。
- [ ] `t3`（`Story-S3`）接入 `loopx status --include-task-graph` 与 `change-quality verify`，实现 schema/缺失/失败三态。
- [ ] `t4`（`Story-S4`）接入 `gh pr list/view` 与 `pr-review --check-merge-readiness`（禁传 `--goal-id`），实现 readiness 投影。
- [ ] `t5`（`Story-S5`）实现结果域与退出码不变量、零写入快照测试、argv 白名单与归档/未知/活跃回归。
- [ ] `t6` 运行四大硬门禁并生成 `05-evidence.md`（Gate1 后 P5/P6）。
- [ ] `t7` 预集成、Draft→Ready、经 coordinator 送审（P7，Gate1 后）。

## 14. Story 执行表

| Story ID | Required Write Scope | Depends On | Validation Command |
|---|---|---|---|
| `Story-S1` | `bin/loopx-flow`, `tests/unit/status-next-readonly.test.js` | — | `npm run test -- --test-name-pattern="status-next"` |
| `Story-S2` | `bin/loopx-flow`, `tests/unit/status-next-readonly.test.js` | `Story-S1` | `npm run test -- --test-name-pattern="status-next"` |
| `Story-S3` | `bin/loopx-flow`, `tests/unit/status-next-readonly.test.js` | `Story-S1` | `npm run test -- --test-name-pattern="status-next"` |
| `Story-S4` | `bin/loopx-flow`, `tests/unit/status-next-readonly.test.js` | `Story-S1` | `npm run test -- --test-name-pattern="status-next"` |
| `Story-S5` | `bin/loopx-flow`, `tests/unit/status-next-readonly.test.js`, `tests/unit/status-next-archive.test.js` | `Story-S1`, `Story-S2`, `Story-S3`, `Story-S4` | `npm run test -- --test-name-pattern="status-next"` |
