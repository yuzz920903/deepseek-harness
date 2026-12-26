/**
 * New-session Agent Team linking: assignment state, archived filtering, and
 * the confirm transaction that starts the Session.
 */

import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import type { ISessions, SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { RoleTeamAssignmentView } from '@deepseek-ai/dsh-agent-team'
import {
  agentTeamPositionOfRole,
  agentTeamRoleOfPreset,
} from '@deepseek-ai/dsh-agent-team/client'
import { errorMessage } from '@deepseek-ai/dsh-error'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { NS } from './locales.ts'

/** Assignment roster state shared by the link menu and the manual role dialogs. */
export interface RoleTeamAssignmentsState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly items: readonly RoleTeamAssignmentView[]
  readonly error: string | null
}

/** One selectable Session in the new-session link menu. */
export interface RoleTeamLinkOption {
  readonly sessionId: SessionId
  readonly label: string
  /** Role suffix without the `AT-` display prefix. */
  readonly role: string
}

/** Workspace membership used to keep role links within one Workspace. */
export interface RoleTeamWorkspaceView {
  readonly workspaceId: WorkspaceId
  readonly sessionIds: readonly SessionId[]
}

/** Workspace and archive state source used for Team link eligibility. */
export interface RoleTeamArchiveSource {
  getSnapshot(): {
    readonly archivedSessionIds: readonly SessionId[]
    readonly items?: readonly RoleTeamWorkspaceView[]
    readonly phase?: 'pending' | 'ready'
  }
  subscribe(listener: () => void): () => void
}

type WorkspaceItems = readonly RoleTeamWorkspaceView[]

/**
 * Read usable Workspace membership from a snapshot.
 * @param snapshot - Workspace snapshot, or undefined when the service is absent.
 * @returns Workspace rows after the initial baseline, otherwise undefined so filtering stays open.
 */
export function roleTeamWorkspaceItems(
  snapshot: { readonly items?: WorkspaceItems; readonly phase?: 'pending' | 'ready' } | undefined,
): WorkspaceItems | undefined {
  return snapshot?.phase === 'pending' ? undefined : snapshot?.items
}

/** Narrow services used by {@link RoleTeamLinkController}. */
export interface RoleTeamLinkDependencies {
  readonly sessions: Pick<ISessions, 'list' | 'binding'>
  readonly remote: Pick<ClientRemote['agentTeamRoles'], 'listAssignments' | 'assignSubordinate' | 'unassignSubordinate'>
  /** Optional Workspace and archive source for membership filtering and archived Session hiding. */
  readonly workspaces?: { readonly list: RoleTeamArchiveSource }
  readonly t: TranslateNS<typeof NS>
}

const INITIAL_ASSIGNMENTS: RoleTeamAssignmentsState = {
  status: 'idle',
  items: [],
  error: null,
}

/**
 * Whether both Sessions can share one Agent Team role group.
 * @param left - first Session.
 * @param right - second Session.
 * @param workspaces - Workspace membership; absent keeps the legacy global behavior.
 * @returns true when both Sessions are in the same Workspace, both have none, or membership is unavailable.
 */
export function roleTeamWorkspacesCompatible(
  left: SessionId,
  right: SessionId,
  workspaces: WorkspaceItems | undefined,
): boolean {
  if (workspaces === undefined) return true
  const leftWorkspace = workspaces.find(workspace => workspace.sessionIds.includes(left))?.workspaceId
  const rightWorkspace = workspaces.find(workspace => workspace.sessionIds.includes(right))?.workspaceId
  return leftWorkspace === rightWorkspace
}

/**
 * Read the Agent Team role from one Session summary.
 * @param summary - listed Session, when available.
 * @returns The role suffix, or undefined outside the Agent Team role group.
 */
export function roleTeamRoleOfSummary(summary: SessionSummary | undefined): string | undefined {
  const preset = summary?.projectionValues?.agentPreset
  return typeof preset === 'string' ? agentTeamRoleOfPreset(preset) : undefined
}

/**
 * Whether one Session already has a relationship in its role group.
 * @param sessionId - Session being created or opened.
 * @param role - Agent Team role suffix.
 * @param assignments - current durable associations.
 * @param workspaces - Workspace membership that limits visible associations.
 * @returns true when a coordinator has subordinates or a subagent has a leader in the same Workspace.
 */
export function isRoleTeamAssociated(
  sessionId: SessionId,
  role: string,
  assignments: readonly RoleTeamAssignmentView[],
  workspaces?: WorkspaceItems,
): boolean {
  const leader = agentTeamPositionOfRole(role) === 'leader'
  return assignments.some(item =>
    (leader ? item.leaderId === sessionId : item.childId === sessionId)
      && roleTeamWorkspacesCompatible(item.childId, item.leaderId, workspaces))
}

