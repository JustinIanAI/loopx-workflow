# User Stories & Sizing: status-next-readonly

- **Feature**: `status-next-readonly`
- **Goal**: `status-next-readonly-goal`
- **Branch**: `feature/status-next-readonly`（基线 `ee8fea1`）
- **拆分原则**: 按可验证结果与权威边界拆分；不设 LOC 上限，不为减小 diff 切碎代码；每个 Story 独立可测。
- **追溯**: `REQ-STATUS-NEXT-1` → 本文件 Story → `04-contract.md` AC 矩阵 → Test → Evidence → PR。

## 1. Story 执行表（供人工排期；`todo sync` 读取的是 `04-contract.md` 的执行表）

| Story ID | 业务结果 | Required Write Scope | Depends On | Validation Command |
|---|---|---|---|---|
| `Story-S1` | 七段只读投影骨架与文本/JSON 双输出 | `bin/loopx-flow`, `tests/unit/status-next-readonly.test.js` | — | `npm run test -- --test-name-pattern="status-next"` |
| `Story-S2` | Gate1 权威源复用 `cmd_gate` / `gate1_verify_authorization` | `bin/loopx-flow`, `tests/unit/status-next-readonly.test.js` | `Story-S1` | `npm run test -- --test-name-pattern="status-next"` |
| `Story-S3` | LoopX Task Graph 与 change-quality 权威源解析 | `bin/loopx-flow`, `tests/unit/status-next-readonly.test.js` | `Story-S1` | `npm run test -- --test-name-pattern="status-next"` |
| `Story-S4` | GitHub PR 与 pr-review readiness 权威源解析 | `bin/loopx-flow`, `tests/unit/status-next-readonly.test.js` | `Story-S1` | `npm run test -- --test-name-pattern="status-next"` |
| `Story-S5` | 结果域语义、NOT_VERIFIED 非 0 与零写入回归 | `bin/loopx-flow`, `tests/unit/status-next-readonly.test.js`, `tests/unit/status-next-archive.test.js` | `Story-S1`, `Story-S2`, `Story-S3`, `Story-S4` | `npm run test -- --test-name-pattern="status-next"` |

## 2. 3C + INVEST 故事明细

### Story-S1：七段只读投影骨架

- **Card**: 作为 Conductor，我希望 `status --next <feature> --format json` 返回固定七段投影，以便不靠文本猜测下一步。
- **Conversation**: 七段固定为 `identity`、`stage`、`completed`、`pending`、`blocked`、`recommendation`、`authorities`；默认文本与 JSON 必须来自同一投影对象；`schema_version=loopx_flow_status_next_v1`；`read_only=true`。
- **Confirmation**:
  - `AC-S1-1`：五源齐全时输出合法 JSON，恰好七段，`read_only=true`。
  - `AC-S1-2`：默认文本含阶段/已完成/待办/阻塞/下一步/理由；不写任何文件。
- **INVEST**: Independent（只依赖 S1 骨架）、Negotiable（字段可审）、Valuable（Conductor 可机读）、Estimable、Small、Testable。
- **剩余 gap**: 五权威源的解析在 S2–S4 完成；S1 只保证骨架与输出契约。
- **下一 owner**: `dev-feature`（本管线）。
- **独立可测性**: fake `loopx`/`gh` 返回固定载荷，断言 JSON 七段与文本标签。

### Story-S2：Gate1 权威源复用

- **Card**: 作为审批/编排系统，我希望 `status --next` 的 Gate1 结论与 `loopx-flow gate verify contract` 完全一致，以便不出现第二套 SHA/授权判断。
- **Conversation**: 在隔离子 shell 调用既有 `cmd_gate verify contract <feature>`，捕获退出码与稳定诊断标记；不重算 SHA、不读 registry `contract_revision`、不解析 `user_gate`。契约未冻结/缺失且其余四源可读 → `absent` + `SUCCESS` 0，推荐 `approve contract` 并标 `human_gate=gate1`（退出码不变）；其余任一必需源不可读 → `NOT_VERIFIED` 非 0；篡改/缺授权/Goal 缺失 → `blocked` + `BLOCKED`；探测本身不可用 → `not_verified` + `NOT_VERIFIED`。
- **Confirmation**:
  - `AC-S2-1`：Gate1 已批准时 `gate1_contract.status=ok`、`approved=true`，退出码为 0。
  - `AC-S2-2`：契约含 `FROZEN & APPROVED` 但被篡改或缺 `user_gate` 时 `gate1_contract=blocked`，整体 `BLOCKED` 非 0。
  - `AC-S2-3`：契约未冻结/缺失且其余四源可读时 `gate1_contract=absent`，整体 `SUCCESS` 退出码 0，推荐 `loopx-flow approve contract <feature>`，且 `human_gate=gate1`；其余任一必需源不可读 → `NOT_VERIFIED` 非 0。
  - `AC-S2-4`：静态守卫证明 `cmd_status_next` 未新增 SHA256/`contract_revision`/`user_gate` 解析。
- **INVEST**: 独立于 S3/S4；可审（reason_code 枚举）；对 Gate1 一致性有直接价值；可测。
- **剩余 gap**: 若上游诊断文案变化，reason_code 映射需要随测试更新。
- **下一 owner**: `dev-feature`。
- **独立可测性**: 用 fake `loopx`/registry 构造已批准/未冻结/篡改/缺授权四类载荷。

### Story-S3：LoopX Task Graph 与 change-quality 权威源

