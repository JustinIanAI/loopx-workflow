# ADR-0034：AcceptableTree 分层验证与薄宿主 Review 适配器

- **状态**：Accepted
- **日期**：2026-12-11
- **关联**：ADR-0011（证据新鲜度）、ADR-0017（原生 pr-review 能力消费）、ADR-0026（复审治理）、ADR-0031（门禁收据投影）

## 背景

`loopx-flow` 的交付验证同时存在两套平行路径：一套是把机器生成的 `specs/**/proofs/cli-surface-proof.{json,md}` 提交进 Git 并在审查时读取 `HEAD` 内静态 JSON 的 VerifyTree L1；另一套是尝试用 `loopx pr-review` 的跨切面证据字段承担 L2。结果是：

- 每次刷新 Proof 都要新增提交，`HEAD` 漂移使同源缓存击穿，全仓 30%–50% 的提交是纯 Proof 刷写；
- 大仓四门禁每轮重复空跑 400s+，`hermetic-repo.js` 在大 diff 下因 stdin 管道死锁挂起 601s；
- 并发单测在共享真实工作树上交叉读写，约 1/3 概率出现 `callerRepoUnchanged=false` 竞态 Flake；
- `doctor` 冷启动固定税 12–15s，多 Agent 36 进程争抢系统调用。

## 决策

### D1 — AcceptableTree 统一分层验证模型

废除 VerifyTree L1（入库 Proof JSON）与 L2（剪枝原生字段）的双轨分裂，统一为 `lib/domain/acceptable-tree.js` 声明并求值的 `L0` / `L1-Quick` / `L1-Premerge` 三层确定性快退树（L2 模型审查仍由既有 `authentic-review.js` 承担，其准入由本树的聚合门禁把关）：

- 每个节点严格隔离 `checker`（校验脚本与参数，含自身 sha256）、`input_refs`（受检源码/配置/契约路径）、`output_refs`（运行时回执路径）。三者两两**严禁路径交集**，构造期即抛协议错误，从结构上杜绝“校验器改自己”“回执反向污染输入”的自证循环。
- 六态只读投影：`unverified | recorded | current | stale | failed | unavailable`。`checker + input_refs` 内容指纹未变时投影为 `current`（`0ms` 免跑），指纹漂移为 `stale`。
- 仅对 `stale` 节点自底向上执行：L0 静态结构化预检（`<0.5s`）→ L1-Quick 变更面聚焦单测（`<10s`）/ L1-Premerge 风险切片与收据核验（`<45s`）→ L2 模型审查。任一层失败一次性聚合全报并快退。

### D2 — 回执迁回运行时与 CI 实时验证

- `git rm` 删除受 Git 跟踪的 `specs/archive/verification-harness/proofs/cli-surface-proof.{json,md}`；本地回执只写 `.loopx/state/`（Git 忽略）。
- 保留 GitHub Actions Job 名 `Proof Freshness`（满足 `main` 分支保护 Required Status Contexts），内部改为在隔离 venv 安装锚定 `loopx==2.4.2` 后运行 `node scripts/prove-freshness.js --verify-live --output-dir "$RUNNER_TEMP/cli-surface-proof"`，对叶节点做严格裁决。
- `.gitignore` 增加 `specs/**/proofs/cli-surface-proof.*` 防回流守卫。

### D3 — `loopx-flow review` 回归薄宿主适配器 + 双模执行（Wave 1B 已落地）

引入 `--prepare` / `--submit` 一等宿主委派协议（`lib/review/host-delegation.js`）：两者均**零 LLM 子进程**。本地确定性装配（去噪、diff 索引、工作包物化、归一化、预检）目标 `<2s`；但**端到端**耗时取决于外部依赖，`--prepare` 需拉取 GitHub diff 与 LoopX 原生 packet，`--submit` 还需发布并 Readback，实测通常在 **5–30s** 区间，不承诺端到端 `<2s`。`--submit` 完成无损归一化、本地预检、原生 `check-result`、HEAD 零漂移、幂等 Upsert 发布与 Readback 二次校验。大 diff 由 `lib/review/bundled-runner.js` 按 AcceptableTree 表面拆 2–4 包并发（`Promise.all`），内置 `REVIEW_IDLE_TIMEOUT_MS=180000` 空闲看门狗与覆盖 `APPROVE` / `REQUEST_CHANGES` 的 `CHECK_RESULT_REJECTED` 低推理档（`low`）单轮微修回环。`lib/review/result-normalizer.js` 承担 `result_check` 无损类型归一化（数组→字符串、空容器清理、`verified` 缺 detail 降级），并在调用原生校验前给出精确的本地预检 key。`authentic-review.js` 收敛为 `<=600` 行薄编排器（当前 542 行），保留为无人值守/同步兜底执行路径；状态机/锁/收据/提示词/正文/缓存/模型子进程/分包并发/归一化全部下沉 `lib/review/*`，禁止第二套实现。

### D4 — 可靠性不变量继承（`#193@ef2316b`）

固化并保留 `#193@ef2316b` 已验证有效的可靠性内核：

- POSIX 单胜者防竞态：`tmp` 文件 + `linkSync` 原子发布 + `owner.lock.reclaim.lock` 独占回收，单一赢家取得阶段目录所有权（不使用 R2 的 `claim_id` 抢占版本）；
- 双轨防伪造：`isGitTrackedPath` 用 `git ls-files --error-unmatch` 校验**路径在 Git 索引内（只证明被跟踪，不校验内容语义）**，配合收据格式/HEAD/门禁一致性校验，防止伪造回执绕过证据核验；
- 跨进程总尝试/总时间上限（`REVIEW_MAX_TOTAL_ATTEMPTS` / `REVIEW_MAX_TOTAL_MS`）与剩余预算裁剪、按阶段完整可核验件 Salvage 及正文披露、跨 worktree 收据发现优先级（本地 scoped 优先）。

## 否决

- 不改名保留 Proof JSON：只要入库就会持续制造刷 Proof 提交与 HEAD 漂移，改名不解决根因。
- 保留两套并行验证树：双轨会产生互相矛盾的绿色，且维护两套证据拼装代码。
- 用模型当 Linter：确定性结构化字段失败应在 L0/L1 秒级快退，绝不消耗 L2 模型时间。

## 修订

- PRD：更新 `REQ-EVIDENCE-FRESH-1`（Proof 不入库，回执落运行时/CI 临时目录），补充 `REQ-REVIEW-1/2` 的前置准入语义。
- 设计：更新 §3（命令与需求）、§8（审查/证据新鲜度）、§10（失败矩阵）。
- 退役：`specs/archive/verification-harness/04-contract.md` 增补 ADR-0034 演进批注；入库 Proof JSON 产物作废。

## 不做什么

- 不改变 LoopX 上游 `pr-review` 协议与 `review_template` 五段结构。
- 不把 `--prepare` / `--submit` 做成模型入口：两者只做确定性准备、归一化与原生核验，评审结论必须来自宿主会话本身。
- 不引入 TTL 或账本式证据过期（沿用 ADR-0011 的内容指纹语义）。
