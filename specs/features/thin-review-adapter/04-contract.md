# Contract: thin-review-adapter

- **Contract-Status**: DRAFT（Gate1 待人工授权）
- **Feature Branch**: feature/thin-review-adapter
- **LoopX Goal**: thin-review-adapter-goal
- **References**: `REQ-REVIEW-1`, `REQ-REVIEW-2`, `REQ-FAILCLOSED-1`, ADR-0034, ADR-0026, ADR-0027, ADR-0028, ADR-0033
- **Scope**: KR4-Wave 1B — ADR-0034 Component 4：薄宿主 Review 适配器
  （`--prepare`/`--submit`）+ 双模 L2 执行器 + 精确移植 `#193@ef2316b` 四项可靠性内核
  + `authentic-review.js` 薄编排器化（`<=600` 行，零重复实现）。
- **Non-goals**: 修改 LoopX 上游策略/五段式格式；引入新模型供应商；自批 Gate1/Gate2；合并 PR。

## AC 矩阵 (Acceptance Criteria)

| AC | Story | 验收标准 | 验证方式 |
|---|---|---|---|
| AC-1 | Story-1 | `result-normalizer.js` 将 `problem_context.non_goals: ["a","b"]` 与 `architecture_assessment.{reason,current_pr_boundary,validation_evidence}` 的 `string[]` 无损拼接为多行字符串，且不篡改 verdict/findings | `node --test tests/unit/review-result-normalizer.test.js` |
| AC-2 | Story-1 | 本地预检五段二级标题、`minimum_prose_characters`、`Reviewer:` 四键首行、`Reviewed head:`、`carryover` 索引与 `English verdict:` 一致性，输出结构化 `missing_or_invalid_keys[]` | `node --test tests/unit/review-result-normalizer.test.js` |
| AC-3 | Story-2 | `--prepare` 在 `review_action_kind === null` 时零模型 `status: "no_action_needed"` 退出 0，并物化只读工作包（packet/pr.diff/diff-index/evidence/gate-projection/prior-findings） | `node --test tests/unit/review-host-delegation.test.js` |
| AC-4 | Story-2 | `--submit` 先本地归一化与预检；`ok !== true` 时保留工作包并返回精确报错路径；`ok === true` 后复核 HEAD 零漂移、幂等 Upsert 发布、Readback 二次校验并写 `.loopx/cache/reviews/<pr>@<head>.json` | `node --test tests/unit/review-host-delegation.test.js` |
| AC-5 | Story-3 | 大 diff（跨 ≥2 个 **L1-Quick** 表面且 `>40KB`）拆 2..4 包 `Promise.all` 并发、单包 180s；小 PR 单趟直出；`REVIEW_IDLE_TIMEOUT_MS` 默认 180000ms；`CHECK_RESULT_REJECTED` 最多 1 轮极窄补齐（APPROVE 与 REQUEST_CHANGES 均覆盖）；**且这些能力被 `authentic-review.js` 真实生产 L2 路径 require 并调用**（planBundles/runBundledScan/normalizeResult/precheckResult/microRepairLoop） | `node --test tests/unit/review-bundled-runner.test.js tests/unit/review-thin-adapter-wiring.test.js` |
| AC-6 | Story-4 | POSIX `tmp + linkSync` + `owner.lock.reclaim.lock` 严格单胜者（新鲜空锁宽限、回收前回读、败者退回独立目录） | `node --test tests/unit/review-pipeline-stage-state.test.js` |
| AC-7 | Story-4 | 跨进程总尝试 `REVIEW_MAX_TOTAL_ATTEMPTS=3` 与总时间 `REVIEW_MAX_TOTAL_MS` 触顶 fail-closed，下一轮超时按剩余额度裁剪 | `node --test tests/unit/review-pipeline-stage-state.test.js tests/unit/review-retry-budget.test.js` |
| AC-8 | Story-4 | stage1 Salvage 必须 `review_body + verdict + declaration` 三件齐全、stage2 必须非空 `evidence`，且恢复范围写入 `## 我的整体评价` | `node --test tests/unit/review-salvage-disclosure.test.js` |
| AC-9 | Story-4 | 本地 scoped 优先的跨 worktree 同 HEAD 收据发现；显式 `--receipt-file` 仅限 `.loopx/state/`；显式与自动发现双轨拒绝 git 跟踪伪造收据 | `node --test tests/unit/review-pipeline-stage-state.test.js` |
| AC-10 | Story-5 | `lib/domain/acceptable-tree.js` 将 `lib/review/*` 归属 `review-adapter` 表面（最长/最具体前缀，不被 L0 的 `lib` 吞掉）；`review.js` 暴露 `--prepare/--submit/--receipt-file/--allow-unverified-gates/--dry-run` 且缺值/控制字符/互斥组合 fail-closed；SKILL.md 为 prepare→会话内直审→submit 规程，并**明确禁止在 Agent 会话内嵌套 `codex`/`claude` 子进程** | `node --test tests/unit/review-host-delegation.test.js tests/unit/acceptable-tree.test.js` |
| AC-12 | Story-2 | `--submit` 的 Readback 绝 fail-open：缺 dep、远端读取失败、空体或缺少本 head marker 一律 `ok:false`、不写缓存、非零结构错误 | `node --test tests/unit/review-host-delegation.test.js` |
| AC-13 | Story-2 | `--submit` 的远端 HEAD 读取失败/空值必须 fail-closed（绝不跳过零漂移检查） | `node --test tests/unit/review-host-delegation.test.js` |
| AC-14 | Story-3 | `result-normalizer` 对齐 loopx 2.4.2：detail 仅排除 `status`/`verdict`；`Reviewed head` 必须等于精确 target；重复中文二级标题报错；必填证据行必须 `verified`；含对象元素的标量数组拒绝归一化（绝不产出 `[object Object]`） | `node --test tests/unit/review-result-normalizer.test.js` |
| AC-15 | Story-4 | `owner.lock.reclaim.lock` 崩溃自愈：死 PID 或超过 10s 宽限可回收；活进程持有回收权时严格退回独立目录 | `node --test tests/unit/review-pipeline-stage-state.test.js` |
| AC-11 | all | 全量四门禁 exit 0、0 fail；`node scripts/prove-freshness.js --verify-live` exit 0；`git ls-files 'specs/**/cli-surface-proof.*'` 为空；`git status --short` 为空 | `npm run typecheck && npm run lint && npm run build && npm run test`；`node scripts/prove-freshness.js --verify-live` |

