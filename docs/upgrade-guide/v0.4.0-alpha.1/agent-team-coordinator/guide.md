---
kind: upgrade-guide
description: "Agent Team leader roles use coordinator names and identifiers; update custom presets, SDK imports, and team_report callers that use the former router vocabulary."
---

# Agent Team roles use coordinator identifiers

English | [中文](guide.zh.md)

## Change

The shipped Agent Team leader preset is now `agent-team-coordinator` with display name `AT-coordinator` (previously `agent-team-router` and `AT-router`). `@deepseek-ai/dsh-agent-team` replaces `AGENT_TEAM_ROUTER_ROLE` with `AGENT_TEAM_COORDINATOR_ROLE`, and `TeamReportNeededFrom` together with the `team_report` blocker field `needed_from` use `coordinator` instead of `router`. Custom launch patches, profile overlays, SDK imports, and instructions that name the old preset or enum value must migrate. Existing `agent-team-router` Session preset records, `AT-router` role identifiers, and persisted `team/report` records containing `router` remain readable and are presented as coordinator.

## Migration

1. Replace `agent-team-router` with `agent-team-coordinator` in custom preset patch files and profile overlays, and update displayed role names from `AT-router` to `AT-coordinator`.
2. Import `AGENT_TEAM_COORDINATOR_ROLE` from `@deepseek-ai/dsh-agent-team`, and use `coordinator`, `user`, or `external` as `TeamReportNeededFrom`.
3. Update custom model instructions and `team_report` callers to pass `needed_from: "coordinator"` instead of `"router"` when the coordinator must act.
4. Do not rewrite Session logs or `agent_team_roles` storage: legacy `agent-team-router`, `AT-router`, and persisted `router` report values are read as coordinator.
5. Run `pnpm run typecheck` for SDK consumers, restart dsh, and confirm the preset menu shows `AT-coordinator` with internal id `agent-team-coordinator`.
