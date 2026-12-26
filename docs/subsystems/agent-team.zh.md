# Agent Teams

[English](agent-team.md) | 中文

共享任务板、coordinator 领导的角色群、类型化报告、模型工具和 host 适配器共享的类型。[包 README](../../packages/team/agent-team/README.zh.md)负责协调语义；本页记录 [`types.ts`](../../packages/team/agent-team/src/types.ts) 中的持久化和客户端可见形式，以及 [`role.ts`](../../packages/team/agent-team/src/role.ts) 中的 AT 角色分类。

## 身份与历史名册

`TeamId` 品牌化根 `SessionId`；`TeamTaskId` 使用 `task-<n>`，`TeamReportId` 使用 `report-<n>`。`TeamMessageId` 和名册记录为历史解码保留。subagent 运行时解析树，并发现任意深度的有效任务所有者；历史名册条目不授予权限。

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

历史记录保留其记录的 `provisioning`、`active` 或 `failed` 阶段。当前轮次活动属于普通 subagent 发现和 Session 状态，与任务完成相互独立。

## 消息与历史 mailbox

成员交换普通 [subagent 消息](subagent.zh.md)，保留真实发送方 Session id。任务变更不会结束收件箱等待、添加收件箱消息或启动空闲 agent。需要 agent 处理任务更新时，发送明确消息。下列历史邮箱类型保持可读；Team 绝不投递其待处理记录。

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

历史 `team-message` source 保留旧消息 id 与发送者归属；客户端用它们展示消息标题和图标。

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

## 共享任务 DAG

每条 task event 都存储完整快照。`revision` 是 compare-and-set 值，每次变更递增 1。`blockedBy` edge 必须指向未删除任务，并维持无环图。`writeScopes` 是规范化的提示性路径前缀，不是锁。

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

`pending` 表示未开始或已释放，`in_progress` 携带负责人，`completed` 满足依赖，`deleted` 是保留的墓碑记录。视图提供 `ownerId`、就绪性和写入范围重叠提示，不改变持久快照。coordinator 领导的角色群复用同一组任务快照、`team/task` 事件与 `agentTeam` 投影共享任务板；coordinator 是 Lead，已挂载的直接下属是可指派成员。

## coordinator 领导的角色群

AT 角色会话使用随发行版交付的显示名称 `AT-coordinator`、`AT-developer` 与 `AT-tester`；内部预设 id 为 `agent-team-coordinator`、`agent-team-developer` 与 `agent-team-tester`，同时也会识别 `AT-*` 形式的 id。已有的 `agent-team-router` 预设记录和 `AT-router` 角色标识仍会识别为 coordinator。`AT-coordinator` 是主 Agent，拥有一层下属 Session：每个下属最多有一个 coordinator，coordinator 自身不能作为下属挂载或再嵌套。关联、选择、发现、消息与任务板访问都限定在同一工作区内，创建关联时捕获的名称与能力描述保存在独立的 `agent_team_roles` 存储域中，因此不会改动任何 Session 日志。服务通过 `roleTeamOf()` 暴露当前未归档关系，通过 `listRoleSessions()` 列出调用方工作区内未归档的普通角色 Session，并且只在 coordinator 与其直接下属之间发送消息。归档会话会移除其保存的关联；取消归档不会恢复关联。

```ts type-equiv
/** One model-facing member of a coordinator-led Agent Team role group. */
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
  /** Assigned coordinator for a subordinate role Session. */
  readonly leader?: RoleTeamMember
  /** Direct subordinate Sessions for a coordinator. */
  readonly subordinates: readonly RoleTeamMember[]
}
```

```ts type-equiv
/** One ordinary `agent-team-*` Session visible to another role Session. */
interface RoleTeamDirectoryMember extends RoleTeamMember {
  /** Assigned coordinator Session, when this member is attached as a subordinate. */
  readonly leaderId?: SessionId
  /** Current live runtime state, or offline when no live Agent holds this Session. */
  readonly status?: RoleTeamMemberStatus
  /** Prompt pressure divided by the route context window, when both values are known. */
  readonly contextUsedRatio?: number
  /** Latest structured report recorded for this member in the caller's team. */
  readonly latestReport?: RoleTeamReportCard
}
```

