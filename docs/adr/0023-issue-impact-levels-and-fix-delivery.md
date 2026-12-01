# ADR-0023：Issue 修复的影响分级与交付检查

- **状态**：Accepted（JustinIanAI，2026-11-28：Owner 明确接受本 ADR 的 impact 分级与 Issue 交付检查。本 ADR 由同一 PR 引入，因此 Accepted 的生效证据不是这行作者声明，而是 Owner 在 PR #115 发布的 `gate=2` 授权评论中的 `adr-accepted: docs/adr/0023-issue-impact-levels-and-fix-delivery.md` 行与 `head=<oid>` 绑定；`loopx-flow merge` 合入前强制核验该评论，缺评论即 fail-closed）
- **日期**：2026-11-28
- **关联**：[ADR-0006](0006-document-code-change-governance.md)、[ADR-0011](0011-evidence-traceability-and-quality.md)、[ADR-0012](0012-delivery-authorization-and-recovery.md)、[ADR-0022](0022-merge-requires-quality-receipt.md)、`REQ-ISSUE-PIPELINE-1`

## 背景

管线 B 文档写了 `fix_pr` 复用 Goal/Todo/Evidence/Gate2，但实现只做了 `issue-fix feasibility` 分诊。与此同时，`AGENTS.md` 的 Fast-Path 用「改动 ≤ 20 行」作为准入，导致两个后果：

1. 20 行被误当成整条 Issue 管线的规模边界，行为级修复被迫伪装成 `fix/*` 手工路径，绕过 `check` 收据与 Gate2。
2. 没有影响分级，R2（Gate/授权/状态机/持久化/并发/公共契约）要么被塞进 Feature 胶囊，要么没有任何额外检查。

本 ADR 只解决「Issue 修复怎么分级、每级要什么交付证据」，不新增管线，也不改变 Gate1/Gate2 的授权模型。

## 决策

1. **影响分级使用 `impact:R0/R1/R2`，它是 impact 命名空间，不是路线命名。** 路线仍使用 M0~M5；不得把 `R0/R1/R2` 当作里程碑或补救批次编号（ADR-0008 已禁止复用 R1~R4 作为路线名）。
2. **R0 Isolated**：纯文档、模板、Typo、错误日志、无行为影响的隔离配置。
   - 纯文档/模板 PR 按 ADR-0006 不建 Goal、不跑 `loopx-flow check`，但仍必须走 Gate2。
   - 只要改动包含任何代码文件，R0 豁免立即失效，回到 R1 的 Goal + Receipt + Gate2。
   - 纯文档面按路径判定：`docs/`、`specs/`（特性胶囊与归档）、`.github/ISSUE_TEMPLATE/`、根级 `README`/`LICENSE`/`CHANGELOG`/`GLOSSARY.md`。`AGENTS.md` 是 Agent 自动加载的指令面，改动可能改变管线行为，**不在 R0 豁免内**。
3. **R1 Behavioral**：有行为变化，但未触及 Gate、授权、状态机、持久化、并发或公共契约。
   - 必须有每 Issue 的 Goal；复现测试先 FAIL；四门禁全绿；`loopx-flow check --goal-id` 生成 LoopX Receipt；Gate2 合入。
