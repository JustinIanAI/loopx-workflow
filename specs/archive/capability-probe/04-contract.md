# 04-Contract: capability-probe（三层 LoopX 能力探针与 schema 白名单）

- **Contract-Status**: FROZEN & APPROVED
- **Spec-Commit**: 由 `loopx-flow approve contract` 写入
- **追溯**：`REQ-CAPABILITY-1`、ADR-0015 决策 4、ADR-0010 决策 4 / T2 / T3

## 冻结接口（不可变签名）

### `lib/capability-probe.js`（CommonJS）

```ts
type Tier = 'BLOCK' | 'WARN';
type Status = 'PASS' | 'WARN' | 'BLOCK' | 'UNKNOWN';

interface Probe {
  /** 真实子命令入口，例如 ['todo','claim','--help'] */
  argv: string[];
  /** 必需 token（长选项或子命令），缺失即 BLOCK */
  required: string[];
  /** flag -> 允许取值集合，例如 { '--operation': ['stop','resume'] } */
  choices: Record<string, string[]>;
}

interface Capability {
  id: string;
  tier: Tier;
  /** 触发 scope；doctor 视角下按 commands 判定 BLOCK / WARN */
  commands: string[];
  /** 诊断卡展示用「探测信号」 */
  signal: string;
  probes: Probe[];
  impact: string;
  /** 非 loopx 的外部 CLI（当前仅 gh） */
  cli?: string;
}

interface Entry {
  id: string;
  tier: Tier;
  signal: string;
  status: Status;
  detail: string;
  missing: string[];
  unevaluable: string[];
  location: string;
}

interface ProbeResult {
  schema_version: 'loopx_flow_capability_matrix_v0';
  scope: string;
  loopx_version: string;
  loopx_version_raw: string;
  anchor: { version: '2.3.0'; ref: 'loopx-project/loopx@f4c5d6d7' };
  advisory: string;
  blocked: Entry[];
  entries: Entry[];
}

declare const ANCHOR: { version: '2.3.0'; ref: 'loopx-project/loopx@f4c5d6d7' };
declare const CAPABILITIES: readonly Capability[];
declare const SCHEMA_WHITELIST: Record<string, { path?: string; allowed: string[] }>;

declare function readLoopxVersion(loopxBin: string): { ok: boolean; raw: string; version: string };
declare function extractSignature(text: string): {
  flags: Set<string>;
  words: Set<string>;
  choices: Map<string, Set<string>>;
};
declare function effectiveTier(capability: Capability, scope: string): Tier;
declare function probeCapabilities(opts?: { loopxBin?: string; scope?: string }): ProbeResult;

type SchemaVerdict =
  | { ok: true; consumer: string; field: string; expected: string; actual: string }
  | { ok: false; consumer: string; field: string; expected: string; actual: string; reason: string };

declare function assertSchemaVersion(consumer: string, payload: unknown): SchemaVerdict;
declare function schemaDiagnosticCard(consumer: string, verdict: SchemaVerdict, version: string): string;
declare function formatDiagnosticCard(input: {
  trigger: string; expected: string; actual: string; impact: string; location: string; version: string;
}): string;
declare function formatMatrix(result: ProbeResult): string;
declare function formatBlockedCards(result: ProbeResult, trigger: string): string;
```

**CLI 契约**：`node lib/capability-probe.js <matrix|require|assert-schema> [--scope S] [--format text|json|quiet] [--consumer C] [--loopx-bin B]`

| 命令 | 退出码 |
|---|---|
| `matrix` | 恒 `0`（诊断视图，不阻断） |
| `require` | `blocked.length > 0` → `1`，诊断卡写 stderr |
| `assert-schema` | 未登记 consumer 或白名单外 → `1`；成功 → `0` 且 stdout 打印实际版本 |
| 未知子命令 | `2` |

### `bin/loopx-flow`（shell）

```bash
probe_loopx_capabilities [--scope S] [--format text|json|quiet]
#   委托 matrix；doctor 使用，恒成功（除 node 不可用）

require_loopx_capabilities <scope>
#   委托 require --format quiet；blocked 非 0，诊断卡写 stderr；成功时 stdout 为空

assert_loopx_schema_version <consumer> <raw>
#   stdin 传 assert-schema；白名单外非 0

read_loopx_json <consumer> <loopx 参数...>
#   命令失败 → stdout 透出 + 原退出码
#   命令成功但 schema 越界 → 载荷与诊断写 stderr，返回 1，stdout 不输出载荷

dispatch_capability_scope <action>
#   feature|start→feature；check；pr；review；merge；release-approve；其他 → 非 0 且不触发门
```

## 断言不变量

