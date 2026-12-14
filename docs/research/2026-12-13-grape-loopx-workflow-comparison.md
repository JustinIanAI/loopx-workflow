# Grape 调研：与 LoopX-Workflow 的差异分析与可纳入资产

- **状态**：`Research / Discussion Draft (v1.0)`（调研笔记，未立项，不改变既有 ADR 冻结口径；文末「可纳入清单」均需按 ADR-0006 准入矩阵走独立评审后才可实施）
- **日期**：2026-12-13
- **调研对象**：`grape-dev/grape`（GitHub，MIT License，约 10,196 commits；一手核验：README.zh.md、`contracts/`、`.grape/` 目录树、`AGENTS.md`）
- **本地基线**：`JustinIanAI/loopx-workflow`（`trae_projects/loopx-workflow`，LoopX 2.x 控制面）
- **关联规划**：`W7 #45`（workflow-conductor 四层路由 + 经验沉淀四级漏斗）、`2026-11-25 反向验伪专项`（P0 G2 head 锚定纠偏）、ADR-0006（文档三层分级）、ADR-0008（编排层边界）

---

## 0. 核心结论（Executive Summary）

1. **两者不在同一层，不是竞品。** Grape 是**组织级托管平台**：Python 服务端（`apps/runtime`、`apps/mgmt`、`apps/insight`）+ Web 看板 + OAuth 多租户 + 事件驱动（Issue/PR webhook 进来即自动跑 VOD→Issue→Coding→QA→SRE 全链）。LoopX-Workflow 是**单人 Feature 交付质量工作流 CLI**：人主动开管线、契约指纹 + PR Approve 两次物理签字。Grape 管的是「需求入口 → 全链自动化」，LoopX 管的是「单个 feature 内部的质量门禁与文档治理」。**不建议向平台化方向靠拢**——Grape 的多租户/OAuth/看板成本与 `single_owner` 定位直接冲突。

2. **LoopX 已有而 Grape 没有的（不需要抄）：** 契约 SHA256 指纹锁定、L1/L2/L3 文档门禁与五态生命周期、Feature 资产胶囊与归档、verification-harness 真实表面冷启动 Prove（pstack 五维）、反熵增治理。Grape 的「人在关键节点放行」实际放行点比 LoopX 少——它是看板级审批，没有物理指纹锁；LoopX 的两次签字哲学更克制，应保持。

3. **Grape 最有价值的一条实证：VOD（需求澄清）+ QA（验证）占全部 Agent 任务的 59%，Coding 仅占 12%。** 官方以此论证「瓶颈不在代码生产，而在管线两端是否交由 Agent 承接」。这与 LoopX 已有判断（design-grill / verification-harness 投入最重）互为印证。（证据等级：官方自报数字，口径未独立核验；任务构成图 `assets/metrics/zh/gate.svg` 为一手读取，原始统计不可复核。）

4. **可纳入四项 + 一项不做**（详见 §3）：经验召回机制（P0，补强 W7）、A2A 结构化交接契约（P0）、VOD 式需求收敛入口（P1）、AGENTS.md 工程规范（P1）；平台化不做。

---

## 1. Grape 是什么

把任意 Git 仓库一键托管为「AI 自主开发团队」。五段 Agent 流水线 + Chat Agent：

| 阶段 | 职责 | 关键机制 |
|---|---|---|
| 0 一键托管 | 任意仓库接入 | 异步 onboarding：自动分析项目、建试用部署与探索 Issue |
| 1 VOD（Voice of Demand） | 收集需求声音、聚类、澄清 | 模糊需求 **≤3 轮收敛**为可执行任务，再经 A2A 交办 |
| 2 Issue | 自动分类、打标、指派 | 场景指派：场景 × Skill × Skill 组 |
| 3 Agent 能力栈 | Coding / QA / SRE / 追问 Agent | 彼此经 **A2A 结构化交接**，27 种场景组合 |
| 4 Skills 库 | 15+ 官方技能 | **三态自定义**：官方 / 仓库级（`.grape/skills/`）/ 个人级 |
| 5 引擎与计费 | opencode / codearts 可插拔 | 按 online-healthy-installed 选型 |
| 6 经验沉淀（Experience） | 每次任务跑完 | 沉淀经验、决策与问答，**后续任务按相关性召回** |

三条设计原则：**仓库即事实来源**（需求/决策/证据/交付记录全落仓）、**AI 是流程参与者**（Agent 有角色/上下文/产物，A2A 交接，人关键节点放行）、**经验是资产**。

## 2. 逐维度差异对比

