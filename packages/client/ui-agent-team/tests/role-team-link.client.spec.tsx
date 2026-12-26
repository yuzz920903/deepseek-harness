// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { RoleTeamAssignmentView } from '@deepseek-ai/dsh-agent-team'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import {
  RoleTeamLink,
  type RoleTeamLinkProps,
} from '../src/client/RoleTeamLink.tsx'
import type { RoleTeamAssignmentsState, RoleTeamWorkspaceView } from '../src/client/role-team-link.ts'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

function id(value: string): SessionId {
  return brandString<SessionId>(value)
}

function summary(
  sessionId: SessionId,
  agentPreset: string,
  options: {
    readonly label?: string
    readonly blank?: boolean
    readonly origin?: SessionSummary['origin']
  } = {},
): SessionSummary {
  return {
    id: sessionId,
    title: options.label ?? sessionId,
    displayTitle: options.label ?? sessionId,
    running: false,
    retainedBy: {},
    blank: options.blank ?? false,
    updatedAt: 0,
    ...(options.origin === undefined ? {} : { origin: options.origin }),
    projectionValues: { agentPreset },
  }
}

function assignment(
  leaderId: SessionId,
  childId: SessionId,
  childRole = 'developer',
): RoleTeamAssignmentView {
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

function workspaceView(workspace: RoleTeamWorkspaceView): WorkspaceView {
  return {
    ...workspace,
    defaultEnvironmentId: brandString<WorkspaceView['defaultEnvironmentId']>(
      `environment-${workspace.workspaceId}`,
    ),
    path: `/home/user/${workspace.workspaceId}`,
    title: workspace.workspaceId,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function props(input: {
  readonly sessionId: SessionId
  readonly sessions: readonly SessionSummary[]
  readonly assignments?: RoleTeamAssignmentsState
  readonly archivedSessionIds?: readonly SessionId[]
  readonly workspaces?: readonly RoleTeamWorkspaceView[]
  readonly workspacePhase?: 'pending' | 'ready'
  readonly confirm?: RoleTeamLinkProps['confirm']
  readonly retry?: RoleTeamLinkProps['retry']
}) {
  const confirm = input.confirm ?? vi.fn<RoleTeamLinkProps['confirm']>(async () => null)
  const retry = input.retry ?? vi.fn<RoleTeamLinkProps['retry']>(async () => {})
  const byId = Object.fromEntries(input.sessions.map(row => [row.id, row])) as Record<SessionId, SessionSummary>
  const list: SessionListState = {
    ids: input.sessions.map(row => row.id),
    byId,
    phase: 'ready',
    projectionsBySession: {},
  }
  const assignments: RoleTeamAssignmentsState = input.assignments ?? {
    status: 'ready',
    items: [],
    error: null,
  }
  const archivedSessionIds = input.archivedSessionIds ?? []
  const workspaces: WorkspaceSnapshot = {
    archivedSessionIds,
    pinnedSessionIds: [],
    state: 'idle',
    phase: input.workspacePhase ?? 'ready',
    error: null,
    items: (input.workspaces ?? [{
      workspaceId: brandString<WorkspaceId>('workspace-a'),
      sessionIds: input.sessions.map(row => row.id),
    }]).map(workspaceView),
  }
  return {
    props: {
      sessionId: input.sessionId,
      useSessions: select => select(list),
      useRoleTeamAssignments: select => select(assignments),
      useWorkspaces: select => select(workspaces),
      confirm,
      retry,
      t: makeTranslate(zh),
    } as RoleTeamLinkProps,
    confirm,
    retry,
  }
}

function openMenu(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: zh['link.trigger'] }))
  return screen.getByRole('menu')
}

