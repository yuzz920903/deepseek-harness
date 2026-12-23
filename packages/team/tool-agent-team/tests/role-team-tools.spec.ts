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
import { renderContextSnapshot } from '@deepseek-ai/dsh-system-prompt'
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
    const router = await createAgent(ctx, 'tool-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'tool-developer', 'agent-team-developer')
    const before = await assembly(ctx, developer)
    expect(before.tools.map(tool => tool.name)).not.toContain('team_send_message')
    expect(before.tools.map(tool => tool.name)).toContain('team_list_role_sessions')
    expect(renderContextSnapshot(before)).toContain('No main agent is attached')

    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)

    await vi.waitFor(async () => {
      const routerRequest = await assembly(ctx, router)
      const developerRequest = await assembly(ctx, developer)
      expect(routerRequest.tools.map(tool => tool.name)).toContain('team_send_message')
      expect(developerRequest.tools.map(tool => tool.name)).toContain('team_send_message')
      expect(renderContextSnapshot(routerRequest)).toContain('role: developer')
      expect(renderContextSnapshot(developerRequest)).toContain(router.id)
    })
  })

  it('lists other role sessions through team_list_role_sessions', async () => {
    const ctx = await setup()
    const router = await createAgent(ctx, 'list-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'list-developer', 'agent-team-developer')
    await createAgent(ctx, 'list-plain', 'standard')

    const result = await executeToolFixture(ctx, {
      callId: brandString<ToolCallId>('role-team-list-call'),
      name: 'team_list_role_sessions',
      arguments: {},
      signal: new AbortController().signal,
      agent: router,
      toolStep: ToolStep.capture(ctx.tools, router),
    })
    expect(result.isError).toBe(false)
    expect(result.content).toHaveLength(1)
    const [listed] = result.content
    expect(listed).toMatchObject({ type: 'text' })
    expect(listed?.type === 'text' ? listed.text : '').toContain(developer.id)
    expect(JSON.stringify(result.content)).not.toContain('list-plain')
  })

  it('routes a router tool call into the subordinate inbox', async () => {
    const ctx = await setup()
    const router = await createAgent(ctx, 'call-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'call-developer', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
    await vi.waitFor(async () => {
      expect((await assembly(ctx, router)).tools.map(tool => tool.name)).toContain('team_send_message')
    })
    const result = await executeToolFixture(ctx, {
      callId: brandString<ToolCallId>('role-team-call'),
      name: 'team_send_message',
      arguments: { session_id: developer.id, message: 'Implement the feature.' },
      signal: new AbortController().signal,
      agent: router,
      toolStep: ToolStep.capture(ctx.tools, router),
    })
    expect(result.isError).toBe(false)
    expect(result.content).toHaveLength(1)
    const [sent] = result.content
    expect(sent).toMatchObject({ type: 'text' })
    expect(sent?.type === 'text' ? sent.text : '').toContain('message_id')
  })

  it('routes a subordinate tool call to its router when session_id is omitted', async () => {
    const ctx = await setup()
    const router = await createAgent(ctx, 'reply-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'reply-developer', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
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
      const delivered = router.session.snapshotEvents().some(event =>
        event.type === 'user/message'
        && event.data.source.kind === 'agent-message'
        && event.data.source.senderSessionId === developer.id)
      expect(delivered).toBe(true)
    })
  })

  it('targets the remaining member of a role after removal and fails when the role is absent', async () => {
    const ctx = await setup()
    const router = await createAgent(ctx, 'role-target-router', 'agent-team-router')
    const developerA = await createAgent(ctx, 'role-target-developer-a', 'agent-team-developer')
    const developerB = await createAgent(ctx, 'role-target-developer-b', 'agent-team-developer')
    const tester = await createAgent(ctx, 'role-target-tester', 'agent-team-tester')
    await ctx.agentTeamRoles.assignSubordinate(router.id, developerA.id)
    await ctx.agentTeamRoles.assignSubordinate(router.id, developerB.id)
    await ctx.agentTeamRoles.assignSubordinate(router.id, tester.id)
    const call = (args: Record<string, unknown>) => executeToolFixture(ctx, {
      callId: brandString<ToolCallId>(`role-target-${String(args.role)}`),
      name: 'team_send_message',
      arguments: args,
      signal: new AbortController().signal,
      agent: router,
      toolStep: ToolStep.capture(ctx.tools, router),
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
        && event.data.source.senderSessionId === router.id)
      expect(deliveredToRemaining).toBe(true)
    })

    await ctx.agentTeamRoles.unassignSubordinate(tester.id)
    const missing = await call({ role: 'tester', message: 'Run integration tests.' })
    expect(missing.isError && missing.error.info?.code).toBe('TEAM_ROLE_UNAVAILABLE')
    const context = renderContextSnapshot(await assembly(ctx, router))
    expect(context).toContain('role: developer')
    expect(context).not.toContain('role: tester')
  })

  it('updates router context and missing-role errors when a subordinate is archived', async () => {
    const ctx = await setup()
    const archived = new Set<SessionId>()
    ctx.provide('workspaceRegistry', {
      get archivedSessionIds() { return [...archived] },
    } as never)
    const router = await createAgent(ctx, 'archived-target-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'archived-target-developer', 'agent-team-developer')
    const tester = await createAgent(ctx, 'archived-target-tester', 'agent-team-tester')
    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(router.id, tester.id)

    archived.add(developer.id)
    const context = renderContextSnapshot(await assembly(ctx, router))
    expect(context).toContain('Current attached subagents')
    expect(context).toContain('role: tester')
    expect(context).not.toContain(developer.id)

    const missing = await executeToolFixture(ctx, {
      callId: brandString<ToolCallId>('archived-role-missing'),
      name: 'team_send_message',
      arguments: { role: 'developer', message: 'Implement the change.' },
      signal: new AbortController().signal,
      agent: router,
      toolStep: ToolStep.capture(ctx.tools, router),
    })
    expect(missing.isError && missing.error.info?.code).toBe('TEAM_ROLE_UNAVAILABLE')
    const delivered = await executeToolFixture(ctx, {
      callId: brandString<ToolCallId>('archived-role-reassign'),
      name: 'team_send_message',
      arguments: { role: 'tester', message: 'Run integration tests.' },
      signal: new AbortController().signal,
      agent: router,
      toolStep: ToolStep.capture(ctx.tools, router),
    })
    expect(delivered.isError).toBe(false)
  })

  it('handles missing agents, missing role services, and optional capability text', async () => {
    const bare = new Context()
    contexts.push(bare)
    await mountAgentLoopTestDependencies(bare, { systemPrompt: { personaPrefix: '' } })
    registerRoleTeamContext(bare)

    const unassignedRouter = fakeAgent('bare-router')
    const developer = fakeAgent('bare-developer')
    expect(hasRoleTeamChannel(bare, undefined)).toBe(false)
    expect(hasRoleTeamChannel(bare, unassignedRouter)).toBe(false)
    expect(isRoleTeamSession(bare, undefined)).toBe(false)
    expect(isRoleTeamSession(bare, developer)).toBe(false)
    expect(renderContextSnapshot(await bare.systemPrompt.assemble())).toBe('')
    expect(renderContextSnapshot(await bare.systemPrompt.assemble({ agent: developer }))).toBe('')

    const teams = new Map<SessionId, RoleTeamContext | undefined>([
      [unassignedRouter.id, { role: 'router', subordinates: [] }],
      [brandString<SessionId>('empty-cap-router'), {
        role: 'router',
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
        leader: { sessionId: brandString<SessionId>('leader'), role: 'router', label: 'Router' },
        subordinates: [],
      }],
      [brandString<SessionId>('plain'), undefined],
    ])
    bare.provide('agentTeamRoles', {
      roleTeamOf: (agent: Agent) => teams.get(agent.id),
    } as never)

    expect(hasRoleTeamChannel(bare, unassignedRouter)).toBe(false)
    expect(hasRoleTeamChannel(bare, fakeAgent('empty-cap-router'))).toBe(true)
    expect(isRoleTeamSession(bare, developer)).toBe(true)

    const routerNone = renderContextSnapshot(await bare.systemPrompt.assemble({ agent: unassignedRouter }))
    expect(routerNone).toContain('No subagents are currently attached')
    const routerWithChild = renderContextSnapshot(await bare.systemPrompt.assemble({ agent: fakeAgent('empty-cap-router') }))
    expect(routerWithChild).toContain('Current attached subagents')
    expect(routerWithChild).not.toContain('capabilities:')
    const developerNoLeader = renderContextSnapshot(await bare.systemPrompt.assemble({ agent: developer }))
    expect(developerNoLeader).toContain('No main agent is attached')
    const developerNoCap = renderContextSnapshot(await bare.systemPrompt.assemble({ agent: fakeAgent('no-cap-developer') }))
    expect(developerNoCap).toContain('Your main agent: "Router"')
    expect(developerNoCap).not.toContain('capabilities:')
    expect(renderContextSnapshot(await bare.systemPrompt.assemble({ agent: fakeAgent('plain') }))).toBe('')
  })

  it('validates direct role tool calls without an Agent or role service', async () => {
    const bare = new Context()
    contexts.push(bare)
    const registry = new AgentToolRegistry()
    registerRoleTeamTools(bare, registry)
    const list = registry.get('team_list_role_sessions')
    const send = registry.get('team_send_message')
    if (list === undefined || send === undefined) throw new Error('expected role tools to register')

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

    const roles = {
      listRoleSessions: vi.fn(async () => [
        { sessionId: brandString<SessionId>('listed-a'), role: 'developer', label: 'A' },
        {
          sessionId: brandString<SessionId>('listed-b'),
          role: 'tester',
          label: 'B',
          capabilities: 'Runs integration tests.',
          leaderId: brandString<SessionId>('listed-router'),
        },
      ]),
      sendMessage: vi.fn(async () => 'message-id'),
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
          leader_session_id: 'listed-router',
        },
      ],
    })
    await expect(send.execute({ message: 'hello' }, { agent: caller, signal } as never))
      .resolves.toEqual({ message_id: 'message-id' })
    expect(roles.sendMessage).toHaveBeenCalledWith(
      caller,
      undefined,
      [{ type: 'text', text: 'hello' }],
      { signal },
    )
  })
})
