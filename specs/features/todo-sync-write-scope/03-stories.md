# User Stories & Sizing: todo-sync-write-scope

> 每个 Story 以**独立可验证的业务结果**切分，不按 diff 行数切分。Story id 与 [04-contract.md](04-contract.md) 的 AC 矩阵、Story 执行表逐一对齐。

## Story-1 · `todo sync` 命令骨架与冻结前置

**结果**：`loopx-flow todo sync <feature>` 可被 `usage()` 发现；在契约未 Gate1 冻结时非 0 且零写入，冻结后才进入注入流程。

**边界**：只做命令分派、参数解析、能力门（`loopx` + `todo.lease`）、`gate verify contract` 前置；不解析执行表。

**Acceptance Criteria**：AC-1

**验证**：`node --test tests/unit/todo-sync-command.test.js`

**依赖**：无

## Story-2 · 执行表解析、拓扑注入与幂等

**结果**：从已冻结的 `04-contract.md` 解析四列 Story 执行表，按拓扑序注入 Todo；重复执行不产生重复 Todo，`--dry-run` 零写入。

**边界**：解析、排序、`operation_id` 构造、`--unblocks-todo-id` 绑定、`already_exists` 跳过、三元组透传与降级披露。

**Acceptance Criteria**：AC-2

**验证**：`node --test tests/unit/todo-sync-plan.test.js`

**依赖**：Story-1

## Story-3 · 合同漂移与显式 supersede

**结果**：`<sha12>` 变化后列出受阻 Todo 并阻断；显式 `--supersede <tid>` 仅对同 feature、非 `done` 的 Todo 生效，审计可在 LoopX `superseded_by`/`reason` 查到。

**边界**：漂移检测、前缀归属校验、原生 `loopx todo supersede` 调用与失败透传。

**Acceptance Criteria**：AC-3

**验证**：`node --test tests/unit/todo-sync-supersede.test.js`

**依赖**：Story-2

## Story-4 · 双层写范围守卫

**结果**：`todo done` 在委托 `todo complete` 前拒绝单任务越界；`check` 以 Story 并集 ∪ 胶囊目录 ∪ `specs/archive/verification-harness/proofs/**` 判定整分支越界；两者都不改写 LoopX 结论。

**边界**：claim 基线 → HEAD 增量、`merge-base(base, HEAD)` → HEAD、统一 glob 匹配与越界报告。

**Acceptance Criteria**：AC-4

**验证**：`node --test tests/unit/todo-sync-scope-guard.test.js`

**依赖**：Story-2

## Story-5 · 模板升级与指令面同步

**结果**：新胶囊 `04-contract.md` 自带四列执行表与五维 Verification Plan；`AGENTS.md`/`skills/**` 与设计一致；ADR-0028 的过期编号说明被修正；四门禁全绿。

**边界**：`cmd_feature` 模板、`gate1_spec_complete` 兼容性、指令面文本、文档一致性检查。

**Acceptance Criteria**：AC-5

**验证**：`node --test tests/unit/todo-sync-template.test.js`

**依赖**：Story-4

## 排期与依赖图

```text
Story-1 ──▶ Story-2 ──┬──▶ Story-3
                      └──▶ Story-4 ──▶ Story-5
```
