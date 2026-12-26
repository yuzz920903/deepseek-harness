---
description: "Task-board tools, typed reports, role-group discovery and messaging, and guidance for Team and role Sessions."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-agent-team

English | [中文](README.zh.md)

## Summary

This package lets every agent in a subagent tree create, claim, and complete shared tasks, and lets coordinator-led Agent Team role Sessions share a task board, submit typed reports, discover one another, and message their coordinator or subordinates. It adds four task schemas, typed report and role-group schemas, and both guidance surfaces. Ordinary subagent controls own subagent discovery, messaging, interruption, and inbox waiting. The base bundle loads the service and tools; new Sessions default to Team mode off.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Task tools are offered to an Agent while its root Session enables Team mode or while the Agent belongs to a coordinator-led role team with a shared board. `team_report` is offered to attached role subordinates. Prompt providers read the same state when evaluated. Ordinary subagent controls remain available.

Mount this package with `@deepseek-ai/dsh-agent-team` when models need the shared board. A subagent tree's root and descendants receive identical task schemas and task policy; a coordinator-led role team receives the same task schemas and a role-team policy.

### When to choose it

Choose it whenever the Team domain is mounted and models should use the board; without it, the board is reachable only through `ctx.agentTeams`. Teammates are created and reached through the standard `subagent`, `subagent_fork`, `send_message`, `list_agents`, and `interrupt_agent` tools, so the composition also needs `@deepseek-ai/dsh-tool-subagent` and `@deepseek-ai/dsh-tool-subagent-control`.

### Smallest working example

The plugin takes no configuration; mount it beside the Team domain as in the [agent-team setup](../agent-team/README.md#smallest-working-setup):

```yaml
- id: tool-agent-team
  name: '@deepseek-ai/dsh-tool-agent-team'
```

A row that sets `interrupt`, `freshProvider`, or `forkProvider` does not activate, and dsh names the key in its startup warning. The [upgrade guide](../../../docs/upgrade-guide/v0.2.1-rc.2/agent-team-subagents/guide.md) maps the removed tools and keys to their replacements, and the generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-agent-team) records the empty configuration.

Ask the Lead to start a subagent to review the diff, add a review task, and wait for its result. The `description` explains the subagent’s work; the returned name addresses it.

### What the model can do

The task tools complement the ordinary subagent controls:

- **Manage the task board** — `team_task_create`, `team_task_list`, `team_task_get`, and `team_task_update` add, browse, read, and update shared tasks for subagent trees and coordinator-owned role teams.
- **Discover role Sessions** — `team_list_role_sessions` lists other ordinary non-archived AT role Sessions in the same Workspace with roles, labels, capabilities, assigned coordinators, live status, optional context usage ratio, and latest report cards.
- **Report typed outcomes** — `team_report` records progress, waiting, ready, blocked, failed, or dropped with verification, artifacts, an actionable blocker, next action, and retryability.
- **Wait for inbox input** — `wait_agent` belongs to `@deepseek-ai/dsh-tool-subagent-control` and remains available without this package.
- **Create and reach teammates** — `subagent`, `subagent_fork`, `send_message`, `list_agents`, and `interrupt_agent` come from the subagent tool packages and are unchanged by this package.

Task `owner` arguments accept the names that `list_agents` shows in a subagent tree (`lead`, a full name such as `reviewer/checker`, or a Session id), or, in a role team, `"coordinator"`, a Session id, or a unique direct role name. Task results report `owner` as that name, or as the Session id when the owner has no name; `unowned: true` filters tasks without an owner, while `unowned: false` selects assigned tasks. The `owner` and `unowned` filters cannot be combined. The domain service authorizes `ownerId` Session ids and saves the full name in `ownerName` at assignment. The root or coordinator may reassign to itself or an eligible member; historical roster records grant no authority. Other agents claim ready tasks themselves. Updates enforce ownership and revision checks.

