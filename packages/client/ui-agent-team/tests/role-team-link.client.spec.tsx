// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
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
  const close = vi.fn()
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
      useTabInfo: () => ({
        tab: { actions: { close } },
      }),
      useRoleTeamAssignments: select => select(assignments),
      useArchivedSessionIds: select => select(archivedSessionIds),
      confirm,
      retry,
      t: makeTranslate(zh),
    } as RoleTeamLinkProps,
    close,
    confirm,
    retry,
  }
}

it('lists only unassigned AT subagents for a router and confirms a multi-selection', async () => {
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
  expect(screen.getByText(zh['link.routerDescription'])).toBeTruthy()
  const trigger = screen.getByRole('button', { name: zh['link.selectSubagents'] })
  expect(trigger.hasAttribute('disabled')).toBe(false)
  fireEvent.click(trigger)
  expect(screen.getByRole('menuitem', { name: /Developer A/ })).toBeTruthy()
  expect(screen.getByRole('menuitem', { name: /Tester/ })).toBeTruthy()
  expect(screen.queryByRole('menuitem', { name: /Assigned/ })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: /Archived/ })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: /Native/ })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: /Blank/ })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: /Subagent/ })).toBeNull()
  fireEvent.click(screen.getByRole('menuitem', { name: /Developer A/ }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Tester/ }))
  expect(screen.getByText(zh['link.selectedCount'].replace('{count}', '2'))).toBeTruthy()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: zh['link.confirm'] }))
  })
  expect(input.confirm).toHaveBeenCalledExactlyOnceWith([developer, tester])
  expect(input.close).toHaveBeenCalledOnce()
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
  const trigger = screen.getByRole('button', { name: zh['link.selectRouter'] })
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('menuitem', { name: /Router A/ }))
  expect(screen.queryByRole('menuitem', { name: /Router A/ })).toBeNull()
  expect(screen.getByText('Router A')).toBeTruthy()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: zh['link.confirm'] }))
  })
  expect(screen.getByRole('alert').textContent)
    .toBe(zh['link.confirmFailed'].replace('{message}', 'router offline'))
  expect(input.close).not.toHaveBeenCalled()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: zh['link.confirm'] }))
  })
  expect(confirm.mock.calls).toEqual([[[routerA]], [[routerA]]])
  expect(input.close).toHaveBeenCalledOnce()
})

it('shows load failures with Retry and lets the user leave the Session unlinked', () => {
  const router = id('router')
  const input = props({
    sessionId: router,
    sessions: [summary(router, 'agent-team-router', { blank: true })],
    assignments: { status: 'error', items: [], error: 'offline' },
  })
  render(<RoleTeamLink {...input.props} />)
  expect(screen.getByRole('alert').textContent)
    .toBe(zh['link.loadFailed'].replace('{message}', 'offline'))
  fireEvent.click(screen.getByRole('button', { name: zh['link.retry'] }))
  expect(input.retry).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: zh['link.later'] }))
  expect(input.close).toHaveBeenCalledOnce()
  expect(input.confirm).not.toHaveBeenCalled()
})

it('shows an empty state when no eligible peer exists', () => {
  const router = id('router')
  const input = props({
    sessionId: router,
    sessions: [summary(router, 'agent-team-router', { blank: true })],
  })
  render(<RoleTeamLink {...input.props} />)
  expect(screen.getByText(zh['link.emptySubagents'])).toBeTruthy()
  expect(screen.queryByRole('button', { name: zh['link.confirm'] })).toBeNull()
})

it('renders nothing for native, started, or already associated Sessions', () => {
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
