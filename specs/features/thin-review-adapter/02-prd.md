# PRD: thin-review-adapter

## 背景

KR4-Wave 1A 已入库 AcceptableTree L0/L1 与实时 Proof 校验，并退役 Git 跟踪的
`cli-surface-proof.*`。但 `loopx-flow review` 仍依赖单一 3,000 行脚本在内部拉起模型，
下游 Agent 无法在会话内直接复用原生 `loopx pr-review` 能力。

## 目标

1. 提供一等宿主委派协议：`loopx-flow review <pr> --prepare` 生成只读审查工作包，
   宿主 Agent 会话内直审后 `--submit` 提交，零嵌套模型进程。
2. 统一 Standalone 与宿主委派两条路径的证据拼装、本地预检、原生 `--check-result`
   校验、幂等发布与 Readback。
3. 完整继承 `#193@ef2316b` 的可靠性内核，消除并发接管、跨进程预算放大、
   半截 Salvage 与伪造收据风险。

## 非目标

- 不修改 LoopX 上游策略版本或五段式格式。
- 不引入新的模型供应商，不改默认审查模型。
- 不自批 Gate1/Gate2、不合并 PR。

## 关键需求

- `REQ-REVIEW-1`：审查必须走原生 `loopx pr-review` 契约（packet / check-result），
  禁止自造版式或伪造 verdict。
- `REQ-REVIEW-2`：审查可靠性不得回退（单胜者 owner.lock、跨进程预算、
  三件齐全 Salvage 披露、双轨收据校验）。
- `REQ-FAILCLOSED-1`：缺值、控制字符、HEAD 漂移、check-result 拒绝一律 fail-closed。
