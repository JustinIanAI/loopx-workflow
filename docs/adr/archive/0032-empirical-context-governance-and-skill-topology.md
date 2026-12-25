# ADR-0032：实证上下文治理、机械门禁下沉与原生技能拓扑收敛（11 → 7）

- **状态**：Absorbed by ADR-0008
- **日期**：2026-12-08

## 背景

1. `skills/` 下原有 11 个技能目录（`210,074 B` 散文与上游快照）混杂了第三方上游快照（`upstream/pstack-r0/**`）、外部工作流幽灵引用（Aegis、`/pm-ai-shipping`）、通用 PM 模板（Figma/电商/RICE/Kano），以及与 `AGENTS.md` 冲突的旧规程（`TDD Mode: off`）。
2. 首轮盲法 A/B/C 消融实验（`Issue #160` 9 次隔离运行）实证显示：完整文本组 `A`（`6,493 B` `AGENTS.md` + 11 技能）与最小文本组 `C`（`466 B` `AGENTS.md`，0 技能）中位数同为 `10.00`，且 9 次运行中 `skills/*/SKILL.md` 打开率为 `0/9`。
3. 此前可在代码/类型/Lint 强制执行的多项规则停留在散文层面（如未分类孤儿分支合入阻断、登录名大小写归一、Markdown 围栏剥离、`$var` 多字节字符校验、`lib/**` 类型检查与零 I/O 分层边界）。

## 决策

1. **三桶分类与机械下沉优先**：所有面向智能体的规则凡可机械强制者，一律下沉为 `tsconfig.json`（`// @ts-check`）、`scripts/gate-lint.sh`、`scripts/arch-guard.js`、`scripts/agent-context-audit.mjs`、`lib/domain/*` 与可执行测试；`loopx-flow status --next --json` 自描述输出 `recommendation.skill`、`gate_requirements` 与 `drift_alarms[]`（覆盖 200h+ 租约过期与跨权威体 `HEAD` 漂移）。
2. **盲法消融准入原则（Parsimony Rule）**：任何保留的指令或技能散文必须通过隔离盲法 A/B/C 消融验证；较大文本集须至少比更小文本集高出 `>= 2` 中位数得分（或消除结构性超时故障），否则继续精简或删除。
3. **原生技能拓扑收敛（11 → 7）与移除 `pstack-r0` 上游快照**：
   - 新增 `skills/workflow-conductor`（`#45`），承担 L0 状态路由与 `<=3%` 冷启动上下文预算控制；
   - 合并 `design-grill`、`create-prd`、`strategy-red-team`、`user-stories`、`prioritize-features` 为 `skills/spec-capsule`；
   - 合并 `test-driven-development`、`anti-entropy-governance` 为 `skills/tdd-anti-entropy`；
   - 重写 `skills/systematic-debugging`、`skills/verification-harness`（移除 `upstream/pstack-r0/**` 与 `LICENSE`，保留 5 维验证模型与 `VerifyTree L1`）、`skills/code-review`、`skills/open-code-review`。

## 否决

- **否决保留 11 个外部拼贴技能并仅靠人工记忆约束**：已在首轮消融中证实为 `0/9` 打开率的纯上下文负债。
- **否决继续在仓库内维护 `pstack-r0` 上游静态 SHA-256 快照**：本仓已原生沉淀 `prove-cli-surface.js` 与 `prove-freshness.js`（VerifyTree L1），静态快照仅增加维护噪音。

## 修订

- PRD：关联 `REQ-CONDUCTOR-1`、`REQ-STATUS-NEXT-1`、`REQ-SKILL-READY-1`、`REQ-DOC-TIER-1`；并同步清理 `docs/prd/loopx-workflow.md` 中 `ADR-0030` 已合入状态注释。
- 设计：同步 `docs/design/loopx-workflow-design.md` 的 7 技能路由与 `arch-guard.js` 静态守卫章节。
- 退役：退役 `design-grill`、`create-prd`、`strategy-red-team`、`user-stories`、`prioritize-features`、`test-driven-development`、`anti-entropy-governance`、`upstream/pstack-r0/**` 及 Aegis 残余子文档。

## 不做什么

- 不另建平行于 LoopX 的状态控制面；`workflow-conductor` 仅消费 `loopx-flow status --next --json` 只读投影。
- **零上游跨仓依赖**：不要求修改上游 `loopx` 仓库（`pr-review`、`todo claim`、`user_gate` 均为通用控制面原语）。孤儿分支阻断（V1）、GitHub 评论签名/围栏剥离/大小写归一（V2–V4）与长程租约漂移检测（G5）全部留在 `loopx-workflow` 应用编排层通过参数兼容与机械守卫闭环；后续如需透传 `loopx 2.4.2` `--ttl-seconds` 等参数，仅在本仓增量接入配置与 CLI 透传即可。
