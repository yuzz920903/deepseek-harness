import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type {} from '@deepseek-ai/dsh-agent-preset-registry/types'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { MenuContribution } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { RoleTeamDialogInjected } from '../src/client/RoleTeamDialog.tsx'
import { TeamModePane, TeamModeToggle, type TeamModePaneInjected } from '../src/client/TeamModeToggle.tsx'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionPanelActivities } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { SidebarRightOpenTab } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { TeamTaskContent } from '../src/client/TeamBoard.tsx'
import { TeamCommandRow } from '../src/client/TeamCommandRow.tsx'
import { TeamDisableConfirmation, type TeamDisableConfirmationInjected } from '../src/client/TeamDisableConfirmation.tsx'
import { TeamModelIcon } from '../src/client/TeamModelIcon.tsx'
import { RoleTeamLink, RoleTeamLinkTitle } from '../src/client/RoleTeamLink.tsx'
import { ROLE_TEAM_LINK_ID, ROLE_TEAM_LINK_KIND } from '../src/client/role-team-link.ts'
import { apply, inject } from '../src/client/index.ts'
import { apply as nodeApply } from '../src/index.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

async function bench() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry).await()
  const collapseHeader = ctx.slots.register({
    name: 'root',
    children: {
      'conversation.session.panel.activity.item.content': { kind: 'keyed', scope: 'session' },
      'conversation.input.model': { kind: 'single', scope: 'session' },
      'shell.overlay': { kind: 'list', scope: 'root' },
      'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session' },
      'sidebar.right.pane.tab.title': { kind: 'keyed', scope: 'session' },
    },
  } as never, () => null)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  const contentSlot = () => ctx.slots.entries('conversation.session.panel.activity.item.content')
    .find(candidate => candidate.component === TeamTaskContent)
  return { ctx, fiber, contentSlot, collapseHeader }
}

