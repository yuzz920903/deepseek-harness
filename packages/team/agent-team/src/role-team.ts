/**
 * Router-led Agent Team role associations, model-facing team context, and
 * ordinary-Session messaging.
 *
 * @module @deepseek-ai/dsh-agent-team/role-team
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type { Agent, AgentOptions, AgentSetup } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, MessageId } from '@deepseek-ai/dsh-llm'
import { joinAssistantStreamText, type AssistantStreamRecord } from '@deepseek-ai/dsh-llm/assistant-stream'
import type { Session, SessionEvent, SessionId, TurnEndReason } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { SessionQueryError } from '@deepseek-ai/dsh-session-query'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-session-title/types'
import { defineDomain } from '@deepseek-ai/dsh-storage-domain'
import type { Domain, DomainTableSpec, KvTable } from '@deepseek-ai/dsh-storage-domain'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-token-meter'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-workspace'
import { TeamError } from './error.ts'
import { TeamJournal } from './journal.ts'
import { teamProjectionDefinition } from './projection.ts'
import {
  teamReportCardOf,
  teamReportProjectionDefinition,
  type TeamReportProjectionState,
} from './report-projection.ts'
import { DEFAULT_MAX_TASKS, TeamTaskBoard, type TeamTaskAssignee } from './task-board.ts'
import {
  type CreateTeamTaskRequest,
  type RoleTeamAssignmentView,
  type RoleTeamContext,
  type RoleTeamDirectoryMember,
  type RoleTeamMember,
  type SubmitTeamReportRequest,
  type TeamId,
  type TeamReportArtifact,
  type TeamReportBlocker,
  type TeamReportId,
  type TeamReportSnapshot,
  type TeamReportState,
  type TeamReportVerification,
  type TeamTaskId,
  type TeamTaskView,
  type UpdateTeamTaskRequest,
} from './types.ts'
import { AGENT_TEAM_ROUTER_ROLE, agentTeamRoleOfPreset } from './role.ts'
import { optionalText, requiredText } from './validation.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Router-led Agent Team role associations and messaging. */
    agentTeamRoles: AgentTeamRoleService
  }

  interface Events {
    /**
     * A router-to-subordinate role association changed.
     * @param childId - subordinate Session whose router changed.
     * @param leaderId - current router Session, or undefined after detachment.
     * @mode emit
     */
    'agent-team/roles-changed'(childId: SessionId, leaderId: SessionId | undefined): void
  }
}

const sessionIdSchema = z.string().transform(value => brandString<SessionId>(value))

const roleTeamAssignmentRecordSchema = z.object({
  leaderId: sessionIdSchema,
  childRole: z.string().min(1),
  childLabel: z.string(),
  childCapabilities: z.string(),
  leaderLabel: z.string(),
  leaderCapabilities: z.string(),
  attachedAt: z.number().int().nonnegative(),
}).strict()

type RoleTeamAssignmentRecord = z.infer<typeof roleTeamAssignmentRecordSchema>

const assignmentsTable: DomainTableSpec<SessionId, RoleTeamAssignmentRecord> = {
  valueSchema: roleTeamAssignmentRecordSchema,
}

/** Durable role-team association domain: one router per subordinate Session. */
export const agentTeamRoleDomainSpec = defineDomain({
  name: 'agent_team_roles',
  version: 1,
  tables: {
    assignments: assignmentsTable,
  },
})

const FALLBACK_CAPABILITIES: Readonly<Record<string, string>> = {
  [AGENT_TEAM_ROUTER_ROLE]: 'Understands the request, splits it into tasks, dispatches work to subordinate sessions, and integrates their replies.',
  developer: 'Writes code, adds and runs unit tests, and manages Git commits after tests pass.',
  tester: 'Handles deployment, CI/CD, and integration testing.',
}

interface RoleSessionDescription {
  readonly sessionId: SessionId
  readonly identity: RoleSessionIdentity | undefined
  readonly label: string
}

interface RoleSessionIdentity {
  readonly presetId: string
  readonly role: string
}

interface TurnOutput {
  message: readonly ContentBlock[] | undefined
  partial: readonly string[]
}

interface LastLeaderMessages {
  readonly turn: number
  readonly texts: Set<string>
}

/**
 * States delivered to the router immediately and treated as the turn's outcome,
 * suppressing the plain final-text duplicate. Progress stays on the routing card.
 */
const OUTCOME_REPORT_STATES: ReadonlySet<TeamReportState> = new Set([
  'waiting',
  'ready',
  'blocked',
  'failed',
  'dropped',
])

const MAX_REPORT_SUMMARY = 2_000
const MAX_REPORT_DETAIL = 1_000
const MAX_REPORT_ITEMS = 20

