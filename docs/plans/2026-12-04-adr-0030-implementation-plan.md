# ADR-0030 Feature 对象模型与多 PR 交付生命周期实施方案（M1～M5）

- **状态**：Completed（M0 `#167` / M1 `#170` / M2 `#172` / M3 `#173` / M4 `#179` 均已合入 `main`；M5 指令面与主线共享文档收口随 KR4-Wave 2B Batch 5 完成）
- **日期**：2026-12-04
- **文档分级**：L3 实施计划留档（依据 [ADR-0001](../adr/0001-product-source-of-truth.md) 与 [ADR-0006](../adr/0006-document-code-change-governance.md)，本文件不替代 `docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md` 与 `docs/adr/` 产品正文）
- **仓库基线**：`main@c992047`（含 [ADR-0030](../adr/0030-feature-object-model-and-multi-pr-delivery.md)）
- **授权模式**：`single_owner`（见 [loopx-workflow.config.json](../../loopx-workflow.config.json)）
- **上游锚点**：LoopX `loopx-project/loopx@f4c5d6d7`（本机实测 `loopx 2.3.0`，已实测 `loopx todo plan --help` 与 `loopx configure-goal --write-scope --replace-write-scope` 原生可用）

---

## 一、已拍板决策（2026-12-04）

| 编号 | 决策主题 | 最终拍板口径 |
|---|---|---|
| **决策 1（M0 承接）** | ADR-0030 准入与状态闭环 | 以 PR `#167` 合入 `main@c992047` 视为 M0 完成；在 M1 PR 中同步把 ADR-0030 状态行升为 `Accepted` 并在 ADR-0016 顶部补 M2 替代指针，由 Owner 在 M1 Gate2 一并签发 `adr-accepted: docs/adr/0030-feature-object-model-and-multi-pr-delivery.md`。 |
| **决策 2（M2 退役策略）** | `todo sync` 退役方式 | **一步 `delete-first`**：先迁 `write-scope-guard.js` 写范围守卫确保零真空，再上线只读 `todo plan`，最后同波次彻底移除 `todo sync` 与 Story 表注入器，不留 deprecation 过渡层。 |
| **决策 3（排期解耦）** | 与在途 PR `#158` / `#165` 协调 | **解耦并行**：M1–M3 不等待 `#158`（archive pre-commit 修复）与 `#165`（`status --next` 重构）直接推进；M4（`merge` 减负、`close <feature>`、`status --next` 9 态投影）安排在 `#158` 与 `#165` 合入后基于最新 `main` 推进。 |

---

## 二、执行依赖拓扑（Execution DAG）

```mermaid
flowchart LR
  M0["M0 · ADR-0030 文档合入 (#167)\n已完成"]
  M1["M1 · 对象模型与身份解耦\nlib/feature-identity.js + lib/contract-spec.js\n14 处分支解析替换 + 0 Story + Allowed Write Scope\n(T01–T05)"]
  M2["M2 · Goal Planning 与守卫重锚\nlib/write-scope-guard.js → todo plan\n→ 一步 delete-first 退役 todo sync\n(T06–T09)"]
  M3["M3 · 多 PR 与 PR Program\nSpec Anchor PR + loopx_topic_v2\n+ 证据隔离 + .loopx/cache/pr-program\n(T10–T12, T14, T20)"]
  M4["M4 · merge 减负与 close 终验\n单 PR merge + close <feature>\n+ goal-acceptance 归位 + 合同 v1→v2\n+ status --next 9 态投影 (T08, T13, T15–T19)"]
  M5["M5 · 指令面收口与全量 Canary\nAGENTS.md / Skills / PRD&Design 正式化\n+ 存量兼容 + T01–T20 全量验收"]

  M0 --> M1
  M1 --> M2
  M1 --> M3
  M2 --> M4
  M3 --> M4
  M4 --> M5
```

---

## 三、分波次范围、改造文件与验收矩阵

### M1：对象模型、契约模板与身份解析解耦（覆盖 T01–T05）

- **新增模块**：
  - `lib/feature-identity.js`：统一 `(feature, goal_id, slice_id)` 四级解析（显式 CLI > PR `loopx-meta` > 分支 `feature/<name>[/<slice>]` > Fail-Closed）。
  - `lib/contract-spec.js`：结构化解析 `04-contract.md` 的 `Goal-ID`、`Requirements`、`Feature-level AC`、`AC 矩阵`、`Allowed Write Scope` 与 `0..N Story` 对齐。
