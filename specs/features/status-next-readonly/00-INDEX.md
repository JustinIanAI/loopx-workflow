# Feature Capsule: status-next-readonly

- **Feature**: `status-next-readonly`
- **Branch**: `feature/status-next-readonly`（基线 `ee8fea1`）
- **LoopX Goal**: `status-next-readonly-goal`
- **Current Status**: `STAGE 1-4 COMPLETE / GATE1 PENDING`
- **Contract Status**: `DRAFT (Pending Approval)`（内容已冻结；Gate1 后由命令写入批准落款）
- **Product Basis**: [`REQ-STATUS-NEXT-1`](../../../docs/prd/loopx-workflow.md)
- **Design Basis**: [ADR-0010](../../../docs/adr/0010-command-contracts-and-execution-protocol.md)、[ADR-0008](../../../docs/adr/0008-application-orchestration-layer.md)、[ADR-0011](../../../docs/adr/0011-evidence-traceability-and-quality.md)、[ADR-0015](../../../docs/adr/0015-todo-managed-execution-and-capability-probe.md)
- **ADR**: 无新增 ADR（普通 Feature 重构，行为由既有 REQ/ADR 裁决）

## 1. 阶段进度

| 阶段 | 状态 | 产物 |
|---|---|---|
| 0 前置体检 | DONE | `./scripts/preflight-check.sh` 全绿 |
| 1 方案研讨 | DONE | `01-decisions.md` |
| 2 需求切片 | DONE | `02-prd.md`（只引用既有 `REQ-*`） |
| 3 特性拆分 | DONE | `03-stories.md`（`Story-S1`–`Story-S5`） |
| 4 规格包与契约冻结 | DONE | `04-contract.md`（内容冻结；Draft PR 已建） |
| Gate1 规格授权 | PENDING | 等待人工 `approve contract` |
| 5 实现 | NOT STARTED | Gate1 前禁止写实现代码 |
| 6 门禁/证据 | NOT STARTED | `05-evidence.md` 待 P5/P6 |
| 7 预集成/审查 | NOT STARTED | 待 Gate1 后 |
| Gate2/8 合入 | NOT STARTED | 待 P7/P8 |

## 2. 文档索引

1. [01-decisions.md](01-decisions.md) — 胶囊实现取舍、被否决方案、风险与 ADR 准入判断
2. [02-prd.md](02-prd.md) — 需求切片、覆盖的 `REQ-*`、承重假设与反驳
3. [03-stories.md](03-stories.md) — 3C + INVEST 故事、执行表、依赖顺序
4. [04-contract.md](04-contract.md) — 七段接口、五权威源、结果域、零写入、AC 矩阵、Scope、验证计划
5. [05-evidence.md](05-evidence.md) — P5/P6 门禁证据（当前 `PENDING_EXECUTION`）

## 3. 契约冻结摘要

- `04-contract.md` 当前文件 SHA256：`f60094d979c95264757eb2ffcc17b23baf95e77c1c3aa7c9b9ef8408728bbe7e`
- Gate1 归一化 SHA256（把 `Contract-Status` 替换为 `FROZEN & APPROVED` 后的字节）：`38ff80b3ae1952d48dfa22572f1c8c07582f7fbd1f348fd38edb79876d6481aa`
  - 该值必须与 `loopx-flow approve contract status-next-readonly --prepare` 输出的 `contract_sha` 一致；若不一致，说明契约在冻结后被修改，必须停止并重走 Gate1。
- 契约内容在提交后冻结；Gate1 前不改动 `04-contract.md`。Gate1 后如需变更，停止并回到人工重新审批路径。

## 4. 关键决策摘要

- **D1 纯投影**: 每次实时读五权威源并渲染七段；不缓存、不建第二状态。
- **D2 结果域**: `SUCCESS` 0；`NEEDS_HUMAN`/`BLOCKED`/`NOT_VERIFIED`/`FAILED` 非 0。L0 协议六结果含 `PARTIAL`，但本命令结果域不暴露该成员且永不输出。
- **D3 Gate1 复用**: 只调用既有 `cmd_gate verify contract` / `gate1_verify_authorization`，不重写 SHA/`contract_revision`/`user_gate`。
- **D4 pr-review**: `--check-merge-readiness` **不传 `--goal-id`**；readiness 由调用点判定。
- **D5 change-quality**: `enforcement_applied=true && ok=true` → `ok`；`ok=false` → `blocked`；`status=disabled`/`enforcement_applied=false` → `not_applicable`；载荷不可解析 → `not_verified`。
- **D6 GitHub**: 无 PR 是合法 `absent`；`gh` 失败/坏 JSON 才是 `not_verified`。
- **D7 阶段**: 由 Git 胶囊与权威源推导，不持久化。
- **D8 输出**: 默认文本；`--format json` 输出 `loopx_flow_status_next_v1`。
- **D9 兼容**: 归档/未知保持 `SUCCESS` 退出码 0；Gate1 前活跃特性在其余四源可读时保持 `SUCCESS` 0，推荐 `loopx-flow approve contract <feature>` 并设置 `recommendation.human_gate=gate1`；其余任一必需源不可读则 `NOT_VERIFIED` 非 0。
  只有 Gate2 等其他人工门仍为 `NEEDS_HUMAN` 非 0。
- **D10 零写入**: Git/HEAD/`.loopx`/Registry/Goal/Todo/Lease/Gate 前后净零；临时目录只允许 `.loopx/tmp/` 并由 trap 清理。

## 5. 五权威源与七段视图

| 权威源 | 只读采集 | 允许缺失状态 |
|---|---|---|
| `gate1_contract` | 既有 `cmd_gate verify contract` | `absent`（契约缺失/未冻结，整体仍 `SUCCESS` 0）、`blocked`（篡改/缺授权）、`not_verified`（探针失败） |
| `loopx_status_task_graph` | `loopx status --goal-id <gid> --include-task-graph` | `not_verified`（命令/schema/JSON 失败） |
| `change_quality_verify` | `loopx change-quality verify --goal-id <gid>` | `not_applicable`（disabled/未启用）、`blocked`（`ok=false`）、`not_verified`（载荷不可解析） |
| `github_pr` | `gh pr list/view`（只读） | `absent`（无 PR）、`not_verified`（gh/JSON 失败） |
| `pr_review` | `loopx pr-review --check-merge-readiness <pr>@<head>`（无 `--goal-id`） | `not_applicable`（无 PR）、`blocked`（`ready=false`）、`not_verified`（失败） |

七段：`identity`、`stage`、`completed`、`pending`、`blocked`、`recommendation`、`authorities`。推荐命令与理由只作建议，不代表已授权动作。

## 6. Gate1 准备

1. 规格包提交并推送，Draft PR 可读。
2. 生成评论模板：

   ```bash
   loopx-flow approve contract status-next-readonly --prepare
   ```

3. 由 `accepted_by`（`single_owner` 模式）在 Draft PR 上粘贴 `gate=1` 评论。
4. 人工授权后执行：

   ```bash
   loopx-flow approve contract status-next-readonly
   ```

Gate1 未通过前不进入 P5，不写实现代码。

## 7. 边界声明

- 本胶囊当前只包含 `specs/**/*.md` 规格包；**未写实现代码**，**未创建 ADR**。
- 未修改 `docs/adr/**`、`docs/prd/**`、`scripts/**`、`skills/**`。
- 未执行任何会改变 Goal/Todo/Lease/Gate 的写操作（`feature` 初始化除外）。
- 临时文件只写 `.loopx/tmp/`；本阶段未产生临时交付物。
