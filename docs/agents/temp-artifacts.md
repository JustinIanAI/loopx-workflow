# 测试临时工件（Hermetic Temp Artifacts）

本文件记录 ADR-0034 / Issue #184 之后，单元测试运行期的临时工件边界。目标是让
`npm test` 在任何开发机与 CI 上都只写临时目录，绝不污染真实 checkout、`$HOME/.loopx`
或全局 registry。

## 运行器边界

`scripts/run-unit-tests.mjs` 在每次执行时创建一个 `createHermeticRepo()` 沙箱，并把下面
四个变量注入所有测试子进程（并行分桶同样继承）：

| 变量 | 值 |
| --- | --- |
| `HOME` | `<sandbox>/.home` |
| `LOOPX_REGISTRY` | `<sandbox>/.loopx/registry.json`（初始 `goals: []`） |
| `LOOPX_RUNTIME_ROOT` | `<sandbox>/.loopx-runtime` |
| `LOOPX_TMP_DIR` | `<sandbox>/.loopx/tmp` |

能力探针缓存仍复用同一份 `LOOPX_CAPABILITY_CACHE`（位于沙箱 tmp 内），因此并行分桶
不会重复探测能力，也不引入额外的耗时。运行结束（无论成功或失败）后整个沙箱被删除。

机器级并发准入槽位仍保留在 checkout 本地的 `LOOPX_TMP_DIR/test-slots`，避免并发
runner 互相覆盖；该目录属于运行时工件，已被 Git 忽略。调用方显式删除的变量不会被
父进程重新继承（`options.env` 优先于 `sandbox.env`）。

## 测试文件边界

- 需要分支、registry、config、goal state 的用例一律使用 `createHermeticRepo()`，
  不写真实 `PROJECT_ROOT`。
- `tests/unit/pipeline-pr.test.js` 的每个 `git` 调用都必须显式带上沙箱
  `cwd: PROJECT_ROOT` 与 `env: sandbox.env`，包括 `branch -D` / `checkout` 清理。
- `tests/unit/gates-hardening.test.js` 的反向 lint 用例只在 hermetic clone 内写入
  `scripts/.tmp-broken-lint-test.sh`；真实 checkout 永远不出现该文件，因此
  `verification-harness` 的 “source workspace is dirty” 并发 Flake 被根治，而不是靠
  `serial-only.list` 掩盖。
- `tests/unit/issues/issue-184.test.js` 是上述约束的回归守卫：它直接执行真实的清理
  语句、runner 包装器与 `run()` 助手，并断言四个隔离变量在子进程中存在、运行后被删除、
  调用方状态保持不变。

## 清理

测试结束调用 `sandbox.cleanup()`；进程异常退出时 `hermetic-repo` 的 `exit` 钩子兜底。
提交前 `git status --short` 必须为空，且 `git ls-files 'specs/**/cli-surface-proof.*'`
必须为空（ADR-0034 零入库 Proof）。
