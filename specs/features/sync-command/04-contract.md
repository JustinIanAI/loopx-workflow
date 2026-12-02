# sync-command 契约

- **Contract-Status**: DRAFT (Reapproval Required)
- 历史授权保留：Owner 的 gate=1 绑定 `c221adc0028a9f8671ad230c2861d4f454c0b304` / `d80a1e64e97730f058ecf867b50d92332d0d1ba21671d2858beadd4e42676fb6`；`7ae9c19` 落盘旧审批。本次新修订未获授权，不清除旧评论或 user_gate。
- 引用：REQ-FACADE-1、REQ-FACADE-2、REQ-FAILCLOSED-1、REQ-CONTRACT-LOCK-1；ADR-0003、ADR-0007、ADR-0009、ADR-0024、ADR-0027。

## 2026-12-01 修订：linked worktree registry 对齐主干（待 Owner 重签）

本胶囊原 AC-4 / T4 断言「linked worktree 缺本地 registry 即 exit 1」，那是 Gate1 签署（2026-12-01T06:30Z）时的正确行为。此后 `REQ-CONTRACT-LOCK-1` 与 [ADR-0027](../../../docs/adr/0027-canonical-project-registry-for-linked-worktrees.md)（决策 2/5）已随 PR #134 于 2026-12-01T07:12Z 合入 `main`，把 registry 求值固化为四级顺序，并点名 linked worktree 使用 canonical 主 checkout 的项目 registry、canonical 缺失才 fail-closed。主干产品需求晚于签署时间，故本契约随之修订：`sync` 与其它命令同源，不设例外。

- linked worktree 绑定 canonical 主 checkout 的 `<main>/.loopx/registry.json`；
- canonical registry 存在 → 正常同步，argv 必须带 `--registry <main>/.loopx/registry.json`，不得在 worktree 内生成 `.loopx/registry.json` 影子，不得 bootstrap；
- canonical registry 缺失 → exit 1，零 `sync-global`、零 `bootstrap`，不新建任何 registry（含 worktree 影子与全局）；
- 显式 `--registry` / `LOOPX_REGISTRY` 仍最优先；普通非 linked 仓库保持 ADR-0024 运行时回退。

## 拟冻结 TypeScript 签名与断言不变量

以下为 CLI 行为规格类型，实施仍为 Bash，不新增运行时 TypeScript 模块。

```ts
type SyncOptions = Readonly<{ goalId?: string }>;
type SyncExitCode = 0 | 1 | 2;
interface SyncCommandContract {
  parse(argv: readonly string[]): SyncOptions; // 参数错误映射 exit 2
  execute(options: SyncOptions): SyncExitCode;
}
```

不变量：无 goalId 时不发送 --goal-id；显式值以单个 argv 元素传递；不自行验证 Goal 存在性；只同步所选 registry；cmd_sync 验证原生 JSON 的 ok、skipped、synced_goal_ids，skipped=true 明确“未执行同步”并 exit 1、不重试；synced_goal_ids 必须为无重复且元素为非空白字符串的数组；无参允许空数组；指定 Goal 的非 skipped 结果必须包含请求 ID（精确匹配）。仅 stdout 参与 JSON 解析，stderr 原样保留；带警告的成功或 skipped 也使用同一判定。实际同步成功才 exit 0。最多三次同步尝试，失败间等待 1 秒；耗尽失败 exit 1。错误参数在任何原生调用之前退出。无新 schema、审批、Goal、租约或生命周期副作用。

## Scope / 文件清单

