/** Source-safe task-board and role-team browser registration. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { RoleTeamAssignmentView } from '@deepseek-ai/dsh-agent-team'
import { AGENT_TEAM_COORDINATOR_ROLE } from '@deepseek-ai/dsh-agent-team/client'
import type {} from '@deepseek-ai/dsh-agent-preset-registry/types'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionPanelActivityItem } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { errorMessage } from '@deepseek-ai/dsh-error'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  RoleTeamDialog,
  type RoleTeamDialogInjected,
  type RoleTeamDialogRequest,
  type RoleTeamCoordinatorOption,
  type RoleTeamSubordinateOption,
} from './RoleTeamDialog.tsx'
import { TeamDisableConfirmation, type TeamDisableConfirmationInjected, type TeamDisableRequest } from './TeamDisableConfirmation.tsx'
import { TeamModePane, TeamModeToggle, type TeamModePaneInjected } from './TeamModeToggle.tsx'
import { TeamModelIcon } from './TeamModelIcon.tsx'
import { teamActivities, TeamTaskContent } from './TeamBoard.tsx'
import { TeamCommandRow } from './TeamCommandRow.tsx'
import { RoleTeamLink, type RoleTeamLinkInjected } from './RoleTeamLink.tsx'
import {
  RoleTeamLinkController,
  roleTeamRoleOfSummary,
  roleTeamWorkspaceItems,
  roleTeamWorkspacesCompatible,
} from './role-team-link.ts'
import { en, ja, es, fr, de, ru, pt, NS, zh, type TeamKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Shared task-board copy. */
    'agent-team': TeamKey
  }
}

/** Required browser services for slots and localized copy. */
export const inject = ['slots', 'locale']

/**
 * Register the task-board dictionaries, team-mode controls, shared-tasks
 * activity source, keyed expanded content slot, and role-team Session controls.
 * @param ctx - Client Context carrying the injected locale and slot services.
 */
