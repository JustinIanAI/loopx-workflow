# Architecture Decisions: status-next-readonly

- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-12-06 13:32:14)
- **Feature**: `status-next-readonly`
- **Goal**: `status-next-readonly-goal`
- **Branch**: `feature/status-next-readonly`（基线 `ee8fea1`）
- **产品依据**: [REQ-STATUS-NEXT-1](../../../docs/prd/loopx-workflow.md)（唯一产品正文；本胶囊不另立产品需求）
- **关联 ADR**: [ADR-0010](../../../docs/adr/0010-command-contracts-and-execution-protocol.md)（L0/L1 命令契约、六结果语义、`status --next` 只读语义）、[ADR-0008](../../../docs/adr/0008-application-orchestration-layer.md)（应用编排层与三权威边界）、[ADR-0011](../../../docs/adr/0011-evidence-traceability-and-quality.md)（change-quality 是唯一质量裁决）、[ADR-0015](../../../docs/adr/0015-todo-managed-execution-and-capability-probe.md)（三层能力探针与受管 Todo 只读读回）
- **历史设计**: `docs/research/2026-11-19-pstack-magpie-loopx-integration-validation.md` 的 A-5 / R-1 / M3.1；`docs/plans/2026-11-20-pstack-loopx-adr-closure-implementation-plan.md` 的 W8；`docs/research/state-evidence-boundary.md`
- **ADR 准入判断**: 不改变权威所有者、默认产品行为、非纯增量状态/模型、持久化 Schema、不可逆迁移或跨能力共享契约；本特性只是把 `status --next` 与 ADR-0010 / `REQ-L0-PROTOCOL-1` 已确立的只读投影及六结果语义对齐。**不创建新 ADR**，不修改 `docs/adr/**`、`docs/prd/**`。

## 0. 现状与问题

现码 `cmd_status_next`（`bin/loopx-flow`）只做三处文本判断：

1. `specs/features/<feature>/04-contract.md` 是否含 `FROZEN & APPROVED`；
2. `specs/features/<feature>/05-evidence.md` 是否含 `PASSING`；
3. 按上述 grep 结果给出“approve contract / check / pr ready + review”。

它没有读回契约 SHA 漂移、Gate1 授权记录、LoopX Goal/Todo/Lease/Task Graph、change-quality 收据、GitHub PR 状态或 `pr-review` readiness；查询失败与“状态为空”不可区分，违反 `REQ-STATUS-NEXT-1` 与 ADR-0010 的 `NOT_VERIFIED` 语义。

## 1. 本胶囊实现取舍

### D1. 单次纯投影，不建立第二状态

`status --next` 每次运行都从五类权威源实时读回并渲染七段视图；不缓存到 `00-INDEX.md`、不写 `.loopx/status*.json`、不建独立状态机。

- **理由**: ADR-0008 规定 Workflow 不维护与 LoopX 并行的权威执行状态；ADR-0010 决策 8 规定 `status --next` 只读。
- **否决**: 把投影结果落盘为“下一次读取的输入”（第二权威、会漂移）。

### D2. 结果域按流水线下一步映射，只有 SUCCESS 退 0

- `SUCCESS`（0）：五权威源均可查询/解析，七段投影完整；流水线可能仍有待办，但投影本身成功（含 `Archived` / `Unknown feature`）。Gate1 前活跃特性契约未冻结/缺失，且其余四源可读时属于完整投影：`gate1_contract=absent`，推荐 `loopx-flow approve contract <feature>` 并标 `human_gate=gate1`，**退出码保持 0**；若其余任一必需源不可读，仍按 Inv-3 输出 `NOT_VERIFIED` 非 0。
- `NEEDS_HUMAN`（非 0）：投影完整，唯一未满足项是 Gate2 等其他人工授权；不含 Gate1 未冻结。
- `BLOCKED`（非 0）：投影完整，但存在已核实的阻断事实（契约篡改、change-quality `ok=false`、`pr-review ready=false`、CI/冲突等）。
- `NOT_VERIFIED`（非 0）：任一必需权威源查询失败、载荷不可解析或 `schema_version` 漂移；不得把缺失/异常当成“状态为空”。
- `FAILED`（非 0）：无法解析 feature/branch 或投影计算本身失败。
- `PARTIAL`：L0 协议六结果包含该成员，但纯只读命令没有部分副作用，故本命令 `StatusNextResult` **不暴露 `PARTIAL`**，任何路径都不得输出。

