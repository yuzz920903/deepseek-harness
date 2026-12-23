import { expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { RoleTeamAssignmentView } from '@deepseek-ai/dsh-agent-team'
import type { SidebarRightCloseHandler, SidebarRightOpenTab, TabId } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import {
  ROLE_TEAM_LINK_KIND,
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

function assignment(leaderId: SessionId, childId: SessionId): RoleTeamAssignmentView {
  return {
    leaderId,
    childId,
    leaderRole: 'router',
    leaderLabel: leaderId,
    childRole: 'developer',
    childLabel: childId,
    attachedAt: 0,
  }
}

function harness(input: {
  readonly sessions: readonly SessionSummary[]
  readonly mounted: SessionId
  readonly assignments?: readonly RoleTeamAssignmentView[]
  readonly archived?: readonly SessionId[]
}) {
  const list = createSnapshotStore<SessionListState>({
    ids: input.sessions.map(row => row.id),
    byId: Object.fromEntries(input.sessions.map(row => [row.id, row])),
    phase: 'ready',
    projectionsBySession: {},
  })
  const mounted = createSnapshotStore<SessionId | undefined>(input.mounted)
  const openTabs = createSnapshotStore<readonly SidebarRightOpenTab[]>([])
  const archived = createSnapshotStore({ archivedSessionIds: input.archived ?? [] })
  const closeHandlers = new Map<string, SidebarRightCloseHandler>()
  const tabId = brandString<TabId>('role-link-tab')
  const openTab = vi.fn((kind: string) => {
    const sessionId = mounted.getSnapshot()
    if (sessionId === undefined) return
    if (openTabs.getSnapshot().some(tab => tab.sessionId === sessionId && tab.kind === kind)) return
    openTabs.set([...openTabs.getSnapshot(), { sessionId, tabId, kind, contentId: '' }])
  })
  const close = vi.fn((value: TabId) => {
    const tab = openTabs.getSnapshot().find(candidate => candidate.tabId === value)
    if (tab === undefined) return
    closeHandlers.get(tab.kind)?.(tab.sessionId, {} as never)
    openTabs.set(openTabs.getSnapshot().filter(candidate => candidate.tabId !== value))
  })
  const registerCloseHandler = vi.fn((kind: string, handler: SidebarRightCloseHandler) => {
    closeHandlers.set(kind, handler)
    return () => {
      if (closeHandlers.get(kind) === handler) closeHandlers.delete(kind)
    }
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
    sidebar: { mounted, openTabs, openTab, close } as never,
    registerCloseHandler,
    remote: { listAssignments, assignSubordinate, unassignSubordinate },
    ...(input.archived === undefined ? {} : { workspaces: { list: archived } }),
    t: makeTranslate(zh),
  })
  return {
    controller,
    list,
    mounted,
    openTabs,
    archived,
    tabId,
    closeHandlers,
    openTab,
    close,
    prompt,
    listAssignments,
    assignSubordinate,
    unassignSubordinate,
    stop: controller.start(),
  }
}

it('opens the link tab for a blank AT router and closes it when the Session starts', async () => {
  const router = id('router')
  const developer = id('developer')
  const h = harness({
    sessions: [
      summary(router, 'agent-team-router', { blank: true }),
      summary(developer, 'agent-team-developer'),
    ],
    mounted: router,
  })
  await h.controller.refresh()
  expect(h.openTab).toHaveBeenCalledExactlyOnceWith(ROLE_TEAM_LINK_KIND)
  h.list.set({
    ...h.list.getSnapshot(),
    byId: {
      ...h.list.getSnapshot().byId,
      [router]: summary(router, 'agent-team-router'),
    },
  })
  expect(h.close).toHaveBeenCalledExactlyOnceWith(h.tabId)
  h.stop()
})

it('does not open for native, started, or already associated Sessions', async () => {
  const router = id('router')
  const child = id('child')
  for (const input of [
    {
      sessions: [summary(router, 'standard', { blank: true })],
      mounted: router,
      assignments: [],
    },
    {
      sessions: [summary(router, 'agent-team-router')],
      mounted: router,
      assignments: [],
    },
    {
      sessions: [summary(router, 'agent-team-router', { blank: true }), summary(child, 'agent-team-developer')],
      mounted: router,
      assignments: [assignment(router, child)],
    },
  ]) {
    const h = harness(input)
    await h.controller.refresh()
    expect(h.openTab).not.toHaveBeenCalled()
    h.stop()
  }
})

it('does not reopen after the user closes the link tab', async () => {
  const router = id('router')
  const h = harness({
    sessions: [summary(router, 'agent-team-router', { blank: true })],
    mounted: router,
  })
  await h.controller.refresh()
  expect(h.openTab).toHaveBeenCalledOnce()
  h.closeHandlers.get(ROLE_TEAM_LINK_KIND)?.(router, {} as never)
  h.openTabs.set([])
  h.list.set({
    ...h.list.getSnapshot(),
    byId: { ...h.list.getSnapshot().byId, [router]: summary(router, 'agent-team-router', { blank: true, label: 'Renamed' }) },
  })
  expect(h.openTab).toHaveBeenCalledOnce()
  h.stop()
})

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
    mounted: router,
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
  expect(h.openTabs.getSnapshot()).toEqual([])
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
    mounted: developer,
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
    mounted: router,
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

it('filters archived peers and closes the tab when the blank Session becomes archived', async () => {
  const router = id('router')
  const developer = id('developer')
  const archivedDeveloper = id('archived-developer')
  const h = harness({
    sessions: [
      summary(router, 'agent-team-router', { blank: true }),
      summary(developer, 'agent-team-developer', { label: 'Developer' }),
      summary(archivedDeveloper, 'agent-team-developer', { label: 'Archived Developer' }),
    ],
    mounted: router,
    archived: [archivedDeveloper],
  })
  await h.controller.refresh()
  expect(h.openTab).toHaveBeenCalledOnce()
  expect(h.controller.archivedSessionIds.getSnapshot()).toEqual([archivedDeveloper])
  await expect(h.controller.confirm(router, [archivedDeveloper])).resolves.toBe(zh['link.selectionChanged'])
  expect(h.assignSubordinate).not.toHaveBeenCalled()

  h.archived.set({ archivedSessionIds: [archivedDeveloper, router] })
  expect(h.close).toHaveBeenCalledExactlyOnceWith(h.tabId)
  h.stop()
})