`write_scopes` accepts advisory file or directory prefixes relative to the workspace root, with no absolute paths or `..` segments. Omit it or pass `[]` when creating a task with no workspace writes. For `edit`, omission keeps existing scopes and `[]` clears them.

### Role-team discovery and messaging

Every ordinary AT role Session receives `team_list_role_sessions`. Role Sessions with a coordinator or at least one direct subordinate also receive `team_send_message`: a coordinator passes a direct subordinate's `session_id`, or `role` when exactly one current direct subordinate has that role, while a subordinate may omit the target to message its coordinator. A missing or ambiguous role fails and never falls back to another role. Archiving a subordinate removes it from the coordinator's current context, so the next model request sees the missing role. The tool resolves a cold recipient through the Agent registry and preset registry, steers the accepted message into its inbox, and returns only acceptance. A subordinate's final assistant answer is reported to its coordinator automatically when a turn completes. Association, discovery, messaging, and task-board access stay within one Workspace.

### Role-team task board and typed reports

A coordinator Session owns one task board for its attached role team. The four `team_task_*` tools dispatch to `ctx.agentTeamRoles` when the caller is in a role team; the coordinator is the Lead, attached direct subordinates are eligible assignees, and only the coordinator can reassign. A cold coordinator is restored before access, and role-team tasks do not require Team mode. Owners accept a Session id, `"coordinator"`, or a unique direct role name.

Attached subordinates also receive `team_report`. The tool stores a typed `team/report` event in the coordinator Session log and flushes it; `waiting`, `ready`, `blocked`, `failed`, and `dropped` are delivered immediately to the coordinator as compact structured `agent-message` JSON, while `progress` updates the directory entry without waking the coordinator. A blocked report requires a blocker. `team_list_role_sessions` returns directory entries with live status, optional context usage ratio, and the latest report.

### What success and failure look like

Task tools return compact JSON task views or pages. Stale revisions, unauthorized actions, unready tasks, unavailable owners, and unconfirmed persistence return errors.

Role tools return compact JSON; non-role callers, missing relationships, unavailable target Sessions, and missing or ambiguous roles return errors (`TEAM_ROLE_UNAVAILABLE` and `TEAM_ROLE_AMBIGUOUS`). Report persistence failure is `TEAM_REPORT_PERSISTENCE_UNCONFIRMED`; report delivery failure after a durable write is `TEAM_REPORT_DELIVERY_FAILED`. Unassigned subordinates cannot submit reports (`TEAM_ROLE_NO_LEADER`), and coordinators cannot report upward (`TEAM_ROLE_NOT_SUBORDINATE`).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the adapter and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

The adapter is built on five commitments:

- **Session-selected tools.** The adapter adds the shared task tools to Team-mode roots and descendants and to coordinator-led role teams with a shared board; attached role subordinates also receive `team_report`. The domain service resolves authority when called.
- **One tree tool family.** For subagent trees, Team registers no messaging, listing, or interruption tool; the standard subagent tools serve Leads and teammates alike. Role Sessions use the separate role-group tools.
- **Declared results, compact JSON.** Every tool declares its complete result schema and renders that value as compact JSON, so the compiler checks `execute` against what the model is promised and no result spends tokens on indentation.
- **The domain owns authority.** Tools delegate to `ctx.agentTeams` or `ctx.agentTeamRoles`, which enforce Lead authority, CAS revisions, and role relationships; the adapter adds no weaker path.
- **Role channels stay scoped.** Every role Session sees `team_list_role_sessions`; `team_send_message` appears only with a live coordinator relation, `team_report` only for attached subordinates, `agent-team:roles` adds relationship entries only with that relation, and delegate checks go to `ctx.agentTeamRoles`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry, removed-key rejection, Team and role-team policy, and four per-Agent task tools |
| [`src/role-tools.ts`](src/role-tools.ts) | Role-team runtime context, discovery, messaging, and typed report registration |