```ts type-equiv
/** One persisted coordinator-to-subordinate association in the role-team domain. */
interface RoleTeamAssignmentView {
  /** Coordinator Session leading the subordinate. */
  readonly leaderId: SessionId
  /** Subordinate role Session. */
  readonly childId: SessionId
  /** Leader role; always `coordinator`. */
  readonly leaderRole: string
  /** Coordinator title captured when the association was created. */
  readonly leaderLabel: string
  /** Coordinator preset description or fallback capability summary. */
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

角色 Session 通过运行时上下文接收当前关系；coordinator 只看到已挂载的下属，缺少所需角色时必须报告错误而不是自行代做。每个普通角色会话都可以通过只读的 `team_list_role_sessions` 工具发现同一工作区内其他未归档角色会话，coordinator 可以通过 `session_id` 或唯一的 `role` 指定直接下属，下属轮次完成时的最终答复会以 `agent-message` 投递给其 coordinator。

## 角色群工作协调

coordinator Session 通过子代理树同样使用的 `team/task` 事件与 `agentTeam` 投影，拥有本角色群的共享任务板。coordinator 是 Lead，已挂载的直接下属是可指派成员。每个成员都能通过 `team_task_*` 创建、读取、领取、编辑和完成任务；只有 coordinator 可以改派。所有者参数接受 Session id、`"coordinator"` 或唯一的直接角色名。访问任务板前会恢复冷 coordinator。角色群任务不要求已保存的 `team/mode` 选择。

已挂载的下属使用 `team_report` 记录类型化的进度与结果。每份被接受的报告都作为 `team/report` 事件保存在 coordinator Session 日志中，并折叠到 host-only 的 `teamReports` 投影；该投影只保留每个上报 Agent 的最新报告。`waiting`、`ready`、`blocked`、`failed` 与 `dropped` 会立即以紧凑的结构化 `agent-message` 投递给 coordinator；`progress` 只更新目录条目，不唤醒 coordinator。阻塞报告必须携带可执行的阻塞项。已立即投递的状态会抑制该轮重复的自由文本完成消息。

`RoleTeamDirectoryMember` 承载目录条目：角色身份与能力、实时 `status`、可选的 `contextUsedRatio`，以及最新类型化报告。只有 token-meter 数据与路由容量都存在时才计算 `contextUsedRatio`。完整报告历史仍保留在 coordinator Session 的只追加日志中；在没有独立评估器前，本项目不会推导绩效评分。

```ts type-equiv
/** Compact latest-report card exposed in the role-team directory. */
interface RoleTeamReportCard {
  readonly reportId: TeamReportId
  readonly state: TeamReportState
  readonly summary: string
  readonly taskId?: TeamTaskId
  readonly nextAction?: string
  readonly blocker?: TeamReportBlocker
  readonly retryable: boolean
}
```

```ts type-equiv
/** Complete durable report snapshot stored in the coordinator Session log. */
interface TeamReportSnapshot {
  readonly id: TeamReportId
  readonly teamId: TeamId
  readonly agentId: SessionId
  readonly agentRole: string
  readonly taskId?: TeamTaskId
  readonly state: TeamReportState
  readonly summary: string
  readonly verification: readonly TeamReportVerification[]
  readonly artifacts: readonly TeamReportArtifact[]
  readonly blocker?: TeamReportBlocker
  readonly nextAction?: string
  readonly retryable: boolean
}
```

<a id="web-projection"></a>

## Web 投影

`agentTeam.enabled` 提供根 Session 保存的选择。新 Session 默认为 false；`team/mode` 记录显式选择。历史任务在显式选择前视为开启。仅根可调用 `setEnabled`；后代共享该模式。Web 菜单通过 `remote.agentTeams.setEnabled` 调用同一方法，Gateway 将根 Session id 解析为其存活 Agent。模式写入先立即生效，再等待刷盘。Team 工具提供方依据已记录的选择更新整棵树的工具；提示词提供方在求值时读取选择。任务修改在排队操作开始时检查当前模式；已获准的修改可继续完成。模式变更不会结束收件箱等待。刷盘失败时已追加的选择仍然生效；重试相同选择会再次刷盘，不重复追加事件。

根 Session 通过 `SessionProjectionMap.agentTeam` 发布未删除任务视图。`failure` 在最后有效状态旁报告被拒绝的持久化任务或模式记录。历史名册与邮箱记录不参与投影。视图以 Session id 标识每个负责人；任务面板和任务工具显示负责人的 agent 名称，负责人没有名称时显示其 Session id。角色群 coordinator 拥有的任务通过该 coordinator Session 上同一个 `agentTeam` 投影发布；`teamReports` 仍为 host-only。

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

## 回放

`agentTeam` 投影按 `TeamId` 重放任务记录，并重放 Session 自身的模式选择。`teamReports` 为 host-only 投影，重放该 coordinator 所属团队的 `team/report` 事件，并忽略从 fork 父会话继承的报告。subagent 发现负责当前树成员关系，不将继承目录作为权限来源。Session 事件的 `seq` 和 `time` 负责排序和时间。已提交的持久化代次保持不变。[包 README](../../packages/team/agent-team/README.zh.md)定义任务操作和限制。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxagentteamroles--agentteamroleservice"></a>

### `ctx.agentTeamRoles` — `AgentTeamRoleService`

Own durable coordinator-to-subordinate associations for Agent Team role Sessions. The service also lists ordinary role Sessions, carries messages between a coordinator and its direct subordinates, shares the coordinator's task board, records typed reports, and reports a subordinate's final answer back to its coordinator.

```ts cordis-catalog
/**
 * Read the role relationships visible to one live role Session.
 * @param agent - Session whose role, assigned coordinator, and direct subordinates are requested.
 * @returns the current role team context, or undefined for a Session outside the role group.
 */