/**
 * Build the selectable peers for one new-session link menu.
 * @param list - current Session list.
 * @param assignments - current role associations.
 * @param sessionId - Session being created.
 * @param role - current Session's Agent Team role suffix.
 * @param archivedSessionIds - Sessions hidden from team linking.
 * @param workspaces - Workspace membership that limits selectable peers.
 * @returns Eligible nonblank Sessions in Host list order.
 */
export function roleTeamLinkOptions(
  list: SessionListState,
  assignments: readonly RoleTeamAssignmentView[],
  sessionId: SessionId,
  role: string,
  archivedSessionIds: readonly SessionId[] = [],
  workspaces?: WorkspaceItems,
): RoleTeamLinkOption[] {
  const leader = agentTeamPositionOfRole(role) === 'leader'
  const assignedChildren = new Set(assignments
    .filter(item => roleTeamWorkspacesCompatible(item.childId, item.leaderId, workspaces))
    .map(item => item.childId))
  const archived = new Set(archivedSessionIds)
  const options: RoleTeamLinkOption[] = []
  for (const id of list.ids) {
    if (id === sessionId || archived.has(id)) continue
    if (!roleTeamWorkspacesCompatible(id, sessionId, workspaces)) continue
    const summary = list.byId[id]
    if (summary === undefined || summary.blank) continue
    if (summary.origin === 'subagent' || summary.origin === 'side') continue
    const peerRole = roleTeamRoleOfSummary(summary)
    if (peerRole === undefined) continue
    const peerLeader = agentTeamPositionOfRole(peerRole) === 'leader'
    if (leader) {
      if (peerLeader || assignedChildren.has(id)) continue
    } else if (!peerLeader) {
      continue
    }
    options.push({ sessionId: id, label: summary.displayTitle, role: peerRole })
  }
  return options
}

/**
 * Own the assignment cache, archived Session filtering, and confirm transaction.
 */
export class RoleTeamLinkController {
  /** Shared assignment state consumed by the link menu and role dialogs. */
  readonly assignments: SnapshotStore<RoleTeamAssignmentsState> = createSnapshotStore(INITIAL_ASSIGNMENTS)
  private pending: Promise<void> | undefined
  private disposed = false

  /** @param deps - Client services used by the link flow. */
  constructor(private readonly deps: RoleTeamLinkDependencies) {}

  private workspaceSnapshot() {
    return this.deps.workspaces?.list.getSnapshot()
  }

  private workspaceItems(): WorkspaceItems | undefined {
    return roleTeamWorkspaceItems(this.workspaceSnapshot())
  }

  private archivedIds(): readonly SessionId[] {
    return this.workspaceSnapshot()?.archivedSessionIds ?? []
  }

  /**
   * Follow archived Session changes and remove stale links from the roster.
   * @returns Dispose function that removes the archive subscription.
   */
  start(): () => void {
    const workspaces = this.deps.workspaces
    const syncArchived = (): void => {
      const assignments = this.assignments.getSnapshot()
      if (assignments.status !== 'ready') return
      const next = this.archivedIds()
      const archived = new Set(next)
      const items = assignments.items.filter(item =>
        !archived.has(item.childId) && !archived.has(item.leaderId))
      if (items.length !== assignments.items.length) {
        this.assignments.set({ ...assignments, items })
      }
    }
    const off = workspaces?.list.subscribe(syncArchived)
    return () => {
      this.disposed = true
      off?.()
    }
  }

