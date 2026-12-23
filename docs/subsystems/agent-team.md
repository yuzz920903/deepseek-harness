# Agent Teams

English | [中文](agent-team.zh.md)

Types shared by the shared task board, router-led role groups, model tools, and host adapters. The [package README](../../packages/team/agent-team/README.md) owns coordination semantics; this page records durable and client-visible forms from [`types.ts`](../../packages/team/agent-team/src/types.ts) and the AT role classification in [`role.ts`](../../packages/team/agent-team/src/role.ts).

## Identity and historical roster

`TeamId` brands the root `SessionId`; `TeamTaskId` uses `task-<n>`. `TeamMessageId` and roster records remain for historical decoding. The subagent runtime resolves the tree and discovers eligible task owners at arbitrary depth; historical roster entries grant no authority.

```ts type-equiv
/** Historical roster value written by earlier Team builds on every teammate lifecycle change. */
interface TeamMemberSnapshot {
  readonly id: SessionId
  readonly name: string
  readonly description: string
  readonly provider: string
  readonly context: 'fresh' | 'fork'
  readonly phase: TeamMemberPhase
  readonly error?: string
}
```

Historical records retain their recorded `provisioning`, `active`, or `failed` phase. Current turn activity belongs to ordinary subagent discovery and Session status, independently of task completion.

## Messages and historical mailbox

Members exchange ordinary [subagent messages](subagent.md), retaining the real sender Session id. Task changes do not end inbox waits, add inbox messages, or start idle agents. Send an explicit message when an agent needs to act on a task update. The following historical mailbox types remain readable; Team never delivers their pending records.

```ts type-equiv
/** One peer message recorded by the historical Team mailbox. */
interface TeamMessageSnapshot {
  readonly id: TeamMessageId
  readonly senderId: SessionId
  readonly senderName: string
  readonly targetId: SessionId
  readonly content: ContentBlock[]
}
```

Historical `team-message` sources retain the old message id and sender attribution; the client uses them for the message title and icon.

```ts type-equiv
/** Source recorded by a target Session for one historical Team mailbox delivery. */
interface TeamMessageSource {
  readonly kind: 'team-message'
  readonly teamId: TeamId
  readonly messageId: TeamMessageId
  readonly senderId: SessionId
  readonly senderName: string
}
```

## Shared task DAG

Every task event stores a complete snapshot. `revision` is the compare-and-set value and increments by one per mutation. `blockedBy` edges must name non-deleted tasks and keep the graph acyclic. `writeScopes` are normalized advisory path prefixes rather than locks.

```ts type-equiv
/** Whole durable task snapshot; every mutation increments {@link revision}. */
interface TeamTaskSnapshot {
  readonly id: TeamTaskId
  readonly revision: number
  readonly subject: string
  readonly description: string
  readonly status: TeamTaskStatus
  readonly ownerId?: SessionId
  /** Immutable agent path captured at assignment; absent on unnamed historical owners. */
  readonly ownerName?: string
  readonly blockedBy: TeamTaskId[]
  readonly writeScopes: string[]
}
```

`pending` is unstarted or released, `in_progress` carries an owner, `completed` satisfies blockers, and `deleted` is a retained tombstone. Views expose `ownerId`, readiness, and advisory write-scope overlap without changing the durable snapshot.

## Router-led role groups

AT role Sessions use the shipped display names `AT-router`, `AT-developer`, and `AT-tester`; their internal preset ids remain `agent-team-router`, `agent-team-developer`, and `agent-team-tester`, while `AT-*` ids are also recognized. `AT-router` is the main agent and owns one level of subordinate Sessions; each subordinate has at most one router, and a router cannot be attached as a subordinate or nested. Associations and the labels and capability descriptions captured at assignment live in the separate `agent_team_roles` storage domain, so they do not change any Session log. The service exposes current non-archived relationships through `roleTeamOf()`, lists non-archived ordinary role Sessions through `listRoleSessions()`, and sends messages only between a router and its direct subordinates. Archiving a Session removes its stored association; unarchiving does not restore it.