roleTeamOf(agent: Agent): RoleTeamContext | undefined

/**
 * Whether this role Session participates in a coordinator-owned shared task board.
 * A coordinator always qualifies; a subordinate qualifies only while attached to one.
 * @param agent - candidate live role Session.
 * @returns true when task tools should use this role team's coordinator board.
 */
canUseTaskBoard(agent: Agent): boolean

/**
 * Resolve a model-supplied task owner for a role-team shared task.
 * Accepts the coordinator keyword, any member Session id, or a unique direct role name.
 * @param caller - exact live role Session resolving the owner.
 * @param value - coordinator keyword, Session id, or unique direct role name.
 * @param signal - optional cancellation before the lookup completes.
 * @returns the resolved owner Session identity.
 */
async resolveRoleTaskOwner(caller: Agent, value: string, signal?: AbortSignal): Promise<SessionId>

/**
 * Create one unowned pending task on the coordinator-owned role-team board.
 * @param caller - exact live coordinator or attached subordinate.
 * @param request - task text, blockers, and advisory write scopes.
 * @param signal - cancellation before the task event is appended.
 * @returns the revision-one task view.
 */
async createRoleTask( caller: Agent, request: CreateTeamTaskRequest, signal?: AbortSignal, ): Promise<TeamTaskView>

/**
 * Read one task from the coordinator-owned role-team board, including deleted tombstones.
 * @param caller - exact live coordinator or attached subordinate.
 * @param id - Team-local task identity.
 * @returns the latest task value.
 */
async getRoleTask(caller: Agent, id: TeamTaskId): Promise<TeamTaskView>

/**
 * List current non-deleted tasks on the coordinator-owned role-team board.
 * @param caller - exact live coordinator or attached subordinate.
 * @returns detached task views in numeric creation order.
 */
async listRoleTasks(caller: Agent): Promise<TeamTaskView[]>

