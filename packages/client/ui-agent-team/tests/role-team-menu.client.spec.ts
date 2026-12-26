import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { RoleTeamAssignmentView } from '@deepseek-ai/dsh-agent-team'
import type {} from '@deepseek-ai/dsh-agent-preset-registry/types'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { MenuContribution } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RoleTeamDialogInjected, RoleTeamDialogRequest } from '../src/client/RoleTeamDialog.tsx'
import { inject, registerAgentTeamUi } from '../src/client/mount.ts'

const id = (name: string): SessionId => brandString<SessionId>(name)

const COORDINATOR_A = id('coordinator-a')
const COORDINATOR_B = id('coordinator-b')
const DEVELOPER = id('developer')
const DEVELOPER_TWO = id('developer-two')
const TESTER = id('tester')
const PLAIN = id('plain')
const CHANGED = id('changed')
const SUBAGENT = id('subagent-role')
const SIDE = id('side-role')
const EMPTY_ROLE = id('empty-role')
const BAD_PRESET = id('bad-preset')
const WRONG_PREFIX = id('wrong-prefix')
const GHOST = id('ghost')
const MISSING_CHILD = id('missing-child')

function session(
  sessionId: SessionId,
  preset: unknown,
  displayTitle = String(sessionId),
  origin?: SessionSummary['origin'],
): SessionSummary {
  return {
    id: sessionId,
    displayTitle,
    running: false,
    retainedBy: {},
    blank: false,
    updatedAt: 0,
    ...(origin === undefined ? {} : { origin }),
    projectionValues: { agentPreset: preset as never },
  }
}

function sessionState(
  rows: readonly SessionSummary[],
  extraIds: readonly SessionId[] = [],
): SessionListState {
  const byId: Record<SessionId, SessionSummary> = {}
  for (const row of rows) byId[row.id] = row
  return {
    ids: [...rows.map(row => row.id), ...extraIds],
    byId,
    phase: 'ready',
    projectionsBySession: {},
  }
}

function assignment(
  leaderId: SessionId,
  childId: SessionId,
  childRole: string,
  childLabel: string,
): RoleTeamAssignmentView {
  return {
    leaderId,
    childId,
    leaderRole: 'coordinator',
    leaderLabel: `Coordinator ${leaderId}`,
    childRole,
    childLabel,
    attachedAt: 1,
  }
}

async function bench(initialRows: readonly SessionSummary[], extraIds: readonly SessionId[] = []) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: { 'shell.overlay': { kind: 'list', scope: 'root' } },
  } as never, () => null)
  const list = createSnapshotStore<SessionListState>(sessionState(initialRows, extraIds))
  ctx.provide('sessions', { list } as never)
  const workspaces = createSnapshotStore({
    archivedSessionIds: [] as SessionId[],
    phase: 'ready' as const,
    items: [{
      workspaceId: brandString<WorkspaceId>('workspace-a'),
      sessionIds: [...initialRows.map(row => row.id), ...extraIds],
    }],
  })
  ctx.provide('workspaces', { list: workspaces } as never)
  let contribution: MenuContribution<'session'> | undefined
  const notify = vi.fn()
  ctx.provide('contextMenus', {
    register: (input: MenuContribution<'session'>) => {
      contribution = input
      return () => {}
    },
    notify,
  } as never)
  let cleanupAccess: (() => void) | undefined
  ctx.provide('remoteAccess', {
    whenAccess: (action: string, callback: () => unknown) => {
      expect(action).toBe('agentTeamRoles/listAssignments')
      const disposers: Array<() => void> = []
      const effect = callback()
      if (typeof effect === 'function') disposers.push(effect as () => void)
      else if (effect !== null && typeof effect === 'object' && Symbol.iterator in effect) {
        for (const item of effect as Iterable<unknown>) {
          if (typeof item === 'function') disposers.push(item as () => void)
        }
      }
      cleanupAccess = () => {
        for (const dispose of disposers.splice(0).reverse()) dispose()
      }
      return cleanupAccess
    },
  } as never)
  const listAssignments = vi.fn<Context['remote']['agentTeamRoles']['listAssignments']>()
  const assignSubordinate = vi.fn<Context['remote']['agentTeamRoles']['assignSubordinate']>()
  const unassignSubordinate = vi.fn<Context['remote']['agentTeamRoles']['unassignSubordinate']>()
  new TestRemote(ctx, { agentTeamRoles: { listAssignments, assignSubordinate, unassignSubordinate } })
  const fiber = ctx.plugin({ inject: [...inject], apply: registerAgentTeamUi })
  await fiber.await()
  await vi.waitFor(() => { expect(contribution).toBeDefined(); expect(cleanupAccess).toBeDefined() })
  const dialogInjected = (): RoleTeamDialogInjected => {
    const entry = ctx.slots.entries('shell.overlay').find(candidate => candidate.options.id === 'agent-team.roles')
    if (entry === undefined) throw new Error('expected role dialog slot')
    const raw = entry.inject?.()
    if (raw === undefined) throw new Error('expected role dialog injection')
    return raw as never
  }
  return {
    ctx,
    list,
    workspaces,
    notify,
    contribution: contribution!,
    cleanup: cleanupAccess!,
    dialogInjected,
    listAssignments,
    assignSubordinate,
    unassignSubordinate,
  }
}

