// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { RoleTeamAssignmentView } from '@deepseek-ai/dsh-agent-team'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import {
  RoleTeamLink,
  type RoleTeamLinkProps,
} from '../src/client/RoleTeamLink.tsx'
import type { RoleTeamAssignmentsState } from '../src/client/role-team-link.ts'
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
    leaderRole: 'router',
    leaderLabel: leaderId,
    childRole,
    childLabel: childId,
    attachedAt: 0,
  }
}

function props(input: {
  readonly sessionId: SessionId
  readonly sessions: readonly SessionSummary[]
  readonly assignments?: RoleTeamAssignmentsState
  readonly archivedSessionIds?: readonly SessionId[]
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
  return {
    props: {
      sessionId: input.sessionId,
      useSessions: select => select(list),
      useRoleTeamAssignments: select => select(assignments),
      useArchivedSessionIds: select => select(archivedSessionIds),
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

it('loads assignments and lists only eligible AT subagents for a router', async () => {
  const router = id('router')
  const developer = id('developer')
  const tester = id('tester')
  const assigned = id('assigned')
  const archived = id('archived')
  const native = id('native')
  const blank = id('blank')
  const subagent = id('subagent')
  const otherRouter = id('other-router')
  const input = props({
    sessionId: router,
    sessions: [
      summary(router, 'agent-team-router', { label: 'Team router', blank: true }),
      summary(developer, 'agent-team-developer', { label: 'Developer A' }),
      summary(tester, 'agent-team-tester', { label: 'Tester' }),
      summary(assigned, 'agent-team-developer', { label: 'Assigned' }),
      summary(archived, 'agent-team-developer', { label: 'Archived' }),
      summary(native, 'standard', { label: 'Native' }),
      summary(blank, 'agent-team-developer', { label: 'Blank', blank: true }),
      summary(subagent, 'agent-team-developer', { label: 'Subagent', origin: 'subagent' }),
    ],
    archivedSessionIds: [archived],
    assignments: {
      status: 'ready',
      items: [assignment(otherRouter, assigned)],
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
  const router = id('router')
  const blankProps = props({
    sessionId: router,
    sessions: [summary(router, 'agent-team-router', { blank: true })],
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
    sessionId: router,
    sessions: [summary(router, 'agent-team-router', { blank: false })],
  })
  view.rerender(<RoleTeamLink {...started.props} />)
  expect(screen.queryByRole('button', { name: zh['link.trigger'] })).toBeNull()
  expect(screen.queryByRole('menu')).toBeNull()
})

it('selects one router for a subagent and keeps a failed confirmation retryable', async () => {
  const routerA = id('router-a')
  const routerB = id('router-b')
  const subagent = id('subagent')
  const confirm = vi.fn<RoleTeamLinkProps['confirm']>()
    .mockResolvedValueOnce('router offline')
    .mockResolvedValueOnce(null)
  const input = props({
    sessionId: subagent,
    sessions: [
      summary(routerA, 'agent-team-router', { label: 'Router A' }),
      summary(routerB, 'agent-team-router', { label: 'Router B' }),
      summary(subagent, 'agent-team-developer', { label: 'Developer', blank: true }),
    ],
    confirm,
  })
  render(<RoleTeamLink {...input.props} />)
  const menu = openMenu()
  fireEvent.click(within(menu).getByRole('menuitem', { name: /Router A/ }))
  expect(screen.getByRole('menu')).toBeTruthy()
  await act(async () => {
    fireEvent.click(within(menu).getByRole('menuitem', { name: zh['link.confirm'] }))
  })
  expect(screen.getByRole('alert').textContent)
    .toBe(zh['link.confirmFailed'].replace('{message}', 'router offline'))
  expect(screen.getByRole('menu')).toBeTruthy()
  await act(async () => {
    fireEvent.click(within(menu).getByRole('menuitem', { name: zh['link.confirm'] }))
  })
  expect(confirm.mock.calls).toEqual([[[routerA]], [[routerA]]])
  expect(screen.queryByRole('menu')).toBeNull()
})

it('shows load failures with Retry inside the menu', () => {
  const router = id('router')
  const input = props({
    sessionId: router,
    sessions: [summary(router, 'agent-team-router', { blank: true })],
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
  const router = id('router')
  const loading = props({
    sessionId: router,
    sessions: [summary(router, 'agent-team-router', { blank: true })],
    assignments: { status: 'loading', items: [], error: null },
  })
  const view = render(<RoleTeamLink {...loading.props} />)
  let menu = openMenu()
  expect(within(menu).getByRole('status').textContent).toBe(zh['link.loading'])
  expect(within(menu).queryByRole('menuitem', { name: zh['link.confirm'] })).toBeNull()
  view.unmount()

  const empty = props({
    sessionId: router,
    sessions: [summary(router, 'agent-team-router', { blank: true })],
  })
  render(<RoleTeamLink {...empty.props} />)
  menu = openMenu()
  expect(within(menu).getByRole('status').textContent).toBe(zh['link.emptySubagents'])
  expect(within(menu).queryByRole('menuitem', { name: zh['link.confirm'] })).toBeNull()
})

it('requests assignments when an eligible Session first renders', async () => {
  const router = id('router')
  const input = props({
    sessionId: router,
    sessions: [summary(router, 'agent-team-router', { blank: true })],
    assignments: { status: 'idle', items: [], error: null },
  })
  render(<RoleTeamLink {...input.props} />)
  await vi.waitFor(() => { expect(input.retry).toHaveBeenCalledOnce() })
})

it('renders nothing for native, started, associated, or archived Sessions', () => {
  const router = id('router')
  const child = id('child')
  const inputs = [
    props({
      sessionId: router,
      sessions: [summary(router, 'standard', { blank: true })],
    }),
    props({
      sessionId: router,
      sessions: [summary(router, 'agent-team-router')],
    }),
    props({
      sessionId: child,
      sessions: [summary(child, 'agent-team-developer', { blank: true })],
      assignments: { status: 'ready', items: [assignment(router, child)], error: null },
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
