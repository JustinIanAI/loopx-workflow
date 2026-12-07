# AGENTS.md: LoopX 场景化研发与交付协议 (v3)

本仓库是研发场景的**应用编排层**：Git 存版本化规格与决策，LoopX 管 Agent 执行控制，GitHub/CI 管审批事实。不要另建并行权威执行状态。

## 自动化检查抓不到的判断

1. 先读代码查证事实，不追问可查证的问题；需求模糊先用 `design-grill`。替换旧逻辑执行 `delete-first`；正确性、冻结契约与安全优先于最小 diff。
2. 产品承诺只在 `docs/prd/loopx-workflow.md`，命令/阶段/失败语义只在 `docs/design/loopx-workflow-design.md`；改行为先立 `docs/adr/NNNN-*.md`。`specs/features/<feature>/` 只装单次交付资产。
3. Gate1（`loopx-flow approve contract`）与 Gate2（非作者 Approve 或 `loopx-flow release-approve`）只能由授权人触发；不得代签、伪造批准或网页合入后补账。合入只走 `loopx-flow merge`。
4. 改代码或进入 Feature/Issue/Gate/Merge 前先跑 `loopx-flow doctor`（未就绪用 `--fix`）；纯阅读不必。正式管线前按 Design §4/§7 建 Todo 并 claim 租约。
5. 优先 `bin/loopx-flow`；确认缺口才降级原生 `loopx`，并在交付报告/PR 披露命令与缺口，同时登记 #6 或补 ADR。不得借降级绕过 Gate、Receipt 或 Review。

## 已由代码/CI 强制（不要重复抄写）

- 四门禁：`npm run verify`（typecheck + lint + build + test），CI 同款。
- 临时路径、裸 mktemp/which/python3、本机绝对路径、跟踪 `.loopx/`、凭据：`npm run lint`。
- 文档死链、Design §、REQ-*、ADR-*、技能清单、CLI 子命令、npm script 漂移：`npm run lint`（agent-context-audit）。
- 纯文档边界：`AGENTS.md`、`README.md`、`skills/**`、`.github/**` 不是纯文档，`docs-static-check` 会拒绝它们。
- 评审模板、Receipt 与合并授权：`loopx-flow review`/`merge` 及 `tests/unit`。

## 路由（只加载需要的）

| 任务 | 入口 |
|---|---|
| Feature | Design §4 → `design-grill` → `create-prd` → `user-stories` → `test-driven-development` → `verification-harness` |
| Issue | Design §7 → `systematic-debugging` |
| Review | Design §8 → `code-review`（`open-code-review` 选配） |
| 重构/退役 | Design §10 → `anti-entropy-governance` |

Issue tracker 与标签：`docs/agents/issue-tracker.md`、`docs/agents/triage-labels.md`。临时工件细则：`docs/agents/temp-artifacts.md`。
