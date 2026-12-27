# ADR-0020：授权模式切换命令与授权纪元失效

- **状态**：Accepted
- **日期**：2026-12-12
- **关联**：[ADR-0009](./archive/0009-specification-authorization.md)（Gate1 规格授权）、[ADR-0012](./archive/0012-delivery-authorization-and-recovery.md)（交付授权）、[ADR-0019](./archive/0019-gate-signature-via-github.md)（GitHub 评论签名）、[ADR-0021](./archive/0021-gate2-rebind-patch-id.md)（Gate2 rebind，已由本 ADR 吸收）、Issue [#126](https://github.com/JustinIanAI/loopx-workflow/issues/126)、旧 PR [#99](https://github.com/JustinIanAI/loopx-workflow/pull/99)（仅作需求参考）
- **编号说明**：`0020`/`0021` 为 V1.1.0 Wave 2 保留编号。

## 背景

`authorization_mode ∈ {independent, single_owner}` 目前只在 `loopx-flow init` 首次确认时写入 `loopx-workflow.config.json`（`REQ-AUTH-MODE-1`）。一旦仓库建立，没有受支持的方式切换模式：

- 手工编辑配置文件能改 `authorization_mode`，但**已经签发的 Gate1/Gate2 授权仍然有效**——因为 Gate1 证据只记录模式字符串，Gate2 评论只绑定 `head`/`contract_sha`。
- 因此 `single_owner → independent` 之后，旧的单人 Gate1 记录在模式切回 `single_owner` 时会「复活」；反过来，旧 Gate2 评论也可能被 `gate2_rebind` 再次利用。
- 这等于**授权模型的变更不会作废既有授权**，与「授权必须描述当前治理模型」直接冲突。

同时，手工编辑绕过风险确认：`single_owner` 意味着放弃自然人分离，必须由操作者显式接受；修改配置文件不应成为静默降级通道。

## 决策

### D1：命令面与退出码

```text
loopx-flow config set authorization-mode <single_owner|independent> [--confirm <mode>]
```

- 未知子命令、未知配置键、未知模式 → **exit 2**（参数错误，零写入）；
- 配置缺失或校验失败 → exit 1（fail-closed，零写入）；
- 成功 → exit 0，并打印 `from -> to` 与纪元轮换提示。
- `config` 不注册 LoopX 能力探针、不需要 registry：它只改仓库内配置文件。

### D2：强制显式风险确认

授权模式切换会立即作废所有既有未合入授权，必须由操作者显式确认：

- **TTY**：交互提示要求逐字输入目标模式名（不接受 `y`/`yes`）；
- **非 TTY**：必须传 `--confirm <mode>`，且值必须与目标模式逐字一致；或通过管道 stdin（`printf '<mode>\n' | loopx-flow config set ...`）提供首行等于目标模式的确认；
- 三者都没有 → fail-closed，配置零写入。

stdin 通道在生产 CLI 中直接读取进程标准输入（带超时、`/dev/null` 等字符设备直接视为无输入），不依赖测试注入，因此 `printf '<mode>\n' | loopx-flow ...` 真实可达；单测仍可用 `ctx.stdin` 注入。

`--confirm` 是显式、可审计的断言，不是静默绕过：它要求调用者把目标模式写全，避免「一个 `--yes` 顺带切换治理模型」。不提供 `--yes` 别名。

### D3：原子写入并保留其他配置键

- 读取现有配置，仅在内存中更新 `authorization_mode`、必要的 `single_owner_risk_acceptance` 与 `authorization_mode_epoch`；
- 其余合法键（`merge_require_quality_receipt`、`gate2_rebind`、`review.max_rounds` 等）原样保留；
- 写临时文件（同目录、`0600`）后 `renameSync` 原子替换；失败清理临时文件，原配置不变；
- 写入前用 `validateAuthConfig` 复验，非法结果不落盘。

切换为 `single_owner` 时若缺少有效风险接受，必须能读取 `gh api user login` 作为 `accepted_by` 并写入 `accepted_at`；读取失败则拒绝写入。

### D4：授权纪元（epoch）与失效铁律

每次成功执行 `config set authorization-mode`（包括切回原模式）都写入新的：

```json
"authorization_mode_epoch": "<ISO-8601>#<12-hex-nonce>"
```

它是**授权纪元**，不是缓存版本号：

- Gate1：`approve contract` 在 `user_gate` 的 evidence 串中追加 `authorization_mode_epoch=<epoch>`；`gate verify contract` 在配置存在纪元时要求 evidence 绑定同一纪元，缺失或不一致即非 0。
- Gate2：`release-approve` 生成的 `release-authorization` 评论追加 `authorization_mode_epoch=<epoch>`；`merge` 的精确 head 校验与 ADR-0021 rebind 候选过滤都要求评论绑定当前纪元。
- ADR 接受：配置存在纪元时，变更 ADR 所需的 `adr-accepted:` 评论也必须包含 `authorization_mode_epoch=<epoch>`；`release-approve --prepare`（Mode A/B）生成的模板同步打印该字段。无纪元的存量项目不新增要求。
- 配置**没有**纪元时，上述校验不新增任何要求，与 v1.0.0 逐字节一致（兼容既有仓库）。
- 纪元只前进、不删除、不回滚：即使之后再切回原模式，切换前签署的 Gate1/Gate2 授权仍保持失效。

### D5：与 Gate2 rebind 的关系

ADR-0021 的 rebind 候选必须匹配当前纪元。因此：

- 切换模式后，旧 Gate2 评论即使 `signedHead` 仍可安全复用，也不得被 rebind 复活；
- 想恢复交付，必须重新签批 Gate2（并在需要时重新签批 Gate1）。

### D6：同步登记

- PRD 新增 `REQ-AUTH-MODE-SWITCH-1`，修订 `REQ-AUTH-MODE-1`；
- 设计 §3 命令表新增 `config set authorization-mode` 行，§3.1 增加对应契约行；
- `usage()` 登记该命令；
- `node scripts/prove-freshness.js --verify-live` 必须通过（CLI 表面与文档一致）。

### D7：吸收 ADR-0021 — `gate2_rebind=patch_id` 安全判据

- **配置默认值与合法值**：`gate2_rebind` 默认关闭（未配置 / `false` / `null` / `"off"`，仅接受精确 head 授权）；唯一合法开启值为 `"patch_id"`，其余非法值一律 fail-closed。
- **候选选择与祖先/拓扑约束**：只扫描绑定同一 `pr`、`contract_sha` 与 `authorization_mode_epoch`（如存在）的历史 `gate=2` 授权评论；历史授权 head 必须是当前 head 的祖先，且沿首父链前进期间**不得存在任何新的非合并提交**，同时所有非第一父节点均必须为目标 `base` 的祖先（仅允许纯 base merge-in 前进）。
- **双指纹校验与失败回退**：必须同时通过 post-image 内容指纹与 `git patch-id --verbatim` 逐字节一致校验；任意代码/空白变动、rebase/force-push、`contract_sha` 或 `authorization_mode_epoch` 漂移、以及 git 校验不可用均一律回退 fail-closed，要求重新签批当前精确 head 的 Gate2。
- **完整历史追溯**：[archive/0021-gate2-rebind-patch-id.md](./archive/0021-gate2-rebind-patch-id.md)。

## 否决

1. **手工编辑配置文件**：无法强制风险确认，也无法轮换纪元。否决。
2. **独立的状态文件或第二份配置**：违反单一配置源；`validateAuthConfig` 已经以 `loopx-workflow.config.json` 为唯一权威。否决。
3. **`--yes` 静默确认**：授权模型变更必须是显式断言。否决。
4. **切换时删除旧授权评论 / 改写 LoopX user_gate**：GitHub 评论与审计记录不可篡改，编排器不应重写历史证据。用纪元让旧证据自然失效。否决。
5. **切回原模式时恢复旧纪元**：会让旧签批复活。否决。
6. **把 epoch 做成可选缓存失效键**：它必须是授权绑定字段；只清缓存不影响签名有效性。否决。

## 修订

- **PRD**：新增 `REQ-AUTH-MODE-SWITCH-1`；修订 `REQ-AUTH-MODE-1`、`REQ-GATE1-AUTH-1`、`REQ-GATE2-MODE-1` 的必填键说明（存在纪元时）。
- **设计**：§3 命令表新增 `config set authorization-mode`；§3.1 增加契约行；§5 契约双重锁定补充纪元校验。
- **退役**：无。

## 不做什么

- 不新增第三种授权模式（Mode C 只是执行器，不是配置模式）。
- 不改变 `independent` 的 Mode A 语义，也不声称自然人分离。
- 不提供逐 PR 的授权模式覆盖；模式是仓库级治理配置。
- 不自动重新签发 Gate1/Gate2。