- **优先级**: `NOT_VERIFIED` > `BLOCKED` > `NEEDS_HUMAN` > `SUCCESS`。
- **理由**: ADR-0010 决策 6 / `REQ-L0-PROTOCOL-1`；L0 六结果是语义视图，本命令只暴露其中五成员，且不是六个新 shell 退出码。
- **否决**: 为结果域成员分配不同数字退出码；把权威查询失败降级为 `SUCCESS` + 空段；把 Gate1 未冻结改成 `NEEDS_HUMAN` 非 0（会破坏既有 0 退出码契约，且属于需要 ADR 的默认行为变更）。

### D3. Gate1 只复用既有实现，禁止重写 SHA/授权判断

`status --next` 的 Gate1 权威源必须通过既有 `cmd_gate verify contract <feature>` 路径取得（在隔离子 shell 中捕获 stdout/stderr/退出码；或在 P5 抽取一个共享只读 probe，但 `cmd_gate` 与 `status --next` 必须调用同一实现）。

- 不在 `cmd_status_next` 内重新计算 `04-contract.md` SHA256；
- 不重新读取/比对 registry 的 `progress_review.contract_revision`；
- 不重新解析 `user_gate` 授权记录或 `authorization_mode` evidence；
- 只允许使用既有 `contract_sha_for` 做只读哈希展示，以及既有 `auth_mode` / `auth_accepted_by` 做配置投影。
- **理由**: 研究 R-1 已确认 Gate1 五重校验早已由 `cmd_gate` + `gate1_verify_authorization` 实现；重复实现会漂移。
- **否决**: 在 `status --next` 内复制 Gate1 判断。

### D4. `pr-review` 不传 `--goal-id`，readiness 由调用点判定

调用形态固定为：

```text
loopx --format json pr-review --check-merge-readiness <pr>@<headRefOid> --format json
```

即 **禁止** 追加 `--goal-id`（W8 约束）。readiness 载荷不在 `schema_version` 白名单内，由调用点校验 `ok` / `ready` / `blocking_reasons` 的字段类型与枚举；结构不符按 `NOT_VERIFIED`。

- **理由**: `status --next` 是跨特性的只读投影，不绑定某个 Goal 的 review 契约；readiness 的权威仍是 LoopX `pr-review`。
- **退出码**: `pr-review` 在 `ready=false` 时可能返回非 0；只要 `pull_request_merge_readiness_v0` 载荷有效，就按 `ready`/`blocking_reasons` 投影，不把“已核实不 ready”误判为 `NOT_VERIFIED`。只有载荷缺失/不可解析才是 `NOT_VERIFIED`。
- **否决**: 传 `--goal-id` 让投影依赖 Goal-specific review 配置。

### D5. change-quality：查询失败与“已核实不通过”分开

经统一入口 `read_loopx_json change-quality.verify ...` 读取：

- `ok === true` 且 `enforcement_applied=true` → 权威源 `ok`；
- `ok === false` 且 `enforcement_applied=true` → 权威源 `blocked`（已核实不通过）；
- `status === "disabled"` 或 `enforcement_applied=false` → 权威源 `not_applicable`（该 Goal 未启用质量收据，不能冒充“已核验”）；
- JSON 不可解析或 `change_quality_receipt_verification_v2` schema 漂移 → `not_verified`。
- 命令退出码不能单独决定结果：载荷有效时按 `ok`/`enforcement_applied` 判定；只有载荷缺失/不可解析才是 `not_verified`。

### D6. GitHub PR：区分“无 PR”和“查询失败”

优先 `gh pr list --head <branch> --state all --limit 1 --json ...` 解析当前分支 PR；已知 PR 号时可用 `gh pr view <n> --json ...`。

- 查询成功但数组为空 → `present=false`，权威源 `absent`（这是早期阶段的合法事实，不是缺失信号）；
- `gh` 不存在、命令非 0、JSON 不可解析或字段类型错误 → `not_verified`。

### D7. 阶段是投影，不是新状态

`stage` 由 Git 胶囊文件存在性 + 五权威源状态推导（0 preflight → 1 decisions → 2 slicing → 3 stories → 4 contract → gate1 → 5 implementation → 6 evidence → 7 review → gate2 → delivered）。阶段只用于解释“为什么推荐下一步”，不落盘、不作为门禁。

### D8. 输出：默认文本 + `--format json`

- 默认保持人类可读文本（现有调用方不破坏）；
- `--format json` 输出 `loopx_flow_status_next_v1` 结构化投影（七段）；
- 文本与 JSON 必须来自同一份投影对象，禁止两套判断。

