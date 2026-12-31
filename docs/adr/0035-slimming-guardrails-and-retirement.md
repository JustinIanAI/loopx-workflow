# ADR-0035：精简硬化护栏、ADR 生命周期收敛与三条退役边界

- **状态**：Accepted
- **日期**：2026-12-14

## 背景

生产代码面（`lib/**` + `bin/loopx-flow` + `scripts/**`，按 `scripts/bench-baseline.mjs` 同口径统计）在基线提交 `2211723` 上为 32,457 行。要把它降到约一半，必须先解决三个结构性风险，否则重构只会把旧轨换成新轨：

1. **缺防回胖棘轮**：没有机械预算时，每个 PR 都能以“先兼容”为名把旧实现留在原地，行数只增不减。仓库现有 `bench-baseline.mjs` 只做度量，不阻断。
2. **ADR 热读成本过高**：`docs/adr/` 现有 33 份已落库 ADR，加上本 ADR 共 34 份；`docs/adr/README.md` 是一张全量平表，`docs-static-check.js`、`lib/infra/acceptance-rules.js` 与 `lib/workflows/doctor.js` 都默认“扁平目录 + 只有 Accepted/Superseded”。没有终态收敛，精简后仍要每次全量阅读。
3. **三条历史轨已具备退役条件，却仍与主路径并存**：
   - `scripts/prove-freshness.js`（649 行）仍保留“读取入库 Proof”的 legacy 分支，而 ADR-0034 D2 已退役入库 Proof，只保留 `--verify-live`；
   - `scripts/fast-fix-push.sh`（182 行）仍自带一套“建分支 + `git add -A` + push + `gh pr create`”，与 `loopx-flow issue --execute` + `loopx-flow pr create --issue` 的受控路径重复；
   - `review --async/--status/--resume` 及 `lib/workflows/review-job.js`（273 行）、`lib/review/job-handle.js`（97 行）实现 ADR-0028 的后台作业，而 ADR-0034 D3 已提供宿主委派 `review --prepare/--submit` 与同步 `review` 兜底。三条轨长期并存会持续制造契约漂移与测试抖动。

此外，`tests/unit/helpers/verification-harness-helper.js` 的 `buildSourceTemplate()` 从活动工作树 `fastCopyDir` 后再 `git add -A && git commit`，并发测试或脏工作树都会让快照抖动；这是 harness 并发假失败的根因之一。

## 决策

### D1 Wave 0 先上 L0 防回胖护栏，新增代码预算 ≤500L

在完成任何删除或合并之前，先把“不能变胖”变成机械事实：

1. **`slimming-baseline.json` 单调递减棘轮**：记录 L0 生产面的逐模块行数与 AST 函数计数。任一模块的计数高于基线即 L0 失败；降低后自动写回新基线。统计口径固定为 `lib/**` + `bin/loopx-flow` + `scripts/**` 的代码行（去掉纯空行与纯注释行）与 AST 顶层/函数节点数，避免用 `wc -l` 一把尺子误判。
2. **严禁按行数硬切文件（`never split by line count`）**：行数只是预算，不是拆分指令。任何拆分必须按职责边界与调用关系完成，并在 PR 里用差分测试证明行为不变。
3. **`// shortcut:` 触发器 L0 检查**：任何临时兼容/新旧双轨必须写成 `// shortcut: <reason>; target=ADR-NNNN; remove-by=Wave-N`。L0 检查要求 `target` 与 `remove-by` 都存在；超过 `remove-by` 所在波次仍存在即失败。禁止用无到期日的 TODO 长期保留旧轨。
4. **worktree/分支泄漏守卫**：L0 只使用本地 Git 事实（已合入 base 的本地分支、未注册或指向已删除分支的 worktree、超过保留期的 `loopx-workbench/*` 分支）。命中即报告并阻断 `verify` 的严格模式；远端 squash-merged 判定留给 `doctor` 的非阻断告警，避免把 GitHub API 引入 L0 预算。
5. **harness 并发抖动根治**：`verification-harness-helper.js` 的源码快照改为 `git archive HEAD` 解包到全新临时目录，不再从活动工作树复制；计时与门禁脚本统一使用 `set -euo pipefail`（shell）或显式的子进程退出码传播（Node），让管道中任一失败都能让计时/门禁红掉。
6. Wave 0 新增的护栏代码总量（含测试）≤500 行；护栏本身也受同一棘轮约束。