/** Stop waiting for shared work at cancellation; the shared operation keeps its owner. */
async function untilAborted<Value>(operation: Promise<Value>, signal: AbortSignal): Promise<Value> {
  signal.throwIfAborted()
  const aborted = Promise.withResolvers<never>()
  const onAbort = (): void => { aborted.reject(signal.reason) }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([operation, aborted.promise])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** Extract non-empty text blocks without retaining non-text assistant blocks in team messages. */
function textOfContent(blocks: readonly ContentBlock[]): string | undefined {
  const parts: string[] = []
  for (const block of blocks) {
    if (block.type === 'text' && block.text.trim() !== '') parts.push(block.text)
  }
  if (parts.length === 0) return undefined
  return parts.join('\n')
}

/**
 * Extend the streamed fallback used only when no non-empty assistant message
 * was recorded for the turn.
 * @param output - output fold for the open subordinate turn.
 * @param stream - compact assistant stream records from one settled attempt.
 */
function appendStreamText(output: TurnOutput, stream: readonly AssistantStreamRecord[]): void {
  if (output.message !== undefined) return
  const text = joinAssistantStreamText(stream)
  if (text === '') return
  output.partial = [...output.partial, text]
}

/** One role member from a durable association snapshot. */
function memberOf(
  sessionId: SessionId,
  role: string,
  label: string,
  capabilities: string,
): RoleTeamMember {
  return {
    sessionId,
    role,
    label,
    ...(capabilities === '' ? {} : { capabilities }),
  }
}

/** Project one stored relation for remote and host readers. */
function assignmentViewOf(childId: SessionId, record: RoleTeamAssignmentRecord): RoleTeamAssignmentView {
  return {
    leaderId: record.leaderId,
    childId,
    leaderRole: AGENT_TEAM_ROUTER_ROLE,
    leaderLabel: record.leaderLabel,
    ...(record.leaderCapabilities === '' ? {} : { leaderCapabilities: record.leaderCapabilities }),
    childRole: record.childRole,
    childLabel: record.childLabel,
    ...(record.childCapabilities === '' ? {} : { childCapabilities: record.childCapabilities }),
    attachedAt: record.attachedAt,
  }
}

/** Deterministic order for a router's direct subordinates. */
function compareAssignments(
  left: readonly [SessionId, RoleTeamAssignmentRecord],
  right: readonly [SessionId, RoleTeamAssignmentRecord],
): number {
  if (left[1].attachedAt !== right[1].attachedAt) return left[1].attachedAt - right[1].attachedAt
  return compareText(left[0], right[0])
}

/** Compare two text values by code unit for deterministic ordering. */
function compareText(left: string, right: string): number {
  if (left === right) return 0
  return left < right ? -1 : 1
}

/** Deterministic order for role Sessions, routers first. */
function compareDirectoryMembers(left: RoleTeamDirectoryMember, right: RoleTeamDirectoryMember): number {
  const leftRank = left.role === AGENT_TEAM_ROUTER_ROLE ? 0 : 1
  const rightRank = right.role === AGENT_TEAM_ROUTER_ROLE ? 0 : 1
  if (leftRank !== rightRank) return leftRank - rightRank
  const roleOrder = compareText(left.role, right.role)
  if (roleOrder !== 0) return roleOrder
  const labelOrder = compareText(left.label, right.label)
  if (labelOrder !== 0) return labelOrder
  return compareText(left.sessionId, right.sessionId)
}

/** Fallback capability text when no preset description is available. */
function fallbackCapabilities(role: string): string {
  return FALLBACK_CAPABILITIES[role] ?? `Agent Team role: ${role}.`
}

/** Trim a non-empty title, returning undefined for absent or blank values. */
function titleText(value: string | null | undefined): string | undefined {
  const text = value?.trim()
  return text === undefined || text === '' ? undefined : text
}

/** Bound and normalize one report's verification evidence. */
function normalizeVerification(values: readonly TeamReportVerification[] | undefined): TeamReportVerification[] {
  if (values === undefined) return []
  if (values.length > MAX_REPORT_ITEMS) {
    throw new TeamError(`verification supports at most ${MAX_REPORT_ITEMS} entries`, 'TEAM_INVALID_ARGUMENT')
  }
  return values.map((entry, index) => {
    const summary = optionalText(entry.summary, `verification[${index}].summary`, MAX_REPORT_DETAIL)
    return {
      command: requiredText(entry.command, `verification[${index}].command`, 500),
      result: entry.result,
      ...(summary === undefined ? {} : { summary }),
    }
  })
}

/** Bound and normalize one report's artifact references. */
function normalizeArtifacts(values: readonly TeamReportArtifact[] | undefined): TeamReportArtifact[] {
  if (values === undefined) return []
  if (values.length > MAX_REPORT_ITEMS) {
    throw new TeamError(`artifacts supports at most ${MAX_REPORT_ITEMS} entries`, 'TEAM_INVALID_ARGUMENT')
  }
  return values.map((entry, index) => ({
    kind: entry.kind,
    ref: requiredText(entry.ref, `artifacts[${index}].ref`, MAX_REPORT_DETAIL),
  }))
}

/** Bound and normalize an optional report blocker. */
function normalizeBlocker(blocker: TeamReportBlocker | undefined): TeamReportBlocker | undefined {
  if (blocker === undefined) return undefined
  const smallestAction = optionalText(blocker.smallestAction, 'blocker.smallest_action', 500)
  return {
    kind: blocker.kind,
    detail: requiredText(blocker.detail, 'blocker.detail', MAX_REPORT_DETAIL),
    neededFrom: blocker.neededFrom,
    ...(smallestAction === undefined ? {} : { smallestAction }),
  }
}

/** Convert a durable blocker into the compact snake_case report wire value. */
function reportBlockerWire(blocker: TeamReportBlocker) {
  return {
    kind: blocker.kind,
    detail: blocker.detail,
    needed_from: blocker.neededFrom,
    ...(blocker.smallestAction === undefined ? {} : { smallest_action: blocker.smallestAction }),
  }
}

/** Build the visible failure for an unconfirmed report durability flush. */
function unconfirmedReportError(report: TeamReportSnapshot, cause?: unknown): TeamError {
  return new TeamError(
    `report "${report.id}" is visible, but persistence was not confirmed; inspect the latest report before retrying`,
    'TEAM_REPORT_PERSISTENCE_UNCONFIRMED',
    cause === undefined ? undefined : { cause },
  )
}

/** Render one committed report as the compact structured message delivered to the router. */
function reportMessageText(report: TeamReportSnapshot): string {
  const blocker = report.blocker === undefined ? undefined : reportBlockerWire(report.blocker)
  const wire = {
    report_id: report.id,
    state: report.state,
    ...(report.taskId === undefined ? {} : { task_id: report.taskId }),
    summary: report.summary,
    ...(report.verification.length === 0
      ? {}
      : {
        verification: report.verification.map(entry => ({
          command: entry.command,
          result: entry.result,
          ...(entry.summary === undefined ? {} : { summary: entry.summary }),
        })),
      }),
    ...(report.artifacts.length === 0
      ? {}
      : { artifacts: report.artifacts.map(entry => ({ kind: entry.kind, ref: entry.ref })) }),
    ...(blocker === undefined ? {} : { blocker }),
    ...(report.nextAction === undefined ? {} : { next_action: report.nextAction }),
    retryable: report.retryable,
  }
  return `Agent ${report.agentRole} (${report.agentId}) submitted a structured report:\n${JSON.stringify(wire)}`
}

/** Pair a preset id with its role suffix when the preset belongs to the role group. */
function roleIdentityOfPreset(presetId: string | undefined): RoleSessionIdentity | undefined {
  if (presetId === undefined) return undefined
  const role = agentTeamRoleOfPreset(presetId)
  return role === undefined ? undefined : { presetId, role }
}

/**
 * Own durable router-to-subordinate associations for Agent Team role Sessions.
 * The service also lists ordinary role Sessions, carries messages between a
 * router and its direct subordinates, shares the router's task board, records
 * typed reports, and reports a subordinate's final answer back to its router.
 */
export class AgentTeamRoleService extends TypertRemoteService {
  static inject = ['agents', 'sessions', 'sessionQuery', 'sessionProjections', 'storageDomain']

  private domain: Domain<typeof agentTeamRoleDomainSpec> | undefined
  private assignments: KvTable<SessionId, RoleTeamAssignmentRecord> | undefined
  private active = false
  private readonly lifetime = new AbortController()
  private readonly resumes = new Map<SessionId, Promise<Agent>>()
  private readonly outputs = new Map<SessionId, TurnOutput>()
  private readonly lastLeaderMessages = new Map<SessionId, LastLeaderMessages>()
  private readonly reportedTurns = new Map<SessionId, number>()
  private reportProjection: ProjectionHandle<TeamReportProjectionState> | undefined
  private roleTaskBoard: TeamTaskBoard | undefined
  private readonly maxTasks: number
  private archiveCleanup: Promise<void> | undefined
  private archiveCleanupPending = false

  /**
   * @param ctx - Host context carrying Agents, Sessions, projections, and domain storage.
   * @param config - optional task-board limit shared with the containing Team service.
   */
  constructor(ctx: Context, config: { readonly maxTasks?: number } = {}) {
    super(ctx, 'agentTeamRoles')
    const maxTasks = config.maxTasks ?? DEFAULT_MAX_TASKS
    if (!Number.isSafeInteger(maxTasks) || maxTasks < 1) {
      throw new TeamError('maxTasks must be a positive safe integer', 'TEAM_INVALID_CONFIG')
    }
    this.maxTasks = maxTasks
  }

  protected async [Service.init](): Promise<void> {
    this.ctx.effect(() => async () => {
      this.active = false
      this.lifetime.abort()
      const cleanup = this.archiveCleanup
      this.archiveCleanup = undefined
      this.archiveCleanupPending = false
      await Promise.allSettled(cleanup === undefined ? [] : [cleanup])
      this.assignments = undefined
      const domain = this.domain
      this.domain = undefined
      await domain?.close()
      this.resumes.clear()
      this.outputs.clear()
      this.lastLeaderMessages.clear()
      this.reportedTurns.clear()
      this.reportProjection = undefined
      this.roleTaskBoard = undefined
    }, 'agent-team-roles.domain')
    const taskProjection = await this.ctx.sessionProjections.register(teamProjectionDefinition)
    const reportProjection = await this.ctx.sessionProjections.register(teamReportProjectionDefinition)
    this.reportProjection = reportProjection
    const journal = new TeamJournal(this.ctx, taskProjection)
    this.roleTaskBoard = new TeamTaskBoard(this.ctx, journal, this.maxTasks, {
      requireEnabled: false,
      resolveOwnerName: (agent) => {
        const role = this.roleTeamOf(agent)?.role
        if (role === undefined) {
          throw new TeamError(
            'the role-team association changed before the task claim began',
            'TEAM_ROLE_RELATION_CHANGED',
          )
        }
        return role
      },
      resolveAssignee: (root, target, signal) => this.resolveRoleTaskAssignee(root, target, signal),
    })
    const domain = await this.ctx.storageDomain.open(agentTeamRoleDomainSpec)
    this.domain = domain
    this.assignments = domain.table('assignments')
    if (this.ctx.fiber.uid === null) {
      this.assignments = undefined
      this.domain = undefined
      this.roleTaskBoard = undefined
      this.reportProjection = undefined
      await domain.close()
      return
    }
    this.active = true
    this.ctx.on('session/event', (session, event) => { this.observeOutput(session, event) }, { global: true })
    this.ctx.on('agent/disposed', ({ agent }) => {
      this.outputs.delete(agent.id)
      this.lastLeaderMessages.delete(agent.id)
      this.reportedTurns.delete(agent.id)
    })
    this.ctx.on('workspace/session-archived', ({ sessionId }) => {
      this.onSessionArchived(sessionId)
    })
    this.ctx.on('workspace/session-unarchiving', () => {
      this.scheduleArchivedCleanup()
    })
    this.scheduleArchivedCleanup()
  }

  private table(): KvTable<SessionId, RoleTeamAssignmentRecord> {
    if (!this.active || this.assignments === undefined) {
      throw new TeamError('Agent Team role storage is unavailable', 'TEAM_ROLE_STORAGE_UNAVAILABLE')
    }
    return this.assignments
  }

  private liveTable(): KvTable<SessionId, RoleTeamAssignmentRecord> | undefined {
    return this.active ? this.assignments : undefined
  }

  private archivedSessions(): Set<SessionId> {
    return new Set(this.ctx.get('workspaceRegistry')?.archivedSessionIds ?? [])
  }

  private isArchived(sessionId: SessionId): boolean {
    return this.ctx.get('workspaceRegistry')?.archivedSessionIds.includes(sessionId) ?? false
  }

  /**
   * Drop associations for archived Sessions. The archived set already hides
   * them synchronously; durable cleanup preserves that outcome after restart
   * and when a Session is later unarchived.
   * @param sessionId - newly archived Session whose associations are removed.
   */
  private onSessionArchived(sessionId: SessionId): void {
    const table = this.liveTable()
    if (table === undefined) return
    for (const [childId, record] of table.entries()) {
      if (childId !== sessionId && record.leaderId !== sessionId) continue
      this.lastLeaderMessages.delete(childId)
      this.reportedTurns.delete(childId)
      this.notifyRolesChanged(childId, undefined)
    }
    this.scheduleArchivedCleanup(sessionId, table)
  }

  /** Start one background cleanup for associations whose Sessions are archived. */
  private scheduleArchivedCleanup(
    sessionId?: SessionId,
    table = this.liveTable(),
  ): void {
    if (table === undefined || !this.active) return
    if (this.archiveCleanup !== undefined) {
      this.archiveCleanupPending = true
      return
    }
    const archived = this.archivedSessions()
    if (sessionId !== undefined) archived.add(sessionId)
    if (archived.size === 0) return
    const cleanup = this.removeArchivedAssignments(table, archived)
      .finally(() => {
        if (this.archiveCleanup === cleanup) this.archiveCleanup = undefined
        if (!this.archiveCleanupPending || !this.active) return
        this.archiveCleanupPending = false
        this.scheduleArchivedCleanup()
      })
    this.archiveCleanup = cleanup
  }

  private async removeArchivedAssignments(
    table: KvTable<SessionId, RoleTeamAssignmentRecord>,
    archived: ReadonlySet<SessionId>,
  ): Promise<void> {
    const children: SessionId[] = []
    for (const [childId, record] of table.entries()) {
      if (archived.has(childId) || archived.has(record.leaderId)) children.push(childId)
    }
    for (const childId of children) {
      try {
        await table.delete(childId)
        this.lastLeaderMessages.delete(childId)
        this.reportedTurns.delete(childId)
      } catch (error: unknown) {
        this.ctx.logger.warn(`Agent Team role association for archived session "${childId}" could not be removed: ${String(error)}`)
      }
    }
  }

  private presetOfAgent(agent: Agent): string | undefined {
    const presets = this.ctx.get('agentPresets')
    if (presets === undefined) return agent.session.header.agentPreset
    return presets.presetForSession(agent.session) ?? presets.composedPreset(agent.ctx)
  }

  private roleOfAgent(agent: Agent): string | undefined {
    return agentTeamRoleOfPreset(this.presetOfAgent(agent))
  }

  private roleOfSession(session: Session): string | undefined {
    const live = this.ctx.agents.get(session.id)
    return live === undefined ? undefined : this.roleOfAgent(live)
  }

  private presetOfObservation(observation: SessionObservation): string | undefined {
    const projected = observation.projections?.values.agentPreset
    if (typeof projected === 'string') return projected
    if (projected === null) return undefined
    return observation.header.agentPreset
  }

  private notifyRolesChanged(childId: SessionId, leaderId: SessionId | undefined): void {
    try {
      this.ctx.emit('agent-team/roles-changed', childId, leaderId)
    } catch (error: unknown) {
      this.ctx.logger.warn(`Agent Team role assignment observer failed: ${String(error)}`)
    }
  }

  /**
   * Read the role relationships visible to one live role Session.
   * @param agent - Session whose role, assigned router, and direct subordinates are requested.
   * @returns the current role team context, or undefined for a Session outside the role group.
   */
  roleTeamOf(agent: Agent): RoleTeamContext | undefined {
    const table = this.liveTable()
    if (table === undefined) return undefined
    if (this.isArchived(agent.id)) return undefined
    if (agent.session.header.origin === 'subagent' || agent.session.header.origin === 'side') return undefined
    const role = this.roleOfAgent(agent)
    if (role === undefined) return undefined
    if (role === AGENT_TEAM_ROUTER_ROLE) {
      const rows = [...table.entries()]
        .filter(([, record]) => record.leaderId === agent.id)
        .filter(([childId, record]) => {
          if (this.isArchived(childId) || this.isArchived(record.leaderId)) return false
          const child = this.ctx.agents.get(childId)
          if (child === undefined) return true
          const childRole = this.roleOfAgent(child)
          return childRole !== undefined && childRole !== AGENT_TEAM_ROUTER_ROLE
        })
        .sort(compareAssignments)
      return {
        role,
        subordinates: rows.map(([childId, record]) =>
          memberOf(childId, record.childRole, record.childLabel, record.childCapabilities)),
      }
    }
    const record = table.get(agent.id)
    const leaderAgent = record === undefined ? undefined : this.ctx.agents.get(record.leaderId)
    const leaderVisible = record !== undefined
      && !this.isArchived(record.leaderId)
      && (leaderAgent === undefined || this.roleOfAgent(leaderAgent) === AGENT_TEAM_ROUTER_ROLE)
    return {
      role,
      ...(record === undefined || !leaderVisible
        ? {}
        : {
          leader: memberOf(
            record.leaderId,
            AGENT_TEAM_ROUTER_ROLE,
            record.leaderLabel,
            record.leaderCapabilities,
          ),
        }),
      subordinates: [],
    }
  }

  /**
   * Whether this role Session participates in a router-owned shared task board.
   * A router always qualifies; a subordinate qualifies only while attached to one.
   * @param agent - candidate live role Session.
   * @returns true when task tools should use this role team's router board.
   */
  canUseTaskBoard(agent: Agent): boolean {
    const team = this.roleTeamOf(agent)
    return team !== undefined && (team.role === AGENT_TEAM_ROUTER_ROLE || team.leader !== undefined)
  }

  private requireLiveRoleCaller(caller: Agent): RoleTeamContext {
    if (this.ctx.agents.get(caller.id) !== caller) {
      throw new TeamError(
        'Agent Team role task coordination requires the exact live calling session',
        'TEAM_ROLE_UNAUTHORIZED',
      )
    }
    if (this.isArchived(caller.id)) {
      throw new TeamError(`session "${caller.id}" is archived`, 'TEAM_ROLE_NOT_MEMBER')
    }
    const team = this.roleTeamOf(caller)
    if (team === undefined) {
      throw new TeamError(`session "${caller.id}" is not an Agent Team role session`, 'TEAM_ROLE_NOT_MEMBER')
    }
    return team
  }

  private roleTaskBoardOrThrow(): TeamTaskBoard {
    if (!this.active || this.roleTaskBoard === undefined) {
      throw new TeamError('Agent Team role task board is unavailable', 'TEAM_ROLE_STORAGE_UNAVAILABLE')
    }
    return this.roleTaskBoard
  }

  private async roleTaskRoot(caller: Agent, signal?: AbortSignal): Promise<Agent> {
    signal?.throwIfAborted()
    const team = this.requireLiveRoleCaller(caller)
    if (team.role === AGENT_TEAM_ROUTER_ROLE) return caller
    if (team.leader === undefined) {
      throw new TeamError('attach this role session to a router before using the shared task board', 'TEAM_ROLE_NO_LEADER')
    }
    const leaderId = team.leader.sessionId
    const root = signal === undefined
      ? await this.resolveAgent(leaderId)
      : await untilAborted(this.resolveAgent(leaderId), signal)
    signal?.throwIfAborted()
    const current = this.roleTeamOf(caller)
    if (current === undefined || current.role === AGENT_TEAM_ROUTER_ROLE
      || current.leader?.sessionId !== root.id
      || this.roleTeamOf(root)?.role !== AGENT_TEAM_ROUTER_ROLE) {
      throw new TeamError(
        'the role-team association changed before the task operation began',
        'TEAM_ROLE_RELATION_CHANGED',
      )
    }
    return root
  }

  private async roleRouterForReport(
    caller: Agent,
    signal?: AbortSignal,
  ): Promise<{ readonly router: Agent; readonly role: string }> {
    signal?.throwIfAborted()
    const team = this.requireLiveRoleCaller(caller)
    if (team.role === AGENT_TEAM_ROUTER_ROLE) {
      throw new TeamError('only an attached subordinate role session can submit a report', 'TEAM_ROLE_NOT_SUBORDINATE')
    }
    if (team.leader === undefined) {
      throw new TeamError('attach this role session to a router before submitting a report', 'TEAM_ROLE_NO_LEADER')
    }
    const leaderId = team.leader.sessionId
    const router = signal === undefined
      ? await this.resolveAgent(leaderId)
      : await untilAborted(this.resolveAgent(leaderId), signal)
    signal?.throwIfAborted()
    const current = this.roleTeamOf(caller)
    if (current === undefined || current.role === AGENT_TEAM_ROUTER_ROLE
      || current.leader?.sessionId !== router.id
      || this.roleTeamOf(router)?.role !== AGENT_TEAM_ROUTER_ROLE) {
      throw new TeamError(
        'the role-team association changed before the report was recorded',
        'TEAM_ROLE_RELATION_CHANGED',
      )
    }
    return { router, role: current.role }
  }

  private resolveRoleTaskAssignee(
    root: Agent,
    target: SessionId,
    signal?: AbortSignal,
  ): Promise<TeamTaskAssignee> {
    signal?.throwIfAborted()
    if (target === root.id) return Promise.resolve({ ownerId: target, ownerName: AGENT_TEAM_ROUTER_ROLE })
    const record = this.table().get(target)
    if (record === undefined || record.leaderId !== root.id || this.isArchived(target)) {
      throw new TeamError(
        `agent "${target}" is not an attached subordinate of this role team router`,
        'TEAM_MEMBER_NOT_FOUND',
      )
    }
    return Promise.resolve({ ownerId: target, ownerName: record.childRole })
  }

  /**
   * Resolve a model-supplied task owner for a role-team shared task.
   * Accepts the router keyword, any member Session id, or a unique direct role name.
   * @param caller - exact live role Session resolving the owner.
   * @param value - router keyword, Session id, or unique direct role name.
   * @param signal - optional cancellation before the lookup completes.
   * @returns the resolved owner Session identity.
   */
  async resolveRoleTaskOwner(caller: Agent, value: string, signal?: AbortSignal): Promise<SessionId> {
    const root = await this.roleTaskRoot(caller, signal)
    const name = value.trim()
    if (name.length === 0) throw new TeamError('owner must be non-empty', 'TEAM_INVALID_ARGUMENT')
    if (name === AGENT_TEAM_ROUTER_ROLE || name === root.id) return root.id
    let roleMatch: SessionId | undefined
    for (const [childId, record] of this.table().entries()) {
      if (record.leaderId !== root.id || this.isArchived(childId)) continue
      if (childId === name) return childId
      if (record.childRole !== name) continue
      if (roleMatch !== undefined && roleMatch !== childId) {
        throw new TeamError(
          `multiple attached subordinates have role "${name}"; pass a session id`,
          'TEAM_ROLE_AMBIGUOUS',
        )
      }
      roleMatch = childId
    }
    if (roleMatch !== undefined) return roleMatch
    throw new TeamError(
      `agent "${value}" is not a router or attached subordinate in this role team`,
      'TEAM_MEMBER_NOT_FOUND',
    )
  }

  /**
   * Create one unowned pending task on the router-owned role-team board.
   * @param caller - exact live router or attached subordinate.
   * @param request - task text, blockers, and advisory write scopes.
   * @param signal - cancellation before the task event is appended.
   * @returns the revision-one task view.
   */
  async createRoleTask(
    caller: Agent,
    request: CreateTeamTaskRequest,
    signal?: AbortSignal,
  ): Promise<TeamTaskView> {
    const root = await this.roleTaskRoot(caller, signal)
    return await this.roleTaskBoardOrThrow().create(caller, root, request, signal)
  }

  /**
   * Read one task from the router-owned role-team board, including deleted tombstones.
   * @param caller - exact live router or attached subordinate.
   * @param id - Team-local task identity.
   * @returns the latest task value.
   */
  async getRoleTask(caller: Agent, id: TeamTaskId): Promise<TeamTaskView> {
    const root = await this.roleTaskRoot(caller)
    return this.roleTaskBoardOrThrow().get(root, id)
  }

  /**
   * List current non-deleted tasks on the router-owned role-team board.
   * @param caller - exact live router or attached subordinate.
   * @returns detached task views in numeric creation order.
   */
  async listRoleTasks(caller: Agent): Promise<TeamTaskView[]> {
    const root = await this.roleTaskRoot(caller)
    return this.roleTaskBoardOrThrow().list(root)
  }

  /**
   * Apply one authorized compare-and-set mutation to a role-team task.
   * @param caller - exact live router or attached subordinate.
   * @param request - task identity, expected revision, action, and action fields.
   * @param signal - cancellation before the task event is appended.
   * @returns the committed next task revision.
   */
  async updateRoleTask(
    caller: Agent,
    request: UpdateTeamTaskRequest,
    signal?: AbortSignal,
  ): Promise<TeamTaskView> {
    const root = await this.roleTaskRoot(caller, signal)
    return await this.roleTaskBoardOrThrow().update(caller, root, request, signal)
  }

  /**
   * Record one typed report in the router Session log and notify the router for decision states.
   * @param caller - exact live attached subordinate role Session.
   * @param request - typed report outcome, evidence, blocker, and next action.
   * @param signal - cancellation before the report event is appended.
   * @returns the committed report snapshot.
   * @throws TEAM_REPORT_PERSISTENCE_UNCONFIRMED when the report is visible but durability is unknown.
   */
  async submitReport(
    caller: Agent,
    request: SubmitTeamReportRequest,
    signal?: AbortSignal,
  ): Promise<TeamReportSnapshot> {
    signal?.throwIfAborted()
    const summary = requiredText(request.summary, 'summary', MAX_REPORT_SUMMARY)
    const verification = normalizeVerification(request.verification)
    const artifacts = normalizeArtifacts(request.artifacts)
    const blocker = normalizeBlocker(request.blocker)
    if (request.state === 'blocked' && blocker === undefined) {
      throw new TeamError('blocked reports require a blocker', 'TEAM_INVALID_ARGUMENT')
    }
    const nextAction = optionalText(request.nextAction, 'next_action', MAX_REPORT_SUMMARY)
    const { router, role } = await this.roleRouterForReport(caller, signal)
    if (request.taskId !== undefined) {
      const task = this.roleTaskBoardOrThrow().get(router, request.taskId)
      if (task.status === 'deleted') {
        throw new TeamError(`team task "${request.taskId}" is deleted`, 'TEAM_TASK_DELETED')
      }
    }
    if (this.reportProjection === undefined) {
      throw new TeamError('Agent Team role report projection is unavailable', 'TEAM_ROLE_STORAGE_UNAVAILABLE')
    }
    const teamId = brandString<TeamId>(router.id)
    const report: TeamReportSnapshot = {
      id: brandString<TeamReportId>(`report-${this.reportProjection.stateOf(router.session).nextReportNumber}`),
      teamId,
      agentId: caller.id,
      agentRole: role,
      ...(request.taskId === undefined ? {} : { taskId: request.taskId }),
      state: request.state,
      summary,
      verification,
      artifacts,
      ...(blocker === undefined ? {} : { blocker }),
      ...(nextAction === undefined ? {} : { nextAction }),
      retryable: request.retryable ?? false,
    }
    router.session.append('team/report', { version: 1, teamId, report })
    let participated: boolean
    try {
      participated = await this.ctx.sessions.flush(router.session)
    } catch (error: unknown) {
      throw unconfirmedReportError(report, error)
    }
    if (!participated) throw unconfirmedReportError(report)
    if (!OUTCOME_REPORT_STATES.has(report.state)) return report
    const turn = this.ctx.agents.turnBoundaryOf(caller.session).lastTurn
    const message = createUserMessage({
      content: [{ type: 'text', text: reportMessageText(report) }],
      source: { kind: 'agent-message', form: 'relay', senderSessionId: caller.id },
    })
    try {
      router.steer(message)
    } catch (error: unknown) {
      throw new TeamError(
        `report "${report.id}" is durable, but notifying the router failed: ${error instanceof Error ? error.message : String(error)}`,
        'TEAM_REPORT_DELIVERY_FAILED',
        { cause: error },
      )
    }
    if (turn > 0) this.reportedTurns.set(caller.id, turn)
    return report
  }

  /**
   * Return every router-to-subordinate association for the owner UI.
   * Associations involving an archived Session are omitted.
   * @returns detached active association views ordered by attachment time and subordinate id.
   */
  @Remote
  listAssignments(): Promise<RoleTeamAssignmentView[]> {
    const archived = this.archivedSessions()
    const rows = [...this.table().entries()]
      .filter(([childId, record]) => !archived.has(childId) && !archived.has(record.leaderId))
      .sort(compareAssignments)
    return Promise.resolve(rows.map(([childId, record]) => assignmentViewOf(childId, record)))
  }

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
  async listRoleSessions(caller: Agent, signal?: AbortSignal): Promise<RoleTeamDirectoryMember[]> {
    signal?.throwIfAborted()
    if (this.ctx.agents.get(caller.id) !== caller) {
      throw new TeamError(
        'Agent Team role discovery requires the exact live calling session',
        'TEAM_ROLE_UNAUTHORIZED',
      )
    }
    const callerRole = this.roleOfAgent(caller)
    if (this.isArchived(caller.id) || callerRole === undefined) {
      throw new TeamError(`session "${caller.id}" is not an Agent Team role session`, 'TEAM_ROLE_NOT_MEMBER')
    }
    const table = this.table()
    const archived = this.archivedSessions()
    const assignments = new Map<SessionId, SessionId>()
    const routerLabels = new Map<SessionId, string>()
    for (const [childId, record] of table.entries()) {
      if (archived.has(childId) || archived.has(record.leaderId)) continue
      assignments.set(childId, record.leaderId)
      if (!routerLabels.has(record.leaderId)) routerLabels.set(record.leaderId, record.leaderLabel)
    }
    const descriptions = await this.presetDescriptions()
    signal?.throwIfAborted()
    const records = await this.ctx.sessionQuery.listSessions(signal)
    signal?.throwIfAborted()
    const liveAgents = new Map(this.ctx.agents.list().map(agent => [agent.id, agent] as const))
    const callerLeaderId = callerRole === AGENT_TEAM_ROUTER_ROLE ? undefined : table.get(caller.id)?.leaderId
    let reportOwner: Agent | undefined
    if (callerRole === AGENT_TEAM_ROUTER_ROLE) reportOwner = caller
    else if (callerLeaderId !== undefined) reportOwner = liveAgents.get(callerLeaderId)
    const latestReports = reportOwner === undefined || this.reportProjection === undefined
      ? undefined
      : this.reportProjection.stateOf(reportOwner.session).latestByAgent
    const tokenMeter = this.ctx.get('tokenMeter')
    const members: RoleTeamDirectoryMember[] = []
    for (const record of records) {
      signal?.throwIfAborted()
      const id = record.header.id
      if (id === caller.id || archived.has(id)
        || record.header.origin === 'subagent' || record.header.origin === 'side') continue
      const live = liveAgents.get(id)
      let identity: RoleSessionIdentity | undefined
      let currentLabel: string | undefined
      if (live !== undefined) {
        identity = roleIdentityOfPreset(this.presetOfAgent(live))
        currentLabel = titleText(this.ctx.get('sessionTitle')?.get(live.session)?.title)
      } else {
        let observation: SessionObservation
        try {
          observation = await this.ctx.sessionQuery.observeSession(
            id,
            signal === undefined ? undefined : { signal },
          )
        } catch (error: unknown) {
          if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') continue
          throw error
        }
        using observed = observation
        identity = roleIdentityOfPreset(this.presetOfObservation(observed))
        currentLabel = titleText(observed.projections?.values.title)
      }
      if (identity === undefined) continue
      const role = identity.role
      const stored = table.get(id)
      const label = currentLabel ?? stored?.childLabel ?? routerLabels.get(id) ?? id
      const assignedLeader = assignments.get(id)
      const leaderAgent = assignedLeader === undefined ? undefined : this.ctx.agents.get(assignedLeader)
      const leaderId = assignedLeader !== undefined
        && !archived.has(assignedLeader)
        && (leaderAgent === undefined || this.roleOfAgent(leaderAgent) === AGENT_TEAM_ROUTER_ROLE)
        ? assignedLeader
        : undefined
      const capabilities = this.capabilitiesOf(descriptions, identity.presetId, role)
      const pressure = live === undefined || tokenMeter === undefined
        ? undefined
        : tokenMeter.contextPressure(live.session)
      const contextUsedRatio = pressure?.pressureTokens !== undefined
        && pressure.contextWindow !== undefined
        && pressure.contextWindow > 0
        ? pressure.pressureTokens / pressure.contextWindow
        : undefined
      const latest = latestReports?.[id]
      members.push({
        sessionId: id,
        role,
        label,
        capabilities,
        ...(leaderId === undefined ? {} : { leaderId }),
        status: live?.status ?? 'offline',
        ...(contextUsedRatio === undefined ? {} : { contextUsedRatio }),
        ...(latest === undefined ? {} : { latestReport: teamReportCardOf(latest) }),
      })
    }
    return members.sort(compareDirectoryMembers)
  }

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
  @Remote
  async assignSubordinate(
    leaderSessionId: SessionId,
    childSessionId: SessionId,
    signal?: AbortSignal,
  ): Promise<RoleTeamAssignmentView> {
    signal?.throwIfAborted()
    if (leaderSessionId === childSessionId) {
      throw new TeamError('a router cannot be attached to itself', 'TEAM_ROLE_SELF')
    }
    const table = this.table()
    const [leader, child] = await Promise.all([
      this.describeSession(leaderSessionId, signal),
      this.describeSession(childSessionId, signal),
    ])
    signal?.throwIfAborted()
    for (const sessionId of [leaderSessionId, childSessionId]) {
      if (this.isArchived(sessionId)) {
        throw new TeamError(
          `session "${sessionId}" is archived and cannot join an Agent Team role group`,
          'TEAM_ROLE_SESSION_NOT_ELIGIBLE',
        )
      }
    }
    const leaderIdentity = leader.identity
    if (leaderIdentity === undefined || leaderIdentity.role !== AGENT_TEAM_ROUTER_ROLE) {
      throw new TeamError(
        `session "${leaderSessionId}" is not an Agent Team router`,
        'TEAM_ROLE_LEADER_NOT_ROUTER',
      )
    }
    const childIdentity = child.identity
    if (childIdentity === undefined) {
      throw new TeamError(
        `session "${childSessionId}" is not an Agent Team role session`,
        'TEAM_ROLE_CHILD_NOT_MEMBER',
      )
    }
    const childRole = childIdentity.role
    if (childRole === AGENT_TEAM_ROUTER_ROLE) {
      throw new TeamError(
        `session "${childSessionId}" is a router and cannot be attached as a subordinate`,
        'TEAM_ROLE_CHILD_NOT_ELIGIBLE',
      )
    }
    const descriptions = await this.presetDescriptions()
    signal?.throwIfAborted()
    const existing = table.get(childSessionId)
    const childCapabilities = this.capabilitiesOf(descriptions, childIdentity.presetId, childRole)
    const leaderCapabilities = this.capabilitiesOf(descriptions, leaderIdentity.presetId, leaderIdentity.role)
    if (existing !== undefined
      && existing.leaderId === leaderSessionId
      && existing.childRole === childRole
      && existing.childLabel === child.label
      && existing.childCapabilities === childCapabilities
      && existing.leaderLabel === leader.label
      && existing.leaderCapabilities === leaderCapabilities) {
      return assignmentViewOf(childSessionId, existing)
    }
    const record: RoleTeamAssignmentRecord = {
      leaderId: leaderSessionId,
      childRole,
      childLabel: child.label,
      childCapabilities,
      leaderLabel: leader.label,
      leaderCapabilities,
      attachedAt: existing?.leaderId === leaderSessionId ? existing.attachedAt : Date.now(),
    }
    try {
      await table.put(childSessionId, record)
    } catch (error: unknown) {
      throw new TeamError(
        `the Agent Team role association for "${childSessionId}" could not be saved`,
        'TEAM_ROLE_STORAGE_FAILED',
        { cause: error },
      )
    }
    this.lastLeaderMessages.delete(childSessionId)
    this.reportedTurns.delete(childSessionId)
    this.notifyRolesChanged(childSessionId, leaderSessionId)
    return assignmentViewOf(childSessionId, record)
  }

  /**
   * Remove one subordinate Session from its router.
   * @param childSessionId - subordinate Session to detach.
   * @param signal - cancellation checked before the durable delete.
   * @returns fulfillment after removal; an unassigned Session is a no-op.
   * @throws {TeamError} when role storage is unavailable or the durable delete fails.
   */
  @Remote
  async unassignSubordinate(childSessionId: SessionId, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const table = this.table()
    let removed: boolean
    try {
      removed = await table.delete(childSessionId)
    } catch (error: unknown) {
      throw new TeamError(
        `the Agent Team role association for "${childSessionId}" could not be removed`,
        'TEAM_ROLE_STORAGE_FAILED',
        { cause: error },
      )
    }
    if (!removed) return
    this.lastLeaderMessages.delete(childSessionId)
    this.reportedTurns.delete(childSessionId)
    this.notifyRolesChanged(childSessionId, undefined)
  }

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
  async sendMessage(
    caller: Agent,
    target: SessionId | undefined,
    content: readonly ContentBlock[],
    options: { readonly signal: AbortSignal },
  ): Promise<MessageId> {
    options.signal.throwIfAborted()
    if (this.ctx.agents.get(caller.id) !== caller) {
      throw new TeamError('Agent Team role messaging requires the exact live calling session', 'TEAM_ROLE_UNAUTHORIZED')
    }
    const text = textOfContent(content)
    if (text === undefined) {
      throw new TeamError('Agent Team role messages must contain non-whitespace text', 'TEAM_ROLE_INVALID_MESSAGE')
    }
    const team = this.roleTeamOf(caller)
    if (team === undefined) {
      throw new TeamError(`session "${caller.id}" is not an Agent Team role session`, 'TEAM_ROLE_NOT_MEMBER')
    }
    const table = this.table()
    if (target !== undefined && this.isArchived(target)) {
      throw new TeamError(
        `session "${target}" is archived and unavailable for Agent Team delivery`,
        'TEAM_ROLE_TARGET_UNAVAILABLE',
      )
    }
    let recipient: SessionId
    if (team.role === AGENT_TEAM_ROUTER_ROLE) {
      if (target === undefined) {
        throw new TeamError('a router must name a direct subordinate session', 'TEAM_ROLE_TARGET_REQUIRED')
      }
      const record = table.get(target)
      if (record === undefined || record.leaderId !== caller.id) {
        throw new TeamError(
          `session "${target}" is not a direct subordinate of this router`,
          'TEAM_ROLE_TARGET_NOT_SUBORDINATE',
        )
      }
      recipient = target
    } else {
      const record = table.get(caller.id)
      if (record === undefined || team.leader === undefined) {
        throw new TeamError('this role session has no assigned router', 'TEAM_ROLE_NO_LEADER')
      }
      if (target !== undefined && target !== record.leaderId) {
        throw new TeamError(
          'a subordinate role session can message only its router',
          'TEAM_ROLE_TARGET_NOT_LEADER',
        )
      }
      recipient = record.leaderId
    }
    const message = createUserMessage({
      content: [
        { type: 'text' as const, text: `Agent ${team.role} (${caller.id}) sent a message: ` },
        ...content,
      ],
      source: { kind: 'agent-message', form: 'relay', senderSessionId: caller.id },
    })
    const targetAgent = await untilAborted(this.resolveAgent(recipient), options.signal)
    options.signal.throwIfAborted()
    this.assertRecipient(caller, team.role, recipient, targetAgent)
    targetAgent.steer(message)
    if (team.role !== AGENT_TEAM_ROUTER_ROLE) {
      const turn = this.ctx.agents.turnBoundaryOf(caller.session).lastTurn
      const normalized = text.trim()
      const existing = this.lastLeaderMessages.get(caller.id)
      if (existing !== undefined && existing.turn === turn) existing.texts.add(normalized)
      else this.lastLeaderMessages.set(caller.id, { turn, texts: new Set([normalized]) })
    }
    return message.id
  }

  private assertRecipient(
    caller: Agent,
    callerRole: string,
    recipient: SessionId,
    recipientAgent: Agent,
  ): void {
    const table = this.table()
    const team = this.roleTeamOf(caller)
    if (team === undefined) {
      throw new TeamError(
        'the role-team association changed before the message was accepted',
        'TEAM_ROLE_RELATION_CHANGED',
      )
    }
    const recipientTeam = this.roleTeamOf(recipientAgent)
    if (callerRole === AGENT_TEAM_ROUTER_ROLE) {
      const record = table.get(recipient)
      if (record?.leaderId === caller.id
        && recipientTeam !== undefined
        && recipientTeam.role !== AGENT_TEAM_ROUTER_ROLE
        && recipientTeam.leader?.sessionId === caller.id) return
    } else {
      const record = table.get(caller.id)
      if (record?.leaderId === recipient
        && team.leader?.sessionId === recipient
        && recipientTeam?.role === AGENT_TEAM_ROUTER_ROLE
        && recipientTeam.leader === undefined) return
    }
    throw new TeamError(
      'the role-team association changed before the message was accepted',
      'TEAM_ROLE_RELATION_CHANGED',
    )
  }

  private async describeSession(
    sessionId: SessionId,
    signal?: AbortSignal,
  ): Promise<RoleSessionDescription> {
    let observation: SessionObservation
    try {
      observation = await this.ctx.sessionQuery.observeSession(
        sessionId,
        signal === undefined ? undefined : { signal },
      )
    } catch (error: unknown) {
      if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new TeamError(`session "${sessionId}" was not found`, 'TEAM_ROLE_SESSION_NOT_FOUND', { cause: error })
      }
      throw error
    }
    using observed = observation
    if (observed.header.origin === 'subagent' || observed.header.origin === 'side') {
      throw new TeamError(
        `session "${sessionId}" cannot join an Agent Team role group`,
        'TEAM_ROLE_SESSION_NOT_ELIGIBLE',
      )
    }
    const identity = roleIdentityOfPreset(this.presetOfObservation(observed))
    const label = titleText(observed.projections?.values.title) ?? sessionId
    return {
      sessionId,
      identity,
      label,
    }
  }

  private async presetDescriptions(): Promise<ReadonlyMap<string, string>> {
    const presets = this.ctx.get('agentPresets')
    if (presets === undefined) return new Map()
    const rows = await presets.list()
    const descriptions = new Map<string, string>()
    for (const row of rows) {
      const description = row.description?.trim()
      if (description !== undefined && description !== '') descriptions.set(row.id, description)
    }
    return descriptions
  }

  private capabilitiesOf(
    descriptions: ReadonlyMap<string, string>,
    presetId: string,
    role: string,
  ): string {
    const description = descriptions.get(presetId)
    if (description !== undefined) return description
    return fallbackCapabilities(role)
  }

  /** Resolve a live or cold ordinary Session to its Agent, restoring it when necessary. */
  private resolveAgent(sessionId: SessionId): Promise<Agent> {
    if (this.isArchived(sessionId)) {
      return Promise.reject(new TeamError(
        `session "${sessionId}" is archived and unavailable for Agent Team delivery`,
        'TEAM_ROLE_TARGET_UNAVAILABLE',
      ))
    }
    const live = this.ctx.agents.get(sessionId)
    if (live !== undefined) return Promise.resolve(live)
    const pending = this.resumes.get(sessionId)
    if (pending !== undefined) return pending
    const resume = this.resumeAgent(sessionId).finally(() => {
      if (this.resumes.get(sessionId) === resume) this.resumes.delete(sessionId)
    })
    this.resumes.set(sessionId, resume)
    return resume
  }

  private async resumeAgent(sessionId: SessionId): Promise<Agent> {
    if (this.isArchived(sessionId)) {
      throw new TeamError(
        `session "${sessionId}" is archived and unavailable for Agent Team delivery`,
        'TEAM_ROLE_TARGET_UNAVAILABLE',
      )
    }
    const signal = this.lifetime.signal
    let observation: SessionObservation
    try {
      observation = await this.ctx.sessionQuery.observeSession(sessionId, { signal })
    } catch (error: unknown) {
      throw new TeamError(
        `session "${sessionId}" is unavailable for Agent Team delivery`,
        'TEAM_ROLE_TARGET_UNAVAILABLE',
        { cause: error },
      )
    }
    using observed = observation
    if (observed.header.cwd === undefined
      || observed.header.origin === 'subagent'
      || observed.header.origin === 'side') {
      throw new TeamError(
        `session "${sessionId}" is unavailable for Agent Team delivery`,
        'TEAM_ROLE_TARGET_UNAVAILABLE',
      )
    }
    const presets = this.ctx.get('agentPresets')
    const presetId = this.presetOfObservation(observed)
    const setup: AgentSetup = async (agentCtx) => {
      installModelSelection(agentCtx)
      if (presetId === undefined) return
      if (presets === undefined) {
        throw new TeamError(
          `session "${sessionId}" records preset "${presetId}", but no agent preset roster is composed`,
          'TEAM_ROLE_TARGET_UNAVAILABLE',
        )
      }
      await presets.mount(agentCtx, presetId)
    }
    const defaults = this.ctx.get('agentDefaultModel')
    const agentOptions: AgentOptions | undefined = defaults === undefined
      ? undefined
      : {
        get provider() { return defaults.currentSelection().provider },
        get model() { return defaults.currentSelection().model },
        get reasoningEffort() { return defaults.currentSelection().reasoningEffort },
      }
    try {
      const resumed = await this.ctx.agents.resume({
        resumeSessionId: sessionId,
        ...(agentOptions === undefined ? {} : { agentOptions }),
        signal,
        setup,
      })
      return resumed.agent
    } catch (error: unknown) {
      const raced = this.ctx.agents.get(sessionId)
      if (raced !== undefined) return raced
      if (error instanceof TeamError) throw error
      throw new TeamError(
        `session "${sessionId}" could not be restored for Agent Team delivery`,
        'TEAM_ROLE_TARGET_UNAVAILABLE',
        { cause: error },
      )
    }
  }

  private observeOutput(session: Session, event: SessionEvent): void {
    switch (event.type) {
      case 'turn/start': {
        const role = this.roleOfSession(session)
        if (role !== undefined && role !== AGENT_TEAM_ROUTER_ROLE) {
          this.reportedTurns.delete(session.id)
          this.outputs.set(session.id, { message: undefined, partial: [] })
        }
        return
      }
      case 'assistant/message': {
        const current = this.outputs.get(session.id)
        if (current === undefined) return
        const content = event.data.message.content
        if (content.length > 0) {
          current.message = content
          current.partial = []
        }
        appendStreamText(current, event.data.stream)
        return
      }
      case 'assistant/attempt': {
        const current = this.outputs.get(session.id)
        if (current !== undefined) appendStreamText(current, event.data.stream)
        return
      }
      case 'turn/end': {
        const current = this.outputs.get(session.id)
        this.outputs.delete(session.id)
        if (this.reportedTurns.get(session.id) === event.data.turn) {
          this.reportedTurns.delete(session.id)
          this.lastLeaderMessages.delete(session.id)
          return
        }
        if (current === undefined) return
        const record = this.liveTable()?.get(session.id)
        if (record === undefined) return
        const role = this.roleOfSession(session)
        if (role === undefined || role === AGENT_TEAM_ROUTER_ROLE) return
        let content = current.message
        if (content === undefined && current.partial.length > 0) {
          content = [{ type: 'text' as const, text: current.partial.join('') }]
        }
        this.reportCompletion(session.id, record, content, event.data.turn, event.data.reason)
        return
      }
      default:
        return
    }
  }

  private reportCompletion(
    childId: SessionId,
    record: RoleTeamAssignmentRecord,
    content: readonly ContentBlock[] | undefined,
    turn: number,
    reason: TurnEndReason,
  ): void {
    if (this.isArchived(childId) || this.isArchived(record.leaderId)) return
    const previous = this.lastLeaderMessages.get(childId)
    this.lastLeaderMessages.delete(childId)
    let body: string
    if (reason.kind === 'completed') {
      if (content === undefined) return
      const text = textOfContent(content)
      if (text === undefined) return
      if (previous !== undefined && previous.turn === turn && previous.texts.has(text.trim())) return
      body = `Agent ${record.childRole} (${childId}) finished a turn:\n${text}`
    } else if (reason.kind === 'error') {
      body = `Agent ${record.childRole} (${childId}) failed before completing its task. Check its session for details.`
    } else if (reason.kind === 'max-tokens') {
      body = `Agent ${record.childRole} (${childId}) stopped after reaching its output limit before completing.`
    } else if (reason.kind === 'blocked') {
      body = `Agent ${record.childRole} (${childId}) was blocked before completing its task.`
    } else {
      return
    }
    void this.deliverCompletion(childId, record.leaderId, body).catch((error: unknown) => {
      this.ctx.logger.warn(`Agent Team role completion report for "${childId}" was not delivered: ${String(error)}`)
    })
  }

  private async deliverCompletion(childId: SessionId, leaderId: SessionId, body: string): Promise<void> {
    if (this.isArchived(childId) || this.isArchived(leaderId)) return
    let target: Agent
    try {
      target = await this.resolveAgent(leaderId)
    } catch (error: unknown) {
      if (!this.active || this.lifetime.signal.aborted) return
      throw error
    }
    if (this.roleTeamOf(target)?.role !== AGENT_TEAM_ROUTER_ROLE) return
    const current = this.liveTable()?.get(childId)
    if (current === undefined || current.leaderId !== leaderId) return
    const message = createUserMessage({
      content: [{ type: 'text', text: body }],
      source: { kind: 'agent-message', form: 'relay', senderSessionId: childId },
    })
    target.steer(message)
  }
}
