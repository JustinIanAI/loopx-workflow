# goal-acceptance verify 真实载荷 fixture

来源：本机 `loopx 2.3.0`（`loopx-project/loopx@f4c5d6d7` 锚点）在**隔离沙箱**中实跑
`loopx goal-acceptance verify --goal-id <gid> --execute --format json` 捕获，未使用真实项目
Goal，也未读写主仓 `.loopx/registry.json`。

捕获方式（一次性脚本，考察后可删除）：

- 隔离目录：`.loopx/tmp/goal-acceptance-fixtures/`（`project/`、`runtime/`、`registry.json` 全在其中）
- registry/route 通过显式 `--registry` / `--runtime-root` 指向沙箱；`LOOPX_TMP_DIR` 同指沙箱
- 使用 `loopx.control_plane.testing.canary_harness.write_fixture_registry` 构造 Goal，
  并在沙箱内初始化 canonical authority（file provider）后 `goal-acceptance configure --execute`
- 验收检查为 `validation_argv = [python, -c, "assert Path('artifact.txt').read_text() == 'accepted'"]`

| 文件 | 命令 | 退出码 | 关键字段 |
|------|------|--------|----------|
| `verify-executed-passed.json` | `verify --execute`（artifact 存在且内容正确） | 0 | `executed=true, checks_passed=true, acceptance_ready=true, status="applied"` |
| `verify-executed-failed.json` | `verify --execute`（artifact 缺失） | 1 | `executed=true, checks_passed=false, acceptance_ready=false, status="applied"` |
| `verify-planned.json` | `verify`（**不带** `--execute`，复现 P1 fail-open 形状） | 0 | `executed=false, status="planned"`；**无** `checks_passed`，**无** `goal_id` |

所有这些真实载荷都**没有** `schema_version` 字段：`acceptance.py:523-543` 的
`public_goal_acceptance()` 只投影 `ok/status/goal_id/provider_revision/...`，因此消费方校验
必须按真实字段（`ok`/`status`/`executed`/`checks_passed`/`acceptance_ready`）识别，不能要求
`schema_version`。

载荷内 `provider_revision` / `operation_id` / `contract.digest` 均为沙箱生成的合成值，
不含个人数据或绝对路径；保留原值以证明来自真实 CLI，而非手写。