### D2 ADR 生命周期收敛：34 → ≤12 热读，提前在 Wave 0 落地

1. 新增终态 **`Absorbed`**，与 `Superseded` 并列：`Absorbed` 表示“结论已被某份 Active ADR 完整吸收，不再作为独立决策面阅读”；`Superseded` 表示“被后续 ADR 明确取代”。
2. 归档目录固定为 `docs/adr/archive/`。归档 ADR 保留原文与日期，只在状态行改为 `Absorbed by ADR-NNNN` 或 `Superseded by ADR-NNNN`。
3. `docs/adr/README.md` 拆为两段：**Active 热读索引（≤12 份）** 与 **Archive 索引**。Active 索引是默认阅读面；Archive 索引只用于追溯。
4. 机械检查同步升级：
   - `scripts/docs-static-check.js`：`ADR_STATUS` 接受 `Absorbed`；归档的 `Absorbed`/`Superseded` 不再要求 `adr-accepted` 评论；`ADR-NNNN` 引用完整性同时扫描 `docs/adr/` 与 `docs/adr/archive/`。
   - `lib/infra/acceptance-rules.js`：ADR 索引双向校验覆盖 archive；引用完整性把 archive 中的编号视为存在。
   - `lib/workflows/doctor.js`：`Absorbed` 与 `Accepted`/`Superseded` 一样视为 settled，不再报“状态漂移”。
5. **Active 热读名单（11 份）**：`0001`、`0008`、`0010`、`0013`、`0020`、`0021`、`0022`、`0026`、`0030`、`0034`、`0035`。
6. **归档名单（23 份）**：20 份 `Absorbed` + 3 份 `Superseded`。`0033` 是保留空号，不建文件、不进入索引。
   - `Absorbed`（20 份，括号内为吸收它的 Active ADR）：`0002`（0030）、`0003`（0010）、`0004`（0022）、`0005`（0022）、`0006`（0001）、`0007`（0010）、`0009`（0020）、`0011`（0034）、`0012`（0030）、`0014`（0010）、`0015`（0030）、`0017`（0013）、`0019`（0020）、`0023`（0010）、`0024`（0010）、`0025`（0020）、`0027`（0008）、`0029`（0034）、`0031`（0013）、`0032`（0008）。
   - `Superseded`（3 份）：`0016`（由 ADR-0030 取代，Wave 0 归档）、`0018`（由 ADR-0019 取代，Wave 0 归档；最终锚点 0020）、`0028`（由 ADR-0035 取代，**Wave 3 退役 `--async` 时归档**）。
7. **波次边界**：Wave 0 只归档 20 份 `Absorbed` 与 `0016`/`0018`；`0028` 在 `--async` 仍可用期间保持 Accepted，使 Active 数为 12（仍满足 ≤12）。Wave 3 删除异步轨后，`0028` 改为 `Superseded by ADR-0035` 并归档，Active 稳定为 11。这样既不在功能仍存在时提前“判死”决策，也不突破热读上限。

### D3 三条明确退役边界（`delete-first`）

#### D3.1 `prove:freshness` legacy 无入库 Proof 分支退役（Wave 2）

- **保留**：`node scripts/prove-freshness.js --verify-live --output-dir <dir>`。它是 ADR-0034 D2 之后唯一合法的实证路径，继续对同一 head 的叶节点做只读裁决。
- **退役**：不带 `--verify-live` 的 legacy 入口（读取 `HEAD` 中已不存在的 `cli-surface-proof.json`）。退役后该调用 fail-closed，退出码 2，并打印改用 `--verify-live` 的修复指令。
- **命令面**：`npm run prove:freshness` 改为等价于 `--verify-live`；未显式给 `--output-dir` 时落到 `$LOOPX_TMP_DIR/cli-surface-proof`（不写入 Git）。退出码语义不变：`0` 实证通过、`1` stale/dirty、`2` indeterminate/fail-closed。
- **对外边界**：不再接受“读取入库 Proof”这一输入；仓库中不得再出现被 Git 跟踪的 `cli-surface-proof.{json,md}`。

