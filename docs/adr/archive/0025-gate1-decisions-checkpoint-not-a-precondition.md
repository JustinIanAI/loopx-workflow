# ADR-0025：Gate1 决策落款不再作为 `approve` 的前置

- **状态**：Absorbed by ADR-0020
- **治理注记**：已于 v1.0.0 实现并验证，随 V1.1.0 Owner 统一签批转正（2026-12-12）。
- **日期**：2026-11-28
- **关联**：[ADR-0009](0009-specification-authorization.md)（Gate1 规格授权）、[ADR-0012](0012-delivery-authorization-and-recovery.md)（Gate2 交付授权）、[ADR-0018](0018-gate1-github-signed-authorization.md)（GitHub 签名的 gate=1 评论）、`REQ-CHECKPOINT-1`

## 背景

`loopx-flow approve contract <feature>` 要求 `specs/features/<feature>/01-decisions.md` **已经是** `APPROVED`（旧实现里的 `gate1_decisions_approved` 前置）。而全仓唯一写这个落款的地方，就是同一条命令在人工授权通过之后：

```bash
# cmd_approve 尾部：人工授权通过后才写落款
echo "- **Status**: APPROVED BY HUMAN ($operator@$timestamp)" >> "$decision_file"
```

也就是说，**这条命令把只有它自己才能产生的输出，当成了自己的输入**。三条互相独立的事实：

1. `grep -rn "APPROVED BY HUMAN" bin lib skills scripts` 只命中一个写入者：`cmd_approve`。
2. 现存已批准胶囊的落款格式与 `cmd_approve` 的写入格式逐字符一致（含 `(<op>@<ts>)`）。
3. 测试夹具一律预置 `- **Status**: APPROVED`，所以 394 条用例从未暴露该路径。

后果是 Gate1 在任何「决策文件尚为 PROPOSED/DRAFT」的胶囊上必然失败——而这恰好是所有新胶囊的初始状态。人类按 `--prepare` 模板在 GitHub 留下 `gate=1` 评论也无法推进，因为命令在到达授权核验之前就已经退出。这是「异步 Gate1 卡住开发主线」的直接成因之一。

## 决策

1. **前置改为「决策文件存在、可审阅、且未被否决」**：文件必须位于 `specs/features/<feature>/01-decisions.md`（契约文件已要求在 `specs/features/`，归档胶囊在更早处退出，故不再保留 `specs/archive` 分支）。「可审阅」是机器义务：除标题/分隔线外至少有一行正文，0 字节或只有标题的文件直接 fail-closed（`decisions_has_content`）。状态判定用**白名单**而非黑名单：`status:`（frontmatter）、`- **Status**:`、`- **方案状态**：`、`- **状态**：`、`- **决策状态**：` 五种写法（大小写无关，行首可有 Markdown 引用 `>` 前缀）里的状态值必须落在 `PROPOSED`/`DRAFT`/`APPROVED`/`待评审`/`草案`/`提议`/`已批准`/`进行中` 内（中文整值匹配），任一状态行不在白名单即 fail-closed（否决优先，未知状态同样阻断）。**未列举载体**：任何形如状态声明却未被解析的行（表格 `| 状态 | REJECTED |`、`### 状态：`、`+ **Status**:` 等）都 fail-closed——即使同一文件里另有可识别的 `PROPOSED` 行（混合载体），也不能把未解析当成未否决；文件含「状态/status」字样但零个可识别状态行同样阻断，完全不含状态字样的旧胶囊保持原行为。黑名单会漏掉本仓自己的中文载体（`已否决`/`挂起`/`驳回`），白名单天然 Fail-Closed——这是 #109 复审的 P1；零状态行的窄口径 fail-open 由 #109 复审 P2 关闭。白名单分支的**括注**同样参与否决判定：`PROPOSED (rejected)`、`DRAFT (已否决)` 若只看前缀会被当成未否决、被 approve 覆盖，故 `proposed`/`draft` 的括注命中**明确否决词**即 fail-closed（#109 复审第 11 轮）。否决 ≠ 尚未批准：`pending`/`待`/`needs revision` 等保留语表达的是「等待批准」，`DRAFT (Pending Human Approval)` 是脚手架默认状态、`PROPOSED (Pending Contract Approval)` 是仓内真实胶囊写法，二者必须能进入 Gate1（#109 复审第 12 轮 P1）——否决词集与批准保留词集因此分成两套，前者用于 proposed/draft 括注，后者只用于 approved 括注。
   - 为什么必须带这一层：只判断「文件存在」会让本次批准**覆盖人类显式表达的否决**，并把 `APPROVED BY HUMAN` 的语义稀释成「文件在就有」。这是 #109 评审的 P1。
