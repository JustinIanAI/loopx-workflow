# AGENTS.md: LoopX 交付协议（最小）

本仓库是 LoopX 应用编排层。

1. 先读代码查证；需求模糊先消除分歧。替换旧逻辑执行 `delete-first`。
2. 改行为先改 `docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md`，并立 ADR。
3. Gate1/Gate2 只能由授权人触发；合入只走 `loopx-flow merge`。
4. 改代码前跑 `loopx-flow doctor`；提交前跑 `npm run verify`。
5. 优先 `bin/loopx-flow`。

任务路由与技能清单：`skills/README.md`。管线细则见 Design §4–§6，本文不复述。