```ts type-equiv
/** One model-facing member of a router-led Agent Team role group. */
interface RoleTeamMember {
  /** Session identity used to address the member. */
  readonly sessionId: SessionId
  /** Role suffix from an Agent Team role preset identifier. */
  readonly role: string
  /** Session title when available, or the Session id. */
  readonly label: string
  /** Preset description or fallback capability summary. */
  readonly capabilities?: string
}
```

```ts type-equiv
/** The current role-team relationships visible to one role Session. */
interface RoleTeamContext {
  /** Role suffix of the calling Session. */
  readonly role: string
  /** Assigned router for a subordinate role Session. */
  readonly leader?: RoleTeamMember
  /** Direct subordinate Sessions for a router. */
  readonly subordinates: readonly RoleTeamMember[]
}
```

```ts type-equiv
/** One ordinary `agent-team-*` Session visible to another role Session. */
interface RoleTeamDirectoryMember extends RoleTeamMember {
  /** Assigned router Session, when this member is attached as a subordinate. */
  readonly leaderId?: SessionId
}
```

```ts type-equiv
/** One persisted router-to-subordinate association in the role-team domain. */
interface RoleTeamAssignmentView {
  /** Router Session leading the subordinate. */
  readonly leaderId: SessionId
  /** Subordinate role Session. */
  readonly childId: SessionId
  /** Router role; always `router`. */
  readonly leaderRole: string
  /** Router title captured when the association was created. */
  readonly leaderLabel: string
  /** Router preset description or fallback capability summary. */
  readonly leaderCapabilities?: string
  /** Subordinate role suffix. */
  readonly childRole: string
  /** Subordinate title captured when the association was created. */
  readonly childLabel: string
  /** Subordinate preset description or fallback capability summary. */
  readonly childCapabilities?: string
  /** Unix epoch milliseconds when this association was recorded. */
  readonly attachedAt: number
}
```

A role Session receives its current relationships as runtime context; the router sees only attached subordinates and must report a missing role as an error instead of doing that role's work. Every ordinary role Session can discover non-archived others through the read-only `team_list_role_sessions` tool, a router can target a direct subordinate by `session_id` or a unique `role`, and a subordinate’s completed final answer is delivered to its router as an `agent-message`.

<a id="web-projection"></a>

## Web projection

`agentTeam.enabled` exposes the root Session’s saved selection. New Sessions default to false; `team/mode` records explicit selections. Historical tasks imply enabled until an explicit selection. Only the root can call `setEnabled`; descendants share that mode. The Web menu calls the same method through `remote.agentTeams.setEnabled`, with the root Session id resolved to its live Agent by the Gateway. Mode writes take effect before awaiting persistence. The Team tool provider updates the tree's tools from the logged selection; prompt providers read the selection when evaluated. Task mutations check the current mode when their queued operation starts; admitted mutations may finish. Mode changes do not end inbox waits. A failed flush leaves the appended selection active; retrying the same selection flushes it without a duplicate event.

The root Session publishes non-deleted task views through `SessionProjectionMap.agentTeam`. `failure` reports a rejected persisted task or mode record beside the last valid state. Historical roster and mailbox records are not projected. Views identify every owner by its Session id; the task panel and task tools display the owner's agent name, or the Session id when the owner has no name.

```ts type-equiv
/** Runtime-enriched task view returned to tools and hosts. */
interface TeamTaskView {
  readonly id: TeamTaskId
  readonly revision: number
  readonly subject: string
  readonly description: string
  readonly status: TeamTaskStatus
  readonly blockedBy: TeamTaskId[]
  readonly writeScopes: string[]
  readonly ownerId?: SessionId
  /** Immutable agent path captured at assignment; absent on unnamed historical owners. */
  readonly ownerName?: string
  readonly ready: boolean
  readonly writeScopeWarnings: string[]
}
```

