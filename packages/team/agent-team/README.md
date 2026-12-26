---
description: "Coordinate Agent Teams through a durable shared task board, coordinator-led role groups, and typed reports."
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-team

English | [中文](README.zh.md)

## Summary

`dsh-agent-team` adds a durable shared task board to an existing subagent tree, stores coordinator-to-subordinate associations between manually created role Sessions, and records typed role-team reports. Subagent members use standard subagent tools; role Sessions share the coordinator Session's task board, discover one another, submit structured progress and outcomes, and message their coordinator or direct subordinates through Team tools. Team adds compare-and-set task ownership. Mount `dsh-tool-agent-team` for these tools. Subagent tree members share one checkout.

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

New Sessions, including ordinary forks, default to Team mode off. See the [Session-mode upgrade guide](../../../docs/upgrade-guide/v0.2.1-rc.2/session-team-mode/guide.md). Select **Use Agent Teams** in the root Session’s model and reasoning menu. Turning it off hides Team tools and guidance from subsequent steps throughout the tree while retaining tasks and subagents. The saved selection survives restart; a historical task board without a saved selection remains enabled.

Set `defaultEnabled: true` to enable new root Sessions, including ordinary forks, before their first model step. Initialization saves the selection as `team/mode`; a save failure rejects Agent creation. Existing selections take precedence, and resuming a Session never applies the default, including when no selection was saved. Descendants use their live root's mode. The [SDK configuration guide](../../../docs/user/guide/python-sdk.md#enable-team-mode) includes a ready-to-use patch; the standard bundle keeps this option off.

Mode changes take effect without waiting for queued task mutations. Each mutation checks the current mode when it starts: an admitted operation finishes, while queued work is rejected if Team is still off when it starts. Enabling again permits subsequent operations. A failed save leaves an appended selection active; retrying the same selection saves without another mode record.

Add this package when subagents need durable shared task ownership and dependencies. Mount it with `@deepseek-ai/dsh-tool-agent-team` for model tools.

### When to choose it

Choose it when delegated agents must divide and track shared work. Plain subagents suffice when no shared board is needed. Team does not create isolated working directories, coordinate across processes, or automatically release task owners.

### Smallest working setup

<a id="smallest-working-setup"></a>

Mount both Team packages in a composition that already provides continuable subagents, their messaging tools, and durable session storage, such as a profile built on `@deepseek-ai/dsh-base`:

```yaml
# smallest Team addition over a composition with continuable subagents
- name: '@deepseek-ai/dsh-agent-team'
- name: '@deepseek-ai/dsh-tool-agent-team'
```

For example, ask the model to start a subagent to review the diff and track its work on the task board. Configuration fields are optional and validated at startup:

| Field | Default | Meaning |
|---|---|---|
| `maxTasks` | `256` | Maximum non-deleted tasks on the board |
| `defaultEnabled` | `false` | Save Team mode on for new roots without an existing selection |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-agent-team) is the exhaustive source for every accepted field and its JSDoc. A row that sets `maxMembers`, `maxMessageBytes`, or `disposalTimeoutMs` does not activate, and dsh names the key in its startup warning; the [upgrade guide](../../../docs/upgrade-guide/v0.2.1-rc.2/agent-team-subagents/guide.md) lists the replacements.

### Teammates

Ask the Lead to start a subagent with a `description` of its work: `subagent` starts fresh, while `subagent_fork` inherits completed turns. The returned name, such as `reviewer`, addresses the teammate; pass `name` to choose it. Names are unique among one creator's children, while descriptions may repeat.

Every root agent and its descendants form one Team. Task assignment accepts the root or any reachable continuable descendant discovered by the subagent runtime, at any depth. Historical roster records remain readable but grant no assignment authority.

### Messages between teammates

Members use standard `list_agents` to discover the tree and `send_message` to contact another member by name. The subagent runtime owns routing, sender attribution, and cold restoration.

### Shared task board

Any member can add a task with a title, details, optional dependencies on other tasks, and optional hints about which files it will touch. A task is claimable only while pending and when every dependency is complete. A rejected claim identifies a non-pending status or unfinished dependencies with `TEAM_TASK_BLOCKED`; ownership checks still run first.

