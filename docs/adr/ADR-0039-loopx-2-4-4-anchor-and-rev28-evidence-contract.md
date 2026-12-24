# ADR 0039：LoopX 2.4.4 锚点升级与 policy revision 28 证据契约适配

- **状态**：Proposed
- **日期**：2026-12-24
- **关联**：[ADR-0010](0010-command-contracts-and-execution-protocol.md)（命令契约与三层能力探针）、[ADR-0034](0034-acceptable-tree-and-thin-review-adapter.md)（VerifyTree 与薄宿主 Review 适配器）、[ADR-0035](0035-slimming-guardrails-and-retirement.md)（精简棘轮）
- **需求锚点**：`REQ-CAPABILITY-1`、`REQ-AVAIL-1`、`REQ-EVIDENCE-1`
- **关联设计**：[详细设计](../design/loopx-workflow-design.md) §8（能力探针与证据契约）

## 背景

2026-12-24 起 `loopx 2.4.4` 已成为本仓 Reviewer Contract 的当前基线：`loopx todo add --help` 改为动作专属帮助（`--claim-operation-id` 仅属于 `todo claim/complete`，`--decision-outcome` 仅属于 `todo complete`），原 `2.4.2` 固定版本与探测签名造成 3 个真实 CLI 金丝雀失败；同时 `loopx 2.4.4` policy revision 28 在 `change_proportionality.architecture_assessment.mechanisms[*]` 新增必填 `effect_check` 对象（`verdict`/`comparison`/`evidence`，blocking verdict=`violated|not_yet_proven`），并禁止 `decision=="not_applicable"` 时携带非空 `mechanisms`。

## 决策

1. 能力探针主锚点改为 `loopx-project/loopx@v2.4.4`（实测 `2.4.4`），兼容集合更新为 `2.3.0 / 2.4.4`；`2.4.0 / 2.4.1 / 2.4.2` 不推定为兼容，走第 3 层软提示。
2. CI（`ci.yml` Reviewer Contract 与 `proof-freshness.yml`）固定安装 `loopx==2.4.4`；因 LoopX 2.4.4 Effect runtime 要求 Node.js >= 24.21.0，两处安装真实 LoopX 的作业改用仓库已支持的 Node 25（Four Gates 继续覆盖 Node 22/25）；`ci.yml` 同时安装 `loopx==2.3.0` 兼容下限，对真实 `2.4.4` 与 `2.3.0` 双边运行 `tests/unit/capability-probe.test.js` 金丝雀（含全部 BLOCK 能力）；文档、onboarding 守卫、测试替身与真实 CLI 金丝雀检测同步到 `2.4.4`。
3. `todo.user_gate` 探针按动作专属 `todo add --help` 校验实际必需 Flag，不再要求 `todo add` 声明 `--claim-operation-id` / `--decision-outcome`；实测 `2.3.0` 与 `2.4.4` 的 `todo complete --help` 均提供 `--decision-outcome`，该要求对两个兼容版本一致。
4. Reviewer 证据契约在三处适配 revision 28：`lib/review/prompt-builder.js` 透传 `effect_check` 对象与 blocking 语义；`lib/workflows/evidence-builder.js` 归一化并校验每个 mechanism 的 `effect_check`（blocking verdict 保持 schema 合法，交原生 blocker 裁决；`not_applicable` 非空 mechanisms 判无效）；`lib/review/result-normalizer.js` 归一化嵌套 `string[]` 并在本地预检中报告结构错误、`blocking_verdict` 与 `unexpected_mechanisms`；`authentic-review.js` 沿用动态 `policy.revision` 写入 `28`。
5. 严格满足 `scripts/l0-ratchet.js` 只降不升基线，未新增生产模块或函数节点。

## 否决

- 不裸改 Python 上游或伪造 `effect_check` 结论；blocking verdict 只由原生 `check-result` 裁决。
- 不回退 `todo add` 的旧并集签名，也不把未验证的 `2.4.x` 版本批量加入兼容集合。
- 不修改 `package.json` 版本或 release 产物。

## 修订

- PRD：更新 `REQ-CAPABILITY-1` / `REQ-AVAIL-1` / `REQ-EVIDENCE-1` 的锚点与 rev28 适配说明。
- 设计：更新 §8 锚点、三层探针版本集合与 revision 28 证据契约适配说明。
- 退役：无；历史 ADR 与发布说明保留当时版本记录。

## 不做什么

- 不改变 Gate1/Gate2 授权边界与 `loopx-flow merge` 合入路径。
- 不新增 Proposed 之外的实现契约，不主动修改既有 Accepted ADR 正文。