export function registerAgentTeamUi(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'client-ui-agent-team: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
    name: 'conversation.chat.commandview', key: 'team', locale: NS,
  }, TeamCommandRow))
  ctx.inject(['remote', 'remote:agentTeams'], (scope) => {
    scope.slots.inject('shell.overlay', function* () {
      const disableRequest = createSnapshotStore<TeamDisableRequest | null>(null)
      const selectTeamMode = async (sessionId: SessionId, enabled: boolean): Promise<string | null> => {
        const response = await scope.remote.agentTeams.setEnabled(sessionId, enabled)
        return response.ok ? null : response.error.message
      }
      yield () => { disableRequest.set(null) }
      yield scope.slots.register({
        name: 'shell.overlay', id: 'agent-team.disable', locale: NS,
        inject: (): TeamDisableConfirmationInjected => ({
          hooks: { disableRequest },
          cancelDisable: (sessionId) => {
            if (disableRequest.getSnapshot()?.sessionId === sessionId) disableRequest.set(null)
          },
          disableTeam: sessionId => selectTeamMode(sessionId, false),
        }),
      }, TeamDisableConfirmation)
      yield scope.slots.inject('conversation.input.model.teamIcon', () => scope.slots.register({
        name: 'conversation.input.model.teamIcon',
      }, TeamModelIcon))
      yield scope.slots.inject('conversation.input.model.options', () => scope.slots.register({
        name: 'conversation.input.model.options',
        id: 'agent-team',
        locale: NS,
      }, TeamModeToggle))
      yield scope.slots.inject('conversation.input.model.pane', () => scope.slots.register({
        name: 'conversation.input.model.pane', key: 'agent-team', locale: NS,
        inject: (sessionId): TeamModePaneInjected => ({
          selectTeamMode: enabled => selectTeamMode(sessionId, enabled),
          requestDisableConfirmation: () => { disableRequest.set({ sessionId }) },
        }),
      }, TeamModePane))
    })
  })
  ctx.inject(['sessions', 'sessionPanelActivities'], (scope) => {
    scope.effect(() => scope.sessionPanelActivities.register({
      id: 'shared-tasks',
      // After subagents (200) and sidechat (220), before background jobs (300).
      order: 250,
      showOnIsland: false,
      title: () => t('tasks'),
      observe: (sessionId) => {
        let cachedTeam: ReturnType<typeof scope.sessions.list.getSnapshot>['projectionsBySession'][SessionId]['values']['agentTeam']
        let cachedRevision = -1
        let cached: readonly SessionPanelActivityItem[] = []
        return {
          getSnapshot: () => {
            const team = scope.sessions.list.getSnapshot().projectionsBySession[sessionId]?.values.agentTeam
            const revision = ctx.locale.getSnapshot().revision
            if (team !== cachedTeam || revision !== cachedRevision) {
              cachedTeam = team
              cachedRevision = revision
              cached = teamActivities(team, t)
            }
            return cached
          },
          subscribe: (listener) => {
            const offs = [scope.sessions.list.subscribe(listener), ctx.locale.subscribe(listener)]
            return () => {
              for (const off of offs) off()
            }
          },
        }
      },
    }), 'client-ui-agent-team: activity')
  })
  ctx.slots.inject('conversation.session.panel.activity.item.content', () => ctx.slots.register({
    name: 'conversation.session.panel.activity.item.content',
    key: 'shared-tasks',
    locale: NS,
  }, TeamTaskContent))
  ctx.inject(['contextMenus', 'sessions', 'remote', 'remote:agentTeamRoles', 'remoteAccess'], (scope) => {
    scope.remoteAccess.whenAccess('agentTeamRoles/listAssignments', function* () {
      const roleRequest = createSnapshotStore<RoleTeamDialogRequest | null>(null)
      const workspaces = scope.get('workspaces')
      const archivedSessions = (): readonly SessionId[] =>
        workspaces?.list.getSnapshot().archivedSessionIds ?? []
      const isArchived = (sessionId: SessionId): boolean => archivedSessions().includes(sessionId)
      const sameWorkspace = (left: SessionId, right: SessionId): boolean =>
        roleTeamWorkspacesCompatible(left, right, roleTeamWorkspaceItems(workspaces?.list.getSnapshot()))
      const roleLink = new RoleTeamLinkController({
        sessions: scope.sessions,
        remote: scope.remote.agentTeamRoles,
        ...(workspaces === undefined ? {} : { workspaces }),
        t,
      })
      yield roleLink.start()
      yield scope.slots.inject('conversation.hero.options', () => scope.slots.register({
        name: 'conversation.hero.options',
        id: 'agent-team-link',
        locale: NS,
        inject: (sessionId: SessionId): RoleTeamLinkInjected => ({
          hooks: {
            roleTeamAssignments: roleLink.assignments,
          },
          retry: () => roleLink.refresh(),
          confirm: targets => roleLink.confirm(sessionId, targets),
        }),
      }, RoleTeamLink))
      yield () => { roleRequest.set(null) }
      const notifyLoadFailed = (message: string): void => {
        scope.contextMenus.notify(t('role.loadFailed', { message }), false)
      }
      const loadRoleAssignments = async (): Promise<
        | { readonly ok: true; readonly items: readonly RoleTeamAssignmentView[] }
        | { readonly ok: false; readonly message: string }
      > => {
        await roleLink.refresh()
        const state = roleLink.assignments.getSnapshot()
        if (state.status === 'ready') return { ok: true, items: state.items }
        return { ok: false, message: state.error ?? t('role.sessionNotFound') }
      }
      const openAssignDialog = async (childId: SessionId): Promise<void> => {
        try {
          const loaded = await loadRoleAssignments()
          if (!loaded.ok) {
            notifyLoadFailed(loaded.message)
            return
          }
          const snapshot = scope.sessions.list.getSnapshot()
          const child = snapshot.byId[childId]
          const childRole = roleTeamRoleOfSummary(child)
          if (child === undefined || childRole === undefined || childRole === AGENT_TEAM_COORDINATOR_ROLE
            || isArchived(childId)) {
            scope.contextMenus.notify(t('role.sessionNotFound'), false)
            return
          }
          const assignments = loaded.items
          const coordinators: RoleTeamCoordinatorOption[] = []
          for (const id of snapshot.ids) {
            if (id === childId || isArchived(id) || !sameWorkspace(id, childId)) continue
            const row: SessionSummary | undefined = snapshot.byId[id]
            if (row === undefined
              || row.origin === 'subagent'
              || row.origin === 'side'
              || roleTeamRoleOfSummary(row) !== AGENT_TEAM_COORDINATOR_ROLE) continue
            coordinators.push({
              sessionId: row.id,
              label: row.displayTitle,
              subordinateCount: assignments.filter(item =>
                item.leaderId === row.id && sameWorkspace(item.childId, row.id)).length,
            })
          }
          const current = assignments.find(item =>
            item.childId === childId && sameWorkspace(item.leaderId, childId))
          roleRequest.set({
            kind: 'assign',
            childId,
            childLabel: child.displayTitle,
            childRole,
            coordinators,
            ...(current === undefined ? {} : { currentLeaderId: current.leaderId }),
          })
        } catch (reason: unknown) {
          notifyLoadFailed(errorMessage(reason))
        }
      }
      const openManageDialog = async (coordinatorId: SessionId): Promise<void> => {
        try {
          const loaded = await loadRoleAssignments()
          if (!loaded.ok) {
            notifyLoadFailed(loaded.message)
            return
          }
          const snapshot = scope.sessions.list.getSnapshot()
          const coordinator = snapshot.byId[coordinatorId]
          if (coordinator === undefined
            || roleTeamRoleOfSummary(coordinator) !== AGENT_TEAM_COORDINATOR_ROLE
            || isArchived(coordinatorId)) {
            scope.contextMenus.notify(t('role.sessionNotFound'), false)
            return
          }
          const subordinates: RoleTeamSubordinateOption[] = []
          for (const item of loaded.items) {
            if (item.leaderId !== coordinatorId || isArchived(item.childId)
              || !sameWorkspace(item.childId, coordinatorId)) continue
            const row = snapshot.byId[item.childId]
            subordinates.push({
              sessionId: item.childId,
              label: row?.displayTitle ?? item.childLabel,
              role: roleTeamRoleOfSummary(row) ?? item.childRole,
            })
          }
          roleRequest.set({
            kind: 'manage',
            coordinatorId,
            coordinatorLabel: coordinator.displayTitle,
            subordinates,
          })
        } catch (reason: unknown) {
          notifyLoadFailed(errorMessage(reason))
        }
      }
      yield scope.contextMenus.register({
        id: 'session.agentTeamRole',
        target: 'session',
        order: 350,
        observe: () => [scope.sessions.list, ctx.locale],
        resolve: (target) => {
          const summary = scope.sessions.list.getSnapshot().byId[target.sessionId]
          if (summary === undefined || summary.origin === 'subagent' || summary.origin === 'side'
            || isArchived(target.sessionId)) return []
          const role = roleTeamRoleOfSummary(summary)
          if (role === undefined) return []
          if (role === AGENT_TEAM_COORDINATOR_ROLE) {
            return [{
              id: 'manage-role-team',
              label: t('role.manage'),
              run: () => openManageDialog(target.sessionId),
            }]
          }
          return [{
            id: 'assign-role-coordinator',
            label: t('role.assign'),
            run: () => openAssignDialog(target.sessionId),
          }]
        },
      })
      yield scope.slots.inject('shell.overlay', () => scope.slots.register({
        name: 'shell.overlay',
        id: 'agent-team.roles',
        locale: NS,
        inject: (): RoleTeamDialogInjected => ({
          hooks: { roleTeamRequest: roleRequest },
          close: () => { roleRequest.set(null) },
          assign: async (childId, coordinatorId) => {
            const response = await scope.remote.agentTeamRoles.assignSubordinate(coordinatorId, childId)
            if (response.ok) {
              roleLink.record(response.value)
              return null
            }
            return response.error.message
          },
          unassign: async (childId) => {
            const response = await scope.remote.agentTeamRoles.unassignSubordinate(childId)
            if (response.ok) {
              roleLink.forget(childId)
              return null
            }
            return response.error.message
          },
        }),
      }, RoleTeamDialog))
    })
  })
}
