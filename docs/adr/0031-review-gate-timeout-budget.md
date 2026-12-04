# ADR-0031：审查四门禁单命令超时预算与超时可辨认性

- **状态**：Proposed（生效以 Owner 在本 PR 精确 head 发布 `Gate2` 合入授权为准；本 ADR 只调整门禁预算与诊断口径，不改变 verdict 映射语义）
- **日期**：2026-12-05
- **关联**：
  - [ADR-0017](0017-review-pipeline-reliability.md)（审查管线可靠性、阶段预算与原生能力消费）
  - [ADR-0026](0026-review-governance.md)（审查治理与三轮上限）
  - Issue #174（test 门禁 600s 预算低于实测套件耗时）
- **需求锚点**：`REQ-REVIEW-2`（证据契约与核验矩阵的诚实投影）、`REQ-REVIEW-4`（三轮上限下不得用假失败消耗轮次）
- **决策目的**：让四门禁中的 `test` 有足够预算跑完，并让「超时」与「断言失败」在证据矩阵里可辨认；不改变「门禁未通过即阻断」的语义。

---

## 1. 背景

`./bin/loopx-flow review` 由 `skills/code-review/scripts/authentic-review.js` 的 `gates()` 现场执行四条 `npm run <gate>`，并把结果投影到 `validation_matrix`。

2026-12-04 在本机对同一套件做了两次独立实测：

| 观测 | 套件耗时 | 计数 |
|---|---|---|
| PR #171 round 2 | `604557ms` | `# tests 740 / # pass 739 / # fail 0 / # skipped 1` |
| PR #171 round 3 | `585830ms`（`586.06s`） | `# tests 742 / # pass 741 / # fail 0 / # skipped 1` |
| Issue #174 交付门禁（本机） | `766821ms`（`766.8s`） | `# tests 747 / # pass 746 / # fail 0 / # skipped 1` |

`gates()` 原先只给 `test` 硬编码 `600000ms`（`authentic-review.js` 的 `sh(bin, ['run', g], g === 'test' ? 600000 : 300000, gateEnv)`）。实测耗时已经贴住预算上沿：一旦波动到 600s 以上，`spawnSync` 先触发超时（`status=null`），代码再把它格式化为 `FAILED (exit null)`。

后果有两层：

1. **假失败封顶 verdict**：`FAILED (exit null)` 与真实断言失败同形，进入 `validation_matrix` 的失败行与 `attributable_or_unresolved_failure`，verdict policy 据此把内容无缺陷的 PR 封顶为 `REQUEST_CHANGES`。
2. **吃掉终局轮次**：`REQ-REVIEW-4` 只有 3 轮；一次 600s+ 的假失败可能直接消耗掉最后一轮，审查方还要额外复跑才能归因。

## 2. 决策

1. 把四门禁单命令预算抽成显式表：
   ```js
   const GATE_TIMEOUT_DEFAULTS_MS = { typecheck: 300000, lint: 300000, build: 300000, test: 900000 };
   ```
   `test` 默认 `900000ms`（15 分钟）：相对 766.8s 的本轮实测余量 133s（约 17%），相对 604s / 586s 的历史观测余量约 296s / 314s（约 49% / 54%）；其余门禁维持 300s。机器更慢时用覆盖变量上调，不靠改代码。
2. 支持 `AUTHENTIC_REVIEW_GATE_TIMEOUT_TEST_MS` 覆盖 `test` 预算：必须匹配 `/^[1-9]\d*$/` 的严格十进制正整数（先校验再 `Number()`），且 `<= 1800000`；空串、纯空白、`1e6`、`0x10`、`1_000`、`900.5`、`Infinity` 等一律 fail-closed（`[FAIL-CLOSED]` + 非 0 退出），不得静默回落到默认值。`resolveGateTimeouts()` 返回冻结对象，`gates()` 只做显式表查找，不再有 `||` 回退分支。
3. `spawnSync` 超时（`error.code === 'ETIMEDOUT'`，`status=null`）记为 `FAILED (timeout)`，与 `FAILED (exit n)` 可区分；`[gate]` 日志打印每个门禁的实际耗时与所用预算。
4. **超时仍然阻断**。`evidence-builder.js` 的 `parseGateOutcome` 对 `FAILED (timeout)` 仍判 `ran=true / passed=false`，矩阵行仍为 `failed` 并带失败归因。本次不做「超时 → `not_proven`」的映射变更，见第 4 节。

## 3. 否决

- **按 `# tests` 规模自适应预算**：套件规模不是耗时的稳定代理（同一计数下 586s 与 604s 已差 18s，且机器负载、并发度、IO 都影响），把预算和计数绑死会制造新的不可解释阈值；显式常量更容易审计。
- **读取历史耗时动态预算**：仓库没有可信的历史耗时来源，审查沙箱也不保证跨次可比；引入动态预算等于把判定依赖隐藏状态。
- **只把进程预算 `REVIEW_TIMEOUT_MS` 调大**：`TIMEOUT_MS` / `BUDGET_MS` 约束的是模型审查阶段，与 `gates()` 的单命令预算无耦合（见 `authentic-review.js` 第 70–72 行与阶段预算使用点）。调它既不解决门禁超时，也会把整轮审查拖长。
- **超时直接当通过**：违反 `REQ-REVIEW-2` 的证据诚实性，明确禁止。

## 4. 不在本 ADR 内做的事

- **不把 `FAILED (timeout)` 映射为 `not_proven` / `unverified`。** 那会把「未验证」从 `attributable_or_unresolved_failure` 中移出，从而改变 verdict 封顶语义，需要单独 ADR 与 verdict policy 回归。本轮只交付「超时仍阻断，但原因可辨认」。
- 不放宽、跳过或删除任何断言与用例；不降低 `typecheck` / `lint` / `build` 预算。
- 不改 `04-contract.md` 字节，不改 `bin/loopx-flow` / `lib/**` / GitHub Actions。

## 5. 修订

- **PRD**：不改 `REQ-*` 正文；本决策只影响 `REQ-REVIEW-2` 的证据记录方式，不改变其要求。
- **设计**：在 `docs/design/loopx-workflow-design.md` §8 增加一句门禁预算与超时口径。
- **退役**：无。`authentic-review.js` 内原有的「test 单独 600s」注释随常量表替换。

## 6. 运维提示：非法覆盖值在模块加载期退出

`resolveGateTimeouts()` 在模块加载期执行，非法覆盖值会让任何 `require` 该模块的进程立刻以 `[FAIL-CLOSED]` 退出（`process.exit(1)`），包括单测进程和只做只读导入的脚本。这是有意的 fail-closed：配置错误必须在加载期暴露，而不是静默回落到默认预算后产出无法解释的门禁结果。

排查时先确认变量未设置，或为 `1..1800000` 内的严格十进制正整数：

```bash
env | grep AUTHENTIC_REVIEW_GATE_TIMEOUT || echo "unset"
```

空串、纯空白、`1e6`、`0x10`、`1_000`、`900.5`、`Infinity` 在 shell 里都合法但被本模块判为非法；需要自定义预算时写完整十进制（如 `1200000`）。