| 维度 | Grape | LoopX-Workflow | 判定 |
|---|---|---|---|
| 形态 | 多租户平台（服务端 + 看板 + OAuth） | 单仓库 CLI（`loopx-flow`） | 不同层，不竞争 |
| 需求入口 | VOD ≤3 轮收敛模糊需求（占任务 26%） | 无：`feature <name>` 假设需求已清晰，直接进 design-grill | **Grape 优**，可纳入（§3-C） |
| Agent 间交接 | `a2a_handoff.schema.json` 结构化契约：目标 agent、issue/pr 锚点、`head_sha` 对齐、幂等键、force/queue 语义 | 阶段交接靠胶囊文件隐式传递，无交接 schema；`review-pipeline-throttle` 出现 a2a 字样但未见契约化 | **Grape 优**，可纳入（§3-B） |
| 修复轮次幂等 | 幂等键规范：`issue-<N>-a2a-qa-r<round>-<sha7>`，同键重放返回原事件，failed/superseded 显式标记 | `review.max_rounds=3` 有上限，但轮次事件无幂等键规范 | **Grape 优**，随 §3-B 一并纳入 |
| 经验沉淀 | 任务级经验/决策/问答沉淀 + **相关性召回** | `specs/archive/` 只归档不召回；W7 四级漏斗规划的是「缺陷模式 → L1 守卫固化」，是另一条线 | **互补**，可纳入（§3-A） |
| 人类放行点 | 看板级「人在关键节点放行」+ PR 合入 | 契约 SHA256 指纹锁 + PR Approve + 防偷跑 merge | **LoopX 优**，保持 |
| 文档治理 | 无分级门禁（靠 issue/PR 天然留痕） | L1/L2/L3 三层分级 + 五态生命周期 + 双轨协议 | **LoopX 优** |
| 验证方式 | QA Agent 审查 + 安全扫描 + 测试（8,386 用例，完成率 90.3%） | verification-harness 真实表面冷启动 Prove + 4-H2 Feature Map | **LoopX 优**（Grape 无 harness 概念） |
| Skills 组织 | 三态分层（官方/仓库级/个人级） | 单层 11 项 + 下沉原生；个人级散在 `~/.agents/skills/` 未规范化 | 轻微借鉴（§3-D 附带） |
| 事件驱动 | Issue/PR 进来自动跑全链 | 人发起，两次签字 | **哲学相反**，不纳入 |
| 度量 | 持续发布任务构成/失败率仪表（org.svg） | 05-evidence 只存单次收据，无跨特性统计 | 可纳入（P2） |

## 3. 可纳入清单（按优先级）

### A.（P0）经验召回机制 —— 补强 W7，不是重复建设

- **Grape 的 Experience 与 W7 四级漏斗是两条互补的线**：W7 把**反复出现的缺陷模式**固化为永久 L1 Lint/守卫（防再犯）；Grape 是**任务级经验条目**（决策、踩坑、QA 问答）沉淀后按相关性召回，供后续任务冷启动。
- **落地建议**（不建平台，纯文件机制）：
  1. `loopx-flow merge` 归档胶囊时，从 `01-decisions.md` / `05-evidence.md` / review findings 中提炼生成 `specs/archive/<feature>/06-learnings.md`（结构固定：决策 3 条以内、踩坑、可复用问答）。
  2. `loopx-flow feature <name>` 初始化 `00-INDEX.md` 时，按特性名 + 涉及路径关键词检索 `specs/archive/*/**/06-learnings.md`，把命中条目注入「相关历史经验」段。
- **前置**：召回是关键词/路径匹配即可起步，不上向量库（反熵增：单人仓库先跑通文件级匹配，量级到千条再谈检索升级）。

### B.（P0）A2A 结构化交接契约

- **一手资产**：`contracts/a2a_handoff.schema.json` + `a2a_handoff_response.schema.json`（MIT，可直接改造）。核心字段：`agent`（目标角色，场景节点表为唯一事实源而非固定枚举）、`payload.repository + issue_number/pr_number`（双锚点，至少其一）、`head_sha`（worktree HEAD 对齐，防止 QA 判定错锚——Grape #6406 专门为此打补丁）、`idempotency_key`（交接幂等）、`force/queue`（绕行与排队语义）。
- **与既有规划的衔接**：head 锚定纠偏（反向验伪专项 P0 G2，`gates()` 精确 `headRefOid` 校验）**已覆盖** head_sha 对齐的验证侧；本项增量在**交接声明侧**——阶段间/agent 间交接事件 schema 化 + 轮次幂等键（`issue-<N>-a2a-qa-r<round>-<sha7>` 模式可直接搬）。建议作为 `review-pipeline-throttle` 特性契约的一部分立项，落 `specs/features/<feat>/04-contract.md`。

### C.（P1）VOD 式需求收敛入口

- **问题**：LoopX 的入口跳过了「模糊需求收敛」。design-grill 是对**方案**做压力测试，不对**需求本身**收敛；用户拿着一句话需求进来时，没有 ≤N 轮澄清的规程。
- **落地建议**：不建 VOD Agent，把收敛做成**轻量前置**——`design-grill` 增加「需求收敛前置阶段」（≤3 轮，产出物直接写进 `02-prd.md` 草稿），或新增 `loopx-flow intake <描述>` 只做澄清不建管线。3 轮上限直接复用 Grape 的实测值（≤3 轮后交办）。

### D.（P1）AGENTS.md 工程规范段落直接并入

