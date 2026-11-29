# Lean PRD: review-governance

## 1. 覆盖的产品需求
- `REQ-DOCS-DELIVERY-1`（修订）：文档静态路径收窄为 `docs/**/*.md` + `specs/**/*.md`，产物是绑定 head 的 `docs-static` 标记，`merge` 接受该标记。
- `REQ-REVIEW-3`（新增）：上轮 P0–P2 findings 自动继承并逐条裁决；P3 只记录一次，不阻塞。
- `REQ-REVIEW-4`（新增）：同一 PR 模型复审最多 3 轮；第 4 轮非 0；唯一出口是 `--summary`；复审 ≥2 轮时 `merge` 要求 APPROVE 或 summary。
- `REQ-PR-TOPIC-1`（新增）：同一主题（authority roots 重叠）只允许一条在途 PR；`--stack-on` 与 `supersede` 是唯一例外。

## 2. 用户旅程
- 维护者提交纯文档 PR：`loopx-flow review` 只跑 ADR 元数据 / 交叉引用 / Markdown 三项，发布一条静态报告即可进入 Gate2。
- 维护者提交代码 PR：第 1 轮正常审；修复后第 2 轮自动带上第 1 轮 P0–P2；第 3 轮后只能 `--summary` 出账本，由 Gate2 决策。
- Agent 准备开第二条同主题 PR：`pr create` 在创建前列出冲突 PR 并阻断；确属堆叠时用 `--stack-on`，确属替代时先 `pr supersede`。

## 3. 承重假设
- **假设 1**：GitHub comment 是跨机器可读的权威事实，隐藏标记不会被 GitHub 渲染或截断。
- **假设 2**：PR 文件集可通过 `gh pr view --json files` 稳定读取；纯文档 PR 不会夹带代码。
- **假设 3**：ADR-0006 的静态三项足以覆盖文档结构问题；语义失实由人工 Gate2 与 summary 账本兜底。

## 4. 验收切片
- 纯文档 PR 模型调用次数为 0，且 `merge` 接受静态标记。
- 含 `AGENTS.md` 的 PR 不被判为 docs-only。
- 第 4 次 `review` 退出码为 2；`--summary` 在有未闭环 P1 时退出码为 1。
- 两个 authority roots 重叠的 OPEN PR 不能同时创建。