## Allowed Write Scope

- `specs/features/thin-review-adapter`
- `lib/review/**`
- `lib/workflows/authentic-review.js`
- `lib/workflows/review.js`
- `lib/domain/acceptable-tree.js`
- `skills/code-review/SKILL.md`
- `docs/design/loopx-workflow-design.md`
- `docs/adr/0034-acceptable-tree-and-thin-review-adapter.md`
- `tests/unit/**`

## Verification Plan

1. TDD Red→Green：`node --test tests/unit/review-result-normalizer.test.js tests/unit/review-host-delegation.test.js tests/unit/review-bundled-runner.test.js tests/unit/review-thin-adapter-wiring.test.js`
2. 移植回归：`node --test tests/unit/review-pipeline-stage-state.test.js tests/unit/review-salvage-disclosure.test.js tests/unit/review-retry-budget.test.js`
3. 全量四门禁：`npm run typecheck && npm run lint && npm run build && npm run test`（exit 0，0 fail）
4. 实时 Proof：`node scripts/prove-freshness.js --verify-live`（exit 0）
5. 零 tracked proof：`git ls-files 'specs/**/cli-surface-proof.*'` 为空；`git status --short` 为空
6. Gate 模板探针（只打印，不签批）：`./bin/loopx-flow approve contract thin-review-adapter --prepare`、`./bin/loopx-flow release-approve <PR> --prepare`

## 依赖顺序 (Dependency Order)

1. Story-1 result-normalizer（被 Story-2/3 复用）
2. Story-2 host-delegation（复用 Story-1）
3. Story-3 bundled-runner（复用 Story-1/2）
4. Story-4 reliability kernels（与编排器拆分并行，测试锁定）
5. Story-5 surface/docs 与 Ready PR 交付
