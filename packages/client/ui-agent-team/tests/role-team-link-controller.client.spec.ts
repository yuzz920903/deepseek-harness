import { expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { RoleTeamAssignmentView } from '@deepseek-ai/dsh-agent-team'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import {
  isRoleTeamAssociated,
  RoleTeamLinkController,
  roleTeamLinkOptions,
  roleTeamWorkspaceItems,
  type RoleTeamLinkDependencies,
  type RoleTeamWorkspaceView,
} from '../src/client/role-team-link.ts'
import { zh } from '../src/client/locales.ts'

function id(value: string): SessionId {
  return brandString<SessionId>(value)
}

function summary(
  sessionId: SessionId,
  agentPreset: string,
  options: { readonly label?: string; readonly blank?: boolean } = {},
): SessionSummary {
  return {
    id: sessionId,
    title: options.label ?? sessionId,
    displayTitle: options.label ?? sessionId,
    running: false,
    retainedBy: {},
    blank: options.blank ?? false,
    updatedAt: 0,
    projectionValues: { agentPreset },
  }
}

function assignment(leaderId: SessionId, childId: SessionId, childRole = 'developer'): RoleTeamAssignmentView {
  return {
    leaderId,
    childId,
    leaderRole: 'coordinator',
    leaderLabel: leaderId,
    childRole,
    childLabel: childId,
    attachedAt: 0,
  }
}

function harness(input: {
  readonly sessions: readonly SessionSummary[]
  readonly assignments?: readonly RoleTeamAssignmentView[]
  readonly archived?: readonly SessionId[]
  readonly workspaces?: readonly RoleTeamWorkspaceView[]
}) {
  const list = createSnapshotStore<SessionListState>({
    ids: input.sessions.map(row => row.id),
    byId: Object.fromEntries(input.sessions.map(row => [row.id, row])),
    phase: 'ready',
    projectionsBySession: {},
  })
  const archived = createSnapshotStore({
    archivedSessionIds: input.archived ?? [],
    phase: 'ready' as const,
    items: input.workspaces ?? [{
      workspaceId: brandString<WorkspaceId>('workspace-a'),
      sessionIds: input.sessions.map(row => row.id),
    }],
  })
  const prompt = vi.fn<(_content: unknown, _mode: 'queue' | 'steer') => Promise<{ ok: true; value: { accepted: true } }>>()
    .mockResolvedValue({ ok: true, value: { accepted: true } })
  const binding = vi.fn(() => ({ session: { prompt } }))
  const listAssignments = vi.fn<RoleTeamLinkDependencies['remote']['listAssignments']>()
    .mockResolvedValue({ ok: true, value: [...(input.assignments ?? [])] })
  const assignSubordinate = vi.fn<RoleTeamLinkDependencies['remote']['assignSubordinate']>()
    .mockImplementation(async (leaderId, childId) => ({ ok: true, value: assignment(leaderId, childId) }))
  const unassignSubordinate = vi.fn<RoleTeamLinkDependencies['remote']['unassignSubordinate']>()
    .mockResolvedValue({ ok: true, value: undefined })
  const controller = new RoleTeamLinkController({
    sessions: { list, binding } as never,
    remote: { listAssignments, assignSubordinate, unassignSubordinate },
    ...(input.archived === undefined && input.workspaces === undefined ? {} : { workspaces: { list: archived } }),
    t: makeTranslate(zh),
  })
  return {
    controller,
    list,
    archived,
    prompt,
    listAssignments,
    assignSubordinate,
    unassignSubordinate,
    stop: controller.start(),
  }
}

it('assigns coordinator subagents, sends the first message, and records the links', async () => {
  const coordinator = id('coordinator')
  const developer = id('developer')
  const tester = id('tester')
  const h = harness({
    sessions: [
      summary(coordinator, 'agent-team-coordinator', { label: 'Lead', blank: true }),
      summary(developer, 'agent-team-developer', { label: 'Developer' }),
      summary(tester, 'agent-team-tester', { label: 'Tester' }),
    ],
  })
  await h.controller.refresh()
  await expect(h.controller.confirm(coordinator, [developer, tester])).resolves.toBeNull()
  expect(h.assignSubordinate.mock.calls).toEqual([
    [coordinator, developer],
    [coordinator, tester],
  ])
  expect(h.prompt).toHaveBeenCalledExactlyOnceWith(
    [{ type: 'text', text: zh['link.linkedMessage'].replace('{names}', 'Developer、Tester') }],
    'queue',
  )
  expect(h.controller.assignments.getSnapshot().items).toHaveLength(2)
  h.stop()
})

it('assigns a subagent to one coordinator and names that coordinator in the first message', async () => {
  const coordinator = id('coordinator')
  const developer = id('developer')
  const h = harness({
    sessions: [
      summary(coordinator, 'agent-team-coordinator', { label: 'Lead' }),
      summary(developer, 'agent-team-developer', { label: 'Developer', blank: true }),
    ],
  })
  await h.controller.refresh()
  await expect(h.controller.confirm(developer, [coordinator])).resolves.toBeNull()
  expect(h.assignSubordinate).toHaveBeenCalledExactlyOnceWith(coordinator, developer)
  expect(h.prompt).toHaveBeenCalledExactlyOnceWith(
    [{ type: 'text', text: zh['link.linkedMessage'].replace('{names}', 'Lead') }],
    'queue',
  )
  h.stop()
})

it('rolls back the association when starting the new Session fails', async () => {
  const coordinator = id('coordinator')
  const developer = id('developer')
  const h = harness({
    sessions: [
      summary(coordinator, 'agent-team-coordinator', { label: 'Lead', blank: true }),
      summary(developer, 'agent-team-developer', { label: 'Developer' }),
    ],
  })
  h.prompt.mockResolvedValueOnce({
    ok: false,
    error: new RemoteError('gateway/internal', 'offline', {}),
  } as never)
  await h.controller.refresh()
  await expect(h.controller.confirm(coordinator, [developer])).resolves.toBe('offline')
  expect(h.unassignSubordinate).toHaveBeenCalledExactlyOnceWith(developer)
  expect(h.controller.assignments.getSnapshot().items).toEqual([])
  h.stop()
})

it('filters archived peers and removes stale links when a Session is archived', async () => {
  const coordinator = id('coordinator')
  const otherCoordinator = id('other-coordinator')
  const developer = id('developer')
  const archivedDeveloper = id('archived-developer')
  const h = harness({
    sessions: [
      summary(coordinator, 'agent-team-coordinator', { blank: true }),
      summary(otherCoordinator, 'agent-team-coordinator', { blank: true }),
      summary(developer, 'agent-team-developer', { label: 'Developer' }),
      summary(archivedDeveloper, 'agent-team-developer', { label: 'Archived Developer' }),
    ],
    assignments: [
      assignment(coordinator, developer),
      assignment(otherCoordinator, archivedDeveloper),
    ],
    archived: [archivedDeveloper],
  })
  expect(h.archived.getSnapshot().archivedSessionIds).toEqual([archivedDeveloper])
  await h.controller.refresh()
  expect(h.controller.assignments.getSnapshot().items).toEqual([assignment(coordinator, developer)])
  await expect(h.controller.confirm(otherCoordinator, [archivedDeveloper])).resolves.toBe(zh['link.selectionChanged'])
  expect(h.assignSubordinate).not.toHaveBeenCalled()

  h.archived.set({ ...h.archived.getSnapshot(), archivedSessionIds: [archivedDeveloper, coordinator] })
  expect(h.controller.assignments.getSnapshot().items).toEqual([])
  h.stop()
})

it('records and forgets individual associations in the shared cache', async () => {
  const coordinator = id('coordinator')
  const developer = id('developer')
  const tester = id('tester')
  const h = harness({
    sessions: [
      summary(coordinator, 'agent-team-coordinator'),
      summary(developer, 'agent-team-developer'),
      summary(tester, 'agent-team-tester'),
    ],
    assignments: [assignment(coordinator, developer)],
  })
  await h.controller.refresh()
  h.controller.record(assignment(coordinator, tester, 'tester'))
  expect(h.controller.assignments.getSnapshot().items).toEqual([
    assignment(coordinator, developer),
    assignment(coordinator, tester, 'tester'),
  ])
  h.controller.forget(developer)
  expect(h.controller.assignments.getSnapshot().items).toEqual([
    assignment(coordinator, tester, 'tester'),
  ])
  h.stop()
})

it('rejects empty selections and Sessions that are no longer blank', async () => {
  const coordinator = id('coordinator')
  const h = harness({
    sessions: [summary(coordinator, 'agent-team-coordinator', { blank: true })],
  })
  await h.controller.refresh()
  await expect(h.controller.confirm(coordinator, [])).resolves.toBe(zh['link.selectionChanged'])
  h.list.set({
    ...h.list.getSnapshot(),
    byId: { [coordinator]: summary(coordinator, 'agent-team-coordinator') },
  })
  await expect(h.controller.confirm(coordinator, [coordinator])).resolves.toBe(zh['link.sessionUnavailable'])
  h.stop()
})

it('keeps workspace filtering open until the Workspace snapshot is ready', () => {
  const items = [{ workspaceId: brandString<WorkspaceId>('workspace-a'), sessionIds: [id('a')] }]
  expect(roleTeamWorkspaceItems({ phase: 'pending', items })).toBeUndefined()
  expect(roleTeamWorkspaceItems({ phase: 'ready', items })).toEqual(items)
  expect(roleTeamWorkspaceItems(undefined)).toBeUndefined()
})

it('rejects cross-Workspace and one-sided Workspace links before calling the Host', async () => {
  const workspaceA = brandString<WorkspaceId>('workspace-a')
  const workspaceB = brandString<WorkspaceId>('workspace-b')
  const coordinator = id('workspace-coordinator')
  const developer = id('workspace-developer')
  const crossWorkspace = harness({
    sessions: [
      summary(coordinator, 'agent-team-coordinator', { blank: true }),
      summary(developer, 'agent-team-developer'),
    ],
    workspaces: [
      { workspaceId: workspaceA, sessionIds: [coordinator] },
      { workspaceId: workspaceB, sessionIds: [developer] },
    ],
  })
  await crossWorkspace.controller.refresh()
  await expect(crossWorkspace.controller.confirm(coordinator, [developer]))
    .resolves.toBe(zh['link.selectionChanged'])
  expect(crossWorkspace.assignSubordinate).not.toHaveBeenCalled()
  crossWorkspace.stop()

  const oneSided = harness({
    sessions: [
      summary(coordinator, 'agent-team-coordinator', { blank: true }),
      summary(developer, 'agent-team-developer'),
    ],
    workspaces: [{ workspaceId: workspaceA, sessionIds: [coordinator] }],
  })
  await oneSided.controller.refresh()
  await expect(oneSided.controller.confirm(coordinator, [developer]))
    .resolves.toBe(zh['link.selectionChanged'])
  expect(oneSided.assignSubordinate).not.toHaveBeenCalled()
  oneSided.stop()
})

it('hides a relationship while Sessions occupy different Workspaces and restores it after they reunite', () => {
  const workspaceA = brandString<WorkspaceId>('workspace-a')
  const workspaceB = brandString<WorkspaceId>('workspace-b')
  const coordinator = id('move-coordinator')
  const developer = id('move-developer')
  const link = [assignment(coordinator, developer)]
  const together = [{ workspaceId: workspaceA, sessionIds: [coordinator, developer] }]
  const separated = [
    { workspaceId: workspaceA, sessionIds: [coordinator] },
    { workspaceId: workspaceB, sessionIds: [developer] },
  ]

  expect(isRoleTeamAssociated(developer, 'developer', link, together)).toBe(true)
  expect(isRoleTeamAssociated(coordinator, 'coordinator', link, together)).toBe(true)
  expect(isRoleTeamAssociated(developer, 'developer', link, separated)).toBe(false)
  expect(isRoleTeamAssociated(coordinator, 'coordinator', link, separated)).toBe(false)
  expect(isRoleTeamAssociated(developer, 'developer', link, together)).toBe(true)
})

it('offers only same-Workspace link targets when Workspace membership is available', () => {
  const workspaceA = brandString<WorkspaceId>('workspace-a')
  const workspaceB = brandString<WorkspaceId>('workspace-b')
  const coordinator = id('target-coordinator')
  const localDeveloper = id('target-local-developer')
  const remoteDeveloper = id('target-remote-developer')
  const list: SessionListState = {
    ids: [remoteDeveloper, localDeveloper],
    byId: {
      [remoteDeveloper]: summary(remoteDeveloper, 'agent-team-developer'),
      [localDeveloper]: summary(localDeveloper, 'agent-team-developer'),
    },
    phase: 'ready',
    projectionsBySession: {},
  }
  const workspaces = [
    { workspaceId: workspaceA, sessionIds: [coordinator, localDeveloper] },
    { workspaceId: workspaceB, sessionIds: [remoteDeveloper] },
  ]
  expect(roleTeamLinkOptions(list, [], coordinator, 'coordinator', [], workspaces))
    .toEqual([{ sessionId: localDeveloper, label: localDeveloper, role: 'developer' }])
})
