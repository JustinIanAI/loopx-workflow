> 历史本地记录（2026-11-30）。下文 613/613 与未提交/禁止发布说明仅适用于当时版本，不能视为当前 PR HEAD 的证据。2026-12-01 的后续修复、四门禁、CI 与 prepare 按 PR 最新准备评论及 Multica 附件核对。当前无新严格 Receipt；本文件未冒充 ingest 生成的新收据。
>
> **2026-12-01 状态（待 Stage B）**：当前 head 的四门禁已在本机独立干净 worktree 实测 exit 0（660 项：659 通过 / 0 失败 / 1 条件跳过，明细见 PR 正文与 TRE-198 回帖）。本环境没有可解析的项目 Goal registry（`.loopx` 下无 `registry.json`），无法运行 `loopx-flow check`，故**待 Stage B 在 Goal 环境生成严格 Receipt 并由 ingest 重写本文件**；在此之前不得手工把任何行填成 `passed`。

# 当前本地验证证据（2026-11-30）

版本：PR #135 head `7ae9c193161515fd926bd982fc3962c76991df00` 上的未提交修订。以下为本地执行事实，不是已推送 HEAD、CI 结果或质量 Receipt。

代码/测试文件 SHA256 清单随交付附件保存，规范化清单摘要：`ca6a77daa18e78af9982f43a3c52992c658991f449adac20d53ffa7ea00e01e6`。旧 `a1ae5a3` 的 318/318 和独立 QA 32/32 仅为历史，不用于证明本次修订。

## 修改与复现

- 实现前：新增 skipped 回归在 Mock 和真实 LoopX 均捕获 exit 0 / “同步完成”的原始误报；失败日志随交付保存。源→目标断言初次还暴露 macOS `/var` 与 `/private/var` 及相对 state 路径差别，已按实际文件解析路径，未移除内容断言。
- 实现后：cmd_sync 消费原生 JSON，skipped 明确未执行、exit 1、不重试；异常/无效结果有界重试并保留诊断。共享 helper、lib/paths.sh、lib/paths.js 未修改。
- Mock：真实门面子进程 + 替身 LoopX，覆盖 argv、退出码、重试、零调用、畸形结果、默认解析、真实 Git linked worktree 与非 Git cwd。
- Real：安装的 `loopx 2.3.0`；独立 HOME/runtime/registry。全部/单 Goal 同步后读取目标 registry，比对 Goal ID、project_id、state_file、source_registry，并检查状态文件、源和宿主 registry 未改。另测默认/显式全局 self-sync 与 linked worktree、非 Git 环境。
- 评审日志：仅测试夹具捕获 stdout/stderr，断言失败时完整报告并加 TEST FIXTURE 标识；没有全局关闭生产告警。重试显示实际 HTTP 429 或 503；两种均有 Mock 注入/重试/发布断言，不代表真实 GitHub 限流测试。

## 执行结果

- 前置哨兵：初次必需 skills/routes 缺失；按原生指引安装后 6/6、exit 0。仅技能安装降级，无 Gate/Receipt 绕过。
- sync 专项初次绿：24/24（Real 4、Mock 20）；随后补充两个 Real T4 环境用例，首轮全量中 sync 26/26（Real 6、Mock 20、跳过 0）。
- 评审/回复/限流专项：60/60，Mock、跳过 0。
- typecheck：首次 exit 127（tsc 未安装）；`npm ci` 按锁文件安装后重跑 exit 0。依赖安装未改变锁文件。
- lint、build：exit 0。
- 全量首轮：613 项、612 通过、1 失败、0 跳过。唯一失败为 native-dispatch 的缺 Goal 子场景在真实脏工作区先触发干净树保护；仅隔离该子场景至 clean Git 测试夹具，保留原退出码/错误断言，不改 Issue 业务代码。该文件专项重跑 7/7 通过，跳过 0。
- 最终四门禁：`npm run typecheck`、`npm run lint`、`npm run build`、`npm test` 全部 exit 0；全量 613/613，失败 0、跳过 0，耗时约 586 秒。sync 26/26（Mock 20、Real CLI 环境 6；其中 linked worktree/非 Git 两项验证门面前置阻断，不调用原生同步）。执行环境 Node 22.23.1 / LoopX 2.3.0。
- 最终正常通过日志没有 `HEAD (unknown)`、模拟 `111111…` 或限流重试夹具输出；失败诊断仍由断言按原始 stdout/stderr 完整保留。

## 授权边界

Owner 旧 gate=1 评论绑定 spec_commit `c221adc0028a9f8671ad230c2861d4f454c0b304`、contract_sha `d80a1e64e97730f058ecf867b50d92332d0d1ba21671d2858beadd4e42676fb6`；审批产物提交为 `7ae9c19`。旧评论、01-decisions 历史落款和 registry user_gate 均保留；新契约为 DRAFT 待重新授权。

在本地修订上执行 `approve contract sync-command --prepare`：exit 1，`工作区不干净，Spec-Commit 无法确定；请先提交`。前后原 Goal registry、宿主全局 registry、新契约文件的指纹均未改变。用户禁止本轮提交推送，因此没有伪造可发布 spec_commit 或新授权模板。后续允许提交并推送后，在新 PR head clean worktree 重新 prepare，由 Owner 审阅新 hash/提交并授权。

未执行正式 approve、Gate2、merge 或生成质量 Receipt；本地四门禁不等于已提交 HEAD 的严格收据。未验证真实 GitHub HTTP 429/503、Windows/其他 LoopX 版本，未据 Mock 外推。
