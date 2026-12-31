# ADR 0041：合入与终验解耦物理胶囊归档，废除收尾型 Archive PR

- **状态**：Accepted（2026-12-31，由 Owner `JustinIanAI` 在 PR `#280` 授权接受，详见 PR 评论）
- **日期**：2026-12-30
- **关联**：[ADR-0002](archive/0002-merge-compensation.md)（合入后补偿，已由 ADR-0030 吸收）、[ADR-0030](0030-feature-object-model-and-multi-pr-delivery.md)（Feature 对象模型与多 PR 交付）、[ADR-0035](0035-slimming-guardrails-and-retirement.md)（精简硬化与 delete-first 退役）
- **需求锚点**：`REQ-CAPSULE-1`、`REQ-GOAL-1`、`REQ-FAILCLOSED-1`、`REQ-FEATURE-FINAL-ACCEPTANCE-1`、`REQ-STATUS-NEXT-1`
- **关联设计**：[详细设计](../design/loopx-workflow-design.md) §3.1（`merge`/`close`/`archive`）、§3.2.3（跨系统副作用恢复不变式）、§4（阶段表）、§6（合入）

## 背景

既有流程在 `loopx-flow merge`（单 PR Feature / `--close-feature`）与 `loopx-flow close <feature>` 完成 `gh pr merge --squash` 及 Goal 停机/退役后，要求将 `specs/features/<feature>/` 物理迁移至 `specs/archive/<feature>/`、写入 `ACTIVE_STATE.snapshot.md` 并推送至 `main`。

由于 `main` 受分支保护（要求走 PR + `enforce_admins` + Required Status Checks）与本地 `pre-commit` 钩子保护，直接推送 `main` 必然被拒，每次合入都会降级创建 `chore/archive-<feature>` 分支并发起一个收尾 PR（如 `#270`、`#272`、`#274`、`#276`）。这类纯机械归档 PR 既没有业务代码价值，又重复触发全量 CI、污染 PR 编号与提交历史、并额外消耗人工审批/合并注意力。

根因在于**将交付完成态编码在了 Git 目录路径中**（`specs/features/` 对比 `specs/archive/`），导致主 PR 合入之后必然需要第二次 Git 树写入。

## 决策

1. **合入与终验不再执行物理目录归档与收尾 PR（`delete-first`）**：
   - `loopx-flow merge`（收尾模式）与 `loopx-flow close <feature>` 的共享前向补偿内核只执行 LoopX 侧 Goal 生命周期收尾：`goal-lifecycle stop` → `retire-global-goal` → `sync-global`。
   - 彻底移除 `merge` / `close` 中的本地 `git fetch/checkout/pull` 切换 base 分支、`specs/features/<f> -> specs/archive/<f>` 物理目录移动、`ACTIVE_STATE.snapshot.md` 写入、以及 `chore/archive-<feature>` 分支推送与归档 PR 创建逻辑。
   - `merge` / `close` 执行后不再向 Git 仓库产生任何额外提交或收尾 PR，也不要求工作区为切回 `main` 而洁净。
2. **以可观测权威状态判定已交付闭环（零额外状态文件）**：
   - 不再以目录是否迁移到 `specs/archive/` 作为唯一的已交付判定依据，也不在 Git 中写入任何收尾标记文件。
   - `status --next` 在**全部必需权威源可读、无阻塞、无 OPEN PR 且无活跃 Todo** 的前提下，若绑定 Goal 在 LoopX 权威状态中已处于关闭终态（`stopped` / `retired` / `completed` / `closed` / `archived`，不含未激活态 `inactive`），则判定为已交付完成（`stage: "delivered"`、`command: null`、`exitCode: 0`）；任意权威源不可读或存在未完成工作时仍 fail-closed。
   - 历史已迁移至 `specs/archive/<feature>/` 的目录保持只读兼容（`terminal = 'archived'`）；`close` 仅对历史已归档目录跳过 8 项终验，留在 `specs/features/<feature>/` 的胶囊每次 `close` 均完整核验 8 项终验（本身幂等）。
3. **保留历史 `specs/archive/` 只读兼容与手动 `loopx-flow archive` 命令**：
   - 历史已归档的 `specs/archive/<feature>/` 目录继续保留只读兼容（`gate verify`、`status`、`prove-surface`、`check`、`review` 等现有读取路径不破坏）。
   - `loopx-flow archive <feature>` 保留为纯手动清理命令，仅在维护者主动整理旧目录时显式调用，不再由 `merge` 或 `close` 自动触发。

## 否决

- **GitHub Actions + GitHub App Ruleset Bypass 自动直推 `main`**：需要维护独立 GitHub App 与 Ruleset 绕过规则，扩大了对受保护主干的自动化写入面，且仍会产生额外的 `archive` commit 污染主干历史。
- **保留归档 PR 并开启 GitHub Auto-Merge**：在 `independent` 模式下仍受人工审批阻塞，在 `single_owner` 模式下仍会消耗完整 CI、产生大量噪音 PR 编号与提交历史。
- **向 `.loopx/` 写入第二份本地关闭账本**：违背 `REQ-AUTHORITY-1` / `REQ-RECOVERY-1`，容易与 LoopX/GitHub 真实状态漂移。

## 修订

- PRD：修订背景概述、`REQ-CAPSULE-1`、`REQ-FAILCLOSED-1`、`REQ-GOAL-1`、`REQ-ISSUE-PIPELINE-1`、`REQ-FEATURE-FINAL-ACCEPTANCE-1`、`REQ-STATUS-NEXT-1`，明确 `merge`/`close` 仅完成 Goal `stop/retire/sync-global`，不再物理移动胶囊或创建 `chore/archive-*` PR；已交付状态由可观测权威状态判定；手动 `archive <feature>` 保留为可选清理工具。
- 设计：修订 §3 命令表、§3.1（`merge`/`close`/`archive`）、§3.2.2/§3.2.3（`PARTIAL` 与恢复不变式）、§4（阶段 8 产物）、§6（合入步骤，删除第 7–8 步物理归档与推主干/建归档 PR 逻辑）。
- 退役：废除 `lib/workflows/merge.js` 中 `runGoalCloseoutAndArchive` 的物理目录移动、`ACTIVE_STATE.snapshot.md` 写入与 `chore/archive-*` PR fallback 路径（`delete-first`）；取代 ADR-0002 / ADR-0030 中关于合入/终验自动物理归档与建归档 PR 的旧条款。

## 不做什么

- 不批量迁移或删除 `specs/archive/` 下已有历史归档目录。
- 不修改 `main` 分支保护规则、Gate1/Gate2 授权链路或 `gh pr merge --squash` 合入安全边界。
- 不删除手动清理命令 `loopx-flow archive <feature>`。
