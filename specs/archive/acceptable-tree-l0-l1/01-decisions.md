# Architecture Decisions: acceptable-tree-l0-l1

- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-12-11 11:12:36)
- **ADR**: ADR-0034, ADR-0011, ADR-0031

## 本胶囊的实现取舍

1. **只做 Wave 1A**：落地 ADR-0034 的 D1/D2 与 L0/L1 快退门禁；D3/D4（薄宿主 `--prepare`/`--submit` 与 `#193@ef2316b` 可靠性内核移植）留给 Wave 1B，本 PR 不改 `authentic-review.js`、不新建 `lib/review/*`。
2. **AcceptableTree 纯领域引擎**：`lib/domain/acceptable-tree.js` 不 import `fs`/`child_process`（`scripts/arch-guard.js` 硬约束），Git/文件读取通过注入的 `io.readDigest` 完成；真实 Git/文件摘要适配放在 `lib/workflows/gate-cache.js`（`readRefDigest` / `computeAcceptableTreeSourceDigest`），L0 规则收敛到 `lib/infra/acceptance-rules.js` 供 lint 与预审共用。
3. **Proof 退役而非改名**：`git rm` 受跟踪的 `cli-surface-proof.{json,md}`，CI `Proof Freshness` Job 名保持不变，改为隔离 venv 安装 `loopx==2.4.2` 后 `--verify-live` 实时校验。
4. **缓存键升级为源摘要**：`gate-cache` 增加 `acceptable_tree_source_digest`，纯文档变更命中 `0ms`；未命中时 `typecheck/lint/build` 并行，`test` 仅在并行三门全绿后执行。
5. **测试使用 hermetic 沙箱**：调用 `prove-cli-surface.js` 的单测一律 `cwd` 到各自 `createHermeticRepo()` 根，切断并发桶对真实工作树的交叉读写。
6. **并发 Prove 不互指污染**：`prove-surface.js` 的调用方仓库前后快照（`callerRepoUnchanged`）只过滤**未跟踪**的 `cli-surface-proof.{json,md}`——它们可能是另一轮 Prove 通过显式 in-repo `--output-dir` 写出的声明产物，而非本次运行对调用方仓库的修改；受 Git 跟踪的 Proof 编辑与任何其他未跟踪/已跟踪改动仍然 fail-closed。这是 `callerRepoUnchanged=false` 并发 Flake 的根因修复，而不是在测试侧规避。