#### D3.2 `scripts/fast-fix-push.sh` 退役（Wave 1）

- **核查事实**：脚本只做四件事（建 `fast-fix/issue-<id>-<epoch>` 分支、`git add -A` 后提交、push、`gh pr create`）。它不直推 `main`，但复制了受控路径的参数组装，且 `git add -A` 与运行时目录排除是另一套需要长期维护的安全断言。
- **替代路径**：`loopx-flow issue <id> --execute`（受管 Goal/Todo/Lease 与路由） + `loopx-flow pr create --issue <id>`（4-Part 正文与六问）。替代路径不绕过 Gate2，也不改变 `REQ-ISSUE-PIPELINE-1` 的 `R0/R1/R2` 分级与 Receipt 语义。
- **退役条件**：Issue 的 R0/R1/R2 三条路径都能只经 `loopx-flow` 完成；`tests/unit/fastpath-protection.test.js` 改为断言“旧脚本不存在”；PRD/设计/技能指令中的所有 `fast-fix-push.sh` 引用改为 `loopx-flow issue` / `loopx-flow pr`。
- **时间点**：Wave 1。删除后由 `// shortcut:`/退役路径守卫阻止同名脚本回流。

#### D3.3 `--async` 审查轨退役（Wave 3）

- **核查事实**：`review --async/--status/--resume` 在 `lib/workflows/review.js` 中解析并分派；`lib/workflows/review-job.js` 负责句柄与 worker；`lib/review/job-handle.js` 负责句柄 schema 与 exit 兜底；`tests/unit/review-async-executor.test.js` 覆盖其契约；ADR-0028 与 `REQ-REVIEW-5` 是其规格来源。
- **替代关系**：长审查由原生宿主委派 `review --prepare` / `review --submit`（ADR-0034 D3，`REQ-REVIEW-6`）承担；短审查继续走同步 `review`。容器/CI 场景本来就是“把审查当 CI job”，不需要仓库自建 detached worker。
- **退役条件**：宿主委派路径覆盖“异步 + 可续跑 + 状态查询”的全部现存用途；`--status/--resume` 无外部消费者；CI 与技能文档不再引用 `.loopx/jobs/` 句柄；ADR-0028 归档为 `Superseded by ADR-0035`。
- **零退化保障**：删除前后必须通过原生 `loopx pr-review` 契约黄金测试与差分测试——packet 获取、`--check-result` 调用参数、`pull_request_review_result_v1` 归一化、失败退出码与五段式发布行为逐项一致；Real-CLI Canary 必须实际执行原生命令，不允许只跑 mock。
- **时间点**：Wave 3。删除后 `--async/--status/--resume` 以退出码 2 明确引导到 `--prepare/--submit` 或同步 `review`。

### D4 Never Cut 与分阶段硬目标

1. **Never Cut（100% 零退化）**：外部功能与命令面语义、原生 `loopx` 调用契约、运行速度（墙钟基准不退化）、安全红线与既有安全断言（Gate1/Gate2 授权、Receipt、写范围守卫、fail-closed、运行时目录隔离）。
2. **最终目标**：生产代码 ≤16,330 行（相对基线 32,457 行约 -50%）。
3. **中期 Gate**：Wave 0–3 结束 ≤23,000 行（约 -30%），作为强制复核点。只有安全与速度均零退化，才决定是否进入 Wave 4–6。
4. **切片边界**：Wave 3 的 C1 / C2 / C3 拆为 3 个独立 Slice PR，各自独立 Gate2，不合并成一个大 PR。
5. **每个 Slice PR 的验收铁律**：`deletions > insertions`；四门禁（typecheck / lint / build / test）全绿；Real-CLI Canary；墙钟基准不退化；原生 `review` 通过；独立 Gate 2 签字。