/**
 * Apply one authorized compare-and-set mutation to a role-team task.
 * @param caller - exact live coordinator or attached subordinate.
 * @param request - task identity, expected revision, action, and action fields.
 * @param signal - cancellation before the task event is appended.
 * @returns the committed next task revision.
 */
async updateRoleTask( caller: Agent, request: UpdateTeamTaskRequest, signal?: AbortSignal, ): Promise<TeamTaskView>

/**
 * Record one typed report in the coordinator Session log and notify the coordinator for decision states.
 * @param caller - exact live attached subordinate role Session.
 * @param request - typed report outcome, evidence, blocker, and next action.
 * @param signal - cancellation before the report event is appended.
 * @returns the committed report snapshot.
 * @throws TEAM_REPORT_PERSISTENCE_UNCONFIRMED when the report is visible but durability is unknown.
 */
async submitReport( caller: Agent, request: SubmitTeamReportRequest, signal?: AbortSignal, ): Promise<TeamReportSnapshot>

/**
 * Return every coordinator-to-subordinate association for the owner UI.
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
 * Assign one subordinate role Session to a coordinator, replacing its previous coordinator.
 * Only a Session using an `agent-team-coordinator` preset may lead, and only a
 * non-coordinator `agent-team-*` Session may be attached. Archived Sessions cannot join.
 * @param leaderSessionId - Session using the Agent Team coordinator preset.
 * @param childSessionId - subordinate Session using another Agent Team role preset.
 * @param signal - cancellation checked before resolution and before the durable write.
 * @returns the committed association.
 * @throws {TeamError} when either Session is missing or ineligible, or when the write fails.
 */
@Remote async assignSubordinate( leaderSessionId: SessionId, childSessionId: SessionId, signal?: AbortSignal, ): Promise<RoleTeamAssignmentView>

/**
 * Remove one subordinate Session from its coordinator.
 * @param childSessionId - subordinate Session to detach.
 * @param signal - cancellation checked before the durable delete.
 * @returns fulfillment after removal; an unassigned Session is a no-op.
 * @throws {TeamError} when role storage is unavailable or the durable delete fails.
 */
@Remote async unassignSubordinate(childSessionId: SessionId, signal?: AbortSignal): Promise<void>

/**
 * Send one model-authored message to a coordinator or direct subordinate.
 * A coordinator must name one direct subordinate; a subordinate may omit the
 * target to address its coordinator. The operation resolves a cold target before
 * inbox admission; accepted messages are not retracted.
 * @param caller - exact live role Session originating the message.
 * @param target - direct subordinate Session for a coordinator, or the coordinator for a subordinate.
 * @param content - model-authored content blocks; at least one text block must be non-blank.
 * @param options - caller cancellation before inbox acceptance.
 * @returns the accepted message identity.
 * @throws {TeamError} when the caller, relation, or target is unavailable or unauthorized.
 */
async sendMessage( caller: Agent, target: SessionId | undefined, content: readonly ContentBlock[], options: { readonly signal: AbortSignal }, ): Promise<MessageId>
```

Types: [Agent](core.zh.md) · [ContentBlock](llm-streaming.zh.md) · [MessageId](llm-streaming.zh.md) · [SessionId](core.zh.md)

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

Types: [Agent](core.zh.md)

Source: [`packages/team/agent-team/src/index.ts`](../../packages/team/agent-team/src/index.ts)

<a id="agent-team-events"></a>

### `agent-team/*` events

<a id="agent-teamroles-changed--emit"></a>

#### `agent-team/roles-changed` — emit

A coordinator-to-subordinate role association changed.

```ts cordis-catalog
/**
 * A coordinator-to-subordinate role association changed.
 * @param childId - subordinate Session whose coordinator changed.
 * @param leaderId - current coordinator Session, or undefined after detachment.
 * @mode emit
 */
'agent-team/roles-changed'(childId: SessionId, leaderId: SessionId | undefined): void
```

Types: [SessionId](core.zh.md)

Source: [`packages/team/agent-team/src/role-team.ts`](../../packages/team/agent-team/src/role-team.ts)
<!-- END GENERATED cordis-surface -->