A member claims a task to start work, completes it, releases it, or reopens it. The root can reassign a task to itself or any reachable continuable descendant. Other members claim tasks themselves. Every change is compare-and-set, so stale updates cannot overwrite newer work.

Pending and in-progress tasks report advisory warnings when their write scopes overlap another in-progress task. Completed and deleted tasks report no overlap warnings. Warnings never block operations. Deleted tasks stay in history but disappear from the active list.

### Role Sessions and coordinators

Sessions created with a shipped AT preset join the role group: `AT-coordinator` (`agent-team-coordinator`) is the main agent, while `AT-developer` (`agent-team-developer`) and `AT-tester` (`agent-team-tester`) are subagents. `AT-*` preset ids are also recognized. Existing `agent-team-router` preset records and `AT-router` role identifiers remain recognized as coordinator. A coordinator may own direct subordinates using other AT role presets; a subordinate has at most one coordinator, and a coordinator cannot be attached as a subordinate or nested. Associations, selection, discovery, messaging, and task-board access stay within one Workspace. The [Web role picker](../../client/ui-agent-team/README.md) links a new blank AT Session before its first message; the [Session menu](../../client/ui-agent-team/README.md) or `ctx.agentTeamRoles.assignSubordinate` creates or changes an association, and `unassignSubordinate` removes it. `listAssignments` returns active associations.

The association is stored in the `agent_team_roles` storage domain, so it survives restart without rewriting either Session log. Archiving a Session removes its associations: an archived subordinate disappears from its coordinator's current context, an archived coordinator leaves its former subordinates without a leader, and unarchiving does not restore the link. Every ordinary AT role Session can list other role Sessions in the same Workspace through `team_list_role_sessions`; the coordinator's runtime context lists every current direct subordinate with its Session id, role, label, and captured capability description, and a subordinate's runtime context names its coordinator. A coordinator whose required role is absent reports the missing role instead of doing that role's work; `team_send_message` with a missing role fails. The [tool package](../tool-agent-team/README.md) owns the model-facing tools and context text.

### Role-team task board and typed reports

A coordinator Session owns the shared task board for its role team through the same `team/task` events and `agentTeam` projection used by subagent trees. The coordinator is the Lead and its attached direct subordinates are the eligible assignees. Members use the four `team_task_*` tools to create, list, read, and update tasks; only the coordinator can reassign. Owner arguments accept a Session id, `"coordinator"`, or a unique direct role name. A cold coordinator is restored before board access, and role-team tasks do not require a saved `team/mode` selection.

An attached subordinate records typed progress and outcomes with `team_report`. Each report is stored as a `team/report` event in the coordinator Session log, and the host-only `teamReports` projection keeps the latest report per reporting agent. `waiting`, `ready`, `blocked`, `failed`, and `dropped` reports reach the coordinator immediately as compact structured `agent-message` notifications; `progress` updates the directory entry without waking the coordinator. A blocked report must name the blocker, who can remove it, and optionally the smallest action. Delivered states suppress the duplicate free-text message for that turn.

`team_list_role_sessions` returns directory entries that combine role identity and capabilities, live `running`/`idle`/`offline` status, optional `contextUsedRatio` from token-meter data, and the latest report card. Full report history stays in the coordinator Session's append-only log. The package does not derive a performance score without an independent evaluator.

### Waiting and interruption

