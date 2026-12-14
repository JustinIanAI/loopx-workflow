---
name: workflow-conductor
description: "L0 cognitive router and cold-start context guard. Run status --next --json first, follow recommendation.skill and gate_requirements, enforce Gate1/Gate2 human stops, and run drift_alarms recovery commands."
---

# Workflow Conductor (#45)

1. **Cold-Start Budget (<= 3%)**: Load only `AGENTS.md`, `loopx-flow status --next --json`, and the single skill named in `segments.recommendation.skill`.
2. **Autonomous Progression**: Advance non-gate stages continuously using `segments.recommendation.command`. Stop **only** at `gate1` (`approve contract`) and `gate2` (PR Approve / `release-approve`).
3. **200h+ Drift Recovery**: If top-level `drift_alarms` is non-empty, execute each `recovery_command` in order before resuming work. Never trust stale `05-evidence.md` prose over same-head receipts or `npm run prove:freshness`.
4. **Controlled Fallback**: If `bin/loopx-flow` lacks a capability, disclose the exact native `loopx` command and gap in the delivery report (`REQ-FACADE-2`).