2. **落款仍由 `approve` 在人工授权通过后写入**，写入时机与落款文本不变；落款必须覆盖**解析器认识的整个载体集合**（五种写法、项目符号可有可无、行首可有 `>` 前缀）：命中任一载体就整行改写为 `- **Status**: APPROVED BY HUMAN (…)`，不得只替换字面 `- **Status**:` 而让 `**Status**: PROPOSED` / `- **方案状态**：PROPOSED` 残留成第二种状态（#109 复审 P0）。**frontmatter 胶囊（首行 `---`）在块内替换或新增 `status:` 键**（贴在 `---` 之前会写坏 YAML）；首行不是 `---` 时，正文里的成对分隔线不是 frontmatter（#109 复审 P2）。Gate1 的授权事实依旧是 `user_gate` 记录 + GitHub `gate=1` 评论 + 契约 SHA 锁定三件套，本 ADR 不改变其中任何一件。
3. **删除 `gate1_decisions_approved` 死代码**：它只服务于被移除的前置，保留即为第二套判定口径。
4. **失败即停语义不变**：任一步失败非 0，不得留批准标记。决策落款写失败同样是硬失败——否则会留下「契约已冻结、`user_gate` 已写、决策未落款」的半成品，下游 `gate verify decisions` 会判未批准。
5. **`gate verify decisions` 与 `approve` 同一口径**：先判否决（`APPROVED` 与 `REJECTED` 并存判 FAIL），再判 `APPROVED`。批准判定作用在**归一化后的状态值**上（与白名单共用同一切分/去装饰逻辑），必须是 `approved` 或 `approved by [human]` 加可选括注的**整值**；对整行 grep `APPROVED` 子串会把 `PROPOSED (previously APPROVED)`、`APPROVED (pending legal)`、`APPROVED (superseded)` 判成批准（#109 复审 P0），括注内出现 `pending`/`superseded`/`legal`/`reject`/`deferred`/`draft`/`proposed`/`否决`/`驳回`/`挂起`/`待`/`未` 等保留或失效语义时一律不算批准。全角括号在归一化时转半角，避免跨平台 grep 的括号表达式按字节匹配（#109 复审）。**批准一致性与否决词分家**：同一文件解析出的多个状态值必须**全部**是批准，任一个为 `PROPOSED`/`DRAFT`/保留括注即判非批准——首个 approved 即返回成功会让 `APPROVED` + `PROPOSED` 并存的文件 PASS（#109 复审第 11 轮）。修复提示改为指向命令（`loopx-flow approve contract <feature>`），不再教人手工写 `status: APPROVED`。GATE PASS 行注明这是**文本校验**，权威授权事实是 `gate=1` 评论 + `user_gate`。

## 否决

- **要求人类先手工把决策改成 `APPROVED`**：等于让人手写一条本应由命令在核验后产生的授权记录，与 `user_gate` 审计事实脱节，且无法区分「人工批准」与「手抄文本」。
- **决策文件缺失也放行**：那会把 Gate1 的规格完整性检查整个掏空。本 ADR 只移除自指条件，不移除「必须有可审阅决策」这一实质要求。
- **在命令里自动生成 `APPROVED` 占位**：与「只有人工授权通过才写落款」的语义直接冲突，属于伪造授权痕迹。

## 影响与修订

