import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionQueryEngine from '@deepseek-ai/dsh-session-query'
import SubagentService from '@deepseek-ai/dsh-subagent'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { renderContextSnapshot, renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { AgentToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import TeamService, { type RoleTeamContext } from '../../agent-team/src/index.ts'
import * as toolTeam from '../src/index.ts'
import {
  hasRoleTeamChannel,
  isRoleTeamSession,
  registerRoleTeamContext,
  registerRoleTeamTools,
} from '../src/role-tools.ts'

class TestSessionQuery extends SessionQueryEngine {
  override searchSessions(): Promise<never> {
    return Promise.reject(new Error('session search is not configured in this test'))
  }

  override searchEvents(): Promise<never> {
    return Promise.reject(new Error('session search is not configured in this test'))
  }
}

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function setup() {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  const root = mkdtempSync(join(tmpdir(), 'dsh-role-team-tools-'))
  roots.push(root)
  await ctx.plugin(JsonlSessionPersistence, { root })
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(SubagentService)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(TeamService)
  await ctx.plugin(toolTeam)
  await vi.waitFor(() => { expect(ctx.get('agentTeamRoles')).toBeDefined() })
  ctx.llm.registerAdapter(['mock'], new MockAdapter(['hang', 'hang']))
  return ctx
}

async function createAgent(ctx: Context, id: string, preset: string): Promise<Agent> {
  return (await ctx.agents.create({
    sessionId: brandString<SessionId>(id),
    agentOptions: { provider: 'mock', model: 'mock' },
    meta: { agentPreset: preset, cwd: process.cwd() },
  })).agent
}

async function assembly(ctx: Context, agent: Agent) {
  const scope = scopeOf(agent.ctx)
  if (scope === undefined) throw new Error('expected Agent scope')
  return await ctx.systemPrompt.assemble({
    scope,
    agent,
    toolStep: ToolStep.capture(ctx.tools, agent),
  })
}

function fakeAgent(id: string): Agent {
  return { id: brandString<SessionId>(id) } as Agent
}

describe('role-team model tools', () => {
  it('exposes team_send_message and both sides of the team context only after assignment', async () => {
    const ctx = await setup()
    const coordinator = await createAgent(ctx, 'tool-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'tool-developer', 'agent-team-developer')
    const before = await assembly(ctx, developer)
    expect(before.tools.map(tool => tool.name)).not.toContain('team_send_message')
    expect(before.tools.map(tool => tool.name)).toContain('team_list_role_sessions')
    expect(renderContextSnapshot(before)).toContain('No main agent is attached')

    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)

    await vi.waitFor(async () => {
      const coordinatorRequest = await assembly(ctx, coordinator)
      const developerRequest = await assembly(ctx, developer)
      expect(coordinatorRequest.tools.map(tool => tool.name)).toContain('team_send_message')
      expect(developerRequest.tools.map(tool => tool.name)).toContain('team_send_message')
      expect(renderContextSnapshot(coordinatorRequest)).toContain('role: developer')
      expect(renderContextSnapshot(developerRequest)).toContain(coordinator.id)
    })
  })

  it('lists other role sessions through team_list_role_sessions', async () => {
    const ctx = await setup()
    const coordinator = await createAgent(ctx, 'list-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'list-developer', 'agent-team-developer')
    await createAgent(ctx, 'list-plain', 'standard')

    const result = await executeToolFixture(ctx, {
      callId: brandString<ToolCallId>('role-team-list-call'),
      name: 'team_list_role_sessions',
      arguments: {},
      signal: new AbortController().signal,
      agent: coordinator,
      toolStep: ToolStep.capture(ctx.tools, coordinator),
    })
    expect(result.isError).toBe(false)
    expect(result.content).toHaveLength(1)
    const [listed] = result.content
    expect(listed).toMatchObject({ type: 'text' })
    expect(listed?.type === 'text' ? listed.text : '').toContain(developer.id)
    expect(JSON.stringify(result.content)).not.toContain('list-plain')
  })

  it('delivers a coordinator tool call into the subordinate inbox', async () => {
    const ctx = await setup()
    const coordinator = await createAgent(ctx, 'call-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'call-developer', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    await vi.waitFor(async () => {
      expect((await assembly(ctx, coordinator)).tools.map(tool => tool.name)).toContain('team_send_message')
    })
    const result = await executeToolFixture(ctx, {
      callId: brandString<ToolCallId>('role-team-call'),
      name: 'team_send_message',
      arguments: { session_id: developer.id, message: 'Implement the feature.' },
      signal: new AbortController().signal,
      agent: coordinator,
      toolStep: ToolStep.capture(ctx.tools, coordinator),
    })
    expect(result.isError).toBe(false)
    expect(result.content).toHaveLength(1)
    const [sent] = result.content
    expect(sent).toMatchObject({ type: 'text' })
    expect(sent?.type === 'text' ? sent.text : '').toContain('message_id')
  })

  it('delivers a subordinate tool call to its coordinator when session_id is omitted', async () => {
    const ctx = await setup()
    const coordinator = await createAgent(ctx, 'reply-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'reply-developer', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    await vi.waitFor(async () => {
      expect((await assembly(ctx, developer)).tools.map(tool => tool.name)).toContain('team_send_message')
    })
    const result = await executeToolFixture(ctx, {
      callId: brandString<ToolCallId>('role-team-reply-call'),
      name: 'team_send_message',
      arguments: { message: 'Blocked on the missing credential.' },
      signal: new AbortController().signal,
      agent: developer,
      toolStep: ToolStep.capture(ctx.tools, developer),
    })
    expect(result.isError).toBe(false)
    await vi.waitFor(() => {
      const delivered = coordinator.session.snapshotEvents().some(event =>
        event.type === 'user/message'
        && event.data.source.kind === 'agent-message'
        && event.data.source.senderSessionId === developer.id)
      expect(delivered).toBe(true)
    })
  })

  it('targets the remaining member of a role after removal and fails when the role is absent', async () => {
    const ctx = await setup()
    const coordinator = await createAgent(ctx, 'role-target-coordinator', 'agent-team-coordinator')
    const developerA = await createAgent(ctx, 'role-target-developer-a', 'agent-team-developer')
    const developerB = await createAgent(ctx, 'role-target-developer-b', 'agent-team-developer')
    const tester = await createAgent(ctx, 'role-target-tester', 'agent-team-tester')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developerA.id)
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developerB.id)
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, tester.id)
    const call = (args: Record<string, unknown>) => executeToolFixture(ctx, {
      callId: brandString<ToolCallId>(`role-target-${String(args.role)}`),
      name: 'team_send_message',
      arguments: args,
      signal: new AbortController().signal,
      agent: coordinator,
      toolStep: ToolStep.capture(ctx.tools, coordinator),
    })

    const ambiguous = await call({ role: 'developer', message: 'Implement the change.' })
    expect(ambiguous.isError && ambiguous.error.info?.code).toBe('TEAM_ROLE_AMBIGUOUS')

    await ctx.agentTeamRoles.unassignSubordinate(developerB.id)
    const delivered = await call({ role: 'developer', message: 'Implement the change.' })
    expect(delivered.isError).toBe(false)
    await vi.waitFor(() => {
      const deliveredToRemaining = developerA.session.snapshotEvents().some(event =>
        event.type === 'user/message'
        && event.data.source.kind === 'agent-message'
        && event.data.source.senderSessionId === coordinator.id)
      expect(deliveredToRemaining).toBe(true)
    })

    await ctx.agentTeamRoles.unassignSubordinate(tester.id)
    const missing = await call({ role: 'tester', message: 'Run integration tests.' })
    expect(missing.isError && missing.error.info?.code).toBe('TEAM_ROLE_UNAVAILABLE')
    const context = renderContextSnapshot(await assembly(ctx, coordinator))
    expect(context).toContain('role: developer')
    expect(context).not.toContain('role: tester')
  })

  it('updates coordinator context and missing-role errors when a subordinate is archived', async () => {
    const ctx = await setup()
    const archived = new Set<SessionId>()
    ctx.provide('workspaceRegistry', {
      get archivedSessionIds() { return [...archived] },
      resolveBySession: () => undefined,
    } as never)
    const coordinator = await createAgent(ctx, 'archived-target-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'archived-target-developer', 'agent-team-developer')
    const tester = await createAgent(ctx, 'archived-target-tester', 'agent-team-tester')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, tester.id)

    archived.add(developer.id)
    const context = renderContextSnapshot(await assembly(ctx, coordinator))
    expect(context).toContain('Current attached subagents')
    expect(context).toContain('role: tester')
    expect(context).not.toContain(developer.id)

    const missing = await executeToolFixture(ctx, {
      callId: brandString<ToolCallId>('archived-role-missing'),
      name: 'team_send_message',
      arguments: { role: 'developer', message: 'Implement the change.' },
      signal: new AbortController().signal,
      agent: coordinator,
      toolStep: ToolStep.capture(ctx.tools, coordinator),
    })
    expect(missing.isError && missing.error.info?.code).toBe('TEAM_ROLE_UNAVAILABLE')
    const delivered = await executeToolFixture(ctx, {
      callId: brandString<ToolCallId>('archived-role-reassign'),
      name: 'team_send_message',
      arguments: { role: 'tester', message: 'Run integration tests.' },
      signal: new AbortController().signal,
      agent: coordinator,
      toolStep: ToolStep.capture(ctx.tools, coordinator),
    })
    expect(delivered.isError).toBe(false)
  })

  it('handles missing agents, missing role services, and optional capability text', async () => {
    const bare = new Context()
    contexts.push(bare)
    await mountAgentLoopTestDependencies(bare, { systemPrompt: { personaPrefix: '' } })
    registerRoleTeamContext(bare)

    const unassignedCoordinator = fakeAgent('bare-coordinator')
    const developer = fakeAgent('bare-developer')
    expect(hasRoleTeamChannel(bare, undefined)).toBe(false)
    expect(hasRoleTeamChannel(bare, unassignedCoordinator)).toBe(false)
    expect(isRoleTeamSession(bare, undefined)).toBe(false)
    expect(isRoleTeamSession(bare, developer)).toBe(false)
    expect(renderContextSnapshot(await bare.systemPrompt.assemble())).toBe('')
    expect(renderContextSnapshot(await bare.systemPrompt.assemble({ agent: developer }))).toBe('')

    const teams = new Map<SessionId, RoleTeamContext | undefined>([
      [unassignedCoordinator.id, { role: 'coordinator', subordinates: [] }],
      [brandString<SessionId>('empty-cap-coordinator'), {
        role: 'coordinator',
        subordinates: [{
          sessionId: brandString<SessionId>('empty-cap-child'),
          role: 'developer',
          label: 'Developer',
          capabilities: '',
        }],
      }],
      [developer.id, { role: 'developer', subordinates: [] }],
      [brandString<SessionId>('no-cap-developer'), {
        role: 'developer',
        leader: { sessionId: brandString<SessionId>('leader'), role: 'coordinator', label: 'Coordinator' },
        subordinates: [],
      }],
      [brandString<SessionId>('plain'), undefined],
    ])
    bare.provide('agentTeamRoles', {
      roleTeamOf: (agent: Agent) => teams.get(agent.id),
    } as never)

    expect(hasRoleTeamChannel(bare, unassignedCoordinator)).toBe(false)
    expect(hasRoleTeamChannel(bare, fakeAgent('empty-cap-coordinator'))).toBe(true)
    expect(isRoleTeamSession(bare, developer)).toBe(true)

    const coordinatorNone = renderContextSnapshot(await bare.systemPrompt.assemble({ agent: unassignedCoordinator }))
    expect(coordinatorNone).toContain('No subagents are currently attached')
    const coordinatorWithChild = renderContextSnapshot(await bare.systemPrompt.assemble({ agent: fakeAgent('empty-cap-coordinator') }))
    expect(coordinatorWithChild).toContain('Current attached subagents')
    expect(coordinatorWithChild).not.toContain('capabilities:')
    const developerNoLeader = renderContextSnapshot(await bare.systemPrompt.assemble({ agent: developer }))
    expect(developerNoLeader).toContain('No main agent is attached')
    const developerNoCap = renderContextSnapshot(await bare.systemPrompt.assemble({ agent: fakeAgent('no-cap-developer') }))
    expect(developerNoCap).toContain('Your main agent: "Coordinator"')
    expect(developerNoCap).not.toContain('capabilities:')
    expect(renderContextSnapshot(await bare.systemPrompt.assemble({ agent: fakeAgent('plain') }))).toBe('')
  })

  it('shares the role task board and typed reports through the role tools', async () => {
    const ctx = await setup()
    const coordinator = await createAgent(ctx, 'coord-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'coord-developer', 'agent-team-developer')
    const tester = await createAgent(ctx, 'coord-tester', 'agent-team-tester')
    const unassigned = await createAgent(ctx, 'coord-unassigned', 'agent-team-developer')
    let callNumber = 0
    const call = (name: string, args: Record<string, unknown>, agent: Agent) => executeToolFixture(ctx, {
      callId: brandString<ToolCallId>(`coord-${name}-${++callNumber}`),
      name,
      arguments: args,
      signal: new AbortController().signal,
      agent,
      toolStep: ToolStep.capture(ctx.tools, agent),
    })
    const valueOf = (result: { content: readonly { type: string; text?: string }[] }): Record<string, unknown> => {
      const text = result.content.find(block => block.type === 'text')?.text
      if (text === undefined) throw new Error('expected text result')
      return JSON.parse(text) as Record<string, unknown>
    }

    const coordinatorBefore = await assembly(ctx, coordinator)
    expect(coordinatorBefore.tools.map(tool => tool.name)).toEqual(expect.arrayContaining([
      'team_task_create',
      'team_task_list',
      'team_task_get',
      'team_task_update',
      'team_list_role_sessions',
    ]))
    expect(coordinatorBefore.tools.map(tool => tool.name)).not.toContain('team_report')
    expect(renderPrompt(coordinatorBefore)).toContain('coordinator-led role team')
    const developerBefore = await assembly(ctx, developer)
    expect(developerBefore.tools.map(tool => tool.name)).toEqual(['team_list_role_sessions'])

    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, tester.id)
    await vi.waitFor(async () => {
      const names = (await assembly(ctx, developer)).tools.map(tool => tool.name)
      expect(names).toEqual(expect.arrayContaining([
        'team_task_create',
        'team_task_list',
        'team_task_get',
        'team_task_update',
        'team_list_role_sessions',
        'team_send_message',
        'team_report',
      ]))
    })
    expect((await assembly(ctx, unassigned)).tools.map(tool => tool.name)).toEqual(['team_list_role_sessions'])

    const createdResult = await call('team_task_create', {
      subject: 'Implement retry policy',
      description: 'Add backoff and unit tests.',
      write_scopes: ['src/retry'],
    }, coordinator)
    expect(createdResult.isError).toBe(false)
    const created = valueOf(createdResult)
    expect(created).toMatchObject({ id: 'task-1', revision: 1, status: 'pending' })
    expect(created).not.toHaveProperty('owner')

    const claimed = valueOf(await call('team_task_update', {
      task_id: 'task-1',
      expected_revision: 1,
      action: 'claim',
    }, developer))
    expect(claimed).toMatchObject({ owner: 'developer', status: 'in_progress' })
    const listed = valueOf(await call('team_task_list', { owner: 'tester' }, coordinator))
    expect(listed).toEqual({ tasks: [] })

    const assigned = valueOf(await call('team_task_update', {
      task_id: 'task-1',
      expected_revision: 2,
      action: 'reassign',
      owner: 'tester',
    }, coordinator))
    expect(assigned).toMatchObject({ owner: 'tester', status: 'in_progress' })
    const testerList = valueOf(await call('team_task_list', { owner: 'tester' }, coordinator))
    expect(testerList).toMatchObject({ tasks: [{ id: 'task-1', owner: 'tester' }] })
    const completed = valueOf(await call('team_task_update', {
      task_id: 'task-1',
      expected_revision: 3,
      action: 'complete',
    }, tester))
    expect(completed).toMatchObject({ status: 'completed', owner: 'tester' })

    const blockedMissing = await call('team_report', {
      state: 'blocked',
      summary: 'Missing credentials.',
    }, developer)
    expect(blockedMissing.isError && blockedMissing.error.info?.code).toBe('INVALID_ARGS')
    const reportedResult = await call('team_report', {
      state: 'ready',
      summary: 'Implemented and verified the retry policy.',
      task_id: 'task-1',
      verification: [{ command: 'pnpm test retry', result: 'pass', summary: '12 passed' }],
      artifacts: [{ kind: 'commit', ref: 'abc123' }],
    }, developer)
    expect(reportedResult.isError).toBe(false)
    expect(valueOf(reportedResult)).toEqual({ report_id: 'report-1', state: 'ready' })
    await vi.waitFor(() => {
      expect(coordinator.session.snapshotEvents().some(event =>
        event.type === 'user/message'
        && event.data.source.kind === 'agent-message'
        && event.data.source.senderSessionId === developer.id
        && event.data.content.some(block => block.type === 'text' && block.text.includes('"report_id":"report-1"')))).toBe(true)
    })
    const directory = valueOf(await call('team_list_role_sessions', {}, coordinator))
    const sessions = directory.sessions as Array<Record<string, unknown>>
    expect(sessions.find(session => session.session_id === developer.id)).toMatchObject({
      status: 'idle',
      latest_report: {
        report_id: 'report-1',
        state: 'ready',
        task_id: 'task-1',
      },
    })
  })

  it('validates direct role tool calls without an Agent or role service', async () => {
    const bare = new Context()
    contexts.push(bare)
    const registry = new AgentToolRegistry()
    registerRoleTeamTools(bare, registry)
    const list = registry.get('team_list_role_sessions')
    const send = registry.get('team_send_message')
    const report = registry.get('team_report')
    if (list === undefined || send === undefined || report === undefined) {
      throw new Error('expected role tools to register')
    }

    const signal = new AbortController().signal
    const caller = fakeAgent('direct-caller')
    expect(list.isConcurrencySafe?.({})).toBe(true)
    await expect(list.execute({}, { agent: undefined, signal } as never))
      .rejects.toThrow('team_list_role_sessions requires a calling agent')
    await expect(send.execute({ message: 'hello' }, { agent: undefined, signal } as never))
      .rejects.toThrow('team_send_message requires a calling agent')
    await expect(list.execute({}, { agent: caller, signal } as never))
      .rejects.toThrow('team_list_role_sessions requires Agent Team role storage')
    await expect(send.execute({ message: '   ' }, { agent: caller, signal } as never))
      .rejects.toThrow('message must contain non-whitespace text')
    await expect(send.execute({ message: 'hello', session_id: '   ' }, { agent: caller, signal } as never))
      .rejects.toThrow('session_id must be nonblank when supplied')
    await expect(send.execute({ message: 'hello', session_id: 'listed-a', role: 'developer' }, { agent: caller, signal } as never))
      .rejects.toThrow('pass session_id or role, not both')
    await expect(send.execute({ message: 'hello', role: '   ' }, { agent: caller, signal } as never))
      .rejects.toThrow('role must be nonblank when supplied')
    await expect(send.execute({ message: 'hello' }, { agent: caller, signal } as never))
      .rejects.toThrow('team_send_message requires Agent Team role storage')
    await expect(report.execute({ state: 'progress', summary: 'hello' }, { agent: undefined, signal } as never))
      .rejects.toThrow('team_report requires a calling agent')
    await expect(report.execute({ state: 'progress', summary: '   ' }, { agent: caller, signal } as never))
      .rejects.toThrow('summary must contain non-whitespace text')
    await expect(report.execute({ state: 'blocked', summary: 'blocked' }, { agent: caller, signal } as never))
      .rejects.toThrow('blocked reports require blocker')
    await expect(report.execute({ state: 'progress', summary: 'hello' }, { agent: caller, signal } as never))
      .rejects.toThrow('team_report requires Agent Team role storage')

    const roles = {
      listRoleSessions: vi.fn(async () => [
        { sessionId: brandString<SessionId>('listed-a'), role: 'developer', label: 'A' },
        {
          sessionId: brandString<SessionId>('listed-b'),
          role: 'tester',
          label: 'B',
          capabilities: 'Runs integration tests.',
          leaderId: brandString<SessionId>('listed-coordinator'),
        },
      ]),
      sendMessage: vi.fn(async () => 'message-id'),
      submitReport: vi.fn(async () => ({
        id: brandString<SessionId>('report-1'),
        state: 'blocked',
      })),
    }
    bare.provide('agentTeamRoles', roles as never)
    expect(await list.execute({}, { agent: caller, signal } as never)).toEqual({
      sessions: [
        { session_id: 'listed-a', role: 'developer', label: 'A' },
        {
          session_id: 'listed-b',
          role: 'tester',
          label: 'B',
          capabilities: 'Runs integration tests.',
          leader_session_id: 'listed-coordinator',
        },
      ],
    })
    await expect(send.execute({ message: 'hello' }, { agent: caller, signal } as never))
      .resolves.toEqual({ message_id: 'message-id' })
    await expect(report.execute({
      state: 'blocked',
      summary: 'Need access.',
      blocker: {
        kind: 'permission',
        detail: 'No credential.',
        needed_from: 'user',
        smallest_action: 'Grant access.',
      },
    }, { agent: caller, signal } as never)).resolves.toEqual({ report_id: 'report-1', state: 'blocked' })
    expect(roles.submitReport).toHaveBeenCalledWith(caller, {
      state: 'blocked',
      summary: 'Need access.',
      blocker: {
        kind: 'permission',
        detail: 'No credential.',
        neededFrom: 'user',
        smallestAction: 'Grant access.',
      },
    }, signal)
    expect(roles.sendMessage).toHaveBeenCalledWith(
      caller,
      undefined,
      [{ type: 'text', text: 'hello' }],
      { signal },
    )
  })
})
