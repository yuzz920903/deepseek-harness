---
description: "The team package group: shared tasks for subagent trees and coordinator-led role groups."
kind: "package-group"
---

# team/ — agent team coordination

English | [中文](README.zh.md)

## Summary

The Team packages let agents in a subagent tree share task ownership and dependencies, and let a coordinator Session coordinate manually created role Sessions within one Workspace. The service saves each root Session’s Team selection and task board, plus durable coordinator-to-subordinate role associations. The tool plugin exposes task operations, role-group discovery and messaging, and relationship context to the model. Subagent creation, discovery, messaging, and interruption remain in the subagent package family.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`agent-team/`](agent-team/README.md) | Shared task board, saved Team mode, and coordinator-led role associations | `ctx.agentTeams`, `ctx.agentTeamRoles` |
| [`tool-agent-team/`](tool-agent-team/README.md) | Exposes task tools and role-group discovery and messaging to eligible Agents | registers on `ctx.tools` |

<a id="related-documentation"></a>
## Related documentation

- [Agent Teams subsystem](../../docs/subsystems/agent-team.md) — task and role-group types, events, and service APIs.
- [Subagent packages](../subagent/README.md) — delegation, discovery, and communication.

<a id="dev-note"></a>
## Dev Note

None.
