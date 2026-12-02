# integrate configure 契约与任务图

- **Contract-Status**: DRAFT (Pending Gate1 re-authorization)

以下 TypeScript 仅描述 CLI 契约，不引入运行时接口或伪造原生 JSON：

```typescript
export interface IntegrateConfigureOptions {
  baseRef: string;
  integrationBranch: string;
  sourceBranch: string;
  replace?: true;
  execute?: true;
  planFile?: string;
}
export type IntegrateConfigureExit = 0 | 1 | 2;
```

追溯：REQ-FACADE-1、REQ-FACADE-2、REQ-NATIVE-1、REQ-FAILCLOSED-1；设计正文命令表。

## Scope 与不变量

```bash
loopx-flow integrate configure --base-ref <ref> --integration-branch <ref> --source-branch <ref> [--replace] [--execute] [--plan-file <path>]
```

既有 repo/registry 前置条件仍生效。新分支只在首参数为 configure 时触发。解析成功后恰好调用一次 `run_loopx integration-branch configure --repo-path "$PROJECT_ROOT"`，追加用户参数数组，保留输入顺序、空格、引号和元字符。可选项不默认注入。

三个必填选项各一次；所有带值选项必须有非空白值且不能把下一个 `--option` 当值。六个选项任意重复、额外位置参数、未知选项（含 --status、--repo-path、--format、--flag=value）均 exit 2，零原生调用。plan-file 同样拒绝缺值和空白。不解析 refs 的业务有效性，不推断分支，不维护配置副本。

原生 stdout/stderr 原样输出；非零统一 exit 1 并补充 fail-closed 诊断；只有原生 exit 0 才输出可读成功提示，preview 与 execute 文案区别明确。未安装 CLI exit 1。旧 integrate preview/status/execute 原样保留。

### 有意行为变更与迁移须知

基线 `integrate configure …` 不会被识别：`cmd_integrate` 的兜底 `*) shift` 丢弃参数后等价执行 `integrate`（sync 预演），带 `--execute` 时按默认 refs 真实落盘。本契约生效后，同一命令行解析为原生 `integration-branch configure`。这是有意修正，不是静默变更：

- 受影响者：写过 `integrate configure --execute` 的本地脚本或 CI 步骤。
- 迁移方式：需要 sync 行为就改回 `integrate --execute`。
- 不受影响：`integrate`、`integrate --status`、`integrate --execute` 本身语义不变。
- 文档落点：README 第 4 节迁移提示。

## AC Matrix

| AC | Story | 验收与测试 |
| --- | --- | --- |
| AC1 | S1 | 必填参数实际 argv 正确，repo-path 是目标仓库根；默认不含 execute/replace/plan-file |
| AC2 | S1 | 三个可选项分别/组合精确透传，乱序输入、空格/引号/元字符不拆词、不执行 |
| AC3 | S2 | 缺任一必填项、各带值项缺值/空/空白/下一 flag，exit 2 且零调用 |
| AC4 | S2 | 六项任意重复、未知项、额外位置参数 exit 2 且零调用 |
| AC5 | S2 | 原生 exit 7/42/127 统一 exit 1，保留 stdout/stderr，不输出成功 |
| AC6 | S1 | 显式 registry（含空格）与子目录调用保留路径锚定 |
| AC7 | S3 | usage/README/design 与门面行为一致（help 用例覆盖）；native-dispatch 旧 integrate 回归全绿 |

## Verification Plan / 依赖顺序

1. 写 `tests/unit/integrate-configure.test.js`，fake CLI 使用独立 os.tmpdir()+mkdtemp registry 和 NUL 分隔 argv；确认实现前红。
2. 实现 configure 分派与解析，不改现有分支；新测试和 native-dispatch 一起转绿。
3. 隔离副本运行 typecheck/lint/build/test，防止旧测试污染工作 registry；保留实际退出码与用例数。
4. Gate1 授权完成后，在干净工作区运行 `loopx-flow check integrate-configure`，由 ingest 写严格 Receipt 并回写 05-evidence.md；授权未完成时如实记录 blocked，不通过 --goal-id 等方式规避 Gate1。四门禁与 check 收据属交付证据，不作为 Gate1 的验收项。
5. 一次提交规格、代码与检查记录并推送；创建待审 Draft PR。最新 head 的独立 review 与 Gate2 未完成前不得声称交付门禁通过。
