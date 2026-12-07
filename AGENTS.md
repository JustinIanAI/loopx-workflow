# AGENTS.md: LoopX AI-Native 场景化研发与交付协议 (v2.0)

本项目是研发场景的**应用编排层**：Git 管版本化规格与决策，LoopX 管 Agent 执行控制，GitHub/CI 管交付与审批事实；编排器只做跨来源绑定、校验与投影，严禁另建并行权威执行状态。`skills/workflow-conductor`（`#45`）落地前，由本文件与 `docs/design/loopx-workflow-design.md` 承担路由；`skills/` 下 11 项技能均已生效（含 `verification-harness`）。

---

## 核心不变量

1. **先思考后写代码与反熵增**：先读代码库查证事实，不向用户追问可查证问题；编码前通过 `design-grill` 消除模糊需求。替换旧逻辑严格执行 `delete-first`（`anti-entropy-governance`）；正确性、冻结契约与安全性优先于最小 Diff。
2. **产品正文唯一**：产品需求只在 `docs/prd/loopx-workflow.md`（`REQ-*`），命令/阶段/失败条件与资产路径只在 `docs/design/loopx-workflow-design.md`；改变行为先立 `docs/adr/NNNN-*.md` 再回写正文。`specs/features/<feature>/` 仅承载单次交付资产。ADR 准入见 `REQ-DOC-TIER-1`，追溯见 `REQ-TRACE-2/3`，正文归属见 ADR-0001。
3. **双人工授权 Gate 不可绕过**：Gate1（契约冻结 `loopx-flow approve contract <feature>`）与 Gate2（合入授权与 `loopx-flow merge`）必须由授权人工触发，严禁绕过或自写批准状态；校验与双模式合入细则见 Design §5、§6。
4. **多 Agent 排他租约与硬门禁证据**：并行实现前先 `todo plan <feature>` 只读规划，再用原生 `loopx todo add`（`task_domain=code` / `task_repository` / `--required-write-scope`）建 Todo 并 `todo claim` 持锁；交付前本地四大硬门禁必须全绿：
   ```bash
   npm run typecheck && npm run lint && npm run build && npm run test
   ```
   `loopx-flow check` 仅允许在干净工作区执行（脏树 fail-closed），审查经 `ingest-to-loopx-quality.js` 写入绑定 `HEAD` 的 Receipt；细则见 Design §8、§10。
5. **CLI 优先与受控降级**：PR 全生命周期优先通过 `bin/loopx-flow` 执行（命令契约见 Design §3）；确有缺口时可受控降级到原生 `loopx`，但须在交付报告与 PR 评论中披露命令与缺口，且不得绕过 Gate/Receipt/Review/Merge 权威约束。降级须收敛：同一变更补场景化命令，或把缺口登记到 `#6`（或写 ADR）。

---

## 仓库关键陷阱

- **Pre-flight 两档分级**：**只读**（阅读/分析）不要求运行 `doctor` 或 `--fix`；**改代码**或进入**正式管线**（Feature/Issue/Gate/Merge）前必须先跑 `loopx-flow doctor` 或 `./scripts/preflight-check.sh`（未就绪时 `--fix`），严禁在未就绪环境中裸跑。
- **临时沙箱与测试隔离**：业务脚本严禁硬编码系统 `/tmp/<固定名>`，临时工件统一写入 `.loopx/tmp/`（`LOOPX_TMP_DIR` 可覆盖，文件名唯一）；涉及分支/配置/Goal 的单测必须用 `createHermeticRepo()`。详见 `docs/agents/temp-artifacts.md`。
- **非纯文档边界**：仅当完整文件集全部为 `docs/**/*.md` 或 `specs/**/*.md` 时才可走 `docs-static` 免模型审查；`AGENTS.md`、`README.md`、`skills/**/*.md`、`.github/**` 属于行为指令面，**不是纯文档**，必须走完整门禁与 Receipt。
- **评审格式唯一权威**：评审与回应只使用 LoopX `pr-review` 原生 `review_template`，严禁自造 Block 模板；复审与准入见 Design §8，同主题单 PR 规则见 `REQ-PR-TOPIC-1` 与 `docs/adr/0026-review-governance.md`。阿里 OCR（`open-code-review`）仅作选配，非默认阻塞。

