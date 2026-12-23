/**
 * New-session Agent Team linking: assignment state, automatic right-sidebar
 * tab visibility, and the confirm transaction that starts the Session.
 */

import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import type { ISessions, SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { RoleTeamAssignmentView } from '@deepseek-ai/dsh-agent-team'
import {
  agentTeamPositionOfRole,
  agentTeamRoleOfPreset,
} from '@deepseek-ai/dsh-agent-team/client'
import { createSnapshotStore, type ObservableSnapshot, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  ISidebarRight, SidebarRightCloseHandler, SidebarRightOpenTab,
} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { NS } from './locales.ts'

/** Implementation identity for the new-session team-link tab. */
export const ROLE_TEAM_LINK_ID = '@deepseek-ai/dsh-client-ui-agent-team/link'

/** Page kind for the new-session team-link tab. */
export const ROLE_TEAM_LINK_KIND = 'agent-team-link'

/** Assignment roster state shared by the link tab and the manual role dialogs. */
export interface RoleTeamAssignmentsState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly items: readonly RoleTeamAssignmentView[]
  readonly error: string | null
}

/** One selectable Session in the new-session link tab. */
export interface RoleTeamLinkOption {
  readonly sessionId: SessionId
  readonly label: string
  /** Role suffix without the `AT-` display prefix. */
  readonly role: string
}

/** Archived Session source used to hide archived Sessions from link choices. */
export interface RoleTeamArchiveSource {
  getSnapshot(): { readonly archivedSessionIds: readonly SessionId[] }
  subscribe(listener: () => void): () => void
}

/** Narrow services used by {@link RoleTeamLinkController}. */
export interface RoleTeamLinkDependencies {
  readonly sessions: Pick<ISessions, 'list' | 'binding'>
  readonly sidebar: Pick<ISidebarRight, 'mounted' | 'openTab' | 'close'> & {
    readonly openTabs: ObservableSnapshot<readonly SidebarRightOpenTab[]>
  }
  readonly registerCloseHandler: (kind: string, handler: SidebarRightCloseHandler) => () => void
  readonly remote: Pick<ClientRemote['agentTeamRoles'], 'listAssignments' | 'assignSubordinate' | 'unassignSubordinate'>
  /** Optional Workspace state source used to hide archived Sessions from link choices. */
  readonly workspaces?: { readonly list: RoleTeamArchiveSource }
  readonly t: TranslateNS<typeof NS>
}

const INITIAL_ASSIGNMENTS: RoleTeamAssignmentsState = {
  status: 'idle',
  items: [],
  error: null,
}

/** Render one thrown failure as a stable message. */
function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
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
 * @returns true when a router has subordinates or a subagent has a leader.
 */
export function isRoleTeamAssociated(
  sessionId: SessionId,
  role: string,
  assignments: readonly RoleTeamAssignmentView[],
): boolean {
  if (agentTeamPositionOfRole(role) === 'leader') {
    return assignments.some(item => item.leaderId === sessionId)
  }
  return assignments.some(item => item.childId === sessionId)
}

/**
 * Build the selectable peers for one new-session link tab.
 * @param list - current Session list.
 * @param assignments - current role associations.
 * @param sessionId - Session being created.
 * @param role - current Session's Agent Team role suffix.
 * @param archivedSessionIds - Sessions hidden from team linking.
 * @returns Eligible nonblank Sessions in Host list order.
 */