function baseRows(): SessionSummary[] {
  return [
    session(COORDINATOR_A, 'agent-team-coordinator', 'Coordinator A'),
    session(COORDINATOR_B, 'agent-team-router', 'Coordinator B'),
    session(DEVELOPER, 'agent-team-developer', 'Developer'),
    session(DEVELOPER_TWO, 'agent-team-developer', 'Developer Two'),
    session(TESTER, 'agent-team-tester', 'Tester'),
    session(PLAIN, 'standard', 'Plain'),
    session(CHANGED, 'agent-team-tester', 'Changed'),
    session(SUBAGENT, 'agent-team-developer', 'Subagent', 'subagent'),
    session(SIDE, 'agent-team-tester', 'Side', 'side'),
    session(EMPTY_ROLE, 'agent-team-', 'Empty role'),
    session(BAD_PRESET, 123, 'Bad preset'),
    session(WRONG_PREFIX, 'other', 'Wrong prefix'),
  ]
}

describe('role-team Session menu and dialog wiring', () => {
  it('resolves role actions and opens assignment dialogs with coordinator counts', async () => {
    const b = await bench(baseRows(), [GHOST])
    const assignments = [
      assignment(COORDINATOR_A, DEVELOPER, 'developer', 'Stored developer'),
      assignment(COORDINATOR_B, TESTER, 'tester', 'Stored tester'),
    ]
    b.listAssignments.mockResolvedValue({ ok: true, value: assignments })

    expect(b.contribution.observe?.({ sessionId: COORDINATOR_A, displayTitle: 'Coordinator A' }))
      .toEqual([b.list, b.ctx.locale])
    const signal = new AbortController().signal
    expect(await b.contribution.resolve({ sessionId: COORDINATOR_A, displayTitle: 'Coordinator A' }, signal))
      .toMatchObject([{ id: 'manage-role-team' }])
    expect(await b.contribution.resolve({ sessionId: DEVELOPER, displayTitle: 'Developer' }, signal))
      .toMatchObject([{ id: 'assign-role-coordinator' }])
    b.ctx.locale.setLocale('zh')
    expect(await b.contribution.resolve({ sessionId: COORDINATOR_A, displayTitle: 'Coordinator A' }, signal))
      .toMatchObject([{ id: 'manage-role-team', label: '管理团队角色' }])
    expect(await b.contribution.resolve({ sessionId: DEVELOPER, displayTitle: 'Developer' }, signal))
      .toMatchObject([{ id: 'assign-role-coordinator', label: '挂载到 coordinator' }])
    b.ctx.locale.setLocale('en')
    for (const sessionId of [
      PLAIN,
      SUBAGENT,
      SIDE,
      EMPTY_ROLE,
      BAD_PRESET,
      WRONG_PREFIX,
      id('missing-summary'),
    ]) {
      expect(await b.contribution.resolve({ sessionId, displayTitle: sessionId }, signal)).toEqual([])
    }

    const openAssign = async (sessionId: SessionId): Promise<RoleTeamDialogRequest | null> => {
      const actions = await b.contribution.resolve({ sessionId, displayTitle: sessionId }, signal)
      await actions[0]!.run!()
      return b.dialogInjected().hooks.roleTeamRequest.getSnapshot()
    }
    expect(await openAssign(DEVELOPER)).toMatchObject({
      kind: 'assign',
      childId: DEVELOPER,
      childLabel: 'Developer',
      childRole: 'developer',
      currentLeaderId: COORDINATOR_A,
      coordinators: [
        { sessionId: COORDINATOR_A, label: 'Coordinator A', subordinateCount: 1 },
        { sessionId: COORDINATOR_B, label: 'Coordinator B', subordinateCount: 1 },
      ],
    })
    expect(await openAssign(DEVELOPER_TWO)).toMatchObject({
      kind: 'assign',
      childId: DEVELOPER_TWO,
      childRole: 'developer',
    })
    expect(b.dialogInjected().hooks.roleTeamRequest.getSnapshot()).not.toHaveProperty('currentLeaderId')

    b.listAssignments.mockResolvedValueOnce({
      ok: false,
      error: new RemoteError('gateway/internal', 'list failed', {}),
    })
    await openAssign(DEVELOPER_TWO)
    expect(b.notify).toHaveBeenLastCalledWith('Could not load role assignments: list failed', false)
    b.listAssignments.mockRejectedValueOnce(new Error('network error'))
    await openAssign(DEVELOPER_TWO)
    expect(b.notify).toHaveBeenLastCalledWith('Could not load role assignments: network error', false)
    b.listAssignments.mockRejectedValueOnce('string error')
    await openAssign(DEVELOPER_TWO)
    expect(b.notify).toHaveBeenLastCalledWith('Could not load role assignments: string error', false)

    b.listAssignments.mockResolvedValue({ ok: true, value: assignments })
    const assignTwoAction = (await b.contribution.resolve(
      { sessionId: DEVELOPER_TWO, displayTitle: 'Developer Two' },
      signal,
    ))[0]!
    const missingState = sessionState(baseRows().filter(row => row.id !== DEVELOPER_TWO))
    b.list.set(missingState)
    await assignTwoAction.run!()
    expect(b.notify).toHaveBeenLastCalledWith('The role session is no longer available.', false)
    b.list.set(sessionState(baseRows().map(row =>
      row.id === DEVELOPER_TWO ? session(DEVELOPER_TWO, 'standard', 'Developer Two') : row)))
    await assignTwoAction.run!()
    expect(b.notify).toHaveBeenLastCalledWith('The role session is no longer available.', false)
    b.list.set(sessionState(baseRows().map(row =>
      row.id === DEVELOPER_TWO ? session(DEVELOPER_TWO, 'agent-team-coordinator', 'Developer Two') : row)))
    await assignTwoAction.run!()
    expect(b.notify).toHaveBeenLastCalledWith('The role session is no longer available.', false)

    b.list.set(sessionState(baseRows(), [GHOST]))
    await openAssign(DEVELOPER)
    const injected = b.dialogInjected()
    injected.close()
    expect(injected.hooks.roleTeamRequest.getSnapshot()).toBeNull()
    b.assignSubordinate.mockResolvedValueOnce({
      ok: false,
      error: new RemoteError('gateway/internal', 'assign failed', {}),
    })
    await expect(injected.assign(DEVELOPER, COORDINATOR_A)).resolves.toBe('assign failed')
    b.unassignSubordinate.mockResolvedValueOnce({
      ok: false,
      error: new RemoteError('gateway/internal', 'unassign failed', {}),
    })
    await expect(injected.unassign(DEVELOPER)).resolves.toBe('unassign failed')

    await openAssign(DEVELOPER)
    b.cleanup()
    expect(injected.hooks.roleTeamRequest.getSnapshot()).toBeNull()
  })

  it('opens management dialogs with current roles and stored fallbacks', async () => {
    const b = await bench(baseRows())
    b.workspaces.set({
      archivedSessionIds: [],
      phase: 'ready',
      items: [{
        workspaceId: brandString<WorkspaceId>('workspace-a'),
        sessionIds: [...baseRows().map(row => row.id), MISSING_CHILD],
      }],
    })
    const signal = new AbortController().signal
    const assignments = [
      assignment(COORDINATOR_A, DEVELOPER, 'developer', 'Stored Developer'),
      assignment(COORDINATOR_A, MISSING_CHILD, 'tester', 'Stored Missing'),
      assignment(COORDINATOR_A, PLAIN, 'developer', 'Stored Plain'),
      assignment(COORDINATOR_A, CHANGED, 'developer', 'Stored Changed'),
      assignment(COORDINATOR_B, DEVELOPER_TWO, 'developer', 'Other Coordinator'),
    ]
    b.listAssignments.mockResolvedValue({ ok: true, value: assignments })
    const manageAction = (await b.contribution.resolve(
      { sessionId: COORDINATOR_A, displayTitle: 'Coordinator A' },
      signal,
    ))[0]!
    const manage = async (): Promise<RoleTeamDialogRequest | null> => {
      await manageAction.run!()
      return b.dialogInjected().hooks.roleTeamRequest.getSnapshot()
    }
    expect(await manage()).toEqual({
      kind: 'manage',
      coordinatorId: COORDINATOR_A,
      coordinatorLabel: 'Coordinator A',
      subordinates: [
        { sessionId: DEVELOPER, label: 'Developer', role: 'developer' },
        { sessionId: MISSING_CHILD, label: 'Stored Missing', role: 'tester' },
        { sessionId: PLAIN, label: 'Plain', role: 'developer' },
        { sessionId: CHANGED, label: 'Changed', role: 'tester' },
      ],
    })

    b.listAssignments.mockResolvedValueOnce({
      ok: false,
      error: new RemoteError('gateway/internal', 'manage list failed', {}),
    })
    await manage()
    expect(b.notify).toHaveBeenLastCalledWith('Could not load role assignments: manage list failed', false)
    b.listAssignments.mockRejectedValueOnce(new Error('manage network error'))
    await manage()
    expect(b.notify).toHaveBeenLastCalledWith('Could not load role assignments: manage network error', false)
    b.listAssignments.mockRejectedValueOnce('manage string error')
    await manage()
    expect(b.notify).toHaveBeenLastCalledWith('Could not load role assignments: manage string error', false)

    b.listAssignments.mockResolvedValue({ ok: true, value: assignments })
    b.list.set(sessionState(baseRows().filter(row => row.id !== COORDINATOR_A)))
    await manage()
    expect(b.notify).toHaveBeenLastCalledWith('The role session is no longer available.', false)
    b.list.set(sessionState(baseRows().map(row =>
      row.id === COORDINATOR_A ? session(COORDINATOR_A, 'standard', 'Coordinator A') : row)))
    await manage()
    expect(b.notify).toHaveBeenLastCalledWith('The role session is no longer available.', false)
  })

  it('keeps assignment and management dialogs within one Workspace', async () => {
    const b = await bench(baseRows())
    b.workspaces.set({
      archivedSessionIds: [],
      phase: 'ready',
      items: [
        {
          workspaceId: brandString<WorkspaceId>('workspace-a'),
          sessionIds: [COORDINATOR_A, DEVELOPER, PLAIN, CHANGED, MISSING_CHILD],
        },
        {
          workspaceId: brandString<WorkspaceId>('workspace-b'),
          sessionIds: [COORDINATOR_B, TESTER, DEVELOPER_TWO],
        },
      ],
    })
    b.listAssignments.mockResolvedValue({
      ok: true,
      value: [
        assignment(COORDINATOR_A, DEVELOPER, 'developer', 'Developer'),
        assignment(COORDINATOR_B, TESTER, 'tester', 'Tester'),
        assignment(COORDINATOR_B, PLAIN, 'developer', 'Cross-Workspace Plain'),
      ],
    })
    const signal = new AbortController().signal

    const assignAction = (await b.contribution.resolve({ sessionId: DEVELOPER, displayTitle: 'Developer' }, signal))[0]!
    await assignAction.run!()
    expect(b.dialogInjected().hooks.roleTeamRequest.getSnapshot()).toMatchObject({
      coordinators: [{ sessionId: COORDINATOR_A, subordinateCount: 1 }],
    })

    const manageAction = (await b.contribution.resolve({ sessionId: COORDINATOR_B, displayTitle: 'Coordinator B' }, signal))[0]!
    await manageAction.run!()
    expect(b.dialogInjected().hooks.roleTeamRequest.getSnapshot()).toMatchObject({
      subordinates: [{ sessionId: TESTER, role: 'tester' }],
    })
  })
})