- **Card**: 作为 Conductor，我希望读回 LoopX Goal/Todo/Lease/Task Graph 与 change-quality 收据状态，以便判断已完成/待办/阻塞。
- **Conversation**: `loopx status --goal-id <gid> --include-task-graph` 与 `loopx change-quality verify --goal-id <gid> ...` 都经 `read_loopx_json`；`status` 校验 `loopx_projection_envelope_v0`，task graph 校验 `task_graph_projection_v0`；`change-quality.verify` 校验 `change_quality_receipt_verification_v2`。查询失败/schema 漂移 → `not_verified`；`ok=false` → `blocked`。
- **Confirmation**:
  - `AC-S3-1`：正常载荷下 todos/leases/task_graph 投影到七段，带 `authority` 引用。
  - `AC-S3-2`：`status` 命令失败/JSON 损坏/schema 漂移时 `loopx_status_task_graph=not_verified`，整体 `NOT_VERIFIED` 非 0。
  - `AC-S3-3`：`change-quality` `enforcement_applied=true && ok=true` → `ok`；`ok=false` → `blocked`；`status=disabled`/`enforcement_applied=false` → `not_applicable`；载荷不可解析/schema 漂移 → `not_verified`（退出码不单独决定结果）。
- **剩余 gap**: 受管 Todo 写操作仍由 W3/W10 负责；本 Story 只读。
- **下一 owner**: `dev-feature`。
- **独立可测性**: 注入固定 JSON 载荷与 schema 变体，断言三态。

### Story-S4：GitHub PR 与 pr-review readiness

- **Card**: 作为 Conductor，我希望读回 PR 的 Draft/Ready/HEAD/审查状态与 LoopX readiness，以便推荐 `pr ready`/`review`/`release-approve` 或报告阻塞。
- **Conversation**: `gh pr list --head <branch> --state all --limit 1 --json ...`（或已知 PR 号时 `gh pr view`）只读读取；无 PR → `github_pr=absent`，`pr_review=not_applicable`。`pr-review --check-merge-readiness <pr>@<head>` **不传 `--goal-id`**；`ready=false` → `blocked` 或 `NEEDS_HUMAN`（仅剩 Gate2 等其他人工授权时）；命令失败/不可解析 → `not_verified`。
- **Confirmation**:
  - `AC-S4-1`：有 PR 时投影 number/state/isDraft/headRefOid/reviewDecision/mergeable。
  - `AC-S4-2`：分支无 PR 时 `github_pr=absent`、`pr_review=not_applicable`，整体不因合法缺失变成 `NOT_VERIFIED`。
  - `AC-S4-3`：`gh` 失败或 PR JSON 损坏 → `github_pr=not_verified`，整体 `NOT_VERIFIED` 非 0。
  - `AC-S4-4`：`pr-review` argv 不含 `--goal-id`；`ready`/`blocking_reasons` 缺失或类型错误 → `not_verified`。
- **剩余 gap**: 不在本命令内决定 Gate2；只展示 readiness。
- **下一 owner**: `dev-feature`。
- **独立可测性**: fake `gh`/`loopx` 返回有/无 PR、ready/blocked、损坏 JSON 三类载荷。

### Story-S5：结果域语义与零写入回归

- **Card**: 作为质量/审计人员，我希望 `status --next` 严格遵守结果域退出码与零写入不变量，以便它可安全地被 Conductor 高频调用。
- **Conversation**: `exit_code===0` 当且仅当 `result===SUCCESS`；`NOT_VERIFIED` 必须非 0；`PARTIAL` 不在结果域且永不出现；运行前后 Git/HEAD/`.loopx` 树/registry 哈希一致；fake CLI argv 只允许只读子命令；归档/未知保持 `SUCCESS` 0；活跃未授权且其余四源可读保持 `SUCCESS` 0 并推荐 `approve contract`、标 `human_gate=gate1`；其余任一必需源不可读 → `NOT_VERIFIED` 非 0。
  只有 Gate2 等其他人工门为 `NEEDS_HUMAN` 非 0。
- **Confirmation**:
  - `AC-S5-1`：结果域所有成员场景覆盖退出码不变量；`NOT_VERIFIED` 非 0。
  - `AC-S5-2`：前后快照一致；fake CLI argv 无 `todo claim/done`、`approve`、`pr create/ready`、`review`、`merge`、`configure-goal`、`todo add`。
  - `AC-S5-3`：归档/未知/活跃未授权（其余四源可读）→ `SUCCESS` 0；活跃未授权带 `human_gate=gate1` 并推荐 `approve contract`；其余源不可读 → `NOT_VERIFIED` 非 0。
  - `AC-S5-4`：任何路径都不输出 `PARTIAL`。
- **剩余 gap**: 真实 CLI canary 依赖本机 LoopX；作为 P6 证据补充，不阻塞 Gate1 规格冻结。
- **下一 owner**: `dev-feature`（P5/P6）。
- **独立可测性**: fake CLI + 快照断言；真实 canary 在 `.loopx/tmp` 隔离 registry。

## 3. 依赖顺序与并行度

```text
Story-S1（骨架/输出契约）
  ├─ Story-S2（Gate1）
  ├─ Story-S3（LoopX/CQ）
  └─ Story-S4（GitHub/pr-review）
        └─ Story-S5（语义/零写入回归，依赖 S1–S4）
```

- S1 必须先落地，否则 S2–S4 没有共同投影对象。
- S2、S3、S4 可在 S1 后并行；各自只读、互不写入。
- S5 最后执行，覆盖跨 Story 的退出码与零写入不变量。

## 4. 增量交付声明

本 Feature 一次交付完整 `status --next` 投影；不拆成多个中间 PR。若 P5 发现某个权威源无法只读取得，必须停下并通过 coordinator 退回，附带触发点、精确文件集与派发建议；不得在本胶囊内另立需求或降级为静默成功。