export function roleTeamLinkOptions(
  list: SessionListState,
  assignments: readonly RoleTeamAssignmentView[],
  sessionId: SessionId,
  role: string,
  archivedSessionIds: readonly SessionId[] = [],
): RoleTeamLinkOption[] {
  const leader = agentTeamPositionOfRole(role) === 'leader'
  const assignedChildren = new Set(assignments.map(item => item.childId))
  const archived = new Set(archivedSessionIds)
  const options: RoleTeamLinkOption[] = []
  for (const id of list.ids) {
    if (id === sessionId || archived.has(id)) continue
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
 * Own the assignment cache and the automatic new-session link tab.
 */
export class RoleTeamLinkController {
  /** Shared assignment state consumed by the tab and role dialogs. */
  readonly assignments: SnapshotStore<RoleTeamAssignmentsState> = createSnapshotStore(INITIAL_ASSIGNMENTS)
  /** Archived Session ids shared with the role-link tab. */
  readonly archivedSessionIds: SnapshotStore<readonly SessionId[]> = createSnapshotStore([])
  private readonly dismissed = new Set<SessionId>()
  private readonly programmaticClose = new Set<SessionId>()
  private pending: Promise<void> | undefined
  private refreshedFor: SessionId | undefined
  private disposed = false

  /** @param deps - Client services used by the link flow. */
  constructor(private readonly deps: RoleTeamLinkDependencies) {}

  /**
   * Follow Sessions and mounted surface changes and keep the link tab aligned.
   * @returns Dispose function that removes every subscription.
   */
  start(): () => void {
    const workspaces = this.deps.workspaces
    const syncArchived = (): void => {
      if (workspaces === undefined) return
      const next = workspaces.list.getSnapshot().archivedSessionIds
      const current = this.archivedSessionIds.getSnapshot()
      if (next.length === current.length && next.every((id, index) => id === current[index])) return
      this.archivedSessionIds.set([...next])
      const assignments = this.assignments.getSnapshot()
      if (assignments.status === 'ready') {
        const archived = new Set(next)
        const items = assignments.items.filter(item =>
          !archived.has(item.childId) && !archived.has(item.leaderId))
        if (items.length !== assignments.items.length) {
          this.assignments.set({ ...assignments, items })
          return
        }
      }
      this.sync()
    }
    const offs = [
      this.deps.sessions.list.subscribe(() => { this.sync() }),
      this.deps.sidebar.mounted.subscribe(() => { this.sync() }),
      this.assignments.subscribe(() => { this.sync() }),
      this.deps.registerCloseHandler(ROLE_TEAM_LINK_KIND, (sessionId) => { this.onClose(sessionId) }),
      ...(workspaces === undefined ? [] : [workspaces.list.subscribe(syncArchived)]),
    ]
    syncArchived()
    this.sync()
    return () => {
      this.disposed = true
      for (const off of offs.reverse()) off()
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
          this.assignments.set({ status: 'ready', items: response.value, error: null })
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
   * @param selectedIds - selected subordinate ids for a router, or one router id for a subagent.
   * @returns a failure message, or null after association and session creation succeed.
   */
  async confirm(sessionId: SessionId, selectedIds: readonly SessionId[]): Promise<string | null> {
    const before = this.deps.sessions.list.getSnapshot().byId[sessionId]
    const beforeRole = roleTeamRoleOfSummary(before)
    const archivedBefore = this.deps.workspaces?.list.getSnapshot().archivedSessionIds ?? this.archivedSessionIds.getSnapshot()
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
    const archived = this.deps.workspaces?.list.getSnapshot().archivedSessionIds ?? this.archivedSessionIds.getSnapshot()
    if (summary === undefined || !summary.blank || role === undefined || archived.includes(sessionId)) {
      return this.deps.t('link.sessionUnavailable')
    }
    if (isRoleTeamAssociated(sessionId, role, state.items)) return null
    const options = roleTeamLinkOptions(list, state.items, sessionId, role, archived)
    const selected = unique.map(id => options.find(option => option.sessionId === id))
    const targets: RoleTeamLinkOption[] = []
    for (const option of selected) {
      if (option === undefined) return this.deps.t('link.selectionChanged')
      targets.push(option)
    }
    const leader = agentTeamPositionOfRole(role) === 'leader'
    if (!leader && targets.length !== 1) return this.deps.t('link.selectionChanged')
    const views: RoleTeamAssignmentView[] = []
    const created: SessionId[] = []
    for (const target of targets) {
      const response = leader
        ? await this.deps.remote.assignSubordinate(sessionId, target.sessionId)
        : await this.deps.remote.assignSubordinate(target.sessionId, sessionId)
      if (!response.ok) {
        const rollbackFailure = await this.rollback(created)
        return rollbackFailure === null
          ? response.error.message
          : this.deps.t('link.partialFailure', { message: response.error.message, rollback: rollbackFailure })
      }
      views.push(response.value)
      created.push(leader ? target.sessionId : sessionId)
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
      const rollbackFailure = await this.rollback(created)
      return rollbackFailure === null
        ? failure
        : this.deps.t('link.partialFailure', { message: failure, rollback: rollbackFailure })
    }
    for (const view of views) this.record(view)
    return null
  }

  private async rollback(children: readonly SessionId[]): Promise<string | null> {
    for (const childId of children) {
      const response = await this.deps.remote.unassignSubordinate(childId)
      if (!response.ok) return response.error.message
    }
    return null
  }

  private linkTabs(sessionId: SessionId): readonly SidebarRightOpenTab[] {
    return this.deps.sidebar.openTabs.getSnapshot().filter(tab =>
      tab.sessionId === sessionId && tab.kind === ROLE_TEAM_LINK_KIND)
  }

  private closeLinkTabs(sessionId: SessionId, tabs: readonly SidebarRightOpenTab[]): void {
    if (tabs.length === 0 || this.deps.sidebar.mounted.getSnapshot() !== sessionId) return
    this.programmaticClose.add(sessionId)
    try {
      for (const tab of tabs) this.deps.sidebar.close(tab.tabId)
    } finally {
      this.programmaticClose.delete(sessionId)
    }
  }

  private onClose(sessionId: SessionId): void {
    if (this.programmaticClose.has(sessionId)) return
    const summary = this.deps.sessions.list.getSnapshot().byId[sessionId]
    if (summary?.blank === true && roleTeamRoleOfSummary(summary) !== undefined) {
      this.dismissed.add(sessionId)
    }
  }

  private sync(): void {
    if (this.disposed) return
    const sessions = this.deps.sessions.list.getSnapshot()
    for (const id of this.dismissed) {
      const summary = sessions.byId[id]
      if (summary === undefined || !summary.blank || roleTeamRoleOfSummary(summary) === undefined) {
        this.dismissed.delete(id)
      }
    }
    const sessionId = this.deps.sidebar.mounted.getSnapshot()
    if (sessionId === undefined) {
      this.refreshedFor = undefined
      return
    }
    const summary = sessions.byId[sessionId]
    const role = roleTeamRoleOfSummary(summary)
    const open = this.linkTabs(sessionId)
    if (summary === undefined || !summary.blank || role === undefined
      || this.archivedSessionIds.getSnapshot().includes(sessionId)) {
      this.refreshedFor = undefined
      this.dismissed.delete(sessionId)
      this.closeLinkTabs(sessionId, open)
      return
    }
    if (this.refreshedFor !== sessionId) {
      this.refreshedFor = sessionId
      void this.refresh()
      return
    }
    const state = this.assignments.getSnapshot()
    if (state.status === 'idle' || state.status === 'loading') return
    if (state.status === 'ready' && isRoleTeamAssociated(sessionId, role, state.items)) {
      this.dismissed.delete(sessionId)
      this.closeLinkTabs(sessionId, open)
      return
    }
    if (this.dismissed.has(sessionId) || open.length > 0) return
    this.deps.sidebar.openTab(ROLE_TEAM_LINK_KIND)
  }
}