it('loads assignments and lists only eligible AT subagents for a coordinator', async () => {
  const coordinator = id('coordinator')
  const developer = id('developer')
  const tester = id('tester')
  const assigned = id('assigned')
  const archived = id('archived')
  const native = id('native')
  const blank = id('blank')
  const subagent = id('subagent')
  const otherCoordinator = id('other-coordinator')
  const input = props({
    sessionId: coordinator,
    sessions: [
      summary(coordinator, 'agent-team-coordinator', { label: 'Team coordinator', blank: true }),
      summary(developer, 'agent-team-developer', { label: 'Developer A' }),
      summary(tester, 'agent-team-tester', { label: 'Tester' }),
      summary(assigned, 'agent-team-developer', { label: 'Assigned' }),
      summary(archived, 'agent-team-developer', { label: 'Archived' }),
      summary(native, 'standard', { label: 'Native' }),
      summary(blank, 'agent-team-developer', { label: 'Blank', blank: true }),
      summary(subagent, 'agent-team-developer', { label: 'Subagent', origin: 'subagent' }),
      summary(otherCoordinator, 'agent-team-coordinator', { label: 'Other Coordinator' }),
    ],
    archivedSessionIds: [archived],
    assignments: {
      status: 'ready',
      items: [assignment(otherCoordinator, assigned)],
      error: null,
    },
  })
  render(<RoleTeamLink {...input.props} />)
  const menu = openMenu()
  expect(within(menu).getByText(zh['link.selectSubagents'])).toBeTruthy()
  expect(within(menu).getByRole('menuitem', { name: /Developer A/ })).toBeTruthy()
  expect(within(menu).getByRole('menuitem', { name: /Tester/ })).toBeTruthy()
  expect(within(menu).queryByRole('menuitem', { name: /Assigned/ })).toBeNull()
  expect(within(menu).queryByRole('menuitem', { name: /Archived/ })).toBeNull()
  expect(within(menu).queryByRole('menuitem', { name: /Native/ })).toBeNull()
  expect(within(menu).queryByRole('menuitem', { name: /Blank/ })).toBeNull()
  expect(within(menu).queryByRole('menuitem', { name: /Subagent/ })).toBeNull()
  fireEvent.click(within(menu).getByRole('menuitem', { name: /Developer A/ }))
  fireEvent.click(within(menu).getByRole('menuitem', { name: /Tester/ }))
  expect(within(menu).getByRole('menuitem', { name: zh['link.confirm'] }).hasAttribute('disabled')).toBe(false)
  await act(async () => {
    fireEvent.click(within(menu).getByRole('menuitem', { name: zh['link.confirm'] }))
  })
  expect(input.confirm).toHaveBeenCalledExactlyOnceWith([developer, tester])
  expect(screen.queryByRole('menu')).toBeNull()
  expect(screen.getByRole('button', { name: zh['link.trigger'] })).toBeTruthy()
})

it('reopens after clicking outside while the Session is still blank, then disappears once started', () => {
  const coordinator = id('coordinator')
  const blankProps = props({
    sessionId: coordinator,
    sessions: [summary(coordinator, 'agent-team-coordinator', { blank: true })],
  })
  const view = render(<RoleTeamLink {...blankProps.props} />)
  const trigger = screen.getByRole('button', { name: zh['link.trigger'] })
  fireEvent.click(trigger)
  expect(screen.getByRole('menu')).toBeTruthy()
  expect(screen.getByText(zh['link.emptySubagents'])).toBeTruthy()
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole('menu')).toBeNull()
  expect(trigger.isConnected).toBe(true)
  fireEvent.click(trigger)
  expect(screen.getByRole('menu')).toBeTruthy()

  const started = props({
    sessionId: coordinator,
    sessions: [summary(coordinator, 'agent-team-coordinator', { blank: false })],
  })
  view.rerender(<RoleTeamLink {...started.props} />)
  expect(screen.queryByRole('button', { name: zh['link.trigger'] })).toBeNull()
  expect(screen.queryByRole('menu')).toBeNull()
})

it('selects one coordinator for a subagent and keeps a failed confirmation retryable', async () => {
  const coordinatorA = id('coordinator-a')
  const coordinatorB = id('coordinator-b')
  const subagent = id('subagent')
  const confirm = vi.fn<RoleTeamLinkProps['confirm']>()
    .mockResolvedValueOnce('coordinator offline')
    .mockResolvedValueOnce(null)
  const input = props({
    sessionId: subagent,
    sessions: [
      summary(coordinatorA, 'agent-team-coordinator', { label: 'Coordinator A' }),
      summary(coordinatorB, 'agent-team-coordinator', { label: 'Coordinator B' }),
      summary(subagent, 'agent-team-developer', { label: 'Developer', blank: true }),
    ],
    confirm,
  })
  render(<RoleTeamLink {...input.props} />)
  const menu = openMenu()
  fireEvent.click(within(menu).getByRole('menuitem', { name: /Coordinator A/ }))
  expect(screen.getByRole('menu')).toBeTruthy()
  await act(async () => {
    fireEvent.click(within(menu).getByRole('menuitem', { name: zh['link.confirm'] }))
  })
  expect(screen.getByRole('alert').textContent)
    .toBe(zh['link.confirmFailed'].replace('{message}', 'coordinator offline'))
  expect(screen.getByRole('menu')).toBeTruthy()
  await act(async () => {
    fireEvent.click(within(menu).getByRole('menuitem', { name: zh['link.confirm'] }))
  })
  expect(confirm.mock.calls).toEqual([[[coordinatorA]], [[coordinatorA]]])
  expect(screen.queryByRole('menu')).toBeNull()
})

