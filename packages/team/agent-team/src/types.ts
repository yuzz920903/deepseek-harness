/** Public Agent Teams identities, durable records, and service request values. */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { ContentBlock } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

export {
  AGENT_TEAM_ROLE_PRESET_ALIAS_PREFIX,
  AGENT_TEAM_ROLE_PRESET_PREFIX,
  AGENT_TEAM_COORDINATOR_ROLE,
  agentTeamPositionOfRole,
  agentTeamRoleOfPreset,
} from './role.ts'

/** Identifies the implicit team rooted at one top-level Session. */
export type TeamId = Branded<'TeamId'>

/**
 * Brand one root Session identity as its implicit Team identity.
 * @param id - Root Session identity.
 * @returns the same string branded as a Team identity.
 */
export function TeamId(id: SessionId | string): TeamId {
  return id as TeamId
}

/** Stable identifier for one task in a Team. */
export type TeamTaskId = Branded<'TeamTaskId'>

/**
 * Brand a validated task id.
 * @param id - Team-local task identity.
 * @returns the same string branded as a Team task identity.
 */
export function TeamTaskId(id: string): TeamTaskId {
  return id as TeamTaskId
}

/** Stable identifier for one durable peer message. */
export type TeamMessageId = Branded<'TeamMessageId'>

/**
 * Brand a generated peer-message id.
 * @param id - Durable mailbox message identity.
 * @returns the same string branded as a Team message identity.
 */
export function TeamMessageId(id: string): TeamMessageId {
  return id as TeamMessageId
}

/** Stable identifier for one structured Agent Team report. */
export type TeamReportId = Branded<'TeamReportId'>

/**
 * Brand a validated report id.
 * @param id - Team-local report identity.
 * @returns the same string branded as a Team report identity.
 */
export function TeamReportId(id: string): TeamReportId {
  return id as TeamReportId
}

/** Decision state carried by one structured role-team report. */
export type TeamReportState = 'progress' | 'waiting' | 'ready' | 'blocked' | 'failed' | 'dropped'

/** Reason category for a blocked report. */
export type TeamReportBlockerKind = 'dependency' | 'permission' | 'decision' | 'environment' | 'other'

/** Party that can remove a blocked report's blocker. */
export type TeamReportNeededFrom = 'coordinator' | 'user' | 'external'

/** Outcome of one verification command recorded in a report. */
export type TeamReportVerificationResult = 'pass' | 'fail' | 'not_run'

/** Evidence from one command run while producing a report. */
export interface TeamReportVerification {
  readonly command: string
  readonly result: TeamReportVerificationResult
  readonly summary?: string
}

/** Referenced artifact produced by the reporting agent. */
export type TeamReportArtifactKind = 'branch' | 'commit' | 'file' | 'url' | 'other'

/** Pointer to one artifact produced while completing work. */
export interface TeamReportArtifact {
  readonly kind: TeamReportArtifactKind
  readonly ref: string
}

/** Actionable blocker carried by a blocked report. */
export interface TeamReportBlocker {
  readonly kind: TeamReportBlockerKind
  readonly detail: string
  readonly neededFrom: TeamReportNeededFrom
  readonly smallestAction?: string
}

