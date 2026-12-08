# sync-command 验证证据（2026-12-08）

## 交付状态：NOT_VERIFIED

本文件记录本地实测，不是 `ingest-to-loopx-quality.js` 生成的严格 Receipt。PR #135 只覆盖 GitHub #6 第 4 项，不关闭整个 Issue #6。正式 Gate1 尚未落盘，`check` 已实测 fail-closed；不得据本地测试结果宣称质量收据或正式 QA 已通过。

## 被测版本与冲突处理

- 原 PR head：`5f1171a8bdce07236c55cfed6f6ee15e69be3d82`。
- 同步的 main：`6ae93c64fa64100646930ac24d8cd09d28ebab53`。
- 合并提交：`af48fd45a0d14d35cce09e27e813f2a77d2e3146`。
- 四门禁被测源树：`7e76706dcaefb02880839461f501fe5e801ddbf9`，与该合并提交的 `HEAD^{tree}` 完全一致。通过 `createHermeticRepo()` 创建独立仓库，将已解冲突的源树固化为测试快照；测试 remote、HOME、控制面与运行态均隔离，结束后沙箱已删除。
- 冲突处理保留 `sync` 入口及主干的 `integrate configure`，设计/PRD 同时保留两侧命令契约；没有修改同步业务算法、共享 registry 路径层或 Gate 实现。Proof 由官方工具重生，不手工拼接冲突中的指纹。
- 后续提交仅更新本证据与派生 Proof；下列全量结果绑定上述源树，不冒充后续文档提交的 HEAD Receipt。

## 前置检查与四大门禁

环境修复：`loopx workflow-skills --install && loopx slash-commands --install`，exit 0；重跑 `./scripts/preflight-check.sh`，exit 0，6/6 检查通过。环境为 Node 22.23.1 / LoopX 2.3.0。

实际执行：`npm ci && npm run typecheck && npm run lint && npm run build && npm run test`，exit 0。

| 门禁 | Exit | 实测结果 |
| --- | --- | --- |
| `npm run typecheck` | 0 | TypeScript 静态核验通过 |
| `npm run lint` | 0 | 5/5 静态检查通过 |
| `npm run build` | 0 | 可执行入口与构建检查通过 |
| `npm run test` | 0 | 846 tests，846 pass，0 fail，0 skipped，46 suites |

定向复验：`node --test --test-concurrency=1 tests/unit/todo-managed-execution.test.js tests/unit/adr-0030-m1-contract-gate1.test.js`，exit 0，9/9 通过。

诊断轮次不计作最终通过：未提交合并树的首轮全量为 836 pass / 4 fail / 6 skipped，4 项失败由受管 Todo 的写范围守卫发现未提交主干改动引起；没有修改守卫或减少测试。首次沙箱驱动继承了不应全局注入的 registry 环境变量，导致一项 canonical registry 反例，已中止该诊断轮次、销毁沙箱，并移除驱动层全局注入后从头完成上表全量验证。

Real-vs-Mock：门面与本地 Git 子进程实际运行；真实 LoopX Canary 使用隔离 registry/runtime；GitHub 网络与负向故障边界仍由既有替身覆盖，不把替身结果外推为真实网络验证。

## Gate1 哈希口径与实际阻断

- Owner 最新授权：PR #135 的 `issuecomment-7338946120`，作者 `JustinIanAI`，时间 `2026-12-02T08:03:19Z`。
- 签署的 `contract_sha`：`be2f5f86b6057f3ba244789cd242c83e5283233641f72e2a081dcba0d6aebf88`。
- 签署的 `spec_commit`：`5f1171a8bdce07236c55cfed6f6ee15e69be3d82`，仍为合并提交祖先。
- 当前 `04-contract.md` 原始字节 SHA256：`5de19f87ba2d256498b643fec9ff2668980c2ffa9dbc0cae4f20d33d670a76af`，本轮未改变任何字节。
- 按 `cmd_approve` 的既有准备逻辑，仅将状态行转换为 `FROZEN & APPROVED` 后的 SHA256 恰为上述 `be2f5f86…`。两个哈希的差异是 DRAFT/审批态字节口径，不是本轮契约内容漂移；本轮没有写入审批态字节或授权记录。
- 可读取的既有 `sync-command-goal` 已启用严格 change-quality 资格，但没有 `progress_review.contract_revision` 锁；契约仍为 `DRAFT (Reapproval Required)`。

在合并提交的干净工作区，显式指定既有项目 registry 执行 `./bin/loopx-flow --registry <existing-project-registry> check sync-command`：exit 1。Goal 资格前置通过，随后 `gate verify contract` 返回“阶段 4 契约未冻结或未批准”，`check` 在四门禁/ingest/Receipt 写入之前停止；未创建替代 Goal、影子 registry 或伪造通过状态。

契约正文无需因本次同步 main 而修改。若在当前新 head 直接执行正式批准，旧评论的 `spec_commit` 不等于当前 HEAD；须由 Owner 核对新准备材料并完成当前提交的授权及正式 `approve contract`。本次没有代签或执行正式批准。

## 后续门禁

Owner 完成 Gate1 落盘后，在干净、已发布的最终 head 重新执行 `gate verify contract`、`check`，由 ingest 生成严格 Receipt 并重写本文件；任何新提交都须重新核对收据 head。归档的 CLI Proof 与 `npm run prove:freshness` 只证明相应表面证据新鲜，不替代此 Receipt。

独立代码审阅可以检查冲突处理；正式 QA、审查准入与 Gate2 仍待当前 head 的严格 Receipt。未 Approve、未 Merge、未关闭 Issue #6。