### Policy and tools

One plugin registration provides a dynamic `team:policy` section and four task tools in an `AgentToolRegistry` that `ctx.tools` includes. The section and each Agent's tool set follow the root Session's Team mode, or the role team's board and report channel. An unavailable root disables subagent-tree Team tools and guidance. Tree authority comes from `ctx.subagents.rootOf(agent)`; role-team authority and cold coordinator restoration come from `ctx.agentTeamRoles`. Task owners remain Session ids. Owner arguments resolve through `ctx.subagents.resolveName()` in a subagent tree, or through `ctx.agentTeamRoles.resolveRoleTaskOwner()` in a role team; neither grants authority. Results replace the saved `ownerId` and `ownerName` fields with `owner: ownerName ?? ownerId`. Displaying a task or editing its content requires no descendant catalog reads. Identity, discovery, communication, and waiting belong to [subagent controls](../../subagent/tool-subagent-control/README.md) and keep that ownership when Team mode switches; enabling Team mode removes only their result report instruction. The subagent runtime delivers final results. Every ordinary role Session receives `team_list_role_sessions` and the `agent-team:roles` runtime context from the same registry; a live relationship adds `team_send_message`, an attached subordinate adds `team_report`, and `ctx.agentTeamRoles` owns relationship authorization, shared task access, and report persistence.

### Scoped registration and teardown

The plugin sets an Agent's task tools when the Agent is created, forked, or resumed, and when a child joins its tree on `subagent/start`; a failure to read the root's mode, other than for a child without a live root, fails the Agent's creation. It updates every Agent on a `team/mode` Session event and after `agent/disposed`, so a child whose root is gone loses them, and it updates the Agents that exist when it loads. It synchronizes role tools on `agent-team/roles-changed`, `agent-preset/selected`, and when `ctx.agentTeamRoles` becomes available. Policy text is evaluated during prompt assembly; a role team receives `ROLE_TEAM_POLICY` instead of the subagent-tree policy. After the policy has been admitted, disabling Team mode appends a notice withdrawing it; unloading this plugin appends its retirement notice on the next accepted assembly. A task tool withdrawn while a step runs fails that step's unstarted calls as `UNKNOWN_TOOL`, and task operations check the current mode when applicable. Plugin disposal removes all registrations through their owning effects.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the domain service to the subagent controls and the exact schemas.

- [agent-team package](../agent-team/README.md) — the `ctx.agentTeams` and `ctx.agentTeamRoles` domain services behind these tools.
- [Agent Teams subsystem](../../../docs/subsystems/agent-team.md) — durable Team types and service API.
- [Subagent control tools](../../subagent/tool-subagent-control/README.md) — messaging, listing, interruption, and inbox waiting.
- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-agent-team) — every tool schema the model receives.

-----

<a id="model-experience"></a>
## Model Experience

### Team policy system prompt

#### What the model sees

Every Team member's system prompt carries one `team:policy` section; the Lead and every teammate see the same text:

##### Team policy

```markdown
Agent Teams is available in this session.

The Team Lead and all teammates share the same working directory and filesystem. Edits are immediately visible to every member. Split write work into disjoint scopes, record expected write scopes on shared tasks, and use task dependencies when work must be ordered. Write-scope overlap is advisory, not a lock.

Use the names returned by subagent, subagent_fork, or list_agents as owner when assigning or filtering shared tasks. The root can reassign tasks to itself or any continuable descendant; other agents claim ready tasks themselves. Shared-task workflow is list, get, claim with the current revision, perform the work, then complete. Task readiness never starts an owner. The root agent must wait for required teammates before giving the final answer.

Task changes do not end wait_agent calls, add inbox messages, or start idle agents. Use send_message when another agent needs to act on a task.
```

##### Role-team policy

