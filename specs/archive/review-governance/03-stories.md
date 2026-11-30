# User Stories & Sizing: review-governance

- **Story-1｜文档 PR 静态分流**（REQ-DOCS-DELIVERY-1；AC-1/AC-2/AC-3/AC-4）
  - 作为维护者，我希望纯 `docs/**`、`specs/**` Markdown PR 不再触发模型审查，只得到一份静态三项报告。
  - 验收：模型 0 次调用；`docs-static:<pr>@<head>` 标记可被 `merge` 接受；含 `AGENTS.md` 的 PR 不被分流。

- **Story-2｜上轮 findings 自动继承**（REQ-REVIEW-3；AC-5/AC-6/AC-7）
  - 作为审查者，我希望第 2 轮自带第 1 轮 P0–P2，并逐条裁决 fixed/reproducible/obsolete。
  - 验收：缺上轮证据时非 0；P3 不进 carryover；P3-only 时 verdict 为 APPROVE。

- **Story-3｜三轮上限与终局汇总**（REQ-REVIEW-4；AC-8/AC-9/AC-10）
  - 作为交付负责人，我希望复审有硬上限，并在修复后得到一份可审计的终局账本。
  - 验收：第 4 轮非 0；`--summary` 产出的账本覆盖每一轮 head；有未闭环 P0–P2 时拒绝发布；`merge` 在 ≥2 轮时要求 APPROVE 或 summary。

- **Story-4｜同主题单在途 PR**（REQ-PR-TOPIC-1；AC-11/AC-12）
  - 作为维护者，我希望同一批 authority 文件不会被两个 OPEN PR 同时修改。
  - 验收：roots 重叠 ≥2 时 `pr create` 非 0；`--stack-on` 只在祖先提交时放行；`supersede` 只允许同作者。
