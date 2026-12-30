# Lean PRD: review-thin-orchestration-and-coverage

- **Feature**: `review-thin-orchestration-and-coverage`
- **LoopX Goal**: `review-thin-orchestration-and-coverage-goal`
- **锚定产品需求**: [docs/prd/loopx-workflow.md](../../../docs/prd/loopx-workflow.md) 中的 `REQ-REVIEW-1`、`REQ-REVIEW-2`、`REQ-REVIEW-3`、`REQ-REVIEW-4`、`REQ-REVIEW-6`、`REQ-REVIEW-7`（Proposed）、`REQ-DOCS-DELIVERY-1`、`REQ-FEATURE-GOAL-BINDING-1`、`REQ-FEATURE-MULTI-PR-1`、`REQ-SLIMMING-1`

## 1. 现状代码查证与问题定义

基于 `main` @ `6c48354` 源码实测核查，当前审查薄宿主适配层存在以下 5 项可验证缺口：

| 编号 | 查证位置 | 现状事实 | 影响 |
|---|---|---|---|
| **G1** | `lib/workflows/review.js`、`lib/review/host-delegation.js`、`lib/review/packet.js` | `--prepare`/`--submit` 缺少分阶段墙钟打点；同一命令内多次拉取 PR snapshot/check-runs；始终经 `gh pr diff` 拉取远端 diff，未复用本地已验证对象；未消费 base-trusted `.loopx/pr-review-profile.json`（且 `.gitignore` 整目录忽略 `.loopx/` 无白名单）。 | 墙钟耗时无量化基线，远端 API 冗余往返拖慢 `--prepare`/`--submit`，无法按仓库配置 base 可信审查策略。 |
| **G2** | `lib/review/host-delegation.js`、`lib/review/packet.js` | 仅继承上轮 P0–P2 findings，未维护变更全集 `U` 与已审有效单元 `V` 的差集 `U − V`；首轮 `REQUEST_CHANGES` 早退时不记录未审单元清单。 | 首轮早退、次轮只修局部时存在漏审风险（反例 Q01/Q06），且缺少防 `approval_gap > 0` 误批的机械门禁。 |
| **G3** | `lib/review/body-format.js`（280 行） | `finalizeReviewBody` 依赖中文标题正则（匹配「动机」与「改动思路」标题边界）向正文硬插块。 | 与 `loopx-core` 原生 `review_template` 紧耦合，模板微调即导致格式错位或重复插入。 |
| **G4** | `lib/workflows/review.js`（`parseReviewArgs`） | 本机 `loopx 2.4.4` 的 `loopx pr-review --help` 已原生支持 `--risk-lane {fast_lane,slow_lane,all}` 与 `--reviewer-model-family {gpt,gemini,claude,deepseek,qwen}`，但 `loopx-flow review` 尚未解析透传；亦未通过 `lib/negotiation/resolver.js`（A1）接入外部预筛扩展 `loopx-ext-review-prefilter`，`--prepare` 未输出 `static-pass-summary.md`，`--submit` 缺少 `anchor_gone` 漂移预检。 | 原生路由与外部扩展能力闲置，模型在 `--prepare` 后仍易重复做静态 lint 扫描，上轮失效锚点缺乏提交前机械提醒。 |
| **G5** | `tests/unit/` | 尚无覆盖路线图 Q01–Q10 反例矩阵的端到端自动化回归与真实 PR 配对回放套件。 | 缺乏防回归硬护栏，无法定量验证零 P0/P1 漏审与单调提速。 |

## 2. 核心目标与可观察成功标准

1. **硬门禁 Q（唯一不可妥协红线）**：零 P0/P1 漏审、零错批（`approval_gap > 0` 绝不 `APPROVE`）、静态检查绝不抵扣语义覆盖 `V`、`README.md`/`AGENTS.md`/`skills/**`/`.github/**` 与代码注释绝不免审、已绑定外部扩展故障 fail-closed `BLOCK`。
2. **可量化单调提速**：S1 产出 5–10 PR 分阶段墙钟基线（`timings.json`），通过请求快照去重与可信本地 `git diff` 消除冗余 GitHub API 调用，后续切片每步实测不退化。
3. **编排壳收敛**：不新增重型框架（严守 R1–R4），清理 `body-format.js` 正则硬插，100% 复用 `loopx-core` 原生五段式模板、trailing HTML markers 与原生 CLI 参数。

## 3. 承重假设矩阵与证伪标准

| 假设 ID | 承重假设 | 证伪条件（一旦成立即失败） | 最廉价验证方式 |
|---|---|---|---|
| **H1** | 非浅克隆本地仓库在 `baseOid` 与 `headRefOid` 存在且共同祖先可解析时，`git diff --no-ext-diff <baseOid>...<headRefOid>` 与 `gh pr diff` 文件集合一致且显著更快；浅克隆一律回退远端防截断漏审。 | 同一 PR 本地 diff 与远端 `gh pr diff` 变更文件集合不一致，或浅克隆/缺对象/缺共同祖先时未回退 `gh pr diff`。 | Hermetic 临时 git 仓（含浅克隆存在较早可见祖先的合并场景）+ 真实 PR 配对单测对比文件集与回退路径。 |
| **H2** | 仅从可信 base ref（`origin/<baseRef>`）读取 `.loopx/pr-review-profile.json` 能完全阻断 PR Head 篡改审查配置。 | PR 分支修改 `.loopx/pr-review-profile.json` 能影响当次 `--prepare`/`--submit` 策略。 | 构造 PR Head 篡改 profile 的负向单测，断言生效策略仍取自 base ref。 |
| **H3** | `U − V` 覆盖集 + 早退未审清单持久化能 100% 闭合「双 P1 首轮早退、次轮只修 A 漏审 B」反例。 | 次轮仅修复 A 且未审 B 时，`--submit` 放行 `APPROVE` 或未把 B 列入 `required_units`。 | 自动化双轮反例测试（覆盖 Q01/Q06），断言 `approval_gap > 0` 必阻断 `APPROVE`。 |
| **H4** | 清理 `body-format.js` 正则硬插后，现有全部原生五段式与 `check-result` 黄金测试依然全绿。 | 移除正则硬插导致 `loopx pr-review --check-result` 失败或既有单测回归。 | `npm run verify` + 黄金契约测试全量运行。 |
| **H5** | A1 扩展调度在扩展未绑定时可透明降级，在已绑定但扩展故障时严格 fail-closed `BLOCK`。 | 已绑定扩展返回非 0 / 超时 / 非法 JSON 时编排层静默跳过并放行审查。 | 故障注入单测模拟已绑定扩展超时/报错/坏载荷，断言返回 `BLOCK` 非 0。 |

## 4. 非目标（Explicit Non-Goals，对齐路线图 R1–R4）

- 不在 `loopx-workflow` 内建设 6-Stage 重型审查框架或自研模型调度器（R1）。
- 不在生产代码中硬编码私有仓库名、Lark 通知逻辑或固定模型 ID（R2）。
- 不在 `docs_or_comment_only` 中豁免代码注释、`README.md`、`AGENTS.md`、`skills/**`、`.github/**`（R3）。
- 不新立 ADR 编号、不突破 Active ADR `≤12` 上限（R4）。
- 不触碰 Goal 3（`evidence-attestation-and-anti-entropy-goal`）或 Goal 4（`adversarial-review-and-l3-ablation-goal`）负责的 `quality-ingest.js`、`verify-tree.js`、`runDir/repo` 沙箱 V2 与 `run-ocr.sh` 退役。