- **核心改动**：
  - `bin/loopx-flow`：替换 14 处硬编码 `^feature/(.+)`；`cmd_feature` 支持 `--slice <slice>` 并复用主 checkout canonical registry 同一 `goal_id`；升级 `03-stories.md` / `04-contract.md` 模板（新增 `Allowed Write Scope` 与 `0..N Story` 说明，Story 执行表留待 M2 一步移除）；`gate1_spec_complete` 切至 `lib/contract-spec.js`；`cmd_approve` 在声明 `Allowed Write Scope` 时透传 `loopx configure-goal --write-scope ... --replace-write-scope`。
- **验收测试**：`tests/unit/feature-identity.test.js`、`tests/unit/adr-0030-m1-contract-gate1.test.js`（Real Isolated CLI Canary 覆盖 T01–T05，主仓 `.loopx/registry.json` 与 `~/.loopx` 0 残留）。

### M2：Goal Planning 对齐、写范围重锚与 `todo sync` 一步退役（覆盖 T06–T09）

- **内部严格顺序（零守卫真空）**：
  1. 新增 `lib/write-scope-guard.js` 承接 `todo done` 单任务增量守卫与 `check` 全分支/切片写范围校验（`PR Declared Slice Scope ⊆ Contract Allowed Write Scope`，兼容历史 Story 执行表老胶囊）；
  2. `lib/capability-probe.js` 新增 `todo.plan`（`BLOCK`）探针与实测 JSON 载荷契约；`bin/loopx-flow` 新增只读 `cmd_todo_plan`；
  3. 一步 `delete-first` 退役 `cmd_todo_sync`、`lib/todo-sync.js` 及旧 `todo-sync-*` 注入测试，迁移 `todo done` 增量守卫测试至 `tests/unit/write-scope-guard.test.js`，新增 `tests/unit/todo-plan.test.js`（Real Isolated CLI Canary 覆盖 T06–T09）。

### M3：多 PR 交付、`loopx_topic_v2` 防绕过与 `loopx-pr-program` 投影（覆盖 T10–T12, T14, T20）

- `lib/review-governance.js`：升级 `loopx_topic_v2`（兼容 `v1`），实现同切片阻断、契约独占锁、以及不同 `slice_id` 但 `covers_acs[]` / `write_scopes[]` 实质重叠防绕过阻断；
- `lib/pr-program.js`：实现 `loopx_pr_program_snapshot_v0` 完整性与 `scope` 指纹校验，快照落 `.loopx/cache/pr-program/<feature>/`；
- `bin/loopx-flow` & `skills/code-review/scripts/ingest-to-loopx-quality.js`：`pr create/update` 支持 `--slice` / `--role spec_anchor|slice|full` / `--covers-ac` / `--write-scope`；Spec Anchor 合入后 Slice PR 禁改 `01~04`；多 PR 证据隔离落盘 `specs/features/<feature>/evidence/<slice_id>.md`；Stacked PR 最终收据须基于目标主干最新 `headRefOid`。

### M4：`merge` 减负、`close <feature>` 终验收口与 9 态只读投影（覆盖 T08, T13, T15–T19）

- 前置衔接：在 `PR #158` 与 `PR #165` 合入后基于最新 `main` 开分支；
- `bin/loopx-flow#cmd_merge`：Feature PR 默认只做单 PR Gate2 + Squash + 投影刷新（单 PR 兼容 `--close-feature`），Issue 管线保持原行为；
- 新增 L0 命令 `loopx-flow close <feature>`：执行 8 项终验（含 `loopx goal-acceptance verify --execute`、汇总 `05-evidence.md`、`Contract v1 → v2` 按 AC 影响面保鲜校验）+ ADR-0002 幂等前向补偿（`stop / retire / sync-global / archive`）；
- `cmd_status_next`：升级为 9 态跨来源只读推导谓词 + ADR-0006 五态映射。

### M5：指令面与文档正式化、存量兼容与全量验收收口

- 更新 `AGENTS.md`、`skills/**`、`docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md`（去除目标态标注，走完整代码审查与质量收据）；
- 验证矩阵 T01–T20 与存量老胶囊兼容性不再由 pre-`#189` 的旧 Bash canary 矩阵夹具承载：该夹具已随 Node L0 架构（`bin/loopx-flow` → `lib/workflows/**`）落地而退役，仓库中不再存在 `tests/unit/adr-0030-canary-matrix.test.js`；
- 当前 M5 验收改由 `tests/unit/adr-0030-m4-close-merge-status.test.js`（终验 8 项、单 PR 合入解耦与 9 态状态投影核心矩阵）与 `verification-harness` 实测（`./bin/loopx-flow check --goal-id verification-harness-goal` + `node scripts/prove-freshness.js --verify-live`）共同覆盖，确保主仓 0 残留。

---

## 四、统一门禁标准

每波次交付前必须全绿：

```bash
npm run typecheck && npm run lint && npm run build && npm run test
```