1. `probeCapabilities().blocked` 只含 `tier === 'BLOCK'` 且 `status ∈ {BLOCK, UNKNOWN}` 的项。
2. `matrix` 视图恒 exit 0；只有 `require` 在 `blocked.length > 0` 时 exit 1。
3. `SCHEMA_WHITELIST` 未登记的 consumer 一律 `ok: false`，不得默认放行。
4. `read_loopx_json` 在 schema 越界时不得把载荷写到 stdout。
5. `dispatch_capability_scope` 只识别 6 个 L0 action，其他返回非 0。
6. `extractSignature` 的 choices 必须绑定到**同一行内它前面的 flag**，不得退化为全文词表匹配。
7. 版本漂移（≠ `2.3.0`）且前两层通过时只输出 advisory，不改变 exit code。

## AC 矩阵

| AC | 验收标准 | Story | 验证 |
|---|---|---|---|
| AC-1 | 第 1 层：缺必需 Flag / 子命令 → BLOCK + 诊断卡 | Story-1 | `capability-probe.test.js` T2 系列 |
| AC-2 | 第 2 层：未知 / 缺失 `schema_version` → 非 0 | Story-1 | `capability-probe.test.js` T3 系列 |
| AC-3 | 第 3 层：版本漂移仅 WARN | Story-1 | `capability-probe.test.js` T5 |
| AC-4 | `doctor` / `capabilities` 输出完整矩阵且恒 exit 0 | Story-2 | `formatMatrix` + doctor 用例 |
| AC-5 | 6 个 L0 命令在 BLOCK / UNKNOWN 时于不可逆动作前非 0 | Story-3 | `capability-gate-dispatch.test.js` |
| AC-6 | 成功门 stdout 不含矩阵 | Story-3 | 同文件 `require_success_is_quiet` |
| AC-7 | `check` / `pr` 无参先打印用法 | Story-3 | 同文件无参用例 |
| AC-8 | help 不可用 → UNKNOWN，诊断卡含 `scope=`（含 bash 5.3 变量展开回归） | Story-4 | 同文件 P0 用例 |
| AC-9 | 真实 `loopx 2.3.x` 下 BLOCK 能力全 PASS | Story-4 | `todo-managed-execution.test.js` 金丝雀（无 loopx 时 skip） |

## Scope

- **包含**：`lib/capability-probe.js`；`bin/loopx-flow` 的 `probe_loopx_capabilities` / `require_loopx_capabilities` / `assert_loopx_schema_version` / `read_loopx_json` / `dispatch_capability_scope`；`tests/unit/capability-probe.test.js`、`tests/unit/capability-gate-dispatch.test.js`、`tests/unit/helpers/capability-stub.js`；本胶囊 6 份文档。
- **不包含**：`pr-review --check-merge-readiness` 与 `issue-fix feasibility` 的 schema 白名单（见 `02-prd.md`「覆盖边界」）；LoopX 本体改动；版本 Pin；审查管线可靠性（已拆分到 #80 / ADR-0017）。

## Verification Plan

```bash
npm run typecheck && npm run lint && npm run build && npm run test
node --test tests/unit/capability-probe.test.js tests/unit/capability-gate-dispatch.test.js
```

## 依赖顺序

`Story-1`（探针核心）→ `Story-2`（矩阵投影）→ `Story-3`（dispatch 门）→ `Story-4`（负向与金丝雀）

---

## 交付后修订（Post-Delivery Amendment — Issue #84）

- **修订状态**：`Proposed`（Owner 重新 Gate1 之前不改变已冻结断言的效力）
- **关联**：Issue #84；取代 Draft PR #101 的方案；实现位于 `lib/capability-probe.js#extractSignature`
- **历史文本**：上方「断言不变量」第 6 条原文一字未改，本节仅追加新口径。

### 归属口径修订

原断言 6 要求 choices 绑定到「同一行内它前面的 flag」。实测 argparse 在 80 列终端会把
`--operation` 与 `{stop,resume}` 折到两行：

```text
usage: loopx goal-lifecycle [-h] --goal-id GOAL_ID --operation
                            {stop,resume} [--reason REASON]
```

按行归属时该 choices 无主，`probeCapability` 记为「`--operation` 缺少取值」，`merge` /
`review` 在真正调用 `gh pr merge` 之前被误阻断（Issue #84）。

新口径（自本修订起适用）：

1. choices 的归属单位是**同一 usage 段落**；段落以空行（含仅空白行）为界。
2. 段内仍归属它前面**最近的** Flag；跨空行不得回溯归属，不得退化为全文词表匹配。
3. 段落内 choices 之前没有 Flag 时保持无主，只进 `words`，与原行为一致。

### 验证

`tests/unit/capability-probe.test.js` 新增 4 条 Issue #84 用例：折行归属、跨空行不归属、
同段多 Flag 就近归属、异常输入不越界；既有 14 条用例（含 P2 false-pass 回归）保持全绿。

### Gate 影响

断言 6 属 `FROZEN & APPROVED` 内容，放宽归属边界严格讲需要 Owner 重新 Gate1。在重新
Gate1 之前本节保持 `Proposed`，不视为已批准契约。
