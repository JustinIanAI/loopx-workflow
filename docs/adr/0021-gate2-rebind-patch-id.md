# ADR-0021：Gate2 授权复用——`gate2_rebind=patch_id` 的纯 base 前进安全边界

- **状态**：Accepted
- **日期**：2026-12-12
- **关联**：[ADR-0012](./archive/0012-delivery-authorization-and-recovery.md)（交付授权与 Gate2）、[ADR-0019](./archive/0019-gate-signature-via-github.md)（GitHub 评论签名）、[ADR-0020](0020-authorization-mode-switch.md)（授权模式切换与授权纪元）、[ADR-0022](0022-merge-verify-change-quality-receipt.md)（合入前收据门禁）、Issue [#126](https://github.com/JustinIanAI/loopx-workflow/issues/126) / [#81](https://github.com/JustinIanAI/loopx-workflow/issues/81)、旧 PR [#110](https://github.com/JustinIanAI/loopx-workflow/pull/110) / [#99](https://github.com/JustinIanAI/loopx-workflow/pull/99)（仅作需求参考，未 cherry-pick）
- **编号说明**：`0020`/`0021` 为 V1.1.0 Wave 2 保留编号；本 ADR 与 ADR-0020 同一波次落地。

## 背景

Mode B（`single_owner`）的 Gate2 授权评论绑定精确 `head`：

```text
<!-- loopx-flow:release-authorization:<pr>@<signedHead> -->
gate=2;mode=single_owner;head=<signedHead>;contract_sha=<sha>;principal=<accepted_by>;risk_acceptance=<...>
```

`merge` 要求评论里的 `head` 等于当前 PR `headRefOid`。只要目标分支 `main` 前进、分支做了一次「把 main 合回来」的同步 merge，`head` 就会变化，原先合法的 Gate2 授权立即失效，Owner 必须重新签批。长周期 PR 因此反复重签，实际效果是**用签名频率换取安全**，而不是用可核验的不变量换取安全。

旧 PR #110 曾试图放宽这一绑定，但方案没有把「只是同步了 base」与「顺手改了代码/重写了历史」区分开。V1.0.0 的并发锁已经落在 `state-kernel.js`，本 ADR 只处理 Gate2 授权复用，且必须先回答一个问题：**在什么可机械核验的条件下，旧的 Gate2 人类授权仍然描述当前这次交付？**

答案是两个同时成立的条件：

1. 目标分支的进展只通过 merge commit 进入当前分支，历史没有被改写；
2. 当前分支相对目标分支基线的补丁与授权时逐字节等价。

## 决策

### D1：配置键与回退语义

`loopx-workflow.config.json` 新增可选键 `gate2_rebind`：

| 值 | 语义 |
| :--- | :--- |
| 未配置 / `null` / `false` / `"off"` | 关闭（默认）。与 v1.0.0 的精确 head Gate2 行为**逐字节一致** |
| `"patch_id"` | 唯一合法开启值 |
| 其他任何值（含 `true`、`"yes"`、`"always"`、数字） | **fail-closed**：`validateAuthConfig` 与 `gate2RebindMode` 直接拒绝，命令不得继续 |

开启值不接受布尔 `true`：布尔无法表达「复用依据是什么」，而 `"patch_id"` 把安全边界写进配置本身。

### D2：向上检索哪一条授权

仅当 `gate2_rebind === "patch_id"` 且当前 `head` 上没有精确绑定的 Gate2 授权评论时，才向上检索历史授权评论。候选必须同时满足：

- 评论作者 == 当前 `accepted_by`（`single_owner` 账号级证明）；
- 标记中的 PR 编号 == 当前 PR，且标记 SHA == 评论 `head` 字段（防伪造）；
- `gate` = `2`、`mode` == 当前配置模式；
- `contract_sha` == 当前 Feature 契约 SHA（无 Feature 时为 `none`）；
- `principal` == `accepted_by`、`risk_acceptance` == 当前风险接受串；
- 若当前配置有 `authorization_mode_epoch`，评论必须绑定同一纪元（见 ADR-0020）。

候选按 `created_at` 新→旧排序，逐条尝试；第一条通过 D3 双条件即复用。全部失败则输出最后一次拒绝原因并 fail-closed。

### D3：双条件安全边界

**条件 ①：提交图未改写，没有新增非合并提交，且非第一父节点都来自目标 base。**

```bash
git merge-base --is-ancestor <signedHead> <head>          # 必须成功
git rev-list --first-parent --no-merges <signedHead>..<head>  # 必须为空
git rev-list --first-parent --merges <signedHead>..<head>     # 每个 merge commit：
git rev-list --parents -n 1 <merge>                           #   枚举 p2..pn
git merge-base --is-ancestor <p2..pn> <baseRef>               #   每个父节点都必须成功
```

- `signedHead` 必须是当前 `HEAD` 的祖先。rebase、amend、force-push 都会重写提交图，使旧 commit 不再是祖先——这一类操作**一律拒绝**，即使补丁内容相同。
- 第一父链上不得出现任何非合并提交。允许的只有「把目标分支进展合进来」的 merge commit；在同步过程中追加的普通提交（包括「顺手修复」）必须重新签批。
- **非第一父节点（second parent chain）必须是目标 base 的祖先。** 只检查第一父链会允许 `merge rogue` 把任意第三方分支并入 PR 祖先历史，再在合并结果里删除其文件来伪装成「只是同步了 base」；因此每个 merge commit 的 `p2..pn` 都要逐一验证属于 `baseRef`。目标 base 无法解析或任一父节点不是其祖先时立即 fail-closed（`foreign_parent`）。

**条件 ②：内容逐字节等价（不是空白归一化后的补丁等价）。**

对 `rev ∈ {head, signedHead}` 分别计算：

```bash
base=$(git merge-base <rev> <baseRef>)
# 主判据：post-image 精确 blob OID（文件模式 + 状态 + 新 blob）
git diff --raw --no-abbrev --no-renames "$base" "$rev"
# 第二道：不剥空白的 verbatim patch-id
git diff --binary --no-color "$base" "$rev" | git patch-id --verbatim
```

两组结果都必须逐字节一致。

- **为什么不使用 `git patch-id --stable`**：`--stable` 按设计归一化空白。只修改模板字符串、YAML 块标量或其它空白敏感文本的缩进，运行时字符串已经改变，但 stable patch-id 不变——这曾使 `gate2_rebind` 可以被仅改空白的 evil merge 绕过（Round 1 P1）。改为比较 post-image 的精确 blob OID（内容 SHA）后，任何空白/缩进/字面量/二进制改动都会改变指纹。
- `--no-renames` 让重命名稳定地展开为「删除 + 新增」，两侧口径一致；文件模式变化也会进入指纹。
- 只比较 post-image 而不比较 old blob：base 前进本身会改变文件的历史版本，但仍要求最终内容与授权 head 完全一致。
- 空 diff、未知 raw 格式、merge-base 无法解析一律 fail-closed；`baseRef` 依次尝试 PR 的 `baseRefName` 与 `origin/<baseRefName>`。
- 这一条排除「merge 冲突解决时顺手改代码」以及「只改空白」：第一父链上只有 merge commit（条件 ① 通过），但 post-image 指纹必然变化。

### D4：安全不变量（全部 fail-closed）

出现以下任一情况，必须拒绝复用并要求 Owner 重新签批 Gate2：

- 任何代码/配置/契约内容改动，包括只改空白/缩进/字面量（post-image blob OID 或 verbatim patch-id 变化）；
- `signedHead..HEAD` 第一父链存在新增非合并提交；
- `signedHead..HEAD` 第一父链 merge commit 的非第一父节点不是目标 base 的祖先（第三方分支冒充 base 前进）；
- rebase / amend / force-push 导致 `signedHead` 不再是祖先；
- `contract_sha` 漂移；
- 授权模式或授权纪元漂移；
- 无法计算 merge-base / raw diff / verbatim patch-id（空 diff、对象缺失、基线无法解析）；
- `gate2_rebind` 为非法值。

### D5：与其他硬门禁正交

rebind **只复用 Gate2 的人类授权**，不豁免任何其他门禁：

- ADR-0022 `merge_require_quality_receipt` 仍按当前 head 核验收据；
- review gate（Agent COMMENT / formal review）仍按当前 head 校验；
- `loopx pr-review --check-merge-readiness`、分支保护、CI、`headRefOid` 二次读取全部照常；
- 本 PR 变更 ADR 时仍要求绑定当前 head 的 `adr-accepted:` 授权评论。

因此 rebind 成功时 `merge` 必须打印审计行，明确「复用哪个 head 的授权、patch-id 前缀」，但不改变上述门禁的任何判定。

### D6：可观测性

- rebind 成功：`[i] Gate2 rebind: 复用 <signedHead12> 的授权（内容指纹 <prefix>，零新非合并提交）`，之后仍打印原有 Mode B 通过行。
- rebind 失败：错误信息包含拒绝码（`not_ancestor` / `non_merge_commits` / `foreign_parent` / `content_mismatch` / `content_unavailable` / `patch_id_mismatch` / `patch_id_unavailable` / `base_unresolved` / `no_candidate`），便于人工判断是重新签批还是修复分支。

## 否决

1. **只比 patch-id、不比提交图**：rebase 后 patch-id 可能完全相同，等于允许重写历史。否决。
2. **用整棵文件树 hash 或 tree OID 比较**：会把「base 前进导致的文件集变化」误判为代码改动，无法区分同步与偷改。本 ADR 只比较 PR 自身 diff 的 post-image 指纹，不比较整树。否决整树方案。
3. **`git patch-id --stable` 作为唯一内容判据**：它会归一化空白，evil merge 只改模板字符串缩进即可绕过。改用 post-image blob OID + `--verbatim`。否决 `--stable`。
3. **允许 rebase 后复用**：与「签名描述的是哪次交付」直接冲突；force-push 后旧签名可能覆盖未经审阅的新提交。否决。
4. **自动重签 / 静默延长授权**：授权必须来自人类，编排器不得代签。否决。
5. **`gate2_rebind: true` 或按时间窗口复用**：无法机械证明补丁等价。否决。
6. **把 rebind 做成新的授权类型或第二套评论协议**：复用既有 `release-authorization` 评论字段即可，避免平行路径。否决。

## 修订

- **2026-12-13（Round 1 复审）**：内容比较从 `git patch-id --stable`（会归一化空白）改为 post-image 精确 blob OID 指纹 + `git patch-id --verbatim`；新增 merge commit 非第一父节点的目标 base 祖先校验；exact-head 与 rebind 候选共用单一 Gate2 字段谓词。
- **PRD**：新增 `REQ-GATE2-REBIND-1`；修订 `REQ-CHECKPOINT-2` 的 Mode B 描述，声明可选 rebind 及其安全边界。
- **设计**：修订 §3 `merge` 行与 §3.1 `merge` 契约行的失败/恢复策略；新增 `gate2_rebind` 配置说明；`usage()` 不新增命令，仅由 PRD/设计描述配置键。
- **退役**：无旧说明作废；旧 PR #110 的 rebind 实现不迁移。

## 不做什么

- 不改变 Gate1 授权（仍绑定精确 `contract_sha`，不参与 rebind）。
- 不改变 Mode A（`independent`）的 formal review 语义。
- 不为 `gate2_rebind` 提供 CLI 开关；它只是仓库配置文件键，随 Git 审阅。
- 不实现「自动检测 base 前进并自动重签」。