### D9. 兼容性：归档/未知/活跃未授权均保持 0

- `Archived (delivered)` 与 `Unknown feature` 是完整的终态/缺失事实投影，保持 `SUCCESS` 退出码 0（现有 `tests/unit/status-next-archive.test.js` 的归档/未知用例保持不变）。
- 活跃特性在 Gate1 前（契约未冻结/缺失）且其余四源可读时保持 `SUCCESS` 退出码 0（Inv-3a）：这是 L1 只读诊断正常完成投影，等待 Gate1 用 `recommendation.human_gate=gate1` 表达，推荐 `loopx-flow approve contract <feature>`。若其余任一必需源不可读，仍为 `NOT_VERIFIED` 非 0。现有 `tests/unit/status-next-archive.test.js:50` 的活跃未授权断言保持 0，不修改其退出码期望；P5 需为其注入 fake `loopx status`/registry 使四源可读。
- 只有 Gate2 等其他人工门保持 `NEEDS_HUMAN` 非 0；Gate1 未冻结不扩面到该结果。

### D10. 零持久化写入

- 命令只向 stdout/stderr 输出，不写报告文件、不写胶囊、不改 Git 索引、不改 registry、不调用任何 LoopX 写命令。
- 复用 `cmd_gate` 时可能由既有 `wf_run_dir` 在 `.loopx/tmp/` 创建临时目录；必须在返回前由既有 cleanup trap 删除，保证**净零**。
- 临时工件只允许 `.loopx/tmp/`；不得使用固定系统临时路径。

## 2. 被否决的替代方案

| 方案 | 否决理由 |
|---|---|
| 继续用 grep，仅增加更多文本判断 | 无法读回 SHA/授权/Todo/收据/PR/readiness，无法输出 `NOT_VERIFIED`，违反 REQ-STATUS-NEXT-1 |
| 把投影缓存到 `.loopx/` 或 `00-INDEX.md` | 形成第二权威状态，违反 ADR-0008 |
| 在 `cmd_status_next` 内重写 Gate1 SHA/user_gate 校验 | 与 `cmd_gate`/`gate1_verify_authorization` 双实现，必然漂移（研究 R-1） |
| 让 `status --next` 自动执行推荐命令（resume） | ADR-0010 决策 8 明确否决；建议不是授权 |
| 任一权威源缺失时返回 0 并打印空段 | 违反 `NOT_VERIFIED` 非 0；会把查询故障伪装成“无待办” |
| `pr-review` 传 `--goal-id` | W8 明确禁传；会让投影绑定 Goal-specific review 配置 |
| 为结果域成员定义多个数字退出码 | ADR-0010 明确规定只有 SUCCESS=0，其余统一非 0 |

## 3. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 复用 `cmd_gate` 依赖稳定诊断文本做 reason_code 映射 | 上游文案变化导致映射失准 | 只依赖既有稳定标记（`CONTRACT_TAMPERED`、`GOAL_NOT_FOUND` 等）并用单测锁定；P5 可抽取共享只读 probe，但不得复制判断 |
| “无 PR/无收据”被误判为查询失败 | 早期阶段全部 `NOT_VERIFIED`，投影失去意义 | 权威源状态区分 `absent` 与 `not_verified`；以阶段与查询成功性判定，单测覆盖 |
| `loopx status` / `change-quality` schema 漂移 | 解析出错或静默降级 | 统一走 `read_loopx_json`；白名单外立即 `NOT_VERIFIED` 非 0 |
| 真实 CLI 运行产生运行态写入 | 违反只读不变量 | 项目快照（Git/HEAD/.loopx/registry）前后对比；fake CLI argv 白名单断言；真实 canary 仅在 `.loopx/tmp` 隔离 registry |
| 活跃未授权仍为 0，调用方可能误以为可直接继续 | 自动化在 Gate1 前继续执行 | `recommendation.human_gate=gate1` 与 `Next: loopx-flow approve contract <feature>` 明确等待人工；退出码保持 0 以兼容现有测试与 L1 只读诊断语义 |

## 4. 与既有决策的关系

- 不新增产品需求；`02-prd.md` 只引用 `REQ-STATUS-NEXT-1` 等既有条目。
- 不修改 Gate1/Gate2 授权实现；只读复用。
- 不修改 `docs/adr/**`、`docs/prd/**`、`scripts/**`、`skills/**`。
- 不实现 `status --next` 代码；本阶段止于规格包与 Gate1 材料。
