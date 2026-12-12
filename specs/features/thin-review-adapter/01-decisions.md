# Decisions: thin-review-adapter

- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-12-11 15:54:53)
- **关联 ADR**: `docs/adr/0034-acceptable-tree-and-thin-review-adapter.md`（Accepted，Wave 1A 已入库）

## 决策 1：`delete-first` 拆分 `authentic-review.js`

`lib/workflows/authentic-review.js` 从单文件巨石拆为职责单一的 `lib/review/*`：

- `result-normalizer.js`：确定性无损归一化 + 本地预检（零 LLM，`<20ms`）；
- `host-delegation.js`：`--prepare` / `--submit` 一等宿主委派协议（零 LLM 子进程；本地确定性装配目标 `<2s`，端到端含 packet 拉取/发布通常 5–30s）；
- `bundled-runner.js`：Standalone 分包并发扫描 + 空闲看门狗 + `CHECK_RESULT_REJECTED` 微修回环；
- `state-kernel.js` / `receipt-store.js`：从巨石下沉的阶段状态、owner.lock（含 `reclaim.lock` 崩溃自愈）与门禁收据发现；
- `pipeline-steps.js` / `packet.js` / `prompt-builder.js` / `body-format.js` / `model-runner.js` / `cache-store.js` / `job-handle.js` / `pr-body.js` / `cli.js` / `budget.js` / `shell.js` / `native-check.js`：提示词、正文、模型子进程、缓存/发布、作业句柄、CLI 与预算。

保留 `lib/workflows/authentic-review.js` 作为编排器，并继续导出既有单测依赖的内部函数（行为零回退）。
不维护第二套证据拼装或发布代码：`--prepare` / `--submit` 与 Standalone 管线共用同一模块。

## 决策 2：无损归一化，绝不伪造语义

`result-normalizer.js` 只做机械纠偏：`string[]` 标量文本按行无损拼接、空容器按契约声明
不在场、`verified` 行缺证据明细时标回 `unverified`。不修改 verdict、不补写审查结论、
不增删 findings 语义。所有修复以 `repairs[]` 披露到提交结果。

## 决策 3：四项可靠性内核零回退移植

严格移植 `ef2316b4f094eeeb7b39fca5b434220e499754d9`：

1. `#102/#110`：POSIX `tmp + linkSync` 发布 `owner.lock`，`owner.lock.reclaim.lock`
   严格单胜者回收，空锁宽限期，回收前回读，败者退回 `allocateIsolatedStateDir`。
2. `#105/#120`：跨进程总尝试上限 `REVIEW_MAX_TOTAL_ATTEMPTS=3` 与总时间预算
   `REVIEW_MAX_TOTAL_MS`，每轮超时按剩余额度裁剪。
3. `#100`：按阶段三件齐全（stage1 `review_body + verdict + declaration`；stage2 非空
   `evidence`）才允许 Salvage，并强制在 `## 我的整体评价` 披露恢复范围。
4. `ADR-0027`：本地 scoped 优先的跨 worktree 同 HEAD 收据发现；显式 `--receipt-file`
   仅限 `.loopx/state/`；显式与自动发现双轨 `isGitTrackedPath`（`git ls-files --error-unmatch`）
   拒绝伪造收据。

严禁回退到 R2 的 `claim_id` 竞态版本。

## 决策 4：Gate1/Gate2 只由授权人触发

本分支只交付 Ready PR 与 `--prepare` 模板，不自批 Gate1/Gate2、不合并。