---

## 上下文加载与任务路由

按需加载：判任务类型 → 定位权威文档与匹配 Skill → 实时读取 LoopX Goal/Todo/Lease 与 Git `HEAD`/GitHub 状态（跨会话不以历史对话替代实时状态）→ 在授权边界内执行并产出可验证证据。

| 任务类型 | 优先技能 / 入口 | 权威参考 |
|---|---|---|
| Feature 研发 | `design-grill` / `create-prd` / `user-stories` / `test-driven-development` / `verification-harness` | Design §4、§5、§6、§9 |
| Issue 修复 | `loopx-flow issue` + `systematic-debugging` | Design §7 |
| 代码审查 | `code-review`（选配 `open-code-review`） | Design §8 |
| 反熵增 / 重构 | `anti-entropy-governance` + `verification-harness` | 技能正文、Design §10 |

### 管线 A：Feature 研发（详见 `docs/design/loopx-workflow-design.md` §4）
- 阶段 0–3：`doctor` 前置体检 → `design-grill`（+ 必要 ADR）→ `02-prd.md` + `strategy-red-team` → `03-stories.md`。
- 阶段 4（Gate1）：冻结 `04-contract.md` 契约与 `Allowed Write Scope`（允许 `0..N Story`），人工执行 `loopx-flow approve contract <feature>` 锁定 SHA。
- 阶段 5：`loopx-flow todo plan <feature>` 只读规划 → 原生 `loopx todo add` 建 → `todo claim` 持锁 → TDD 红绿重构与 `anti-entropy-governance` 清理 → 四门禁全绿。
- 阶段 6–7：`loopx-flow check [--slice <id>]` 生成 Receipt 与证据（单 PR 写 `05-evidence.md`，多 PR 写 `evidence/<slice>.md`）→ `integrate` 预集成 → `pr ready` → `loopx-flow review`（原生 `review_template`）。
- 阶段 8（Gate2 与终验）：Mode A 非作者 Approve 或 Mode B `loopx-flow release-approve` → `loopx-flow merge` 合入（单 PR 特性默认合并即归档收尾；多 PR 切片仅合入当前 PR，全部合入后由 `loopx-flow close <feature>` 执行 8 项终验、汇总 `05-evidence.md` 并幂等停机/归档至 `specs/archive/<feature>/`）。

### 管线 B：Issue 修复（详见 `docs/design/loopx-workflow-design.md` §7）
- 入口：`loopx-flow issue <id> [--goal-id issue-<id>-goal] [--impact R0|R1|R2] [--execute]`（默认 dry-run，不写状态）。
- 分级：R0 仅限纯文档/无行为配置（含代码即升 R1）；R1 需每 Issue Goal + 先 FAIL 复现测试 + `check` Receipt + Gate2；R2 触及 Gate/授权/状态机/持久化/并发/契约，需回归证据与回滚说明（改契约须 Accepted ADR）。
- 闭环：`systematic-debugging` 查根因 → `tests/unit/issues/issue-<id>.test.js` 先红后绿 → 四门禁 + `check` → `pr create --issue` → Gate2 → `loopx-flow merge`（禁网页合入后补账；`scripts/fast-fix-push.sh` 不得绕过 Gate2/Receipt）。

---

## Agent skills

- **技能清单**：见 `skills/README.md`。
- **Issue tracker**：GitHub Issues（`JustinIanAI/loopx-workflow`）via `gh` CLI，见 `docs/agents/issue-tracker.md`。
- **Triage labels**：`needs-triage` / `needs-info` / `ready-for-agent` / `ready-for-human` / `wontfix`，见 `docs/agents/triage-labels.md`。
- **Domain docs**：根目录 `GLOSSARY.md` + `docs/adr/`，见 `docs/agents/domain.md`。
