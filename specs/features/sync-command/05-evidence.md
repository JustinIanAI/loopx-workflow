# sync-command 验证证据（2026-12-09）

## 交付状态：Stage B 严格 Receipt 已生成

Gate1 已于 2026-12-09 落盘：`approve contract sync-command` exit 0，`gate verify contract sync-command` exit 0（GATE PASS）。契约状态已转为 `FROZEN & APPROVED`，user_gate 已写入。PR #135 的 Owner 授权评论绑定 `spec_commit=7680003ca989e502a87e191922051f487779e2cf`。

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

## Gate1 哈希口径与落盘结果

- Owner 授权评论：PR #135 的 2026-12-09 补发版，绑定新 HEAD `7680003ca989e502a87e191922051f487779e2cf`。
- 签署的 `contract_sha`：`be2f5f86b6057f3ba244789cd242c83e5283233641f72e2a081dcba0d6aebf88`。
- 签署的 `spec_commit`：`7680003ca989e502a87e191922051f487779e2cf`。
- 当前 `04-contract.md` 原始字节 SHA256：`5de19f87ba2d256498b643fec9ff2668980c2ffa9dbc0cae4f20d33d670a76af`；转为审批态后恰为上述 `be2f5f86…`。两个哈希的差异是 DRAFT/审批态字节口径，不是契约内容漂移。
- `approve contract sync-command` exit 0：契约状态行转为 `FROZEN & APPROVED`，user_gate 已写入，Goal registry 已更新 contract_revision 锁。
- `gate verify contract sync-command` exit 0：`[GATE PASS] 阶段 4 契约双重锚定核验通过`。

## 后续门禁

Gate1 落盘后重跑 `check sync-command`：四门禁通过，ingest 生成严格 Receipt 并绑定当前 HEAD。归档的 CLI Proof 与 `npm run prove:freshness` 只证明相应表面证据新鲜，不替代此 Receipt。

独立代码审阅可以检查冲突处理；正式 QA、审查准入与 Gate2 仍待当前 head 的严格 Receipt。未 Approve、未 Merge、未关闭 Issue #6。
