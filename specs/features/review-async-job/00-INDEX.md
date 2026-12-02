# Feature Index: review-async-job

- **Feature**: review-async-job
- **Branch**: feature/review-async-job
- **Goal**: review-async-job-goal
- **ADR**: ADR-0028 异步执行（[0028-async-review-execution.md](../../../docs/adr/0028-async-review-execution.md)，Accepted，产品行为正文：句柄/状态机/完成标记/detach 边界/命令语义/GC）+ ADR-0017 可靠性（[0017-review-pipeline-reliability.md](../../../docs/adr/0017-review-pipeline-reliability.md)，D1–D5 复用）+ ADR-0013/0011/0014/0010
- **REQ**: REQ-REVIEW-1/2/3/4/5, REQ-FACADE-1/2, REQ-CAPABILITY-1, REQ-FAILCLOSED-1

## 契约状态

- **Contract Status**: FROZEN & APPROVED（contract_sha `757d1b9d90e422f42047b1dd1dcf1fa27089b591a1e6ed0b217ab018e2b7d515`，Gate1 single_owner：JustinIanAI，2026-12-02）
- Pipeline Judgment: **Feature-A**，依据：触及 `bin/loopx-flow` 命令治理/状态机/持久化/并发/公共契约，满足 Feature 8 阶段完整胶囊+收据要求，ADR/REQ 引用 §1。

## 视图（胶囊文件与 Gate1 核验入口）

| 文件 | 职责 | Gate1 核验点 |
|---|---|---|
| `00-INDEX.md` (本文件) | 视图 + pipeline 判定 + 契约状态 | 存在且与 04-contract 一致 |
| `01-decisions.md` | 本胶囊实现取舍：3 选项对比、推荐 A 文件句柄+fork、契约影响、验证、风险回滚；产品级决策指向 ADR-0028 异步执行 | 存在、内容可审阅、未被否决 (PROPOSED/ACCEPTED 白名单) |
| `02-prd.md` | Lean PRD：目标旅程 + REQ 切片映射（含 `REQ-REVIEW-5`）+ H1-H8 承重假设 + 红队攻击 + Scope + 验证计划 + Handle 示例 | REQ 引用 + bearing hypotheses + 验收标准 |
| `03-stories.md` | 4 stories 独立可验证：Story-REVIEW-ASYNC-1 state复用, Story-REVIEW-ASYNC-2 async+detach+handle, Story-REVIEW-ASYNC-3 status+resume, Story-REVIEW-ASYNC-4 paths gc+crash，Size/Pri/Gap | 每 story id 在 contract AC 矩阵一行 |
| `04-contract.md` | 冻结 TS 签名 (ReviewJobHandle/Phase/State + Paths jobs/gc + review cmd面 + --job worker) + 不变量 + AC 矩阵 19 行 + Scope In/Out + Verification 分层 + 依赖 + Tasks + Gate1 前置清单 | AC/Scope/Verification/依赖/REQ/ADR 齐，SHA256 锁 |
| `05-evidence.md` | Stage6 填验证矩阵 Real-vs-Mock + 四门禁结果 | change-quality Receipt + evidence |

## AC 矩阵权威（contract §2 同源）

19 行 AC 覆盖 Story-REVIEW-ASYNC-1~4，见 `04-contract.md §2`。每行对应一个独立 E2E/单测证据，Gate2 时 verify 零 Blocker。

## 管线阶段（按 AGENTS.md 8 阶段）

- 0 doctor: `./scripts/preflight-check.sh --fix` + `loopx-flow doctor` PASS ✓（已完成，需二验）
- 1 design-grill: 01-decisions PROPOSED + 产品正文 ADR-0028 异步执行 Accepted ✓
- 2 PRD slice: 02-prd + strategy-red-team H1-H8 ✓
- 3 stories: 03-stories 4 stories 独立可验证 ✓
- 4 contract + checkpoint1: 04-contract TS 冻结 + AC/Scope/Verification + REQ/ADR + 00-INDEX 视图 + Tasks ✓，待 Human `loopx-flow approve contract review-async-job`（single_owner: gate=1 评论 + SHA256 锁 + user_gate → FROZEN&APPROVED）
- 5 TDD: claim lock + 红绿重构 + delete-first + 四门禁全绿 + 临时工件 `.loopx/tmp/<pid>-<uuid>`
- 6 check+receipt: 干净工作区 `loopx-flow check --goal-id` + code-review + ingest → change_quality Receipt + 05-evidence.md
- 7 integrate + review L2: `loopx-flow integrate` → `pr ready` → `review` formal (LoopX native template, 五段式+关键代码, carryover, P3 单次, cap 3, summary 终局)
- 8 Gate2: Mode single_owner `release-approve <pr>` 验 gate=2 评论 → `merge <pr>` 二次 HEAD 校验 Squash → archive Goal → done

## 风险与回滚（契约级）

见 01-decisions §6-7。

## 证据占位

05-evidence 待 Stage6 填：四门禁表、单测覆盖、E2E fake gh/loopx/codex 6 项证据、Real-vs-Mock、能力探针、`--help` 边界文案摘录。
