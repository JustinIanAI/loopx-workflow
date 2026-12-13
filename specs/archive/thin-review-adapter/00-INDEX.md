# Feature Capsule: thin-review-adapter

- **Feature**: thin-review-adapter
- **Goal**: thin-review-adapter-goal
- **Branch**: feature/thin-review-adapter
- **ADR**: ADR-0034（AcceptableTree 分层验证与薄宿主 Review 适配器）
- **状态**: Gate1 待人工授权（DRAFT）

本胶囊记录 KR4-Wave 1B：按 ADR-0034 Component 4 落地薄宿主 Review 适配器
（`loopx-flow review <pr> --prepare` / `--submit`）+ 双模 L2 执行器，并精确移植
`#193@ef2316b` 经 3 轮对抗复审锤炼后的四项可靠性内核（POSIX owner.lock 单胜者、
跨进程总尝试/总时间预算、三件齐全 Salvage 披露、跨 worktree 双轨收据校验）。

1. [01-decisions.md](01-decisions.md)
2. [02-prd.md](02-prd.md)
3. [03-stories.md](03-stories.md)
4. [04-contract.md](04-contract.md)
5. [05-evidence.md](05-evidence.md)