  /**
   * Refresh the durable association roster.
   * @returns completion of this or an already-running refresh.
   */
  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.pending !== undefined) return this.pending
    const previous = this.assignments.getSnapshot()
    this.assignments.set({ status: 'loading', items: previous.items, error: null })
    const pending = (async () => {
      try {
        const response = await this.deps.remote.listAssignments()
        if (this.disposed) return
        if (response.ok) {
          const archived = new Set(this.archivedIds())
          const items = response.value.filter(item =>
            !archived.has(item.childId) && !archived.has(item.leaderId))
          this.assignments.set({ status: 'ready', items, error: null })
          return
        }
        this.assignments.set({ status: 'error', items: previous.items, error: response.error.message })
      } catch (reason: unknown) {
        if (this.disposed) return
        this.assignments.set({ status: 'error', items: previous.items, error: errorMessage(reason) })
      }
    })().finally(() => {
      if (this.pending === pending) this.pending = undefined
    })
    this.pending = pending
    return pending
  }

  /**
   * Add or replace one association in the shared roster.
   * @param view - committed association returned by the Host.
   */
  record(view: RoleTeamAssignmentView): void {
    const state = this.assignments.getSnapshot()
    if (state.status !== 'ready') {
      void this.refresh()
      return
    }
    const byChild = new Map(state.items.map(item => [item.childId, item]))
    byChild.set(view.childId, view)
    this.assignments.set({ status: 'ready', items: [...byChild.values()], error: null })
  }

  /**
   * Remove one association from the shared roster.
   * @param childId - subordinate Session whose association ended.
   */
  forget(childId: SessionId): void {
    const state = this.assignments.getSnapshot()
    if (state.status !== 'ready') {
      void this.refresh()
      return
    }
    const items = state.items.filter(item => item.childId !== childId)
    if (items.length !== state.items.length) {
      this.assignments.set({ status: 'ready', items, error: null })
    }
  }

  /**
   * Link a blank Agent Team Session and send its first user message to complete creation.
   * @param sessionId - blank Session being created.
   * @param selectedIds - selected subordinate ids for a coordinator, or one coordinator id for a subagent.
   * @returns a failure message, or null after association and session creation succeed.
   */
  async confirm(sessionId: SessionId, selectedIds: readonly SessionId[]): Promise<string | null> {
    const before = this.deps.sessions.list.getSnapshot().byId[sessionId]
    const beforeRole = roleTeamRoleOfSummary(before)
    const archivedBefore = this.archivedIds()
    if (before === undefined || !before.blank || beforeRole === undefined
      || archivedBefore.includes(sessionId)) {
      return this.deps.t('link.sessionUnavailable')
    }
    const unique = [...new Set(selectedIds)]
    if (unique.length === 0) return this.deps.t('link.selectionChanged')
    await this.refresh()
    const state = this.assignments.getSnapshot()
    if (state.status !== 'ready') {
      return state.error ?? this.deps.t('link.loadFailed', { message: '' })
    }
    const list = this.deps.sessions.list.getSnapshot()
    const summary = list.byId[sessionId]
    const role = roleTeamRoleOfSummary(summary)
    const archived = this.archivedIds()
    const workspaceItems = this.workspaceItems()
    if (summary === undefined || !summary.blank || role === undefined || archived.includes(sessionId)) {
      return this.deps.t('link.sessionUnavailable')
    }
    if (isRoleTeamAssociated(sessionId, role, state.items, workspaceItems)) return null
    const options = roleTeamLinkOptions(list, state.items, sessionId, role, archived, workspaceItems)
    const targets: RoleTeamLinkOption[] = []
    for (const id of unique) {
      const option = options.find(candidate => candidate.sessionId === id)
      if (option === undefined) return this.deps.t('link.selectionChanged')
      targets.push(option)
    }
    const leader = agentTeamPositionOfRole(role) === 'leader'
    if (!leader && targets.length !== 1) return this.deps.t('link.selectionChanged')
    const views: RoleTeamAssignmentView[] = []
    for (const target of targets) {
      const response = leader
        ? await this.deps.remote.assignSubordinate(sessionId, target.sessionId)
        : await this.deps.remote.assignSubordinate(target.sessionId, sessionId)
      if (!response.ok) {
        return this.rollbackFailure(response.error.message, views)
      }
      views.push(response.value)
    }
    const names = targets.map(target => target.label).join(this.deps.t('link.nameSeparator'))
    const message = this.deps.t('link.linkedMessage', { names })
    const latest = this.deps.sessions.list.getSnapshot().byId[sessionId]
    let failure: string | null
    if (latest === undefined) {
      failure = this.deps.t('link.sessionUnavailable')
    } else if (!latest.blank) {
      failure = null
    } else {
      const binding = this.deps.sessions.binding(sessionId)
      if (binding === undefined) {
        failure = this.deps.t('link.sessionUnavailable')
      } else {
        try {
          const prompt = await binding.session.prompt([{ type: 'text', text: message }], 'queue')
          failure = prompt.ok ? null : prompt.error.message
        } catch (reason: unknown) {
          failure = errorMessage(reason)
        }
      }
    }
    if (failure !== null) {
      return this.rollbackFailure(failure, views)
    }
    for (const view of views) this.record(view)
    return null
  }

  private async rollbackFailure(message: string, views: readonly RoleTeamAssignmentView[]): Promise<string> {
    const rollbackFailure = await this.rollback(views)
    return rollbackFailure === null
      ? message
      : this.deps.t('link.partialFailure', { message, rollback: rollbackFailure })
  }

  private async rollback(views: readonly RoleTeamAssignmentView[]): Promise<string | null> {
    for (const view of views) {
      const response = await this.deps.remote.unassignSubordinate(view.childId)
      if (!response.ok) return response.error.message
    }
    return null
  }
}