```ts type-equiv
/**
 * Durable Team state published to browser clients through the Lead Session's
 * `agentTeam` projection. `failure` names the first rejected persisted Team
 * record; tasks then stay at the last valid state.
 */
interface TeamProjection {
  readonly enabled: boolean
  readonly tasks: TeamTaskView[]
  readonly failure?: string
}
```

## Replay

The `agentTeam` projection replays task records selected by `TeamId` and the Session’s own mode selections. Subagent discovery owns current tree membership and ignores inherited catalog authority. Session event `seq` and `time` own ordering and timing. Committed durable generations are preserved. The [package README](../../packages/team/agent-team/README.md) defines task operations and limits.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxagentteamroles--agentteamroleservice"></a>

### `ctx.agentTeamRoles` — `AgentTeamRoleService`

Own durable router-to-subordinate associations for Agent Team role Sessions. The service also lists ordinary role Sessions, carries messages between a router and its direct subordinates, and reports a subordinate's final answer back to its router.

```ts cordis-catalog
/**
 * Read the role relationships visible to one live role Session.
 * @param agent - Session whose role, assigned router, and direct subordinates are requested.
 * @returns the current role team context, or undefined for a Session outside the role group.
 */
roleTeamOf(agent: Agent): RoleTeamContext | undefined

/**
 * Return every router-to-subordinate association for the owner UI.
 * Associations involving an archived Session are omitted.
 * @returns detached active association views ordered by attachment time and subordinate id.
 */
@Remote listAssignments(): Promise<RoleTeamAssignmentView[]>

/**
 * List other ordinary `agent-team-*` Sessions visible to one role Session.
 * Live Sessions use their current preset. Cold Sessions are observed from
 * persistence and included when their projected preset belongs to the role group.
 * Archived Sessions and associations to archived Sessions are omitted.
 * @param caller - exact live Agent Team role Session requesting the directory.
 * @param signal - cancellation for corpus and cold-Session observations.
 * @returns detached role Sessions other than the caller in deterministic order.
 * @throws {TeamError} when the caller is not an exact live Agent Team role Session.
 */
async listRoleSessions(caller: Agent, signal?: AbortSignal): Promise<RoleTeamDirectoryMember[]>

/**
 * Assign one subordinate role Session to a router, replacing its previous router.
 * Only a Session using an `agent-team-router` preset may lead, and only a
 * non-router `agent-team-*` Session may be attached. Archived Sessions cannot join.
 * @param leaderSessionId - Session using the Agent Team router preset.
 * @param childSessionId - subordinate Session using another Agent Team role preset.
 * @param signal - cancellation checked before resolution and before the durable write.
 * @returns the committed association.
 * @throws {TeamError} when either Session is missing or ineligible, or when the write fails.
 */
@Remote async assignSubordinate( leaderSessionId: SessionId, childSessionId: SessionId, signal?: AbortSignal, ): Promise<RoleTeamAssignmentView>

/**
 * Remove one subordinate Session from its router.
 * @param childSessionId - subordinate Session to detach.
 * @param signal - cancellation checked before the durable delete.
 * @returns fulfillment after removal; an unassigned Session is a no-op.
 * @throws {TeamError} when role storage is unavailable or the durable delete fails.
 */
@Remote async unassignSubordinate(childSessionId: SessionId, signal?: AbortSignal): Promise<void>

/**
 * Send one model-authored message to a router or direct subordinate.
 * A router must name one direct subordinate; a subordinate may omit the
 * target to address its router. The operation resolves a cold target before
 * inbox admission; accepted messages are not retracted.
 * @param caller - exact live role Session originating the message.
 * @param target - direct subordinate Session for a router, or the router for a subordinate.
 * @param content - model-authored content blocks; at least one text block must be non-blank.
 * @param options - caller cancellation before inbox acceptance.
 * @returns the accepted message identity.
 * @throws {TeamError} when the caller, relation, or target is unavailable or unauthorized.
 */
async sendMessage( caller: Agent, target: SessionId | undefined, content: readonly ContentBlock[], options: { readonly signal: AbortSignal }, ): Promise<MessageId>
```

