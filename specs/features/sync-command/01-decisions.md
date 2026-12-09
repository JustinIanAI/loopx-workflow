# 实现取舍：sync-command

- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-12-09 11:51:18)
- 方案批准：kcolkcolkk 于 TRE-143 评论 `01a2170d-ce07-76b3-a02f-e8124150fe78` 明确回复“同意本方案，范围限于github #6 第4项，继续”。此记录仅表示方案共识；正式 Gate1 仍由 approve contract 写入契约锁和 user_gate。
- 追溯：REQ-FACADE-1、REQ-FACADE-2、REQ-FAILCLOSED-1；ADR-0003、ADR-0007、ADR-0009。

按 design-grill 收敛并经上述评论确认的选择：

| 决策点 | 建议与依据 | 否决方案 |
| --- | --- | --- |
| 同步所有者 | 原审批版调用 `sync_global_required`；本次待批准修订仅在 cmd_sync 判定原生 skipped/JSON，由 run_loopx 透传 registry，保留共享 helper | 复制同步算法、另建 registry 或状态机 |
| 未指定 Goal | 不从 feature 分支猜测，不传 --goal-id，让原生命令同步所选源 registry | 隐式限定到当前 feature |
| 参数 | 只支持无参数、一次 `--goal-id <gid>`、独立 `--help/-h`；缺值、空白值、重复、未知或多余参数 exit 2 | 静默吞参或开放 replace-state/dry-run |
| 失败 | cmd_sync 保留最多三次尝试；skipped 不重试、exit 1；完整诊断；同步不触发 bootstrap/approve/merge/归档 | 无限重试、静默成功、失败回滚 LoopX 状态 |
| 既有流程 | feature/approve/merge 保持现状，独立入口不成为新的隐式回调 | 借机重构生命周期 |

复杂度：新增一个薄 shell 函数、usage 和路由；复用 lib/paths.sh，不改共享 helper 与默认路径解析。本次修订改变 cmd_sync 的 skipped 结果映射，需重新授权。初版为纯增量门面，依 ADR 准入矩阵不新立 ADR；产品命令清单及详细设计在实施时同步补齐。无旧实现待退役。

历史初版方案共识已获确认；本次依用户明确指令修订、验证及发布准备材料，正式授权仍待新 Gate1。

## 2026-11-30 本地修订（待 Owner 重新授权）

上述 APPROVED 落款是旧版本历史，未删除或代签新批准。本次按 TRE-144 指令补充 skipped 非成功语义（exit 1，明确未执行、不重试）及 T4/T7/T8，引用 REQ-FAILCLOSED-1、ADR-0024；不修改路径解析链。新行为/契约需新 prepare 和 Owner 确认，旧 gate=1 不覆盖本次修订。

## 2026-12-01 结果校验修订（待 Owner）

仅 cmd_sync 校验非空白字符串且唯一的目标 ID 列表，并核对指定 Goal 的精确成员关系；无参可返回空列表。stdout JSON 与 stderr 诊断分离，带警告的 skipped 不重试。503 测试用 t.after 清理 repo/sandbox。按用户授权提交推送后重新 prepare，不复用旧批准。

## 2026-12-01 linked worktree registry 对齐（待 Owner 重签）

取舍：接受主干口径，不给 `sync` 开例外。`REQ-CONTRACT-LOCK-1` 已把 registry 求值写死为四级顺序并点名 [ADR-0027](../../../docs/adr/0027-canonical-project-registry-for-linked-worktrees.md)（决策 2/5：「linked worktree 使用 canonical 主 checkout 的项目 registry；canonical 文件缺失时直接 fail-closed」）。该文本随 PR #134 于 2026-12-01T07:12Z 合入 `main`，**晚于**本胶囊 Gate1 签署（06:30Z），因此原 AC-4 / T4 的「linked worktree 必须 exit 1」断言被主干产品需求取代。改为「canonical 存在则正常同步、缺失才 fail-closed」，`sync` 与 feature/approve/merge 同源。

否决「在 `cmd_sync` 里对 linked worktree 提前 fail-closed」：那会让 `sync` 成为唯一不遵守 ADR-0027 的命令，属于堆砌第 4 套兜底层。本次不改 `lib/paths.sh`、不改 ADR-0027 状态（治理缺口见 GitHub #148）；契约实质变更需新的 Gate1，旧授权仅覆盖旧版本。