- Grape 的 `AGENTS.md` 工程规范写得极精练，与 code-review skill 的审查清单高度互补，可逐条评估后并入：
  - **注释四原则**：无历史（不写「以前是 X 后来改成 Z」）、自包含（不指向外部文件/行号）、无数量词（「三步」「五工具」会腐烂）、无指代（不写「上面的」「第一个」）。
  - **测试三原则**：测试为抓缺陷而生——不能失败的测试不加；端到端优先于单测；不为覆盖率数字写测试。
  - **前端表面原则**：不解释系统、从用户决策出发、显示产品名词而非内部类型 id。
- 附带：Skills 三态分层（官方/仓库级/个人级）的命名约定可参考，把 `~/.agents/skills/loopx-*` 的散装个人技能规范化。

### E.（P2）管线度量

- Grape 持续发布「任务构成 + 失败率」仪表。单人版等价物：`05-evidence.md` 收据增加各阶段耗时与门禁通过/失败统计，按季度聚合出 loopx 版 `gate.svg`——用数据回答「时间花在两端还是编码」，与 Grape 的 59%/12% 结论对账。

### 不做

- **平台化 / 多租户 / OAuth / Web 看板 / 事件全自动**：与 `single_owner_risk_acceptance` 定位冲突；全自动剥夺两次物理签字，与「人只签两次」哲学相反。Grape 这些部分只作架构阅读材料。

## 4. 直接可搬文件（均为 MIT）

| 文件 | 用途 |
|---|---|
| `contracts/a2a_handoff.schema.json`、`a2a_handoff_response.schema.json` | §3-B 交接契约底稿 |
| `AGENTS.md`（工程规范段） | §3-D 审查清单素材 |
| `.grape/docs/grape-architecture-guardian-v3/templates/`（finding / audit-report / architecture-decision / migration-plan） | 审查产出物模板参考 |
| `.grape/skills/` 三态目录结构 | §3-D 附带的 skills 分层约定 |

## 5. 证据等级与未核事项

- **一手核验**：仓库结构（`.grape/`、`apps/`、`contracts/`、`evidence-v2/`）、README 中英双版、A2A schema 原文、AGENTS.md 原文、skills 目录树。
- **二手未核**：全部提效数字（901→3,072、4.2×、7.5×、失败率 9.1%→8.0%、90.3% 完成率）为官方 README/SVG 自报，无原始统计可复核；引用时须标注口径来源。
- **未深入**：Experience 召回的具体实现（`apps/runtime` 源码）与 VOD 收敛的实际 prompt 未读；§3-A/C 落地前需补读。Grape 为华为云 DevSpace 生态推广项目，社区活跃度与长期维护风险未评估。

---

## 6. A2A 在长程任务与多 Bot 编排（Orca）中的落地映射

> 2026-12-13 增补。背景：Orca 编排层已实现多 Bot 统一管理、调度与审批，单人多管线运行，未来团队化。本节只取 A2A 的**字段语义**，不引入 Grape 服务端。

**长程任务三种死法与 A2A 的对应解法**：

| 长程任务死法 | A2A 解法 |
|---|---|
| 上下文腐烂（单会话越拉越长、丢失前置约束） | 每岗位独立会话 + 结构化交接单，上下文按岗位裁剪，不全量继承 |
| 断点不明（跑到哪、哪个版本、谁来接） | 交接单即断点状态：最后一张交接单就是当前进度 |
| 重放事故（重试产生双份审批 / 双趟修复） | 幂等键 `task-<id>-to-<role>-r<round>-<sha7>`，同键重放返回原事件 |

**A2A 字段 → Orca 落地映射**：

| A2A 字段 | Grape 用法 | Orca 落地 |
|---|---|---|
| `agent` | vod/issue/coding/qa/sre | 交接单写目标 Bot 岗位名，非消息 @ |
| 锚点 | issue/pr 至少其一必填 | 管线 ID + 工件 ID（文档版本 / 代码 sha）至少其一 |
| `head_sha` | 审查绑定确切 commit | 审批单绑定「所审版本」；版本变更审批即失效 |
| `context` | 原始需求 / 分析结论 / 建议下一步 | Bot 间传结构化三段，由下游决定加载深度 |
| `idempotency_key` | `handoff:{task}:{agent}` | Bot 触发事件带 key，重试不产生第二份审批 |
| `queue` / `force` | 排队 / 强制接管 | 下游在跑时上游新指令排队还是打断，显式声明 |

**吸收三步**：
1. 现在（单人多管线）：Bot 间消息传递升级为六字段 JSON/YAML 交接单信封，无服务端；代价约半天（每个 Bot 输入输出格式改一遍）。
2. 审批锚定：审批对象从任务名升级为「任务名 + 版本锚」，防审批后版本漂移错审；代价为审批记录增一字段。
3. 团队化前：加经验沉淀与召回、交接单落成共享账本（人走账不走）；单人先养格式习惯，团队化零迁移。

**边界与代价**：不照抄完整 schema（Grape 幂等/force/followup 语义经两千余 issue 演进，是组织级复杂度）；先定最小六字段。幂等键必须持久化（本地 JSON 即可），否则形同虚设。