4. **R2 Critical**：触及 Gate、授权、状态机、持久化、并发或公共契约。
   - **留在 Issue 管线**，不强制 Feature 胶囊；必须有回归证据、回滚说明、LoopX readiness 与 review-thread 检查。
   - 只有 `contract_impact=changed` 时才要求 Accepted ADR；`contract_impact=none` 允许无 ADR，但必须在 PR 中书面说明为何不改契约。
   - **契约义务与影响级别正交**：ADR 与授权评论检查只由 `contract_impact` 触发，不再挂在 `level === R2` 上——R1 标记同样可以声明 `changed`，若只在 R2 检查，R1 PR 就能带着契约变更合入并跳过 ADR 与 Owner 授权。R0 的 `contract_impact` 必须是 `none`（R0 是「无行为影响」的断言，声明改契约即自相矛盾），否则以 `INVALID` 阻断（`pr create --issue` / `pr update --issue` 在写标记前就拒绝）；`rollback` 与 `contract_rationale` 仍是 R2 专属义务。
   - 被 PR 自身新增/修改的 ADR 不能自证：除 head 上为 `Accepted` 外，还必须由外部主体在 PR 上发布含 `adr-accepted: <path>` 与 `head=<oid>` 的授权评论（`release-approve --prepare` 在两种模式下都打印该模板）；`single_owner` 要求评论作者为 `accepted_by`，`independent` 要求评论作者为绑定当前 head 的非作者 APPROVED approver——Mode A 的 Approve 授权的是「合入本 PR」，不包含「接受这份 ADR」，二者不能互相顶替。作者自写 `Accepted` 不构成授权。变更集按 PR diff 推导：diff 中出现的 `docs/adr/*.md` 一律要求对应授权评论，`adrs[]` 漏报不算数；`adrs[]` 只增不减（`pr update --adr` 取并集）。声明的 ADR 没有一份随本 PR 变更时，必须用 `contract_rationale` 说明既有 ADR 为何仍然适用（否则机器只能证明「head 上有一份 Accepted」，证明不了它管本次改动）。Accepted 只认状态字段所在行，正文里的相关叙述不算。
   - R2 不额外要求第二个 GitHub 账号；`independent` 模式的 Gate2 审批要求仍由 `authorization_mode` 决定。
   - `loopx-flow check` 要求工作区干净（`.loopx/` 运行态除外）：收据与 gate-results 绑定的是已提交 `HEAD`，脏树上的四门禁结果无法被这份凭据覆盖，等于用未测试内容冒充证据，必须 fail-closed。
5. **机器可读标记**：Issue 与 PR body 使用
   `<!-- loopx-impact: {"level":"R1","issue":123,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-123.test.js"],"rollback":"revert the fix commit"} -->`。
   `loopx-flow pr create --issue` 负责写入该标记；`loopx-flow merge` 在 PR head 上解析并检查。`fix/issue-<id>` 分支的 PR 缺少标记即 fail-closed（正文应来自 `pr create --issue`，默认按 R1 会让 R2 的 rollback/ADR 义务直接失效），非法值同样 fail-closed；非 `fix/*` 分支但 PR 的 `loopx-meta.goal_id` 是 `issue-<id>-goal` 时同样按 Issue 交付校验，缺标记即阻断（改分支名 + 删标记不能绕过）。`regression[]` 必须指向测试文件（`tests/` 下或无 `tests/` 前缀的 `*.test.*`/`*.spec.*`），把实现文件写进回归列表以 `REGRESSION_NOT_TEST` 阻断。R2 且 `contract_impact=none` 时必须写 `contract_rationale`，否则以 `CONTRACT_RATIONALE_MISSING` 阻断。`merge` 会回读 Issue 正文，PR 标记低于 Issue 声明的分级即阻断（手改正文不能降级），读不到 Issue 正文或 Issue 声明的分级不可解析（`R7`、`R2x` 等）同样 fail-closed，不能按较低标记静默放行。R2 的 `rollback` 可用 `--rollback` 写明具体回滚动作（显式值覆盖既有标记里的说明，未传时才继承）；默认文案「revert the squash commit of this PR」是可执行指令（squash 合入 ⇒ revert 该单一提交），不是占位符。`pr create --issue` 与 `pr update --issue` 的显式 `--impact` 只能上调，低于 Issue 声明或现有标记的分级一律阻断（`loopx-flow issue --impact` 同口径）；Issue 声明是下限而不是上限，显式分级高于声明是合法上调，不得被误判为降级；同一 Issue 的 `loopx-impact` 标记必须唯一，重复标记在 `merge` 与 `pr update --issue` 都 fail-closed（追加一条弱标记不能覆盖已声明的 ADR/回滚义务）；`pr update --issue` 还要求目标 PR 的 head 分支属于同一 Issue（读取 head 分支失败即 fail-closed，不把「读不到」当作不冲突；head 不是 `fix/issue-<id>` 时，必须已有 `loopx-meta` 绑定 `issue-<id>-goal` 或正文已声明 `issue:<id>`，否则 fail-closed），并与 Issue 正文当前分级对账（Issue 上调则 PR 标记跟随，下调必须显式且不得低于声明）；`impact:R0` 的 PR 不写 `loopx-meta`（create 与 update 一致；R0 没有 Goal），合入后也不对任何已登记 Goal 做停机/退役（显式 `--goal-id` 除外）；`feature/*` 分支上未声明 `issue` 的标记不触发 Issue 交付义务；`--contract-impact` 也不得从 `changed` 退回 `none`。R1/R2 交付在合入前必须能核验到所属 Goal 的 change-quality 严格收据，Goal 缺失同样阻断（不存在只带标记、无 Goal 的放行路径）。`issue <id> --init-goal|--execute` 在任何 LoopX 写入（`bootstrap`/`configure-goal` 的 Goal 状态、`workflow-plan` 落库、建分支）之前要求工作区干净，守卫先于 `--init-goal` 执行，脏树不会留下已登记的 Goal；显式 `--goal-id` 还必须已登记并启用 change-quality，否则 fail-closed 并给出 `--init-goal` 指引。
