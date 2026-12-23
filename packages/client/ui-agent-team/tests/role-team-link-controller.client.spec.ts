import { expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { RoleTeamAssignmentView } from '@deepseek-ai/dsh-agent-team'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import {
  RoleTeamLinkController,
  type RoleTeamLinkDependencies,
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
    leaderRole: 'router',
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
}) {
  const list = createSnapshotStore<SessionListState>({
    ids: input.sessions.map(row => row.id),
    byId: Object.fromEntries(input.sessions.map(row => [row.id, row])),
    phase: 'ready',
    projectionsBySession: {},
  })
  const archived = createSnapshotStore({ archivedSessionIds: input.archived ?? [] })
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
    ...(input.archived === undefined ? {} : { workspaces: { list: archived } }),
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

it('assigns router subagents, sends the first message, and records the links', async () => {
  const router = id('router')
  const developer = id('developer')
  const tester = id('tester')
  const h = harness({
    sessions: [
      summary(router, 'agent-team-router', { label: 'Lead', blank: true }),
      summary(developer, 'agent-team-developer', { label: 'Developer' }),
      summary(tester, 'agent-team-tester', { label: 'Tester' }),
    ],
  })
  await h.controller.refresh()
  await expect(h.controller.confirm(router, [developer, tester])).resolves.toBeNull()
  expect(h.assignSubordinate.mock.calls).toEqual([
    [router, developer],
    [router, tester],
  ])
  expect(h.prompt).toHaveBeenCalledExactlyOnceWith(
    [{ type: 'text', text: zh['link.linkedMessage'].replace('{names}', 'Developer、Tester') }],
    'queue',
  )
  expect(h.controller.assignments.getSnapshot().items).toHaveLength(2)
  h.stop()
})

it('assigns a subagent to one router and names that router in the first message', async () => {
  const router = id('router')
  const developer = id('developer')
  const h = harness({
    sessions: [
      summary(router, 'agent-team-router', { label: 'Lead' }),
      summary(developer, 'agent-team-developer', { label: 'Developer', blank: true }),
    ],
  })
  await h.controller.refresh()
  await expect(h.controller.confirm(developer, [router])).resolves.toBeNull()
  expect(h.assignSubordinate).toHaveBeenCalledExactlyOnceWith(router, developer)
  expect(h.prompt).toHaveBeenCalledExactlyOnceWith(
    [{ type: 'text', text: zh['link.linkedMessage'].replace('{names}', 'Lead') }],
    'queue',
  )
  h.stop()
})

it('rolls back the association when starting the new Session fails', async () => {
  const router = id('router')
  const developer = id('developer')
  const h = harness({
    sessions: [
      summary(router, 'agent-team-router', { label: 'Lead', blank: true }),
      summary(developer, 'agent-team-developer', { label: 'Developer' }),
    ],
  })
  h.prompt.mockResolvedValueOnce({
    ok: false,
    error: new RemoteError('gateway/internal', 'offline', {}),
  } as never)
  await h.controller.refresh()
  await expect(h.controller.confirm(router, [developer])).resolves.toBe('offline')
  expect(h.unassignSubordinate).toHaveBeenCalledExactlyOnceWith(developer)
  expect(h.controller.assignments.getSnapshot().items).toEqual([])
  h.stop()
})

it('filters archived peers and removes stale links when a Session is archived', async () => {
  const router = id('router')
  const otherRouter = id('other-router')
  const developer = id('developer')
  const archivedDeveloper = id('archived-developer')
  const h = harness({
    sessions: [
      summary(router, 'agent-team-router', { blank: true }),
      summary(otherRouter, 'agent-team-router', { blank: true }),
      summary(developer, 'agent-team-developer', { label: 'Developer' }),
      summary(archivedDeveloper, 'agent-team-developer', { label: 'Archived Developer' }),
    ],
    assignments: [
      assignment(router, developer),
      assignment(otherRouter, archivedDeveloper),
    ],
    archived: [archivedDeveloper],
  })
  expect(h.controller.archivedSessionIds.getSnapshot()).toEqual([archivedDeveloper])
  await h.controller.refresh()
  expect(h.controller.assignments.getSnapshot().items).toEqual([assignment(router, developer)])
  await expect(h.controller.confirm(otherRouter, [archivedDeveloper])).resolves.toBe(zh['link.selectionChanged'])
  expect(h.assignSubordinate).not.toHaveBeenCalled()

  h.archived.set({ archivedSessionIds: [archivedDeveloper, router] })
  expect(h.controller.assignments.getSnapshot().items).toEqual([])
  h.stop()
})

it('records and forgets individual associations in the shared cache', async () => {
  const router = id('router')
  const developer = id('developer')
  const tester = id('tester')
  const h = harness({
    sessions: [
      summary(router, 'agent-team-router'),
      summary(developer, 'agent-team-developer'),
      summary(tester, 'agent-team-tester'),
    ],
    assignments: [assignment(router, developer)],
  })
  await h.controller.refresh()
  h.controller.record(assignment(router, tester, 'tester'))
  expect(h.controller.assignments.getSnapshot().items).toEqual([
    assignment(router, developer),
    assignment(router, tester, 'tester'),
  ])
  h.controller.forget(developer)
  expect(h.controller.assignments.getSnapshot().items).toEqual([
    assignment(router, tester, 'tester'),
  ])
  h.stop()
})

it('rejects empty selections and Sessions that are no longer blank', async () => {
  const router = id('router')
  const h = harness({
    sessions: [summary(router, 'agent-team-router', { blank: true })],
  })
  await h.controller.refresh()
  await expect(h.controller.confirm(router, [])).resolves.toBe(zh['link.selectionChanged'])
  h.list.set({
    ...h.list.getSnapshot(),
    byId: { [router]: summary(router, 'agent-team-router') },
  })
  await expect(h.controller.confirm(router, [router])).resolves.toBe(zh['link.sessionUnavailable'])
  h.stop()
})