Types: [Agent](core.md) · [ContentBlock](llm-streaming.md) · [MessageId](llm-streaming.md) · [SessionId](core.md)

Source: [`packages/team/agent-team/src/role-team.ts`](../../packages/team/agent-team/src/role-team.ts)

<a id="ctxagentteams--teamservice"></a>

### `ctx.agentTeams` — `TeamService`

Agent Teams service backed by the exact live Lead Session log.

```ts cordis-catalog
/**
 * Read the Team selection shared by the caller's subagent tree.
 * @param caller - exact live root or descendant.
 * @returns whether Team tools and guidance are enabled.
 */
isEnabled(caller: Agent): boolean

/**
 * Save a root Session's Team selection without stopping children or deleting tasks.
 * The selection takes effect before awaiting persistence. The Team tool provider updates the
 * tree's tools from the logged selection; prompt providers read the selection when evaluated. Task mutations
 * check the current mode when their queued operation starts; admitted operations finish.
 * @param agent - exact live root whose tree receives the selection.
 * @param enabled - selected Team mode.
 * @param signal - cancellation checked before changing the selection.
 * @returns fulfillment after the selection flushes.
 * @throws when called by a descendant or persistence fails. An appended selection remains active;
 * retrying the same selection flushes without a duplicate event.
 */
@Remote async setEnabled(agent: Agent, enabled: boolean, signal?: AbortSignal): Promise<void>

/**
 * Create one unowned pending task in the Team Lead log.
 * @param caller - exact live Team member creating the task.
 * @param request - task text, blockers, and advisory write scopes.
 * @param signal - cancellation before the task event is appended; omitted means no cancellation.
 * @returns the revision-one task view.
 * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED when the task is visible but durability is unknown; read it before retrying.
 */
async createTask(caller: Agent, request: CreateTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView>

/**
 * Return one task, including a deleted tombstone.
 * @param caller - exact live Team member reading the task.
 * @param id - Team-local task identity.
 * @returns the latest task value and derived readiness diagnostics.
 */
getTask(caller: Agent, id: TeamTaskId): TeamTaskView

/**
 * List current non-deleted tasks in numeric creation order.
 * @param caller - exact live Team member reading the board.
 * @returns detached current task views.
 */
listTasks(caller: Agent): TeamTaskView[]

/**
 * Compare-and-set one authorized task transition.
 * @param caller - exact live Team member authorizing the mutation.
 * @param request - task identity, expected revision, action, and action fields.
 * @param signal - cancellation before the task event is appended; omitted means no cancellation.
 * @returns the committed next task revision.
 * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED when the task is visible but durability is unknown; read it before retrying.
 */
async updateTask(caller: Agent, request: UpdateTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView>
```

Types: [Agent](core.md)

Source: [`packages/team/agent-team/src/index.ts`](../../packages/team/agent-team/src/index.ts)

<a id="agent-team-events"></a>

### `agent-team/*` events

<a id="agent-teamroles-changed--emit"></a>

#### `agent-team/roles-changed` — emit

A router-to-subordinate role association changed.

```ts cordis-catalog
/**
 * A router-to-subordinate role association changed.
 * @param childId - subordinate Session whose router changed.
 * @param leaderId - current router Session, or undefined after detachment.
 * @mode emit
 */
'agent-team/roles-changed'(childId: SessionId, leaderId: SessionId | undefined): void
```

Types: [SessionId](core.md)

Source: [`packages/team/agent-team/src/role-team.ts`](../../packages/team/agent-team/src/role-team.ts)
<!-- END GENERATED cordis-surface -->