- `bin/loopx-flow#cmd_approve`：前置改为存在性检查（只读 `specs/features/<feature>/01-decisions.md`；归档胶囊在契约文件检查处已提前退出），删除 `gate1_decisions_approved`。
- `bin/loopx-flow` 新增单一口径解析 `decisions_status_lines` / `decisions_is_vetoed` / `decisions_is_approved`，`cmd_approve` 与 `cmd_gate`（`gate verify decisions`）共用，删除 `cmd_gate` 原有的第二套正则。
- `gate verify decisions` 是只读文本校验，不核验 `user_gate`；因此提示语中的「不得手工改写」是修复指引而非可执行禁令，权威授权事实仍是 `gate=1` 评论 + `user_gate` 记录。要在 gate 阶段物理禁止手工落款，需核验 `user_gate`，超出本切片范围。
- 阶段 2 证据对齐（`authentic-review.js` 的 `buildEvidenceGraph` 重建）继续传递 `headAnchored`：本地不在被审 head 时取到的 `test_path` 仍判 `unverified`，不得在他版代码上取证。
- `AGENTS.md` 铁律 3：改为「核对 01-decisions 存在且内容可审阅（其 `APPROVED BY HUMAN` 落款由本命令在人工授权通过后写入，**不作前置**）」。
- `docs/prd/loopx-workflow.md` `REQ-CHECKPOINT-1`：前置从「`01-decisions` APPROVED」改为「存在、可审阅且未被否决」，与实现一致。
- `docs/design/loopx-workflow-design.md`：同步 Gate1 失败条件（否决优先、白名单、大小写无关、`DISAPPROVED` 不算批准、落款不作前置）。
- `tests/unit/gate1-decisions-checkpoint.test.js`（53 例）：PROPOSED 决策可通过并写入落款；`--prepare` 只打印模板且决策文件逐字节不变；项目符号 `REJECTED`、frontmatter `status: REJECTED`、`方案状态：DEFERRED` 与中文 `方案状态：已否决（…）` 否决形态均 fail-closed；未知状态 `status: FROZEN` 同样 fail-closed；frontmatter 胶囊落款写入后 YAML 结构完整（`---` 仍为首行、`status:` 被替换而非前置）；`approve` 与 `gate verify decisions` 共用解析（frontmatter `APPROVED` / `APPROVED BY HUMAN` 通过，`DISAPPROVED` 不被误判）；决策文件缺失仍 fail-closed；gate 在 `APPROVED`+`REJECTED` 混合时判 FAIL；小写 `status: approved` 判通过；半角标签下的状态值内含全角冒号（`- **Status**: APPROVED（人工复核：通过）`）按最先出现的冒号切分仍判通过、`已否决（…：…）` 仍否决；ADR 通用载体 `- **状态**：` / `- **决策状态**：` 同样识别（中文否决与未知状态均阻断）、`APPROVED FOR REVIEW` 等保留语不算批准、空 frontmatter（`---`+`---`）的落款仍写在块内；0 字节与只有标题的决策文件被 approve 拒绝；无项目符号的 `**Status**:` 否决行同样阻断；中文白名单整值匹配（`草案（已否决）` 不放行）；frontmatter 与项目符号双载体同时存在时两处落款一致；落款覆盖无项目符号 `**Status**:`、`* **Status**:`、`- **方案状态**：`、`> **状态**：` 等全部载体且不残留旧值；正文中的成对 `---` 不被当作 frontmatter、落款仍写首行；只有 frontmatter 而无正文的决策文件按不可审阅拒绝；`PROPOSED (previously APPROVED)` / `APPROVED (pending legal)` / `APPROVED (superseded)` / `APPROVED (needs revision)` 均判非批准；表格/标题/加号载体与 `PROPOSED` 并存的混合载体一律 fail-closed；`PROPOSED (rejected)` / `DRAFT (已否决)` 的括注否决 fail-closed 且不落款，而脚手架默认 `DRAFT (Pending Human Approval)` 与真实胶囊 `PROPOSED (Pending Contract Approval)` 不算否决、可推进并落款；`APPROVED` 与 `PROPOSED` 并存、`APPROVED (pending legal)` 与 `APPROVED` 并存判非批准，而多载体同为他们 `APPROVED` 仍通过。
- `tests/unit/authentic-review-pipeline.test.js`：新增阶段 2 锚定回归（本地不在被审 head + 阶段 2 给出 `test_path` → 该行仍 `unverified`），修复前实测为 `passed`（先红后绿）。

## 不做什么

- 不改变 Gate1 的 authorization_mode 语义（`single_owner` / `independent`）。
- 不改变 Gate2 的审批与 `release-approve` 流程。
- 不改变契约 SHA 锁定与 `user_gate` 记录的写入顺序。
