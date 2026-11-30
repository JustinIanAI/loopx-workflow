# User Stories & Sizing: registry-worktree-isolation

## Story-1：linked worktree 自动绑定主项目 registry

作为在 worktree 中执行交付命令的 Agent，我希望 `loopx-flow` 默认使用主 checkout 的项目 registry，这样不需要手工设置环境变量或移动 registry 文件。

**AC**

- AC-1.1 linked worktree 无本地 registry 时，`todo list` 使用 `<main>/.loopx/registry.json`；
- AC-1.2 canonical registry 缺失时非 0，且不调用 `loopx todo list`；
- AC-1.3 显式 `--registry` 仍优先。

## Story-2：worktree 创建的 Goal 绑定主 checkout

作为 Feature/Issue 交付者，我希望在 worktree 创建 Goal 时，Goal 的 `project` 与 `state_file` 绑定主 checkout，这样删除 worktree 不会丢失 route。

**AC**

- AC-2.1 `feature` 的 `bootstrap --project` 指向主 checkout；
- AC-2.2 `bootstrap --registry` 指向主项目 registry；
- AC-2.3 worktree 不生成 `.loopx/registry.json`。

## Story-3：测试不污染真实 registry/config

作为维护者，我希望测试只使用临时 fixture，这样真实项目 registry 存在时 `npm test` 仍能通过。

**AC**

- AC-3.1 写 registry 的测试只使用 `LOOPX_REGISTRY` 临时文件；
- AC-3.2 配置隔离使用 `LOOPX_WORKFLOW_CONFIG`，不重命名真实配置；
- AC-3.3 真实项目 registry 断言为 hash 不变，而不是“必须不存在”。

## Story-4：影子检测与独立 clone 兼容

作为操作者，我希望 `doctor` 明确指出 worktree 本地 registry 影子，同时独立 clone 继续使用原有回落。

**AC**

- AC-4.1 linked worktree 存在不同 registry 时 `doctor` 告警；
- AC-4.2 独立 clone（非 linked worktree）保持 ADR-0024 回落；
- AC-4.3 显式 registry 缺失时仍 fail-closed。