6. **Issue 修复不创建 Feature 胶囊、不写 `05-evidence.md`。** 证据以 Issue、PR、LoopX Receipt、CI 与四门禁为准；禁止为修复伪造空胶囊或空收据。
7. **Fast-Path 不再是一条独立管线。** 删除「≤20 行」准入；`scripts/fast-fix-push.sh` 只保留为受控的分支+PR 快捷方式，不得直推 `main`、不得绕过 Gate2/Receipt。其 `fast-fix/issue-<id>` 分支与 `fix/issue-<id>` 同口径：`check`、`merge`、`pr update --issue` 都识别该前缀，脚本产物缺 `loopx-impact` 标记或缺 Goal 严格收据时 merge 必须 fail-closed；脚本只负责建分支与 PR，交付标记与收据仍由 `pr update --issue` 与 `check --goal-id` 补齐。

## 否决

- **新增第三条「Remediation」管线**：Standard PR-Path 已存在，新增管线只会增加治理复杂度。
- **继续用 20 行作为规模边界**：LOC 不是风险度量；按行数拒绝有效 PR 或切碎代码都违背 `REQ-PR-BODY-1` 的结果锚定原则。
- **把所有 R2 强制塞进 Feature 胶囊**：Issue 修复没有 Feature 规格包；强制胶囊会制造第二份 PRD 或伪造证据。
- **无 Goal 时静默跳过收据**：ADR-0022 要求 fail-closed；唯一例外是 R0 纯文档，且必须显式标注。
- **建 program Goal**：使用每 Issue Goal 或复用所属 Feature Goal，避免长期 Goal 漂移。

## 修订

- **PRD**：扩展 `REQ-ISSUE-PIPELINE-1`（impact 分级、Goal 绑定、`check`/`merge --goal-id`、Issue 路径不写 05-evidence）。
- **设计**：§7 管线 B 重写 `cmd_issue` 为 end-to-end；补 `--goal-id`/`--execute`/`--init-goal`/impact 失败条件。
- **AGENTS.md**：管线 B 删除 20 行准入，改为 R0/R1/R2；路径 B 使用 `.test.js`。
- **退役**：QUICKSTART 与 Issue 模板中的 Fast-Path 20 行文案；`fix_pr` 走 Feature 胶囊的旧提示。

## 不做什么

- 不实现 contract-revision、Gate2 五组证据矩阵、Q1。
- 不做 UI；Decision Brief 只以文本/CLI 呈现。
- 不改变 `1 Feature : 1 PR` 的 Feature 生命周期。
- 不把 R2 的 readiness 检查变成第二套授权状态机；Gate2 仍是唯一交付授权。