/** Complete durable report snapshot stored in the coordinator Session log. */
export interface TeamReportSnapshot {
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

/** Historical blocker owner persisted in `team/report` events. */
type PersistedTeamReportNeededFrom = 'router' | 'user' | 'external'

/** Historical blocker representation stored in `team/report` events. */
type PersistedTeamReportBlocker = Omit<TeamReportBlocker, 'neededFrom'> & {
  readonly neededFrom: PersistedTeamReportNeededFrom
}

/** Historical report representation stored in `team/report` events. */
type PersistedTeamReportSnapshot = Omit<TeamReportSnapshot, 'blocker'> & {
  readonly blocker?: PersistedTeamReportBlocker
}

/** Input for recording one structured report from an attached role Session. */
export interface SubmitTeamReportRequest {
  readonly taskId?: TeamTaskId
  readonly state: TeamReportState
  readonly summary: string
  readonly verification?: readonly TeamReportVerification[]
  readonly artifacts?: readonly TeamReportArtifact[]
  readonly blocker?: TeamReportBlocker
  readonly nextAction?: string
  readonly retryable?: boolean
}

/**
 * Teammate lifecycle. Continuable children of the Lead are always `active`;
 * `provisioning` and `failed` appear only in historical roster records.
 */
export type TeamMemberPhase = 'provisioning' | 'active' | 'failed'

/** Historical roster value written by earlier Team builds on every teammate lifecycle change. */
export interface TeamMemberSnapshot {
  readonly id: SessionId
  readonly name: string
  readonly description: string
  readonly provider: string
  readonly context: 'fresh' | 'fork'
  readonly phase: TeamMemberPhase
  readonly error?: string
}

/** Durable task lifecycle. */
export type TeamTaskStatus = 'pending' | 'in_progress' | 'completed' | 'deleted'

/** Whole durable task snapshot; every mutation increments {@link revision}. */
export interface TeamTaskSnapshot {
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

/** Runtime-enriched task view returned to tools and hosts. */
export interface TeamTaskView {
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

/**
 * Durable Team state published to browser clients through the Lead Session's
 * `agentTeam` projection. `failure` names the first rejected persisted Team
 * record; tasks then stay at the last valid state.
 */
export interface TeamProjection {
  readonly enabled: boolean
  readonly tasks: TeamTaskView[]
  readonly failure?: string
}

/** One model-facing member of a coordinator-led Agent Team role group. */
export interface RoleTeamMember {
  /** Session identity used to address the member. */
  readonly sessionId: SessionId
  /** Role suffix from an Agent Team role preset identifier. */
  readonly role: string
  /** Session title when available, or the Session id. */
  readonly label: string
  /** Preset description or fallback capability summary. */
  readonly capabilities?: string
}

/** The current role-team relationships visible to one role Session. */
export interface RoleTeamContext {
  /** Role suffix of the calling Session. */
  readonly role: string
  /** Assigned coordinator for a subordinate role Session. */
  readonly leader?: RoleTeamMember
  /** Direct subordinate Sessions for a coordinator. */
  readonly subordinates: readonly RoleTeamMember[]
}

/** One ordinary `agent-team-*` Session visible to another role Session. */
export interface RoleTeamDirectoryMember extends RoleTeamMember {
  /** Assigned coordinator Session, when this member is attached as a subordinate. */
  readonly leaderId?: SessionId
  /** Current live runtime state, or offline when no live Agent holds this Session. */
  readonly status?: RoleTeamMemberStatus
  /** Prompt pressure divided by the route context window, when both values are known. */
  readonly contextUsedRatio?: number
  /** Latest structured report recorded for this member in the caller's team. */
  readonly latestReport?: RoleTeamReportCard
}

/** Live runtime state available for one role-team directory member. */
export type RoleTeamMemberStatus = 'running' | 'idle' | 'offline'

/** Compact latest-report card exposed in the role-team directory. */
export interface RoleTeamReportCard {
  readonly reportId: TeamReportId
  readonly state: TeamReportState
  readonly summary: string
  readonly taskId?: TeamTaskId
  readonly nextAction?: string
  readonly blocker?: TeamReportBlocker
  readonly retryable: boolean
}

/** One persisted coordinator-to-subordinate association in the role-team domain. */
export interface RoleTeamAssignmentView {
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

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Saved selection and non-deleted task board of the Team rooted at the projected Session. */
    agentTeam: TeamProjection
  }
}

/** One peer message recorded by the historical Team mailbox. */
export interface TeamMessageSnapshot {
  readonly id: TeamMessageId
  readonly senderId: SessionId
  readonly senderName: string
  readonly targetId: SessionId
  readonly content: ContentBlock[]
}

/** Source recorded by a target Session for one historical Team mailbox delivery. */
export interface TeamMessageSource {
  readonly kind: 'team-message'
  readonly teamId: TeamId
  readonly messageId: TeamMessageId
  readonly senderId: SessionId
  readonly senderName: string
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'team-message': TeamMessageSource
  }
}

/** Team-service defaults and deployment limits. */
export interface Config {
  /** Enable new roots without a saved selection before their first step; defaults to false. Resumes retain saved mode. */
  readonly defaultEnabled?: boolean
  /** Maximum non-deleted tasks retained by one Team. */
  readonly maxTasks?: number
}

/** Input for creating one shared task. */
export interface CreateTeamTaskRequest {
  readonly subject: string
  readonly description: string
  readonly blockedBy?: readonly TeamTaskId[]
  readonly writeScopes?: readonly string[]
}

/** Supported task mutation actions. */
export type TeamTaskAction =
  | 'claim'
  | 'release'
  | 'edit'
  | 'set_dependencies'
  | 'complete'
  | 'reopen'
  | 'reassign'
  | 'delete'

/** Compare-and-set mutation of one shared task. */
export interface UpdateTeamTaskRequest {
  readonly taskId: TeamTaskId
  readonly expectedRevision: number
  readonly action: TeamTaskAction
  readonly subject?: string
  readonly description?: string
  readonly blockedBy?: readonly TeamTaskId[]
  readonly writeScopes?: readonly string[]
  readonly owner?: SessionId
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** User-selected Team mode; child Agents use the selection of their runtime root. */
    'team/mode': { enabled: boolean }
    /** Historical teammate lifecycle value; new teammates are continuable entries in the Lead's subagent catalog. */
    'team/member': { version: 2; teamId: TeamId; member: TeamMemberSnapshot }
    /** Whole shared-task value, stored only in the Team Lead Session. */
    'team/task': { version: 2; teamId: TeamId; task: TeamTaskSnapshot }
    /** One structured role-team report, stored in the coordinator Session's append-only log. */
    'team/report': { version: 1; teamId: TeamId; report: PersistedTeamReportSnapshot }
    /** Historical mailbox enqueue; new sends use the target Agent inbox. */
    'team/message/queued': { version: 2; teamId: TeamId; message: TeamMessageSnapshot }
    /** Historical acknowledgement that the target Session recorded a queued message. */
    'team/message/delivered': {
      version: 2
      teamId: TeamId
      messageId: TeamMessageId
      targetId: SessionId
    }
  }
}
