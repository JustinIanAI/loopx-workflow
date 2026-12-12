# Changelog

本文件记录 LoopX 应用编排层的对外交付。格式参考 Keep a Changelog，版本号遵循语义化版本。

## [1.0.0] - 2026-12-12

V1.0.0 是 LoopX 应用编排层的首个正式版本：纯 Node L0 编排引擎取代全部 Shell 工作流，审查与门禁改为投影同一 HEAD 的收据，`AcceptableTree` 分层验证与薄宿主 Review 适配器落地，版本号统一为 `1.0.0`。

### 架构

- 纯 Node L0 编排引擎落地，Shell 工作流全面退役；`bin/loopx-flow` 统一走 `lib/workflows/*`，`lib/cli.js`、`lib/paths.sh` 不再回归（#189）。
- `ADR-0034` 架构落地：退役 Git 入库的 `cli-surface-proof.{json,md}`，改由 CI `Proof Freshness` 现场验证；新增纯函数 `lib/domain/acceptable-tree.js` 的 `AcceptableTree` L0/L1 门禁与同 HEAD 门禁收据缓存；`check` 并行执行 typecheck/lint/build 并短路 test；`doctor` 热路径通过指纹缓存降到 1.5s 以内（#194）。
- 薄宿主 Review 适配器 `--prepare / --submit` 与双模式 L2 落地；`authentic-review.js` 由约 3600 行拆到 542 行，状态/锁/抢救/prompt/body/cache/模型子进程/packet 下沉 `lib/review/*`，`module.exports` 保持 100% 向后兼容；补齐 submit 读回、远端 HEAD fail-closed、normalizer 与 LoopX 2.4.2 对齐等 4 项可靠性加固（#196）。

### 性能

- 单测提速与并发分桶基建：静态只读分发器与 sidecar、APFS copy-on-write 沙箱、内容指纹 sidecar、按 AcceptableTree surface 选择单测（`--tier quick --from-git-diff`）、`verification-harness` 与其余单测并行分桶（#190）。

### 修复

- `gh.js` 分支名回落快照补全 `number,url`，解除 Gate1 「没有可读的 PR」误阻断（#195）。
- `pr create` 读回既有 open PR 并幂等返回 0；`release-approve` 按 PR diff 推断 `adr-accepted:` 行，不再强制要求 `loopx-impact` marker（#191）。
- `loopx-review-findings` 解析加固：字符串感知的花括号边界扫描、重复键（含 `\uXXXX` 等价与嵌套）fail-closed、注释定界符编码与回写自校验（#192）。
- 能力探针 `choices` 归属改为「同一 usage 段落」，修复 80 列折行 help 导致的误判（Closes #84，#197）。
- `feature-closeout` 与 `status --next` 共享 `isTodoTerminal` 谓词，统一 Todo 终态口径并去除共享文档漂移（#199）。
- 测试 Hermetic 隔离收口：runner 子进程注入临时 `HOME / LOOPX_REGISTRY / LOOPX_RUNTIME_ROOT / LOOPX_TMP_DIR`，根治 `gates-hardening.test.js` 沙箱化 flake（#198）。

### 治理

- `ADR-0027`（linked worktree 绑定 canonical 项目 registry）状态置为 `Accepted`，随本版本发版 PR 提请 Owner 在 Gate2 以 `adr-accepted:` 正式签批（Closes #148）。
- 项目版本号由 `2.0.0` 统一为 `1.0.0`（`package.json` 与 `package-lock.json` 同步，依赖解析不变）。