| 文件 | 实施时改动 |
| --- | --- |
| `bin/loopx-flow` | usage、cmd_sync、sync 路由；解析成功后检查 loopx、调用 wf_require_registry，在 cmd_sync 内调用 run_loopx 并判定原生结果；仅非 skipped 成功打印完成 |
| `tests/unit/sync-command.test.js`（新增） | 真实入口的隔离行为测试，argv 与尝试次数断言，复用 m0-sandbox 模式 |
| `tests/unit/sync-command-environments.test.js`（新增） | Mock/真实 LoopX、linked worktree/非 Git、全部/指定 Goal 目标内容与指纹 |
| `skills/code-review/scripts/authentic-review.js` | 既有诊断仅显示实际 HTTP 429/503 状态码，不改变重试策略 |
| `tests/unit/authentic-review-pipeline.test.js`、`tests/unit/respond-report.test.js` | 既有日志夹具成功时捕获输出，失败保留完整诊断 |
| `tests/unit/review-pipeline-throttle.test.js` | 429/503 注入断言与新增 503 测试的 repo/sandbox 清理 |
| `tests/unit/native-dispatch.test.js` | 缺 Goal 子场景隔离至 clean Git 夹具，保留原失败断言 |
| `skills/verification-harness/features/cli-surface.md` | sync 结果边界与反例维护说明 |
| `specs/archive/verification-harness/proofs/cli-surface-proof.json`、同目录 `.md` | 按官方 prove-cli-surface 重新生成，匹配新增源码范围 |
| `README.md` | 新入口示例、失败及重跑指引 |
| `docs/prd/loopx-workflow.md` | REQ-FACADE-1 命令表加入 sync，REQ-FAILCLOSED-1 明确新入口同等失败语义 |
| `docs/design/loopx-workflow-design.md` | 命令表、依赖、输出及失败矩阵与追溯 |
| `specs/features/sync-command/*` | 授权状态、实际证据；05-evidence 的实施结果由 ingest 生成 |

不修改 lib/paths.sh、原生 LoopX、feature/approve/merge 的现有调用，不开放 --replace-state/--dry-run，不处理 Issue #6 其他条目。共享 sync_global_required 保持不变（feature/approve 仍复用它）；cmd_sync 独立处理原生结果与相同的有界重试，不复制同步算法。本入口只给完成摘要或完整失败/跳过诊断，不承诺转发成功 JSON。

## 参数与错误边界

- `sync`：同步显式/环境/本仓所选 registry 的全部 Goal，不推断当前 feature。
- `sync --goal-id <gid>`：仅接受一次分离形式；非空、非全空白、不得以 `-` 开头。其他合法字符串整体传递，存在性由 LoopX 裁决。
- 独立 `sync --help` 或 `sync -h`：exit 0，不要求 registry/loopx，不调用底层。与其他参数混用视为错误。
- 缺值、空值、重复 --goal-id、未知参数（含 --goal-id=...）、位置参数、多余参数：stderr 给原因和 usage，exit 2，不同步。
- 缺 loopx、非 Git 目录、显式 registry 不存在、linked worktree 的 canonical registry 缺失：exit 1，无同步或 bootstrap。registry 求值遵循 REQ-CONTRACT-LOCK-1 的四级顺序（ADR-0024 / ADR-0027）：① 显式 `--registry` / `LOOPX_REGISTRY` 最优先（路径不存在即非 0，不再回退）；② linked worktree 绑定 canonical 主 checkout 的 `<main>/.loopx/registry.json`，与其它命令同源，`sync` 不允许存在例外，canonical 存在即正常同步、缺失直接 fail-closed；③ 本地 `.loopx/registry.json`；④ 非 linked worktree 本地缺失时保留 ADR-0024 原生运行时回退，回退不可用则 exit 1。
- `--registry <path>` / LOOPX_REGISTRY 遵循已有优先级，经 run_loopx 数组传递；含空格路径保持一个参数。
- 原生 skipped=true：exit 1，stderr 明确未执行同步并保留原生原因，无完成摘要，不重试、不回滚。
- 原生 exit 0 但结果无效（含 ok=false、非数组目标列表、非字符串/空白 ID、重复 ID，或指定 Goal 未出现在列表）：按失败处理；不允许空输出假成功。
- 持续失败（含未知 Goal、锁或路由冲突）：cmd_sync 最多三次尝试后 FAIL-CLOSED，保留各次输出，exit 1；不打印完成。给 `loopx-flow [--registry <path>] sync [--goal-id <gid>]` 重跑说明。不能把 source/global 文件已部分变化解释为未发生副作用，不回滚原生写入。

## AC 矩阵 / Acceptance Criteria