```markdown
Agent Teams is available in this coordinator-led role team.

The coordinator and its attached role Sessions share the task board stored in the coordinator Session. The coordinator can reassign tasks; every member can create tasks, claim ready tasks, update its own work, and complete verified tasks. Use blocked_by for ordering and write_scopes for advisory file coordination; write scopes are not locks.

Use a session id, "coordinator", or a unique role name as task owner when assigning. Task readiness changes never start an Agent; use team_send_message when another member must act. Attached subordinates report progress and outcomes with team_report; waiting, ready, blocked, failed, and dropped reports reach the coordinator immediately.
```

#### Token effect

The applicable policy is a fixed cost on every request of every member. Subagent-tree members see `TEAM_POLICY`; role-team members see the role-team variant.

#### KV Cache effect

The text is identical for the Lead and every descendant—or for the coordinator and its role team—and does not change while membership and the plugin stay fixed, so it keeps a stable system-prompt prefix, including between a parent and its `subagent_fork` child. Loading or unloading the plugin changes the system prompt of every member and invalidates their cached prefixes.

### Task tool schemas

#### What the model sees

Every member receives the same four task schemas in the [generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-agent-team). The same schemas serve subagent trees and coordinator-owned role-team boards. Results are compact JSON task views or pages. Root-only reassignment is enforced at execution, not through different schemas.

#### Token effect

The four schemas are a fixed cost per request when the task board is available. Tool results add compact JSON; `team_task_list` returns at most 100 tasks per page. An owner name is usually shorter than the 36-character Session id it replaces.

#### KV Cache effect

The schemas are identical for the Lead and every descendant, including `subagent_fork` children, and for a role-team coordinator and its attached subordinates, so related members share the same task-tool prefix. Tool results append after the reusable prefix. Loading or unloading the plugin changes every member's tool list and invalidates their cached prefixes.

### Role tool schemas

#### What the model sees

Every ordinary AT role Session receives `team_list_role_sessions`, which returns directory entries for other ordinary non-archived role Sessions in the same Workspace with role, label, capabilities, assigned coordinator, live `running`/`idle`/`offline` status, optional context usage ratio, and the latest report card. Every ordinary role Session also receives the `agent-team:roles` runtime context; a role Session with a coordinator or direct subordinate additionally receives `team_send_message`, an attached subordinate receives `team_report`, and a coordinator or attached subordinate receives the shared `team_task_*` tools. An unassigned role Session sees the directory tool and a context line naming its role without a relationship, message tool, task board, or report tool. The role context lists only current attachments, and `team_send_message` accepts `session_id` or a unique `role` for a coordinator; a missing or ambiguous role fails. All role and report schemas appear in the [generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-agent-team).

#### Token effect

`team_list_role_sessions` adds its fixed schema to every role Session and contributes result rows only when called. `team_send_message` adds one schema only while a role relationship exists; `team_report` adds one schema to attached subordinates and returns only a compact report id and state. The role context grows with current direct membership and changes after attach, detach, or archive; delivered report messages add their structured JSON only to the coordinator.

#### KV Cache effect

A role Session receives role tool schemas when created or when its relationship changes; the coordinator or attached subordinate receives the four task schemas, and only attached subordinates receive `team_report`. A relationship or archive change alters that Session's tool list and next runtime-context snapshot without changing unrelated Sessions. Live status and latest report cards stay in the directory result, not in the cached prompt prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits describe what the policy and tools cannot guarantee for a team. They are current package constraints, not a comparison with other collaboration surfaces.

- **Prompt policy is coordination, not confinement** — it cannot stop Bash or external processes from writing overlapping files.
- **Task authority needs a live or restorable root** — tool availability does not guarantee that the caller’s root or role-team coordinator remains available when an operation executes.
- **No Web controls** — browser task-board presentation is outside this runtime package.
- **Generic Web tool rows** — `team_list_role_sessions`, `team_send_message`, and `team_report` register no keyed Web card, so the built-in client shows their raw arguments and results through the generic row.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
