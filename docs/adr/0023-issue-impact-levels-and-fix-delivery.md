# ADR-0023：Issue 修复的影响分级与交付检查

- **状态**：Proposed（文档与规程已按本 ADR 回写）。**转正条件与 owner**：本 PR 经 Gate2 由人类 Maintainer（`accepted_by`）签批后，在同一签批动作内把本行改为 `Accepted` 并注明 head；若签批时未改，由下一次触及管线 B 的 R1/R2 交付在同一 PR 内完成转正，不另立长期 Goal。
- **日期**：2026-11-28
- **关联**：[ADR-0006](0006-document-code-change-governance.md)、[ADR-0011](0011-evidence-traceability-and-quality.md)、[ADR-0012](0012-delivery-authorization-and-recovery.md)、`REQ-ISSUE-PIPELINE-1`（合入前质量收据核验属于在途提案 ADR-0022 / PR #113，本 ADR 不建链接以免死链）

## 背景

管线 B 的文档与实现长期不一致，而且两边各自写错了不同的部分：

1. **实现侧**：`cmd_issue` 只解析 `--reproduction` / `--scope`，调用一次 `loopx issue-fix feasibility` 后打印路由；参数循环最后的 `*) shift` 会静默吞掉 `--goal-id` / `--execute` / `--init-goal` / `--impact`，调用者看到选项被接受，实际未生效。
2. **文档侧**：设计 §7 把 `fix_pr` 写成「复用 Goal/Todo/Evidence/Gate2」的完整流程，属于目标态却被当作现状描述；旧 `AGENTS.md` 路径 B 要求 `tests/unit/issues/issue-<id>.test.ts`，而仓库测试是 `.js`，该指引不可执行；`fix_pr` 提示又把 Issue 修复指向 Feature 胶囊管线，与决策 6 冲突。
3. **准入侧**：旧 `AGENTS.md` Fast-Path 以「改动 ≤ 20 行」作为唯一准入判据，把 LOC 当成风险度量（违反铁律 7），并让作者按行数在 Fast-Path / Standard PR-Path 之间自行二选一。两条路径都要求收据与 Gate2，但没有任何按风险分级的交付判据。

后果：Issue 修复没有影响分级，R2（Gate/授权/状态机/持久化/并发/公共契约）要么被塞进 Feature 胶囊，要么没有任何额外检查。

本 ADR 只解决「Issue 修复怎么分级、每级要什么交付证据」，不新增管线，也不改变 Gate1/Gate2 的授权模型。

## 决策

1. **影响分级使用 `impact:R0/R1/R2`，它是 impact 命名空间，不是路线命名。** 路线仍使用 M0~M5；不得把 `R0/R1/R2` 当作里程碑或补救批次编号。ADR-0008 决策 7 禁止复用 R1~R4 作为**路线/里程碑命名**；本 ADR 在同一 PR 内修订该决策，追加「`impact:` 元数据字段的 R0/R1/R2 取值属于交付风险分级，不是路线/优先级命名」这一例外（见 ADR-0008 决策 7 与修订段），而不是只在本 ADR 里宣称已修订。
2. **R0 Isolated**：纯文档、模板、Typo、错误日志、无行为影响的隔离配置。
   - 纯文档/模板 PR 按 ADR-0006 不建 Goal、不跑 `loopx-flow check`，但仍必须走 Gate2。
   - 只要改动包含任何代码文件，R0 豁免立即失效，回到 R1 的 Goal + Receipt + Gate2。
3. **R1 Behavioral**：有行为变化，但未触及 Gate、授权、状态机、持久化、并发或公共契约。
   - 必须有每 Issue 的 Goal；复现测试先 FAIL；四门禁全绿；`loopx-flow check --goal-id` 生成 LoopX Receipt；Gate2 合入。
4. **R2 Critical**：触及 Gate、授权、状态机、持久化、并发或公共契约。
   - **留在 Issue 管线**，不强制 Feature 胶囊；必须有回归证据、回滚说明、LoopX readiness 与 review-thread 检查。
   - 只有 `contract_impact=changed` 时才要求 Accepted ADR；`contract_impact=none` 允许无 ADR，但必须在 PR 中书面说明为何不改契约。
   - R2 不额外要求第二个 GitHub 账号；`independent` 模式的 Gate2 审批要求仍由 `authorization_mode` 决定。
5. **机器可读标记**：Issue 与 PR body 使用
   `<!-- loopx-impact: {"level":"R1","issue":123,"goal_id":"issue-123-goal","contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-123.test.js"],"rollback":"revert the fix commit"} -->`。
   `goal_id` 与 `level`、`issue` 同为核心字段：R1/R2 的 Receipt 必须能由标记直接定位到对应 Goal；R0 无 Goal 时取 `null`。
   **目标态**：`loopx-flow pr create --issue` 负责写入该标记，`loopx-flow merge` 在 PR head 上解析并检查，标记缺失按 R1 处理并告警、非法值 fail-closed。三者均尚未在 `bin/loopx-flow` 落地；落地前由作者按本模板在 PR body 手写标记，`merge` 不解析标记（既不告警也不 fail-closed）。
6. **Issue 修复不创建 Feature 胶囊、不写 `05-evidence.md`。** 证据以 Issue、PR、LoopX Receipt、CI 与四门禁为准；禁止为修复伪造空胶囊或空收据。
7. **Fast-Path 不再是一条独立管线。** 删除「≤20 行」准入；`scripts/fast-fix-push.sh` 只保留为受控的分支+PR 快捷方式，不得直推 `main`、不得绕过 Gate2/Receipt。

## 否决

- **新增第三条「Remediation」管线**：Standard PR-Path 已存在，新增管线只会增加治理复杂度。
- **继续用 20 行作为规模边界**：LOC 不是风险度量；按行数拒绝有效 PR 或切碎代码都违背 `REQ-PR-BODY-1` 的结果锚定原则。
- **把所有 R2 强制塞进 Feature 胶囊**：Issue 修复没有 Feature 规格包；强制胶囊会制造第二份 PRD 或伪造证据。
- **无 Goal 时静默跳过收据**：在途的合入前收据核验（ADR-0022 / PR #113）要求 fail-closed；唯一例外是 R0 纯文档，且必须显式标注。
- **建 program Goal**：使用每 Issue Goal 或复用所属 Feature Goal，避免长期 Goal 漂移。

## 修订

- **ADR-0008**：决策 7（命名）追加 `impact:` 命名空间例外，修订记录见该文件修订段。
- **PRD**：扩展 `REQ-ISSUE-PIPELINE-1`（impact 分级、Goal 绑定、`check`/`merge --goal-id`、Issue 路径不写 05-evidence）。
- **设计**：§7 管线 B 命令表补 impact 分级与 `--goal-id`/`--execute`/`--init-goal` 失败条件，并显式标注这些选项为**目标态**（`bin/loopx-flow` 当前只实现 dry-run，`cmd_issue` 仅解析 `--reproduction`/`--scope`）。
- **AGENTS.md**：管线 B 删除 20 行准入，改为 R0/R1/R2；路径 B 使用 `.test.js`。
- **退役**：QUICKSTART 与 Issue 模板中的 Fast-Path 20 行文案；`fix_pr` 走 Feature 胶囊的旧提示。

## 不做什么

- 不实现 contract-revision、Gate2 五组证据矩阵、Q1。
- 不做 UI；Decision Brief 只以文本/CLI 呈现。
- 不改变 `1 Feature : 1 PR` 的 Feature 生命周期。
- 不把 R2 的 readiness 检查变成第二套授权状态机；Gate2 仍是唯一交付授权。