it('shows load failures with Retry inside the menu', () => {
  const coordinator = id('coordinator')
  const input = props({
    sessionId: coordinator,
    sessions: [summary(coordinator, 'agent-team-coordinator', { blank: true })],
    assignments: { status: 'error', items: [], error: 'offline' },
  })
  render(<RoleTeamLink {...input.props} />)
  const menu = openMenu()
  expect(within(menu).getByRole('alert').textContent)
    .toBe(zh['link.loadFailed'].replace('{message}', 'offline'))
  fireEvent.click(within(menu).getByRole('menuitem', { name: zh['link.retry'] }))
  expect(input.retry).toHaveBeenCalledOnce()
})

it('shows loading and empty states without a Confirm action', () => {
  const coordinator = id('coordinator')
  const loading = props({
    sessionId: coordinator,
    sessions: [summary(coordinator, 'agent-team-coordinator', { blank: true })],
    assignments: { status: 'loading', items: [], error: null },
  })
  const view = render(<RoleTeamLink {...loading.props} />)
  let menu = openMenu()
  expect(within(menu).getByRole('status').textContent).toBe(zh['link.loading'])
  expect(within(menu).queryByRole('menuitem', { name: zh['link.confirm'] })).toBeNull()
  view.unmount()

  const empty = props({
    sessionId: coordinator,
    sessions: [summary(coordinator, 'agent-team-coordinator', { blank: true })],
  })
  render(<RoleTeamLink {...empty.props} />)
  menu = openMenu()
  expect(within(menu).getByRole('status').textContent).toBe(zh['link.emptySubagents'])
  expect(within(menu).queryByRole('menuitem', { name: zh['link.confirm'] })).toBeNull()
})

it('requests assignments when an eligible Session first renders', async () => {
  const coordinator = id('coordinator')
  const input = props({
    sessionId: coordinator,
    sessions: [summary(coordinator, 'agent-team-coordinator', { blank: true })],
    assignments: { status: 'idle', items: [], error: null },
  })
  render(<RoleTeamLink {...input.props} />)
  await vi.waitFor(() => { expect(input.retry).toHaveBeenCalledOnce() })
})

it('renders nothing for native, started, associated, or archived Sessions', () => {
  const coordinator = id('coordinator')
  const child = id('child')
  const inputs = [
    props({
      sessionId: coordinator,
      sessions: [summary(coordinator, 'standard', { blank: true })],
    }),
    props({
      sessionId: coordinator,
      sessions: [summary(coordinator, 'agent-team-coordinator')],
    }),
    props({
      sessionId: child,
      sessions: [
        summary(coordinator, 'agent-team-coordinator'),
        summary(child, 'agent-team-developer', { blank: true }),
      ],
      assignments: { status: 'ready', items: [assignment(coordinator, child)], error: null },
    }),
    props({
      sessionId: child,
      sessions: [summary(child, 'agent-team-developer', { blank: true })],
      archivedSessionIds: [child],
    }),
  ]
  for (const input of inputs) {
    const view = render(<RoleTeamLink {...input.props} />)
    expect(view.container.childElementCount).toBe(0)
    view.unmount()
  }
})

it('keeps selectable peers in the same Workspace', () => {
  const coordinator = id('workspace-coordinator')
  const developer = id('workspace-developer')
  const tester = id('other-workspace-tester')
  const orphan = id('workspace-orphan')
  const input = props({
    sessionId: coordinator,
    sessions: [
      summary(coordinator, 'agent-team-coordinator', { blank: true }),
      summary(developer, 'agent-team-developer', { label: 'Developer' }),
      summary(tester, 'agent-team-tester', { label: 'Other Tester' }),
      summary(orphan, 'agent-team-developer', { label: 'Orphan' }),
    ],
    workspaces: [
      {
        workspaceId: brandString<WorkspaceId>('workspace-a'),
        sessionIds: [coordinator, developer],
      },
      {
        workspaceId: brandString<WorkspaceId>('workspace-b'),
        sessionIds: [tester],
      },
    ],
  })
  render(<RoleTeamLink {...input.props} />)
  const menu = openMenu()
  expect(within(menu).getByRole('menuitem', { name: /Developer/ })).toBeTruthy()
  expect(within(menu).queryByRole('menuitem', { name: /Other Tester/ })).toBeNull()
  expect(within(menu).queryByRole('menuitem', { name: /Orphan/ })).toBeNull()
})

it('does not filter by Workspace before the Workspace list finishes loading', () => {
  const coordinator = id('pending-coordinator')
  const developer = id('pending-developer')
  const input = props({
    sessionId: coordinator,
    sessions: [
      summary(coordinator, 'agent-team-coordinator', { blank: true }),
      summary(developer, 'agent-team-developer', { label: 'Developer' }),
    ],
    workspacePhase: 'pending',
    workspaces: [{
      workspaceId: brandString<WorkspaceId>('workspace-a'),
      sessionIds: [developer],
    }],
  })
  render(<RoleTeamLink {...input.props} />)
  expect(within(openMenu()).getByRole('menuitem', { name: /Developer/ })).toBeTruthy()
})