The standard `wait_agent` tool waits for the exact caller’s next-step inbox and works without Team mode; see [subagent controls](../../subagent/tool-subagent-control/README.md#wait_agent). Task changes and Team mode changes do not end waits, add inbox input, or start idle Agents. Use `send_message` when an Agent needs to act on an update.

When the [subagent control plugin](../../subagent/tool-subagent-control/README.md#use-this-package) enables `config.interrupt`, an ancestor can stop a descendant’s current turn with `interrupt_agent`. Built-in configurations disable this tool by default. Interruption keeps unclaimed queued messages and leaves task ownership unchanged.

### What success and failure look like

Success returns the committed task revision. Unknown owners, unready tasks, stale revisions, unauthorized mutations, and exhausted task limits report typed errors.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the service and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

The service is built on five commitments:

- **One tree identity.** The subagent runtime resolves the root and discovers descendants; Team maintains no second membership authority.
- **Durable log, derived state.** The Lead log owns tasks and child catalog facts; each target Agent owns accepted messages.
- **Explicit authority.** Every service method takes the exact live calling `Agent`; a task owner or the Lead mutates a task, and only the Lead reassigns one.
- **Bounds that fail loud.** `maxTasks` is a validated deployment value, and exhaustion reports a typed error instead of reusing an id.
- **Role coordination reuses Team storage.** Coordinator associations stay in their own domain; role tasks and reports reuse the existing task events, `agentTeam` projection, and Session log.

Task commits stay separate from Agent input waiting; [`wait_agent`](../../subagent/tool-subagent-control/README.md#wait_agent) waits only on the caller’s inbox.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry, configuration validation, and task service registration |
| [`src/role-team.ts`](src/role-team.ts) | Durable role associations, role-group discovery, role task board, typed reports, ordinary-Session messaging, and automatic fallback reports |
| [`src/role.ts`](src/role.ts) | Browser-safe AT preset classification and main-agent/subagent position helpers |
| [`src/task-board.ts`](src/task-board.ts) | Task CAS commands, DAG validation, and derived views for subagent and role-team boards |
| [`src/journal.ts`](src/journal.ts) | Serialized Lead-log transactions and commit notification |
| [`src/projection.ts`](src/projection.ts) | Replay of saved mode and task records, publishing the `agentTeam` client view |
| [`src/report-projection.ts`](src/report-projection.ts) | Host-only replay of typed reports, retaining the latest report per reporting agent |
| [`src/task-view.ts`](src/task-view.ts) | Pure task readiness and write-overlap derivation shared by the task board and client view |

### Team identity and membership

The subagent service resolves the exact live caller’s root through `subagents.rootOf()`. Intermediate creators may be offline. An ordinary Session fork leads a new tree. Team uses that root Session as the board owner without a separate membership object.

### Task assignees

Reassignment resolves the root or a continuable descendant through the same discovery used by `list_agents`. Historical `team/member` records remain in the Session log and cannot authorize assignment. Coordinator-led role teams resolve reassignment targets from current attached direct subordinates; the coordinator may assign to itself, a subordinate Session id, or a unique direct role name.

### Messages and historical mailbox

Peer messaging, Steer delivery, cold resume, and sender framing belong to the subagent runtime. Historical `team/message/queued` and `team/message/delivered` records and `team-message` sources remain decodable but are never delivered or acknowledged.

### Shared task board

Tasks are complete versioned snapshots. Mutations require `expectedRevision`; stale updates report `TEAM_TASK_STALE_REVISION`. Numeric `task-<n>` ids stay within the safe-integer range. Deleted tasks remain replay tombstones but do not consume `maxTasks` or appear in `listTasks()`. Normalized workspace-relative `writeScopes` warn about overlapping in-progress work without blocking claims or authorizing writes. The same snapshot, revision, dependency, and write-scope rules apply to a coordinator-owned role-team board stored in the coordinator Session log; it does not require Team mode.

### Durability model

Team requires `sessionPersistence` before activation. `Service.init` awaits registration of the `agentTeam` projection before publishing service readiness. The journal retains the returned handle and reads task state through `stateOf(session)`; callers use the Team service rather than registering another reader.

Task mutations honor cancellation before appending `team/task` to the exact live root Session, then await the flush. Cancellation cannot retract an appended record. A failed flush or one with no participating listener raises `TEAM_TASK_PERSISTENCE_UNCONFIRMED` with the task id and revision: the task is already visible, but durability is unknown. Read that task before retrying. Task records remain log-only. No committed task or historical payload generation is rewritten.

Role-team reports append one `team/report` event to the coordinator Session and flush before delivery. A failed or unparticipated flush raises `TEAM_REPORT_PERSISTENCE_UNCONFIRMED`; the report is already visible, so inspect the latest report before retrying. Delivery uses the existing `agent-message` relay and never rewrites the report event. The Session append-only log, synchronous `session/event`, and `sessionProjections` drive are the event stream; task and report state are its projections rather than separate stores.

The projection ignores historical roster and mailbox records without validating or retaining their payloads. It stores only the task board, saved mode, and recovery metadata. Version-7 checkpoints without `ownerName` remain usable; suffix replay records names from later task events without backfilling historical tasks. Incompatible projection checkpoints rebuild from the unchanged Session log; see the [upgrade guide](../../../docs/upgrade-guide/v0.2.1-rc.3/team-projection/guide.md).

### Disposal

Unloading the service unregisters the projection. The retained handle remains readable and folds Session events on demand while admitted work settles. Team owns no Agent: teammates remain under the subagent runtime, which owns their capacity, settlement, and teardown.

### Browser projection

The `agentTeam` projection publishes non-deleted task views and any failure beside the last valid state. Historical roster and mailbox records cannot cause a task-board projection failure. A failed projection rejects task reads and mutations with `TeamError` `TEAM_STATE_CORRUPT` without appending task events. Mode selections can still be saved and applied, including disabling Team; the projection failure remains visible. Invalid mode payloads retain the last valid selection and publish a projection failure. Role-team tasks publish through the coordinator Session's `agentTeam` projection; `teamReports` is host-only and is not sent to browsers. The [subsystem reference](../../../docs/subsystems/agent-team.md#web-projection) defines the wire types.

The [Web UI](../../client/ui-agent-team/README.md) displays tasks, opens the new-session link picker, and provides Session-menu dialogs for associating role Sessions with coordinators and removing links. Ordinary subagent navigation owns the member list; task owner labels display the owner's full name, or its Session id when the owner has no name.

### Role-team associations and delivery

`AgentTeamRoleService` opens the `agent_team_roles` domain and indexes assignments by subordinate Session id. Only ordinary Sessions whose current preset resolves under `agent-team-` or `AT-` can participate; coordinator validation, self-association, and coordinator-as-subordinate rejection run before the durable write. When the optional Workspace registry is composed, the service hides associations whose Sessions are in different Workspaces or archived, removes archived associations from storage after `workspace/session-archived`, and rechecks Workspace membership after asynchronous restoration before delivery. A write emits `agent-team/roles-changed` after durability, and a failing observer is logged without rejecting the committed association.

The service lists other ordinary non-archived role Sessions in the caller's Workspace through `listRoleSessions()`, including each member's role, label, capabilities, assigned coordinator, live status, optional context usage ratio, and latest report card. It tracks assistant output for a subordinate role Session's open turn and delivers the final text, or a short failure status, to the coordinator as an `agent-message` after the turn ends. It resolves a cold recipient through the Agent registry and preset registry, deduplicating concurrent restorations. Labels and capability text captured by an association are snapshots, so cold runtime context needs no Session read. `team_report` records typed reports in the coordinator Session and delivers decision states immediately, suppressing the duplicate free-text message for that turn.

The role-team task board reuses `TeamTaskBoard` with the coordinator Session as the board root, role-aware assignee resolution, and no Team mode requirement. Its tasks therefore share the existing `team/task` events and `agentTeam` projection. A cold coordinator is restored through the existing deduplicated role-session resume path before task access. `teamReports` is a host-only projection registered alongside the shared `agentTeam` projection; it retains only the latest report per agent while the full history remains in the coordinator Session log.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the shared subsystem types to the tool surface, the subagent runtime, and the upgrade guide.

- [Agent Teams subsystem](../../../docs/subsystems/agent-team.md) — durable Team types and the `ctx.agentTeams` and `ctx.agentTeamRoles` service APIs.
- [tool-agent-team package](../tool-agent-team/README.md) — task tools, role messaging, and shared-board policy.
- [Web Agent Team UI](../../client/ui-agent-team/README.md) — manual coordinator assignment and the task board.
- [Subagent runtime](../../subagent/subagent/README.md) — continuable children, messaging, interruption, and lifecycle that teammates use.
- [Upgrade guide](../../../docs/upgrade-guide/v0.2.1-rc.2/agent-team-subagents/guide.md) — replacements for the removed Team tools, service methods, and configuration keys.

-----

<a id="model-experience"></a>
## Model Experience

### Task views and errors

#### What the model sees

The model reads task views through task-tool results. Host views and the durable task record identify owners by `ownerId`, a Session id, and retain the immutable full name in optional `ownerName`. Claim and reassignment save both fields together; release, reopening, and unassignment clear both. Historical tasks without `ownerName` display `ownerId`; [task tools](../tool-agent-team/README.md) show the owner's name to the model. Stale updates report the current revision. Task updates do not end `wait_agent`; send an explicit message when a member needs to act on an update.

#### Token effect

Each task result adds a compact task view. Task updates add no inbox messages.

#### KV Cache effect

Task records stay outside model history. Task results append after the reusable request prefix.

### Role-team context and reports

#### What the model sees

Every ordinary AT role Session receives one runtime-context contribution naming its role and current direct relationships, the shared task-board rule, and the `team_report` outcome rule. A coordinator also sees each currently attached subordinate's Session id, role, label, and capabilities plus the rule to report a missing role instead of doing that role's work; a subordinate sees its coordinator's Session id, role, label, and capabilities and the rule that final answers arrive automatically. The list updates after attach, detach, or archive. `team_list_role_sessions` returns directory entries with role, label, capabilities, assigned coordinator, live `running`/`idle`/`offline` status, optional context usage ratio, and the latest report card. `team_task_*` reads and mutates the coordinator-owned task board through the same compact task views as subagent trees. `team_report` records typed progress or outcome; `waiting`, `ready`, `blocked`, `failed`, and `dropped` arrive at the coordinator as compact structured `agent-message` JSON, while `progress` stays on the directory entry. `team_send_message` targeting a coordinator accepts `session_id` or a unique `role`; a missing or ambiguous role fails, and messages use the durable `agent-message` relay source. Unreported completed turns deliver final text; non-text assistant blocks and empty turns produce no report.

#### Token effect

The role-team context grows with the coordinator's current direct subordinate count and adds one stable task/report guidance line. `team_list_role_sessions` adds directory rows only when called; `team_report` adds one compact result, and delivered report messages add their structured JSON only to the coordinator. Each task result adds a compact task view, while unreported turn fallbacks add only their final text.

#### KV Cache effect

The role-team context is a runtime-context snapshot appended after the reusable system prompt and tool schemas; a membership or archive change appends one replacement snapshot, and live status or latest reports stay out of the snapshot so they do not churn the cached prefix. Messages, task results, and reports append to recipient history without rewriting earlier prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits describe what a team cannot do yet or what needs special operational care. They are current package constraints, not a comparison with other coordination mechanisms.

- **Whole-view broadcasts** — each task change sends the complete non-deleted board to connected browsers.
- **One process** — members can observe shared filesystem edits; this package provides no worktree, remote member, merge, or filesystem lock.
- **Advisory write scopes** — Bash, formatters, code generators, and direct external writers can bypass filesystem version checks; Leads must coordinate ownership and review the final diff.
- **Notices reach live local members only** — cold members are not restored, and idle members remain idle until explicitly resumed.

- **Communication stays within one tree** — members cannot message unrelated Teams; only ancestors can interrupt descendants.
- **Membership needs a live Team root** — members keep their Team role when an intermediate creator finishes or is released; a missing root leaves them without an active Team.
- **No automatic ownership release** — inactivity, interruption, process exit, and failed work do not release a task owner.
- **Historical queued messages stay undelivered** — `team/message/queued` records without a matching delivery remain readable in the Lead log, but no member receives them.
- **Role groups are one level deep** — a coordinator cannot be attached as a subordinate; nested coordination is not available.
- **Session deletion is not available** — the product archives Sessions; archiving detaches them from the role group, and unarchiving does not restore the association.
- **Attached role labels are snapshots** — renaming a Session after attachment does not refresh labels captured in its coordinator’s runtime context until the association is recreated; the live directory reads current titles when available.
- **No performance profile** — reports are decision snapshots, not scored success rates; without an independent evaluator, the package does not derive an `AgentPerformanceProfile`.
- **Unreported turns fall back to text** — when a subordinate ends a turn without an outcome report, non-text output and empty turns send nothing; failed, token-limited, or blocked turns send a short status line.
- **Role messaging is ordinary-Session only** — subagent and side Sessions cannot be attached or addressed by `team_send_message`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative.

#### Future directions

Undecided directions include automatic ownership release and filesystem isolation via worktrees; neither is committed.

</details>