## 否决

- **否决“边重构边加护栏”**：护栏如果晚于删除落地，旧轨会先以“兼容”名义固化，之后再拆成本更高。
- **否决按行数硬切文件**：把 1,000 行文件拆成两个 500 行文件不减少任何理解成本，只会制造跨文件耦合；行数只作预算与棘轮。
- **否决保留 `--async` 作为永久第二轨**：宿主委派已经覆盖长审查，二者并存会让完成判据与状态机长期分裂。
- **否决直接删除 `fast-fix-push.sh` 而不先迁移消费者**：Issue 修复路径必须先证明可只经 `loopx-flow` 完成，否则会破坏 R0–R2 交付。
- **否决一次性把 34 份 ADR 全归档**：`0028` 在 `--async` 退役前仍是现行决策，提前归档会让文档与现实相反。
- **否决用 `Absorbed` 逃避修订**：吸收必须给出明确的 Active 目标编号；没有目标的 ADR 只能保持 Active 或走正常的 Superseded 流程。

## 修订

- **PRD**（`docs/prd/loopx-workflow.md`）：
  - 新增 `REQ-SLIMMING-1`（预算、棘轮、`// shortcut:`、worktree/分支守卫、分阶段目标与切片验收）；
  - 新增 `REQ-ADR-LIFECYCLE-1`（`Absorbed`、`docs/adr/archive/`、Active ≤12、检查器同时扫描 archive、Active/Archive 名单）；
  - 新增 `REQ-SHORTCUT-1`（`// shortcut:` 的格式、目标与到期波次，以及 L0 阻断）；
  - 修订 `REQ-EVIDENCE-FRESH-1`：明确 `prove:freshness` 只保留 `--verify-live`，legacy 无入库 Proof 分支在 Wave 2 退役；
  - 修订 `REQ-ISSUE-PIPELINE-1`：明确 `fast-fix-push.sh` 在 Wave 1 退役并由 `loopx-flow issue` + `loopx-flow pr create --issue` 替代；
  - 修订 `REQ-REVIEW-5`：标注 `--async/--status/--resume` 为 Wave 3 退役目标，替代为 `--prepare/--submit` 与同步 `review`。
- **设计**（`docs/design/loopx-workflow-design.md`）：
  - 新增 §13「精简与硬化护栏」，记录棘轮、shortcut、worktree/分支守卫、ADR 归档与三条退役边界；
  - §8.2 增补 `prove:freshness` legacy 退役后的命令面与退出码；
  - §8.4 增补 `--async` 的退役计划与零退化黄金测试要求。
- **退役**：ADR-0028 在 Wave 3 改为 `Superseded by ADR-0035`；`scripts/fast-fix-push.sh` 在 Wave 1 删除；`prove-freshness` legacy 模式在 Wave 2 删除；Wave 1 同步将剩余 8 个冗余 Shell/shim 编排脚本（`lib/paths.sh`、`scripts/setup-branch-protection.sh`、`scripts/branch-protection.js`、`scripts/preflight-check.sh`、`scripts/workflow-init.sh`、`scripts/loopx-skill-readiness.js`、`scripts/run-ocr-audit.sh`、`skills/open-code-review/tools/run-ocr.sh`）收敛至进程内 Node 模块（`lib/workflows/{branch-protection,preflight,init-scaffold,ocr}.js`）与 `loopx-flow branch-protection` / `init --link-global-skills` CLI，并由 `l0-ratchet` 禁止回流。

## 不做什么

- 不在本 ADR 中承诺 Wave 4–6 的具体范围；是否进入由中期 Gate 复核决定。
- 不新增任何外部产品功能，不改变 Gate1/Gate2 的授权主体与签名方式。
- 不在本 ADR 的 Spec Anchor 阶段移动任何 ADR 文件：归档与检查器升级是 Gate 1 通过后的 Wave 0 实现。
- 不把 `slimming-baseline.json` 当作质量收据或第二状态源；它只是 L0 预算基线。