| Story | AC | 可观察结果 | Test |
| --- | --- | --- | --- |
| Story-1 | AC-1 | 无参仅调用 sync-global，不猜测 Goal | T1 |
| Story-1 | AC-2 | 显式 Goal 与 registry argv 精确且不拆空格 | T2 |
| Story-1 | AC-3 | 错参 exit 2，零底层调用，help exit 0 | T3 |
| Story-1 | AC-4 | 缺 CLI、无可解析 registry、linked worktree 的 canonical registry 缺失、非 Git：exit 1，零同步，无 bootstrap；linked worktree 绑定 canonical 主 registry（REQ-CONTRACT-LOCK-1 / ADR-0027），canonical 存在则正常同步且不产生 worktree 影子 registry；普通非 linked 仓库默认解析沿用 ADR-0024 | T4 |
| Story-1 | AC-5 | 首败后成功 exit 0；连续三败 exit 1，保留诊断，无成功提示 | T5 |
| Story-1 | AC-6 | 文档、usage 一致，生命周期/审批旧流程回归通过 | T6 |
| Story-1 | AC-7 | 默认/CLI/环境指定全局源及其他原生 skipped：exit 1，明确未同步和原因，无完成摘要，仅一次调用；无效列表或指定 Goal 缺失不得假成功，警告不污染 JSON | T7 |
| Story-1 | AC-8 | 隔离真实 LoopX：全部/指定 Goal 同步，核对目标 ID、state_file、project_id、source_registry 与源/宿主指纹 | T8 |

## Verification Plan

- T1：隔离 Git 仓库中运行真实 bin/loopx-flow，在 feature 与普通分支分别无参执行；记录 mock loopx argv，断言无 Goal 及无额外控制命令。
- T2：指定 Goal、带空格 registry、LOOPX_REGISTRY、显式覆盖环境；逐元素比较 argv。使用 helper 的唯一临时目录并 finally 清理，隔离 HOME/global registry，验证宿主指纹未改。
- T3：缺值、空/全空白值、后接 flag、重复（相同/不同值）、未知/多余/位置参数/等号形式、help 混用的参数矩阵；独立 -h/--help 在无 registry/loopx 时通过。错误所有 mock 调用为零。
- T4：无 loopx 的受控 PATH；普通 Git 仓库清空 LOOPX_REGISTRY 且本地/运行时 registry 不存在；仓库外非 Git 目录：断言 exit 1、零 sync-global/零 bootstrap、无新 registry，主仓/目标不变。真实 `git worktree add` 创建附属 worktree 且不设显式路径，按 ADR-0027 分两支：(a) canonical `<main>/.loopx/registry.json` 存在 → exit 0，`sync-global` 恰好一次且 argv 的 `--registry` 指向主仓 `.loopx/registry.json`，零 `bootstrap`，worktree 内不生成 `.loopx/registry.json` 影子，主 registry 与宿主 global 指纹不变（Real 分支另核对目标内容的 Goal ID / `state_file` / `project_id` / `source_registry`）；(b) canonical registry 缺失 → exit 1、零 `sync-global`/零 `bootstrap`，worktree 与主仓都不新建 registry，Real 分支核对全局目标零写入。依据 REQ-CONTRACT-LOCK-1 与 ADR-0027 决策 2/5：本胶囊原「linked worktree 必须 exit 1」的断言已被 2026-12-01 合入 `main` 的主干需求取代，`sync` 不保留例外。
- T5：mock 跨进程记录尝试：首败后二次成功、第三次成功、三次全败；诊断含最后输出，最终失败无完成摘要。不把底层 exit 7 承诺为门面 exit 7，门面统一 exit 1。
- T6：既有 fail-closed-remediation / merge-compensation / workflow / path 隔离测试 + 全量 `npm run typecheck && npm run lint && npm run build && npm run test`。仅有 mock 通过不能声称真实跨 registry 验证；真实 canary 若执行须用隔离 HOME/registry 并清理，不能碰宿主全局 registry。

- T7：原生 skipped、默认/显式全局源、畸形/拒绝 JSON、无效目标列表及指定 Goal 缺失；stdout 成功/skip JSON 伴 stderr 警告，后者严格一次调用；Mock 精确计数与原因断言，Real 核对目标内容未变。
- T8：真实 LoopX 2.3.x，隔离 HOME、runtime、registry；bootstrap 两个 Goal 后清空沙箱目标，分别同步全部/单个 Goal 并读取实际目标内容；未安装 CLI 时显式 SKIP，不等同已验证。

## Dependency Order / 任务图

本次按用户明确授权修复、测试、提交并推送新规格 → 在 PR head clean worktree 执行 --prepare → Owner 审阅新 contract_sha/spec_commit 并确认 → 正式 Gate1 / gate verify → 新 HEAD 严格 Receipt / 审查 → Gate2。旧授权仅覆盖旧版本。