describe('task-board browser plugin', () => {
  it('registers disposable expanded content slot and shared-tasks activity source when sessions + sessionPanelActivities arrive', async () => {
    const b = await bench()
    expect(inject).toEqual(['slots', 'locale'])
    expect(b.contentSlot()).toMatchObject({ options: { key: 'shared-tasks' }, locale: 'agent-team' })
    const t = b.ctx.locale.bind('agent-team')
    expect(t('tasks')).toBe('Shared tasks')

    const sid = brandString<SessionId>('root-session')
    const list = createSnapshotStore({
      ids: [sid],
      byId: {},
      phase: 'ready',
      projectionsBySession: {
        [sid]: {
          state: 'ready',
          error: null,
          values: {
            agentTeam: {
              enabled: true,
              tasks: [
                {
                  id: 'task-1', revision: 1, subject: 'Build', description: 'Details',
                  status: 'in_progress', ownerId: sid, ownerName: 'lead',
                  blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [],
                },
              ],
            },
          },
        },
      },
    })
    const removed = vi.fn()
    const register = vi.fn<SessionPanelActivities['register']>(() => removed)
    b.ctx.provide('sessions', { list } as never)
    b.ctx.provide('sessionPanelActivities', { register } as never)
    await vi.waitFor(() => { expect(register).toHaveBeenCalledOnce() })

    const activity = register.mock.calls[0]![0]
    expect(activity.id).toBe('shared-tasks')
    expect(activity.order).toBe(250)
    expect(activity.showOnIsland).toBe(false)
    expect(activity.title()).toBe('Shared tasks')
    const snapshot = activity.observe(sid)
    const onChange = vi.fn()
    const off = snapshot.subscribe(onChange)
    const initial = snapshot.getSnapshot()
    expect(initial).toHaveLength(1)
    expect(initial[0]).toMatchObject({ id: 'task-1', status: 'running', text: 'Build', action: { kind: 'expand' } })
    expect(snapshot.getSnapshot()).toBe(initial)
    b.ctx.locale.setLocale('zh')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(activity.title()).toBe('共享任务')
    off()

    await b.fiber.dispose()
    expect(removed).toHaveBeenCalledOnce()
    expect(b.contentSlot()).toBeUndefined()
    expect(t('tasks')).toBe('tasks')
  })

  it('re-registers activity content slot when the parent slot is declared again', async () => {
    const b = await bench()
    expect(b.contentSlot()).toBeDefined()
    b.collapseHeader()
    expect(b.contentSlot()).toBeUndefined()
    b.ctx.slots.register({
      name: 'root',
      children: {
        'conversation.session.panel.activity.item.content': { kind: 'keyed', scope: 'session' },
      },
    } as never, () => null)
    await Promise.resolve()
    expect(b.contentSlot()).toBeDefined()
    await b.fiber.dispose()
  })

  it('registers the summary and settings pane when Agent Teams arrives and reports each execution outcome', async () => {
    const b = await bench()
    b.ctx.slots.register({
      name: 'conversation.input.model',
      children: {
        'conversation.input.model.teamIcon': { kind: 'single', scope: 'session', inline: true },
        'conversation.input.model.options': { kind: 'list', scope: 'session' },
        'conversation.input.model.pane': { kind: 'keyed', scope: 'session' },
      },
    } as never, () => null)
    const entry = () => b.ctx.slots.entries('conversation.input.model.options')
      .find(candidate => candidate.component === TeamModeToggle)
    const page = () => b.ctx.slots.entries('conversation.input.model.pane')
      .find(candidate => candidate.component === TeamModePane)
    const icon = () => b.ctx.slots.entries('conversation.input.model.teamIcon')
      .find(candidate => candidate.component === TeamModelIcon)
    expect(entry()).toBeUndefined()
    expect(page()).toBeUndefined()
    expect(icon()).toBeUndefined()
    const setEnabled = vi.fn<Context['remote']['agentTeams']['setEnabled']>()
    new TestRemote(b.ctx, { agentTeams: { setEnabled } })
    await vi.waitFor(() => { expect(entry()).toBeDefined(); expect(page()).toBeDefined(); expect(icon()).toBeDefined() })
    expect(entry()).toMatchObject({ options: { id: 'agent-team' }, locale: 'agent-team' })
    expect(entry()!.inject).toBeUndefined()
    expect(page()).toMatchObject({ options: { key: 'agent-team' }, locale: 'agent-team' })
    const injected = page()!.inject as (sessionId: SessionId) => Record<string, unknown>
    const value: object = injected(brandString<SessionId>('chosen-session'))
    const mode = value as TeamModePaneInjected
    setEnabled.mockResolvedValueOnce({ ok: true, value: undefined })
    await expect(mode.selectTeamMode(true)).resolves.toBeNull()
    expect(setEnabled).toHaveBeenLastCalledWith('chosen-session', true)
    setEnabled.mockResolvedValueOnce({ ok: true, value: undefined })
    await expect(mode.selectTeamMode(false)).resolves.toBeNull()
    expect(setEnabled).toHaveBeenLastCalledWith('chosen-session', false)
    setEnabled.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'connection failed', {}) })
    await expect(mode.selectTeamMode(true)).resolves.toBe('connection failed')
    const overlayEntry = () => b.ctx.slots.entries('shell.overlay').find(candidate => candidate.component === TeamDisableConfirmation)
    const overlayValue: object = overlayEntry()!.inject!()
    const overlay = overlayValue as TeamDisableConfirmationInjected
    const request = overlay.hooks.disableRequest
    expect(request.getSnapshot()).toBeNull()
    const beforeConfirmation = setEnabled.mock.calls.length
    mode.requestDisableConfirmation()
    expect(request.getSnapshot()).toEqual({ sessionId: 'chosen-session' })
    expect(setEnabled).toHaveBeenCalledTimes(beforeConfirmation)
    overlay.cancelDisable(brandString<SessionId>('other-session'))
    expect(request.getSnapshot()).toEqual({ sessionId: 'chosen-session' })
    setEnabled.mockResolvedValueOnce({ ok: true, value: undefined })
    await expect(overlay.disableTeam(brandString<SessionId>('chosen-session'))).resolves.toBeNull()
    expect(setEnabled).toHaveBeenLastCalledWith('chosen-session', false)
    overlay.cancelDisable(brandString<SessionId>('chosen-session'))
    expect(request.getSnapshot()).toBeNull()
    mode.requestDisableConfirmation()
    await b.fiber.dispose()
    expect(entry()).toBeUndefined()
    expect(page()).toBeUndefined()
    expect(icon()).toBeUndefined()
    expect(overlayEntry()).toBeUndefined()
    expect(request.getSnapshot()).toBeNull()
  })

  it('binds Team command receipts to the command slot lifetime without Remote services', async () => {
    const b = await bench()
    const entry = () => b.ctx.slots.entries('conversation.chat.commandview').find(value => value.component === TeamCommandRow)
    expect(entry()).toBeUndefined()
    b.collapseHeader()
    const registerParent = () => b.ctx.slots.register({
      name: 'root',
      children: { 'conversation.chat.commandview': { kind: 'keyed', scope: 'session' } },
    } as never, () => null)
    const collapse = registerParent()
    await vi.waitFor(() => { expect(entry()).toBeDefined() })
    expect(entry()).toMatchObject({ options: { key: 'team' }, locale: 'agent-team' })
    expect(entry()!.inject).toBeUndefined()
    collapse()
    expect(entry()).toBeUndefined()
    registerParent()
    await vi.waitFor(() => { expect(entry()).toBeDefined() })
    await b.fiber.dispose()
    expect(entry()).toBeUndefined()
  })

  it('registers role-team Session actions and forwards dialog mutations to the Remote service', async () => {
    const b = await bench()
    const routerId = brandString<SessionId>('role-router')
    const childId = brandString<SessionId>('role-developer')
    const plainId = brandString<SessionId>('role-plain')
    const summary = (id: SessionId, agentPreset: string): SessionSummary => ({
      id,
      displayTitle: id,
      running: false,
      retainedBy: {},
      blank: false,
      updatedAt: 0,
      projectionValues: { agentPreset },
    })
    const list = createSnapshotStore<SessionListState>({
      ids: [routerId, childId, plainId],
      byId: {
        [routerId]: summary(routerId, 'agent-team-router'),
        [childId]: summary(childId, 'agent-team-developer'),
        [plainId]: summary(plainId, 'standard'),
      },
      phase: 'ready',
      projectionsBySession: {},
    })
    b.ctx.provide('sessions', { list } as never)
    let contribution: MenuContribution<'session'> | undefined
    b.ctx.provide('contextMenus', {
      register: (input: MenuContribution<'session'>) => {
        contribution = input
        return () => {}
      },
      notify: vi.fn(),
    } as never)
    const disposers: Array<() => void> = []
    b.ctx.provide('remoteAccess', {
      whenAccess: (_action: string, callback: () => unknown) => {
        const effect = callback()
        if (typeof effect === 'function') {
          disposers.push(effect as () => void)
        } else if (effect !== null && typeof effect === 'object' && Symbol.iterator in effect) {
          for (const item of effect as Iterable<unknown>) {
            if (typeof item === 'function') disposers.push(item as () => void)
          }
        }
        return () => {}
      },
    } as never)
    const listAssignments = vi.fn<Context['remote']['agentTeamRoles']['listAssignments']>()
      .mockResolvedValue({ ok: true, value: [] })
    const assignSubordinate = vi.fn<Context['remote']['agentTeamRoles']['assignSubordinate']>()
      .mockResolvedValue({
        ok: true,
        value: {
          leaderId: routerId,
          childId,
          leaderRole: 'router',
          leaderLabel: routerId,
          childRole: 'developer',
          childLabel: childId,
          attachedAt: 0,
        },
      })
    const unassignSubordinate = vi.fn<Context['remote']['agentTeamRoles']['unassignSubordinate']>()
      .mockResolvedValue({ ok: true, value: undefined })
    new TestRemote(b.ctx, { agentTeamRoles: { listAssignments, assignSubordinate, unassignSubordinate } })

    await vi.waitFor(() => { expect(contribution).toBeDefined() })
    const signal = new AbortController().signal
    expect(await contribution!.resolve({ sessionId: routerId, displayTitle: routerId }, signal))
      .toMatchObject([{ id: 'manage-role-team' }])
    expect(await contribution!.resolve({ sessionId: childId, displayTitle: childId }, signal))
      .toMatchObject([{ id: 'assign-role-router' }])
    expect(await contribution!.resolve({ sessionId: plainId, displayTitle: plainId }, signal)).toEqual([])

    const actions = await contribution!.resolve({ sessionId: childId, displayTitle: childId }, signal)
    await actions[0]!.run!()
    await vi.waitFor(() => { expect(listAssignments).toHaveBeenCalledOnce() })
    const slot = b.ctx.slots.entries('shell.overlay').find(entry => entry.options.id === 'agent-team.roles')
    expect(slot).toBeDefined()
    const injectDialog = slot!.inject as () => Record<string, unknown>
    const value: object = injectDialog()
    const injected = value as RoleTeamDialogInjected
    expect(injected.hooks.roleTeamRequest.getSnapshot()).toMatchObject({
      kind: 'assign',
      childId,
      childRole: 'developer',
      routers: [{ sessionId: routerId, label: routerId, subordinateCount: 0 }],
    })
    await expect(injected.assign(childId, routerId)).resolves.toBeNull()
    expect(assignSubordinate).toHaveBeenCalledExactlyOnceWith(routerId, childId)
    await expect(injected.unassign(childId)).resolves.toBeNull()
    expect(unassignSubordinate).toHaveBeenCalledExactlyOnceWith(childId)
    for (const dispose of disposers.reverse()) dispose()
  })

  it('registers the new-session link tab and opens it for a blank AT router', async () => {
    const b = await bench()
    const routerId = brandString<SessionId>('link-router')
    const list = createSnapshotStore<SessionListState>({
      ids: [routerId],
      byId: {
        [routerId]: {
          id: routerId,
          displayTitle: 'Router',
          running: false,
          retainedBy: {},
          blank: true,
          updatedAt: 0,
          projectionValues: { agentPreset: 'agent-team-router' },
        },
      },
      phase: 'ready',
      projectionsBySession: {},
    })
    const mounted = createSnapshotStore<SessionId | undefined>(undefined)
    const openTabs = createSnapshotStore<readonly SidebarRightOpenTab[]>([])
    const openTab = vi.fn()
    const registerTab = vi.fn(() => () => {})
    const registerCloseHandler = vi.fn(() => () => {})
    b.ctx.provide('sessions', { list, binding: vi.fn(() => undefined) } as never)
    b.ctx.provide('sidebarRight', {
      mounted,
      openTabs,
      openTab,
      close: vi.fn(),
      registerCloseHandler,
    } as never)
    b.ctx.provide('sidebarRightTabs', { register: registerTab } as never)
    b.ctx.provide('contextMenus', { register: vi.fn(() => () => {}), notify: vi.fn() } as never)
    const disposers: Array<() => void> = []
    b.ctx.provide('remoteAccess', {
      whenAccess: (_action: string, callback: () => unknown) => {
        const effect = callback()
        if (typeof effect === 'function') {
          disposers.push(effect as () => void)
        } else if (effect !== null && typeof effect === 'object' && Symbol.iterator in effect) {
          for (const item of effect as Iterable<unknown>) {
            if (typeof item === 'function') disposers.push(item as () => void)
          }
        }
        return () => {}
      },
    } as never)
    const listAssignments = vi.fn<Context['remote']['agentTeamRoles']['listAssignments']>()
      .mockResolvedValue({ ok: true, value: [] })
    new TestRemote(b.ctx, {
      agentTeamRoles: {
        listAssignments,
        assignSubordinate: vi.fn(),
        unassignSubordinate: vi.fn(),
      },
    })

    await vi.waitFor(() => {
      expect(registerTab).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        id: ROLE_TEAM_LINK_ID,
        kind: ROLE_TEAM_LINK_KIND,
        priority: 'builtin',
      }))
      expect(b.ctx.slots.entries('sidebar.right.pane.tab').some(entry => entry.component === RoleTeamLink)).toBe(true)
      expect(b.ctx.slots.entries('sidebar.right.pane.tab.title').some(entry => entry.component === RoleTeamLinkTitle)).toBe(true)
    })
    const body = b.ctx.slots.entries('sidebar.right.pane.tab').find(entry => entry.component === RoleTeamLink)!
    expect(body.inject).toBeTypeOf('function')
    mounted.set(routerId)
    await vi.waitFor(() => { expect(openTab).toHaveBeenCalledExactlyOnceWith(ROLE_TEAM_LINK_KIND) })
    expect(listAssignments).toHaveBeenCalledOnce()

    for (const dispose of disposers.reverse()) dispose()
    await b.fiber.dispose()
    expect(b.ctx.slots.entries('sidebar.right.pane.tab').some(entry => entry.component === RoleTeamLink)).toBe(false)
  })

  it('keeps the node half inert', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
