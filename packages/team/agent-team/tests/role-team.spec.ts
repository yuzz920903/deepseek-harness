import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import AgentDefaultModelConfig from '@deepseek-ai/dsh-agent-default-model'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, type ContentBlock } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { SessionQueryError, type SessionObservation } from '@deepseek-ai/dsh-session-query'
import SessionTitleService from '@deepseek-ai/dsh-session-title'
import SubagentService from '@deepseek-ai/dsh-subagent'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import {
  MockAdapter,
  textResponse,
} from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import TeamService, {
  AgentTeamRoleService,
  TeamTaskId,
} from '../src/index.ts'
import { agentTeamRoleDomainSpec } from '../src/role-team.ts'
import { agentTeamPositionOfRole, agentTeamRoleOfPreset } from '../src/role.ts'
import { TestSessionQuery } from './test-session-query.ts'

const DEFAULT_PRESETS = [
  { id: 'agent-team-coordinator', description: 'Routes and delegates work.' },
  { id: 'agent-team-developer', description: '  Writes code and unit tests.  ' },
  { id: 'agent-team-tester', description: '   ' },
  { id: 'standard', description: 'Standard coding agent.' },
] as const

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function setup(
  script: ConstructorParameters<typeof MockAdapter>[0] = [],
  pool = new MemoryMediaPool(),
  options: { readonly workspaceRegistry?: boolean; readonly root?: string } = {},
) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'dsh-role-team-'))
  if (options.root === undefined) roots.push(root)
  await ctx.plugin(JsonlSessionPersistence, { root })
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(SubagentService)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  if (options.workspaceRegistry === true) await ctx.plugin(WorkspaceRegistry)
  const teamFiber = await ctx.plugin(TeamService)
  await vi.waitFor(() => { expect(ctx.get('agentTeamRoles')).toBeDefined() })
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  return { ctx, adapter, pool, root, teamFiber }
}

async function mountPresets(
  ctx: Context,
  definitions: readonly { readonly id: string; readonly description?: string }[] = DEFAULT_PRESETS,
): Promise<void> {
  if (ctx.get('loader') === undefined) {
    ctx.provide('loader', { await: async () => {} } as never)
  }
  await ctx.plugin(AgentPresets, { default: definitions[0]?.id ?? 'standard' })
  for (const definition of definitions) {
    await ctx.agentPresets.register({ ...definition, plugins: [] })
  }
}

async function mountTitles(ctx: Context): Promise<void> {
  await ctx.plugin(SessionTitleService, { fallbackMaxWords: 8, fallbackMaxBytes: 64, maxTitleBytes: 256 })
}

async function createAgentHandle(
  ctx: Context,
  id: string,
  preset: string | undefined,
  options: AgentOptions = { provider: 'mock', model: 'mock' },
  meta: {
    readonly origin?: SessionHeader['origin']
    readonly withCwd?: boolean
    readonly composedPreset?: string
  } = {},
) {
  const settings = ctx.get('agentPresets')
  const mountedPreset = meta.composedPreset ?? preset
  return await ctx.agents.create({
    sessionId: brandString<SessionId>(id),
    agentOptions: options,
    meta: {
      ...(preset === undefined ? {} : { agentPreset: preset }),
      ...(meta.withCwd === false ? {} : { cwd: process.cwd() }),
      ...(meta.origin === undefined ? {} : { origin: meta.origin }),
    },
    ...(settings === undefined || mountedPreset === undefined
      ? {}
      : {
        setup: async (agentCtx: Context) => { await settings.mount(agentCtx, mountedPreset) },
      }),
  })
}

async function createAgent(
  ctx: Context,
  id: string,
  preset: string | undefined,
  options: AgentOptions = { provider: 'mock', model: 'mock' },
  meta: {
    readonly origin?: SessionHeader['origin']
    readonly withCwd?: boolean
    readonly composedPreset?: string
  } = {},
): Promise<Agent> {
  return (await createAgentHandle(ctx, id, preset, options, meta)).agent
}

function seedAssignments(
  pool: MemoryMediaPool,
  records: Readonly<Record<string, {
    readonly leaderId: string
    readonly childRole: string
    readonly childLabel: string
    readonly childCapabilities: string
    readonly leaderLabel: string
    readonly leaderCapabilities: string
    readonly attachedAt: number
  }>>,
): void {
  pool.media.set(agentTeamRoleDomainSpec.name, {
    tables: new Map([['assignments', new Map(Object.entries(records))]]),
    global: null,
  })
}

async function waitForAgentMessage(agent: Agent, text: string): Promise<void> {
  await vi.waitFor(() => {
    const delivered = agent.session.snapshotEvents().some(event =>
      event.type === 'user/message'
      && event.data.source.kind === 'agent-message'
      && event.data.content.some(block => block.type === 'text' && block.text.includes(text)))
    expect(delivered).toBe(true)
  }, { timeout: 5_000 })
}

function agentMessages(agent: Agent, senderId?: SessionId): string[] {
  return agent.session.snapshotEvents().flatMap((event) => {
    if (event.type !== 'user/message' || event.data.source.kind !== 'agent-message') return []
    if (senderId !== undefined && event.data.source.senderSessionId !== senderId) return []
    return event.data.content.flatMap(block => block.type === 'text' ? [block.text] : [])
  })
}

function registerModel(
  ctx: Context,
  provider: string,
  script: ConstructorParameters<typeof MockAdapter>[0],
): MockAdapter {
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter([provider], adapter)
  return adapter
}

/** Materialize a session's lazy persistence log without assigning it a title. */
function materializeSession(agent: Agent): void {
  agent.session.append('turn/start', { turn: 1 })
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
}

function streamOf(text: string) {
  return [{ type: 'text-chunks' as const, time0: 1, index: 0, dt: [], texts: [text] }]
}

function assistant(content: readonly ContentBlock[]) {
  return createAssistantMessage({ content, source: { provider: 'mock', model: 'mock' } })
}

function fakeObservation(
  id: string,
  headerPreset: string | undefined,
  projections: { readonly agentPreset?: string | null } | undefined,
): SessionObservation {
  return {
    source: 'prepared',
    header: {
      version: SESSION_FORMAT_VERSION,
      id: brandString<SessionId>(id),
      createdAt: 0,
      isSeeded: false,
      cwd: process.cwd(),
      ...(headerPreset === undefined ? {} : { agentPreset: headerPreset }),
    },
    inheritedEventCount: 0,
    events: [],
    cursor: 0,
    ...(projections === undefined ? {} : { projections: { values: projections } }),
    data: {},
    retain: () => fakeObservation(id, headerPreset, projections),
    readEvents: async () => [],
    [Symbol.dispose]: () => {},
  } as never
}

describe('coordinator-led Agent Team roles', () => {
  it('classifies the coordinator as leader, accepts legacy router ids, and keeps other roles subordinate', () => {
    expect(agentTeamRoleOfPreset('agent-team-coordinator')).toBe('coordinator')
    expect(agentTeamRoleOfPreset('agent-team-router')).toBe('coordinator')
    expect(agentTeamRoleOfPreset('AT-coordinator')).toBe('coordinator')
    expect(agentTeamRoleOfPreset('AT-router')).toBe('coordinator')
    expect(agentTeamRoleOfPreset('AT-developer')).toBe('developer')
    expect(agentTeamRoleOfPreset('standard')).toBeUndefined()
    expect(agentTeamRoleOfPreset('AT-')).toBeUndefined()
    expect(agentTeamPositionOfRole('coordinator')).toBe('leader')
    expect(agentTeamPositionOfRole('router')).toBe('leader')
    expect(agentTeamPositionOfRole('developer')).toBe('subordinate')
    expect(agentTeamPositionOfRole('tester')).toBe('subordinate')
  })

  it('accepts AT-prefixed role preset identifiers for coordinator-led associations', async () => {
    const { ctx } = await setup()
    const coordinator = await createAgent(ctx, 'at-prefix-coordinator', 'AT-coordinator')
    const developer = await createAgent(ctx, 'at-prefix-developer', 'AT-developer')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    expect(ctx.agentTeamRoles.roleTeamOf(coordinator)?.subordinates).toEqual([
      expect.objectContaining({ sessionId: developer.id, role: 'developer' }),
    ])
  })

  it('associates non-coordinator roles with coordinators and exposes both sides of the relationship', async () => {
    const { ctx } = await setup()
    const coordinator = await createAgent(ctx, 'coordinator-role', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'developer-role', 'agent-team-developer')
    const tester = await createAgent(ctx, 'tester-role', 'agent-team-tester')

    const assigned = await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, tester.id)

    expect(assigned).toMatchObject({
      leaderId: coordinator.id,
      childId: developer.id,
      leaderRole: 'coordinator',
      childRole: 'developer',
    })
    expect(assigned.childCapabilities).toContain('code')
    const coordinatorTeam = ctx.agentTeamRoles.roleTeamOf(coordinator)
    expect(coordinatorTeam).toMatchObject({
      role: 'coordinator',
      subordinates: [
        { sessionId: developer.id, role: 'developer' },
        { sessionId: tester.id, role: 'tester' },
      ],
    })
    expect(coordinatorTeam?.subordinates[0]?.capabilities).toContain('code')
    expect(coordinatorTeam?.subordinates[1]?.capabilities).toContain('deployment')
    expect(ctx.agentTeamRoles.roleTeamOf(developer)).toMatchObject({
      role: 'developer',
      leader: { sessionId: coordinator.id, role: 'coordinator' },
      subordinates: [],
    })
  })

  it('lets only a coordinator lead and rejects coordinator children, self-association, and missing sessions', async () => {
    const { ctx } = await setup()
    const coordinator = await createAgent(ctx, 'coordinator-role-invalid', 'agent-team-coordinator')
    const otherCoordinator = await createAgent(ctx, 'coordinator-other-invalid', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'developer-role-invalid', 'agent-team-developer')
    const tester = await createAgent(ctx, 'tester-role-invalid', 'agent-team-tester')

    await expect(ctx.agentTeamRoles.assignSubordinate(developer.id, tester.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_LEADER_NOT_ROUTER' })
    await expect(ctx.agentTeamRoles.assignSubordinate(coordinator.id, otherCoordinator.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_CHILD_NOT_ELIGIBLE' })
    await expect(ctx.agentTeamRoles.assignSubordinate(coordinator.id, coordinator.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_SELF' })
    await expect(ctx.agentTeamRoles.assignSubordinate(coordinator.id, brandString<SessionId>('missing')))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_SESSION_NOT_FOUND' })
    await expect(ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id))
      .resolves.toMatchObject({ childId: developer.id })
  })

  it('reassigns and detaches a subordinate and updates both coordinators', async () => {
    const { ctx } = await setup()
    const first = await createAgent(ctx, 'coordinator-first', 'agent-team-coordinator')
    const second = await createAgent(ctx, 'coordinator-second', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'developer-move', 'agent-team-developer')

    await ctx.agentTeamRoles.assignSubordinate(first.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(second.id, developer.id)

    expect(ctx.agentTeamRoles.roleTeamOf(first)?.subordinates).toEqual([])
    expect(ctx.agentTeamRoles.roleTeamOf(second)?.subordinates).toEqual([
      expect.objectContaining({ sessionId: developer.id, role: 'developer' }),
    ])
    expect(ctx.agentTeamRoles.roleTeamOf(developer)?.leader?.sessionId).toBe(second.id)

    await ctx.agentTeamRoles.unassignSubordinate(developer.id)
    expect(ctx.agentTeamRoles.roleTeamOf(second)?.subordinates).toEqual([])
    expect(ctx.agentTeamRoles.roleTeamOf(developer)?.leader).toBeUndefined()
  })

  it('persists assignments across service restarts', async () => {
    const pool = new MemoryMediaPool()
    const first = await setup([], pool)
    const coordinator = await createAgent(first.ctx, 'coordinator-persist', 'agent-team-coordinator')
    const developer = await createAgent(first.ctx, 'developer-persist', 'agent-team-developer')
    await first.ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    contexts.splice(contexts.indexOf(first.ctx), 1)
    await first.ctx.fiber.dispose()

    const second = await setup([], pool)
    expect(await second.ctx.agentTeamRoles.listAssignments()).toEqual([
      expect.objectContaining({
        leaderId: coordinator.id,
        childId: developer.id,
        childRole: 'developer',
      }),
    ])
  })

  it('delivers coordinator messages to subordinates and subordinate replies to the coordinator', async () => {
    const { ctx } = await setup()
    const coordinatorAdapter = new MockAdapter([textResponse('coordinator acknowledged')])
    const developerAdapter = new MockAdapter([textResponse('implemented the task')])
    ctx.llm.registerAdapter(['coordinator-model'], coordinatorAdapter)
    ctx.llm.registerAdapter(['developer-model'], developerAdapter)
    const coordinator = await createAgent(ctx, 'coordinator-message', 'agent-team-coordinator', {
      provider: 'coordinator-model',
      model: 'coordinator-model',
    })
    const developer = await createAgent(ctx, 'developer-message', 'agent-team-developer', {
      provider: 'developer-model',
      model: 'developer-model',
    })
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)

    const accepted = await ctx.agentTeamRoles.sendMessage(
      coordinator,
      developer.id,
      [{ type: 'text', text: 'Implement the feature.' }],
      { signal: new AbortController().signal },
    )
    expect(typeof accepted).toBe('string')

    await vi.waitFor(() => {
      const delivered = coordinator.session.snapshotEvents().some((event) => {
        if (event.type !== 'user/message' || event.data.source.kind !== 'agent-message') return false
        return event.data.source.senderSessionId === developer.id
          && event.data.content.some(block => block.type === 'text' && block.text.includes('implemented the task'))
      })
      expect(delivered).toBe(true)
    }, { timeout: 5_000 })
    expect(developer.session.snapshotEvents().some(event =>
      event.type === 'user/message'
      && event.data.source.kind === 'agent-message'
      && event.data.source.senderSessionId === coordinator.id)).toBe(true)
  })

  it('lists other ordinary role sessions for every role member', async () => {
    const { ctx } = await setup()
    const coordinator = await createAgent(ctx, 'directory-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'directory-developer', 'agent-team-developer')
    const tester = await createAgent(ctx, 'directory-tester', 'agent-team-tester')
    const analyst = await createAgent(ctx, 'directory-analyst', 'agent-team-analyst')
    const plain = await createAgent(ctx, 'directory-plain', 'standard')

    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)

    const fromCoordinator = await ctx.agentTeamRoles.listRoleSessions(coordinator)
    expect(fromCoordinator.map(member => member.sessionId)).toEqual([analyst.id, developer.id, tester.id])
    expect(fromCoordinator.find(member => member.sessionId === developer.id)).toMatchObject({
      role: 'developer',
      leaderId: coordinator.id,
    })
    expect(fromCoordinator.find(member => member.sessionId === developer.id)?.capabilities).toContain('code')
    expect(fromCoordinator.find(member => member.sessionId === analyst.id)).toMatchObject({
      role: 'analyst',
      capabilities: 'Agent Team role: analyst.',
    })
    expect(fromCoordinator.some(member => member.sessionId === plain.id)).toBe(false)

    const fromTester = await ctx.agentTeamRoles.listRoleSessions(tester)
    expect(fromTester.find(member => member.sessionId === coordinator.id)).toMatchObject({
      role: 'coordinator',
    })
    expect(fromTester.find(member => member.sessionId === coordinator.id)?.capabilities).toContain('dispatches')
    await expect(ctx.agentTeamRoles.listRoleSessions(plain))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_NOT_MEMBER' })
  })

  it('rejects messages across unrelated role teams', async () => {
    const { ctx } = await setup()
    const first = await createAgent(ctx, 'coordinator-team-a', 'agent-team-coordinator')
    const second = await createAgent(ctx, 'coordinator-team-b', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'developer-team-a', 'agent-team-developer')
    const tester = await createAgent(ctx, 'tester-team-b', 'agent-team-tester')
    await ctx.agentTeamRoles.assignSubordinate(first.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(second.id, tester.id)

    const signal = new AbortController().signal
    await expect(ctx.agentTeamRoles.sendMessage(
      first, tester.id, [{ type: 'text', text: 'cross-team' }], { signal },
    )).rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_NOT_SUBORDINATE' })
    await expect(ctx.agentTeamRoles.sendMessage(
      developer, second.id, [{ type: 'text', text: 'cross-team' }], { signal },
    )).rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_NOT_LEADER' })
  })

  it('rejects sessions using a non-role preset as subordinates', async () => {
    const { ctx } = await setup()
    const coordinator = await createAgent(ctx, 'coordinator-report', 'agent-team-coordinator', { provider: 'mock', model: 'mock' })
    const plain = await createAgent(ctx, 'plain-session', 'standard', { provider: 'mock', model: 'mock' })
    await expect(ctx.agentTeamRoles.assignSubordinate(coordinator.id, plain.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_CHILD_NOT_MEMBER' })
  })

  it('lists live and cold role sessions with titles, capabilities, and fallback labels', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    await mountTitles(ctx)
    const coordinatorB = await createAgent(ctx, 'coordinator-b', 'agent-team-coordinator')
    const coordinatorA = await createAgent(ctx, 'coordinator-a', 'agent-team-coordinator')
    const coordinatorD = await createAgent(ctx, 'coordinator-d', 'agent-team-coordinator')
    const coordinatorC = await createAgentHandle(ctx, 'coordinator-c', 'agent-team-coordinator')
    const developerB = await createAgent(ctx, 'developer-b', 'agent-team-developer')
    const developerA = await createAgent(ctx, 'developer-a', 'agent-team-developer')
    const coldDeveloper = await createAgentHandle(ctx, 'cold-developer', 'agent-team-developer')
    const tester = await createAgent(ctx, 'tester-a', 'agent-team-tester')
    const plain = await createAgent(ctx, 'plain-live', 'standard')
    const coldPlain = await createAgentHandle(ctx, 'plain-cold', 'standard')
    const subagent = await createAgent(ctx, 'subagent-dev', 'agent-team-developer', undefined, { origin: 'subagent' })
    const side = await createAgent(ctx, 'side-tester', 'agent-team-tester', undefined, { origin: 'side' })
    ctx.sessionTitle.rename(coordinatorA.session, 'Same Coordinator')
    ctx.sessionTitle.rename(coordinatorB.session, 'Same Coordinator')
    ctx.sessionTitle.rename(coordinatorD.session, 'Same Coordinator')
    ctx.sessionTitle.rename(developerA.session, 'Beta')
    ctx.sessionTitle.rename(developerB.session, 'Alpha')
    materializeSession(coordinatorC.agent)
    materializeSession(coldDeveloper.agent)
    materializeSession(coldPlain.agent)
    await coldDeveloper.dispose()
    await coldPlain.dispose()

    await ctx.agentTeamRoles.assignSubordinate(coordinatorA.id, developerA.id)
    await ctx.agentTeamRoles.assignSubordinate(coordinatorB.id, developerB.id)
    await ctx.agentTeamRoles.assignSubordinate(coordinatorC.agent.id, coldDeveloper.agent.id)
    await coordinatorC.dispose()

    const members = await ctx.agentTeamRoles.listRoleSessions(coordinatorA, new AbortController().signal)
    expect(members.map(member => [member.sessionId, member.label, member.role])).toEqual([
      ['coordinator-b', 'Same Coordinator', 'coordinator'],
      ['coordinator-d', 'Same Coordinator', 'coordinator'],
      ['coordinator-c', 'coordinator-c', 'coordinator'],
      ['developer-b', 'Alpha', 'developer'],
      ['developer-a', 'Beta', 'developer'],
      ['cold-developer', 'cold-developer', 'developer'],
      ['tester-a', 'tester-a', 'tester'],
    ])
    expect(members.find(member => member.sessionId === coordinatorB.id)?.capabilities)
      .toBe('Routes and delegates work.')
    expect(members.find(member => member.sessionId === developerB.id)?.capabilities)
      .toBe('Writes code and unit tests.')
    expect(members.find(member => member.sessionId === tester.id)?.capabilities)
      .toContain('Handles deployment')
    expect(members.find(member => member.sessionId === developerB.id)?.leaderId).toBe(coordinatorB.id)
    expect(members.find(member => member.sessionId === 'cold-developer')?.leaderId).toBe(coordinatorC.agent.id)
    expect(members.some(member =>
      member.sessionId === plain.id
      || member.sessionId === subagent.id
      || member.sessionId === side.id
      || member.sessionId === 'plain-cold')).toBe(false)
  })

  it('omits empty capability snapshots and sorts associations by attachment time and child id', async () => {
    const pool = new MemoryMediaPool()
    seedAssignments(pool, {
      'ghost-b': {
        leaderId: 'seed-coordinator',
        childRole: 'developer',
        childLabel: 'Ghost B',
        childCapabilities: '',
        leaderLabel: 'Seed Coordinator',
        leaderCapabilities: '',
        attachedAt: 10,
      },
      'ghost-a': {
        leaderId: 'seed-coordinator',
        childRole: 'tester',
        childLabel: 'Ghost A',
        childCapabilities: '',
        leaderLabel: 'Seed Coordinator',
        leaderCapabilities: '',
        attachedAt: 10,
      },
    })
    const { ctx } = await setup([], pool)
    const coordinator = await createAgent(ctx, 'seed-coordinator', 'agent-team-coordinator')
    expect(await ctx.agentTeamRoles.listAssignments()).toEqual([
      {
        leaderId: 'seed-coordinator',
        childId: 'ghost-a',
        leaderRole: 'coordinator',
        leaderLabel: 'Seed Coordinator',
        childRole: 'tester',
        childLabel: 'Ghost A',
        attachedAt: 10,
      },
      {
        leaderId: 'seed-coordinator',
        childId: 'ghost-b',
        leaderRole: 'coordinator',
        leaderLabel: 'Seed Coordinator',
        childRole: 'developer',
        childLabel: 'Ghost B',
        attachedAt: 10,
      },
    ])
    expect(ctx.agentTeamRoles.roleTeamOf(coordinator)?.subordinates).toEqual([
      { sessionId: 'ghost-a', role: 'tester', label: 'Ghost A' },
      { sessionId: 'ghost-b', role: 'developer', label: 'Ghost B' },
    ])
  })

  it('removes archived role links, excludes archived sessions, and does not restore links on unarchive', async () => {
    const { ctx } = await setup([], new MemoryMediaPool(), { workspaceRegistry: true })
    const coordinator = await createAgent(ctx, 'archive-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'archive-developer', 'agent-team-developer')
    const tester = await createAgent(ctx, 'archive-tester', 'agent-team-tester')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, tester.id)
    const changes: [SessionId, SessionId | undefined][] = []
    const off = ctx.on('agent-team/roles-changed', (childId, leaderId) => {
      changes.push([childId, leaderId])
    })

    await ctx.workspaceRegistry.archiveSession(developer.id)
    expect(ctx.agentTeamRoles.roleTeamOf(coordinator)?.subordinates.map(member => member.sessionId))
      .toEqual([tester.id])
    expect(changes).toContainEqual([developer.id, undefined])
    await vi.waitFor(async () => {
      expect((await ctx.agentTeamRoles.listAssignments()).map(item => item.childId)).toEqual([tester.id])
    })
    expect((await ctx.agentTeamRoles.listRoleSessions(coordinator)).map(member => member.sessionId))
      .not.toContain(developer.id)
    await expect(ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_SESSION_NOT_ELIGIBLE' })
    await expect(ctx.agentTeamRoles.sendMessage(
      coordinator,
      developer.id,
      [{ type: 'text', text: 'stale task' }],
      { signal: new AbortController().signal },
    )).rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_UNAVAILABLE' })

    await ctx.workspaceRegistry.unarchiveSession(developer.id)
    expect(ctx.agentTeamRoles.roleTeamOf(coordinator)?.subordinates.map(member => member.sessionId))
      .toEqual([tester.id])
    expect(await ctx.agentTeamRoles.listAssignments()).toHaveLength(1)

    await ctx.workspaceRegistry.archiveSession(coordinator.id)
    expect(ctx.agentTeamRoles.roleTeamOf(tester)).toMatchObject({ role: 'tester', subordinates: [] })
    expect(ctx.agentTeamRoles.roleTeamOf(tester)?.leader).toBeUndefined()
    await vi.waitFor(async () => {
      expect(await ctx.agentTeamRoles.listAssignments()).toEqual([])
    })
    expect((await ctx.agentTeamRoles.listRoleSessions(tester)).map(member => member.sessionId))
      .not.toContain(coordinator.id)
    off()
  })

  it('keeps role links and discovery inside one Workspace and restores them when Sessions return', async () => {
    const { ctx, root } = await setup([], new MemoryMediaPool(), { workspaceRegistry: true })
    const pathA = join(root, 'workspace-a')
    const pathB = join(root, 'workspace-b')
    mkdirSync(pathA)
    mkdirSync(pathB)
    const workspaceA = await ctx.workspaceRegistry.create(pathA)
    const workspaceB = await ctx.workspaceRegistry.create(pathB)
    const coordinatorA = await createAgent(ctx, 'workspace-coordinator-a', 'agent-team-coordinator')
    const developerA = await createAgent(ctx, 'workspace-developer-a', 'agent-team-developer')
    const coordinatorB = await createAgent(ctx, 'workspace-coordinator-b', 'agent-team-coordinator')
    const developerB = await createAgent(ctx, 'workspace-developer-b', 'agent-team-developer')
    const unmatched = await createAgent(ctx, 'workspace-unmatched', 'agent-team-developer')

    for (const sessionId of [coordinatorA.id, developerA.id]) await workspaceA.attachSession(sessionId)
    for (const sessionId of [coordinatorB.id, developerB.id]) await workspaceB.attachSession(sessionId)

    await ctx.agentTeamRoles.assignSubordinate(coordinatorA.id, developerA.id)
    await expect(ctx.agentTeamRoles.assignSubordinate(coordinatorA.id, developerB.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_WORKSPACE_MISMATCH' })
    await expect(ctx.agentTeamRoles.assignSubordinate(coordinatorA.id, unmatched.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_WORKSPACE_MISMATCH' })
    expect(ctx.agentTeamRoles.roleTeamOf(coordinatorA)?.subordinates.map(member => member.sessionId))
      .toEqual([developerA.id])
    expect(ctx.agentTeamRoles.roleTeamOf(developerA)?.leader?.sessionId).toBe(coordinatorA.id)
    expect((await ctx.agentTeamRoles.listRoleSessions(coordinatorA)).map(member => member.sessionId))
      .toEqual([developerA.id])

    await workspaceA.detachSession(developerA.id)
    await workspaceB.attachSession(developerA.id)
    expect(ctx.agentTeamRoles.roleTeamOf(coordinatorA)?.subordinates).toEqual([])
    expect(ctx.agentTeamRoles.roleTeamOf(developerA)?.leader).toBeUndefined()
    expect((await ctx.agentTeamRoles.listRoleSessions(coordinatorA)).map(member => member.sessionId))
      .toEqual([])
    expect((await ctx.agentTeamRoles.listRoleSessions(developerA)).map(member => member.sessionId))
      .not.toContain(coordinatorA.id)
    await expect(ctx.agentTeamRoles.assignSubordinate(coordinatorA.id, developerA.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_WORKSPACE_MISMATCH' })

    await workspaceB.detachSession(developerA.id)
    await workspaceA.attachSession(developerA.id)
    expect(ctx.agentTeamRoles.roleTeamOf(coordinatorA)?.subordinates.map(member => member.sessionId))
      .toEqual([developerA.id])
    expect(ctx.agentTeamRoles.roleTeamOf(developerA)?.leader?.sessionId).toBe(coordinatorA.id)
  })

  it('hides stored archived links before background cleanup runs', async () => {
    const pool = new MemoryMediaPool()
    seedAssignments(pool, {
      'archived-child': {
        leaderId: 'seed-coordinator',
        childRole: 'developer',
        childLabel: 'Archived Child',
        childCapabilities: '',
        leaderLabel: 'Seed Coordinator',
        leaderCapabilities: '',
        attachedAt: 1,
      },
      'archived-coordinator-child': {
        leaderId: 'archived-coordinator',
        childRole: 'tester',
        childLabel: 'Archived Coordinator Child',
        childCapabilities: '',
        leaderLabel: 'Archived Coordinator',
        leaderCapabilities: '',
        attachedAt: 2,
      },
      'active-child': {
        leaderId: 'seed-coordinator',
        childRole: 'tester',
        childLabel: 'Active Child',
        childCapabilities: '',
        leaderLabel: 'Seed Coordinator',
        leaderCapabilities: '',
        attachedAt: 3,
      },
    })
    const { ctx } = await setup([], pool)
    ctx.provide('workspaceRegistry', {
      archivedSessionIds: [
        brandString<SessionId>('archived-child'),
        brandString<SessionId>('archived-coordinator'),
      ],
      resolveBySession: () => undefined,
    } as never)
    const coordinator = await createAgent(ctx, 'seed-coordinator', 'agent-team-coordinator')

    expect(ctx.agentTeamRoles.roleTeamOf(coordinator)?.subordinates.map(member => member.sessionId))
      .toEqual(['active-child'])
    expect((await ctx.agentTeamRoles.listAssignments()).map(item => item.childId))
      .toEqual(['active-child'])
  })

  it('refreshes stored metadata when the same subordinate changes role, label, or capabilities', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    await mountTitles(ctx)
    const coordinator = await createAgent(ctx, 'update-coordinator', 'agent-team-coordinator')
    const child = await createAgent(ctx, 'update-child', 'agent-team-developer')
    ctx.sessionTitle.rename(coordinator.session, 'Coordinator One')
    ctx.sessionTitle.rename(child.session, 'Child One')
    const first = await ctx.agentTeamRoles.assignSubordinate(coordinator.id, child.id)
    expect(await ctx.agentTeamRoles.assignSubordinate(coordinator.id, child.id)).toEqual(first)

    ctx.sessionTitle.rename(coordinator.session, 'Coordinator Two')
    ctx.sessionTitle.rename(child.session, 'Child Two')
    await ctx.agentPresets.select(child, 'agent-team-tester')
    const updated = await ctx.agentTeamRoles.assignSubordinate(coordinator.id, child.id)
    expect(updated).toMatchObject({
      leaderLabel: 'Coordinator Two',
      childLabel: 'Child Two',
      childRole: 'tester',
      attachedAt: first.attachedAt,
    })
    expect(updated.childCapabilities).toContain('Handles deployment')
  })

  it('filters ineligible sessions and stale live role changes from relationships and discovery', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    const coordinator = await createAgent(ctx, 'edge-coordinator', 'agent-team-coordinator')
    const otherCoordinator = await createAgent(ctx, 'edge-other-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'edge-developer', 'agent-team-developer')
    const promoted = await createAgent(ctx, 'edge-promoted', 'agent-team-tester')
    const subagent = await createAgent(ctx, 'edge-subagent', 'agent-team-developer', undefined, { origin: 'subagent' })
    const side = await createAgent(ctx, 'edge-side', 'agent-team-tester', undefined, { origin: 'side' })

    await expect(ctx.agentTeamRoles.assignSubordinate(coordinator.id, subagent.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_SESSION_NOT_ELIGIBLE' })
    await expect(ctx.agentTeamRoles.assignSubordinate(side.id, developer.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_SESSION_NOT_ELIGIBLE' })
    expect(ctx.agentTeamRoles.roleTeamOf(subagent)).toBeUndefined()
    expect(ctx.agentTeamRoles.roleTeamOf(side)).toBeUndefined()
    const directory = await ctx.agentTeamRoles.listRoleSessions(coordinator)
    expect(directory.some(member => member.sessionId === subagent.id || member.sessionId === side.id)).toBe(false)

    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, promoted.id)
    const coldChild = await createAgentHandle(ctx, 'edge-cold-child', 'agent-team-developer')
    const coldLeader = await createAgentHandle(ctx, 'edge-cold-leader', 'agent-team-coordinator')
    const coldSubordinate = await createAgent(ctx, 'edge-cold-subordinate', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, coldChild.agent.id)
    await ctx.agentTeamRoles.assignSubordinate(coldLeader.agent.id, coldSubordinate.id)
    await coldChild.dispose()
    await coldLeader.dispose()

    await ctx.agentPresets.select(developer, 'standard')
    await ctx.agentPresets.select(promoted, 'agent-team-coordinator')
    await ctx.agentPresets.select(otherCoordinator, 'standard')

    expect(ctx.agentTeamRoles.roleTeamOf(coordinator)?.subordinates.map(member => member.sessionId))
      .toEqual([coldChild.agent.id])
    expect(ctx.agentTeamRoles.roleTeamOf(developer)).toBeUndefined()
    expect(ctx.agentTeamRoles.roleTeamOf(promoted)?.role).toBe('coordinator')
    expect(ctx.agentTeamRoles.roleTeamOf(coldSubordinate)?.leader?.sessionId).toBe(coldLeader.agent.id)
    expect(ctx.agentTeamRoles.roleTeamOf(otherCoordinator)).toBeUndefined()
  })

  it('wraps storage failures, tolerates observer errors, and rejects calls after service disposal', async () => {
    const pool = new MemoryMediaPool()
    const { ctx, teamFiber } = await setup([], pool)
    const coordinator = await createAgent(ctx, 'storage-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'storage-developer', 'agent-team-developer')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const off = ctx.on('agent-team/roles-changed', () => { throw new Error('observer failed') })

    pool.failNextWrites = 1
    await expect(ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_STORAGE_FAILED' })
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('observer failed'))
    off()

    pool.failNextWrites = 1
    await expect(ctx.agentTeamRoles.unassignSubordinate(developer.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_STORAGE_FAILED' })
    await ctx.agentTeamRoles.unassignSubordinate(developer.id)
    await expect(ctx.agentTeamRoles.unassignSubordinate(developer.id)).resolves.toBeUndefined()

    const roles = ctx.agentTeamRoles
    await teamFiber.dispose()
    expect(roles.roleTeamOf(coordinator)).toBeUndefined()
    expect(() => roles.listAssignments()).toThrow('Agent Team role storage is unavailable')
    await expect(roles.assignSubordinate(coordinator.id, developer.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_STORAGE_UNAVAILABLE' })
    await expect(roles.unassignSubordinate(developer.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_STORAGE_UNAVAILABLE' })
  })

  it('closes a storage domain that finishes opening after service disposal', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    const pending = Promise.withResolvers<unknown>()
    const open = vi.fn(() => pending.promise)
    ctx.provide('sessionQuery', {} as never)
    ctx.provide('storageDomain', { open } as never)
    const fiber = ctx.plugin(AgentTeamRoleService)
    await vi.waitFor(() => { expect(open).toHaveBeenCalledOnce() })

    const domain = {
      table: vi.fn(() => ({})),
      close: vi.fn(async () => {}),
    }
    const disposing = fiber.dispose()
    pending.resolve(domain)
    await disposing
    expect(domain.table).toHaveBeenCalledExactlyOnceWith('assignments')
    expect(domain.close).toHaveBeenCalledOnce()
  })

  it('validates message content, caller liveness, membership, and direct targets', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    const coordinator = await createAgent(ctx, 'message-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'message-developer', 'agent-team-developer')
    const plain = await createAgent(ctx, 'message-plain', 'standard')
    const stale = await createAgentHandle(ctx, 'message-stale', 'agent-team-developer')
    await stale.dispose()
    const signal = new AbortController().signal
    const content = [{ type: 'text' as const, text: 'hello' }]

    const aborted = new AbortController()
    aborted.abort(new Error('aborted send'))
    await expect(ctx.agentTeamRoles.sendMessage(coordinator, developer.id, content, { signal: aborted.signal }))
      .rejects.toThrow('aborted send')
    await expect(ctx.agentTeamRoles.sendMessage(stale.agent, undefined, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_UNAUTHORIZED' })
    await expect(ctx.agentTeamRoles.sendMessage(coordinator, developer.id, [
      { type: 'reasoning', text: 'thinking' },
      { type: 'text', text: '   ' },
    ], { signal })).rejects.toMatchObject({ code: 'TEAM_ROLE_INVALID_MESSAGE' })
    await expect(ctx.agentTeamRoles.sendMessage(plain, undefined, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_NOT_MEMBER' })
    await expect(ctx.agentTeamRoles.sendMessage(coordinator, undefined, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_REQUIRED' })
    await expect(ctx.agentTeamRoles.sendMessage(coordinator, developer.id, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_NOT_SUBORDINATE' })
    await expect(ctx.agentTeamRoles.sendMessage(developer, undefined, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_NO_LEADER' })

    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    await ctx.agentPresets.select(coordinator, 'standard')
    await expect(ctx.agentTeamRoles.sendMessage(developer, undefined, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_NO_LEADER' })
  })

  it('sends subordinate messages to the coordinator and suppresses duplicate completion reports', async () => {
    const { ctx } = await setup()
    registerModel(ctx, 'dedupe-coordinator-model', Array.from({ length: 4 }, () => textResponse('ack')))
    const coordinator = await createAgent(ctx, 'dedupe-coordinator', 'agent-team-coordinator', {
      provider: 'dedupe-coordinator-model',
      model: 'dedupe-coordinator-model',
    })
    const developer = await createAgent(ctx, 'dedupe-developer', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    const message = [{ type: 'text' as const, text: 'Done' }]
    const signal = new AbortController().signal

    await ctx.agentTeamRoles.sendMessage(developer, undefined, message, { signal })
    await ctx.agentTeamRoles.sendMessage(developer, undefined, message, { signal })
    developer.session.append('turn/start', { turn: 1 })
    await ctx.agentTeamRoles.sendMessage(developer, undefined, message, { signal })
    developer.session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: assistant(message),
      stream: [],
    }, { surfaceOp: 'append' })
    developer.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(agentMessages(coordinator, developer.id).filter(text => text.includes('completed its turn'))).toEqual([])

    developer.session.append('turn/start', { turn: 2 })
    developer.session.append('assistant/message', {
      turn: 2,
      step: 1,
      message: assistant([{ type: 'text', text: 'Other result' }]),
      stream: [],
    }, { surfaceOp: 'append' })
    developer.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    await waitForAgentMessage(coordinator, 'Other result')
  })

  it('rejects messages when the caller or recipient relationship changes during target resolution', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    const coordinator = await createAgent(ctx, 'assert-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'assert-developer', 'agent-team-developer')
    const signal = new AbortController().signal
    const content = [{ type: 'text' as const, text: 'hello' }]
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id, signal)

    const realRoleTeamOf = ctx.agentTeamRoles.roleTeamOf.bind(ctx.agentTeamRoles)
    const teamSpy = vi.spyOn(ctx.agentTeamRoles, 'roleTeamOf')
      .mockImplementationOnce(agent => realRoleTeamOf(agent))
      .mockReturnValueOnce(undefined)
    await expect(ctx.agentTeamRoles.sendMessage(coordinator, developer.id, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_RELATION_CHANGED' })
    teamSpy.mockRestore()

    const originalResume = ctx.agents.resume.bind(ctx.agents)
    const variants = ['unassign', 'standard', 'coordinator'] as const
    for (const variant of variants) {
      const child = await createAgentHandle(ctx, `assert-cold-${variant}`, 'agent-team-developer')
      await ctx.agentTeamRoles.assignSubordinate(coordinator.id, child.agent.id)
      materializeSession(child.agent)
      await child.dispose()
      const resumeSpy = vi.spyOn(ctx.agents, 'resume').mockImplementation(async (options) => {
        const handle = await originalResume(options)
        if (variant === 'unassign') await ctx.agentTeamRoles.unassignSubordinate(child.agent.id)
        if (variant === 'standard') handle.agent.session.append('agent-preset/selected', { agentPreset: 'standard' })
        if (variant === 'coordinator') handle.agent.session.append('agent-preset/selected', { agentPreset: 'agent-team-coordinator' })
        return handle
      })
      await expect(ctx.agentTeamRoles.sendMessage(coordinator, child.agent.id, content, { signal }))
        .rejects.toMatchObject({ code: 'TEAM_ROLE_RELATION_CHANGED' })
      resumeSpy.mockRestore()
    }

    const coldLeader = await createAgentHandle(ctx, 'assert-cold-leader', 'agent-team-coordinator')
    const follower = await createAgent(ctx, 'assert-follower', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(coldLeader.agent.id, follower.id)
    materializeSession(coldLeader.agent)
    await coldLeader.dispose()
    const leaderResumeSpy = vi.spyOn(ctx.agents, 'resume').mockImplementationOnce(async (options) => {
      const handle = await originalResume(options)
      await ctx.agentTeamRoles.unassignSubordinate(follower.id)
      return handle
    })
    await expect(ctx.agentTeamRoles.sendMessage(follower, coldLeader.agent.id, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_RELATION_CHANGED' })
    leaderResumeSpy.mockRestore()
  })

  it('resumes cold targets through presets and the default model while sharing concurrent restores', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    await ctx.plugin(AgentDefaultModelConfig, { provider: 'child-model', model: 'child-model' })
    registerModel(ctx, 'resume-coordinator-model', [textResponse('coordinator ack')])
    const childAdapter = registerModel(ctx, 'child-model', [textResponse('child work')])
    const coordinator = await createAgent(ctx, 'resume-coordinator', 'agent-team-coordinator', {
      provider: 'resume-coordinator-model',
      model: 'resume-coordinator-model',
    })
    const childHandle = await createAgentHandle(ctx, 'resume-child', 'agent-team-developer', {
      provider: 'child-model',
      model: 'child-model',
    })
    const childId = childHandle.agent.id
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, childId)
    materializeSession(childHandle.agent)
    await childHandle.dispose()

    const selection = vi.spyOn(ctx.agentDefaultModel, 'currentSelection')
    const realResume = ctx.agents.resume.bind(ctx.agents)
    const resumeSpy = vi.spyOn(ctx.agents, 'resume').mockImplementation(options => realResume(options))
    const signal = new AbortController().signal
    await Promise.all([
      ctx.agentTeamRoles.sendMessage(coordinator, childId, [{ type: 'text', text: 'first' }], { signal }),
      ctx.agentTeamRoles.sendMessage(coordinator, childId, [{ type: 'text', text: 'second' }], { signal }),
    ])
    expect(resumeSpy).toHaveBeenCalledTimes(1)
    expect(selection).toHaveBeenCalled()
    const resumed = ctx.agents.get(childId)
    expect(resumed).toBeDefined()
    await vi.waitFor(() => {
      expect(childAdapter.requests).toHaveLength(2)
    })
    expect(resumed!.session.snapshotEvents().some(event =>
      event.type === 'user/message'
      && event.data.source.kind === 'agent-message'
      && event.data.source.senderSessionId === coordinator.id)).toBe(true)
  })

  it('reports cold target failures, races, and cancellation while restoring', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    const coordinator = await createAgent(ctx, 'failure-coordinator', 'agent-team-coordinator')
    const makeColdChild = async (id: string, preset = 'agent-team-developer') => {
      const handle = await createAgentHandle(ctx, id, preset)
      await ctx.agentTeamRoles.assignSubordinate(coordinator.id, handle.agent.id)
      materializeSession(handle.agent)
      await handle.dispose()
      return handle.agent
    }
    const signal = new AbortController().signal
    const content = [{ type: 'text' as const, text: 'hello' }]

    const readFailure = await makeColdChild('resume-read-failure')
    const realObserve = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
    const observeSpy = vi.spyOn(ctx.sessionQuery, 'observeSession').mockImplementation((id, options) =>
      id === readFailure.id ? Promise.reject(new Error('read failed')) : realObserve(id, options))
    await expect(ctx.agentTeamRoles.sendMessage(coordinator, readFailure.id, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_UNAVAILABLE' })
    observeSpy.mockRestore()

    const noCwd = await createAgentHandle(ctx, 'resume-no-cwd', 'agent-team-developer', undefined, { withCwd: false })
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, noCwd.agent.id)
    materializeSession(noCwd.agent)
    await noCwd.dispose()
    await expect(ctx.agentTeamRoles.sendMessage(coordinator, noCwd.agent.id, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_UNAVAILABLE' })

    const genericFailure = await makeColdChild('resume-generic-failure')
    const realResume = ctx.agents.resume.bind(ctx.agents)
    const resumeSpy = vi.spyOn(ctx.agents, 'resume')
    resumeSpy.mockRejectedValueOnce(new Error('resume failed'))
    await expect(ctx.agentTeamRoles.sendMessage(coordinator, genericFailure.id, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_UNAVAILABLE' })
    resumeSpy.mockImplementationOnce(async (options) => {
      await realResume(options)
      throw new Error('raced restore')
    })
    await expect(ctx.agentTeamRoles.sendMessage(coordinator, genericFailure.id, content, { signal }))
      .resolves.toBeTypeOf('string')
    expect(ctx.agents.get(genericFailure.id)).toBeDefined()
    resumeSpy.mockRestore()

    const cancelled = await makeColdChild('resume-cancelled')
    const gate = Promise.withResolvers<undefined>()
    const delayedResume = vi.spyOn(ctx.agents, 'resume').mockImplementationOnce(async (options) => {
      await gate.promise
      return realResume(options)
    })
    const controller = new AbortController()
    const sending = ctx.agentTeamRoles.sendMessage(coordinator, cancelled.id, content, { signal: controller.signal })
    await vi.waitFor(() => { expect(delayedResume).toHaveBeenCalledOnce() })
    controller.abort(new Error('wake cancelled'))
    await expect(sending).rejects.toThrow('wake cancelled')
    gate.resolve(undefined)
    await vi.waitFor(() => { expect(ctx.agents.get(cancelled.id)).toBeDefined() })
  })

  it('rechecks Workspace membership after restoring a cold role target', async () => {
    const { ctx, root } = await setup([], new MemoryMediaPool(), { workspaceRegistry: true })
    await mountPresets(ctx)
    const pathA = join(root, 'cold-workspace-a')
    const pathB = join(root, 'cold-workspace-b')
    mkdirSync(pathA)
    mkdirSync(pathB)
    const workspaceA = await ctx.workspaceRegistry.create(pathA)
    const workspaceB = await ctx.workspaceRegistry.create(pathB)
    const coordinator = await createAgent(ctx, 'cold-workspace-coordinator', 'agent-team-coordinator')
    const child = await createAgentHandle(ctx, 'cold-workspace-child', 'agent-team-developer')
    await workspaceA.attachSession(coordinator.id)
    await workspaceA.attachSession(child.agent.id)
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, child.agent.id)
    materializeSession(child.agent)
    await child.dispose()

    const gate = Promise.withResolvers<undefined>()
    const realResume = ctx.agents.resume.bind(ctx.agents)
    const resumeSpy = vi.spyOn(ctx.agents, 'resume').mockImplementationOnce(async (options) => {
      await gate.promise
      return realResume(options)
    })
    const sending = ctx.agentTeamRoles.sendMessage(
      coordinator,
      child.agent.id,
      [{ type: 'text', text: 'deliver after restore' }],
      { signal: new AbortController().signal },
    )
    await vi.waitFor(() => { expect(resumeSpy).toHaveBeenCalledOnce() })
    await workspaceA.detachSession(child.agent.id)
    await workspaceB.attachSession(child.agent.id)
    gate.resolve(undefined)

    await expect(sending).rejects.toMatchObject({ code: 'TEAM_ROLE_WORKSPACE_MISMATCH' })
    await vi.waitFor(() => { expect(ctx.agents.get(child.agent.id)).toBeDefined() })
    expect(agentMessages(ctx.agents.get(child.agent.id)!)).toEqual([])
  })

  it('rejects cold targets whose preset roster or resume eligibility is unavailable', async () => {
    const noPreset = await setup()
    const coordinatorNoRoster = await createAgent(noPreset.ctx, 'noroster-coordinator', 'agent-team-coordinator')
    const childNoRoster = await createAgentHandle(noPreset.ctx, 'noroster-child', 'agent-team-developer')
    await noPreset.ctx.agentTeamRoles.assignSubordinate(coordinatorNoRoster.id, childNoRoster.agent.id)
    materializeSession(childNoRoster.agent)
    await childNoRoster.dispose()
    await expect(noPreset.ctx.agentTeamRoles.sendMessage(
      coordinatorNoRoster,
      childNoRoster.agent.id,
      [{ type: 'text', text: 'hello' }],
      { signal: new AbortController().signal },
    )).rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_UNAVAILABLE' })

    const pool = new MemoryMediaPool()
    seedAssignments(pool, {
      'origin-subagent': {
        leaderId: 'origin-coordinator',
        childRole: 'developer',
        childLabel: 'Subagent',
        childCapabilities: '',
        leaderLabel: 'Origin Coordinator',
        leaderCapabilities: '',
        attachedAt: 1,
      },
      'origin-side': {
        leaderId: 'origin-coordinator',
        childRole: 'developer',
        childLabel: 'Side',
        childCapabilities: '',
        leaderLabel: 'Origin Coordinator',
        leaderCapabilities: '',
        attachedAt: 2,
      },
    })
    const { ctx } = await setup([], pool)
    const coordinator = await createAgent(ctx, 'origin-coordinator', 'agent-team-coordinator')
    for (const [id, origin] of [['origin-subagent', 'subagent'], ['origin-side', 'side']] as const) {
      const child = await createAgentHandle(ctx, id, 'agent-team-developer', undefined, { origin })
      materializeSession(child.agent)
      await child.dispose()
      await expect(ctx.agentTeamRoles.sendMessage(
        coordinator,
        brandString<SessionId>(id),
        [{ type: 'text', text: 'hello' }],
        { signal: new AbortController().signal },
      )).rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_UNAVAILABLE' })
    }
  })

  it('rejects a stale cold assignment when the restored session has no role preset', async () => {
    const pool = new MemoryMediaPool()
    seedAssignments(pool, {
      'presetless-child': {
        leaderId: 'presetless-coordinator',
        childRole: 'developer',
        childLabel: 'Presetless Child',
        childCapabilities: '',
        leaderLabel: 'Presetless Coordinator',
        leaderCapabilities: '',
        attachedAt: 1,
      },
    })
    const { ctx } = await setup([textResponse('child reply'), textResponse('coordinator ack')], pool)
    const coordinator = await createAgent(ctx, 'presetless-coordinator', 'agent-team-coordinator')
    const child = await createAgentHandle(ctx, 'presetless-child', undefined)
    materializeSession(child.agent)
    await child.dispose()
    await expect(ctx.agentTeamRoles.sendMessage(
      coordinator,
      brandString<SessionId>('presetless-child'),
      [{ type: 'text', text: 'hello' }],
      { signal: new AbortController().signal },
    )).rejects.toMatchObject({ code: 'TEAM_ROLE_RELATION_CHANGED' })
    await vi.waitFor(() => { expect(ctx.agents.get(brandString<SessionId>('presetless-child'))).toBeDefined() })
  })

  it('reports streamed fallback and terminal outcomes while skipping empty and non-text turns', async () => {
    const { ctx } = await setup()
    registerModel(ctx, 'report-coordinator-model', Array.from({ length: 12 }, () => textResponse('ack')))
    const coordinator = await createAgent(ctx, 'report-coordinator', 'agent-team-coordinator', {
      provider: 'report-coordinator-model',
      model: 'report-coordinator-model',
    })
    const developer = await createAgent(ctx, 'report-developer', 'agent-team-developer')
    const unassigned = await createAgent(ctx, 'report-unassigned', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    const reports = () => agentMessages(coordinator, developer.id)
    const waitReports = async (count: number): Promise<void> => {
      await vi.waitFor(() => { expect(reports()).toHaveLength(count) })
    }

    developer.session.append('assistant/attempt', { turn: 1, step: 1, stream: streamOf('stray') })
    developer.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(reports()).toEqual([])

    developer.session.append('turn/start', { turn: 1 })
    developer.session.append('assistant/attempt', { turn: 1, step: 1, stream: [] })
    developer.session.append('assistant/attempt', { turn: 1, step: 1, stream: streamOf('attempt result') })
    developer.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await waitReports(1)
    expect(reports()[0]).toContain('attempt result')

    developer.session.append('turn/start', { turn: 2 })
    developer.session.append('assistant/message', {
      turn: 2,
      step: 1,
      message: assistant([]),
      stream: streamOf('stream fallback'),
    }, { surfaceOp: 'append' })
    developer.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    await waitReports(2)
    expect(reports()[1]).toContain('stream fallback')

    developer.session.append('turn/start', { turn: 3 })
    developer.session.append('assistant/message', {
      turn: 3,
      step: 1,
      message: assistant([{ type: 'text', text: 'final message' }]),
      stream: streamOf('ignored stream'),
    }, { surfaceOp: 'append' })
    developer.session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    await waitReports(3)
    expect(reports()[2]).toContain('final message')
    expect(reports()[2]).not.toContain('ignored stream')

    const beforeIgnored = reports().length
    developer.session.append('turn/start', { turn: 4 })
    developer.session.append('assistant/message', {
      turn: 4,
      step: 1,
      message: assistant([{ type: 'reasoning', text: 'only thinking' }]),
      stream: [],
    }, { surfaceOp: 'append' })
    developer.session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })
    developer.session.append('turn/start', { turn: 5 })
    developer.session.append('turn/end', { turn: 5, reason: { kind: 'completed' } })
    developer.session.append('turn/start', { turn: 6 })
    developer.session.append('assistant/message', {
      turn: 6,
      step: 1,
      message: assistant([{ type: 'text', text: 'aborted output' }]),
      stream: [],
    }, { surfaceOp: 'append' })
    developer.session.append('turn/end', { turn: 6, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    expect(reports()).toHaveLength(beforeIgnored)

    for (const [turn, reason, expected] of [
      [7, { kind: 'error', error: { message: 'boom', code: 'UNKNOWN' } }, 'failed before completing'],
      [8, { kind: 'max-tokens' }, 'reaching its output limit'],
      [9, { kind: 'blocked' }, 'was blocked'],
    ] as const) {
      developer.session.append('turn/start', { turn })
      developer.session.append('assistant/message', {
        turn,
        step: 1,
        message: assistant([{ type: 'text', text: `output ${turn}` }]),
        stream: [],
      }, { surfaceOp: 'append' })
      developer.session.append('turn/end', { turn, reason })
      await vi.waitFor(() => {
        expect(reports().some(text => text.includes(expected))).toBe(true)
      })
    }

    unassigned.session.append('turn/start', { turn: 1 })
    unassigned.session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: assistant([{ type: 'text', text: 'unassigned output' }]),
      stream: [],
    }, { surfaceOp: 'append' })
    unassigned.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(agentMessages(coordinator)).not.toContainEqual(expect.stringContaining('unassigned output'))
  })

  it('skips completion delivery when the coordinator role or assignment changes mid-delivery', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    registerModel(ctx, 'change-coordinator-model', Array.from({ length: 6 }, () => textResponse('ack')))
    const coordinator = await createAgent(ctx, 'change-coordinator', 'agent-team-coordinator', {
      provider: 'change-coordinator-model',
      model: 'change-coordinator-model',
    })
    const developer = await createAgent(ctx, 'change-developer', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    developer.session.append('turn/start', { turn: 1 })
    developer.session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: assistant([{ type: 'text', text: 'lost role report' }]),
      stream: [],
    }, { surfaceOp: 'append' })
    developer.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    coordinator.session.append('agent-preset/selected', { agentPreset: 'standard' })
    await Promise.resolve()
    await Promise.resolve()
    expect(agentMessages(coordinator, developer.id)).not.toContainEqual(expect.stringContaining('lost role report'))

    const realResume = ctx.agents.resume.bind(ctx.agents)
    for (const variant of ['unassign', 'reassign'] as const) {
      const coldCoordinator = await createAgentHandle(ctx, `change-cold-coordinator-${variant}`, 'agent-team-coordinator')
      const coldChild = await createAgentHandle(ctx, `change-cold-child-${variant}`, 'agent-team-developer')
      await ctx.agentTeamRoles.assignSubordinate(coldCoordinator.agent.id, coldChild.agent.id)
      materializeSession(coldCoordinator.agent)
      materializeSession(coldChild.agent)
      await coldCoordinator.dispose()
      const gate = Promise.withResolvers<undefined>()
      const resumeSpy = vi.spyOn(ctx.agents, 'resume').mockImplementation(async (options) => {
        await gate.promise
        return realResume(options)
      })
      coldChild.agent.session.append('turn/start', { turn: 1 })
      coldChild.agent.session.append('assistant/message', {
        turn: 1,
        step: 1,
        message: assistant([{ type: 'text', text: `report ${variant}` }]),
        stream: [],
      }, { surfaceOp: 'append' })
      coldChild.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      await vi.waitFor(() => { expect(resumeSpy).toHaveBeenCalled() })
      if (variant === 'unassign') {
        await ctx.agentTeamRoles.unassignSubordinate(coldChild.agent.id)
      } else {
        const replacement = await createAgent(ctx, `change-replacement-${variant}`, 'agent-team-coordinator')
        await ctx.agentTeamRoles.assignSubordinate(replacement.id, coldChild.agent.id)
      }
      gate.resolve(undefined)
      await vi.waitFor(() => { expect(ctx.agents.get(coldCoordinator.agent.id)).toBeDefined() })
      resumeSpy.mockRestore()
      const resumedCoordinator = ctx.agents.get(coldCoordinator.agent.id)
      expect(resumedCoordinator).toBeDefined()
      expect(agentMessages(resumedCoordinator!, coldChild.agent.id))
        .not.toContainEqual(expect.stringContaining(`report ${variant}`))
    }
  })

  it('logs a completion report that cannot resolve its cold coordinator', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    const coordinator = await createAgentHandle(ctx, 'failed-report-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'failed-report-developer', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.agent.id, developer.id)
    materializeSession(coordinator.agent)
    await coordinator.dispose()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    vi.spyOn(ctx.agents, 'resume').mockRejectedValueOnce(new Error('coordinator unavailable'))
    developer.session.append('turn/start', { turn: 1 })
    developer.session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: assistant([{ type: 'text', text: 'cannot deliver' }]),
      stream: [],
    }, { surfaceOp: 'append' })
    developer.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('was not delivered'))
    })
  })

  it('uses projected presets and falls back to headers when projection state is absent', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    const coordinator = await createAgent(ctx, 'projection-coordinator', 'agent-team-coordinator')
    const child = await createAgent(ctx, 'projection-child', 'agent-team-developer')
    const realObserve = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
    let projected: { readonly agentPreset?: string | null } | undefined = { agentPreset: null }
    let failChildRead = false
    const observeSpy = vi.spyOn(ctx.sessionQuery, 'observeSession').mockImplementation((id, options) => {
      if (id === child.id) {
        if (failChildRead) return Promise.reject(new Error('observation failed'))
        return Promise.resolve(fakeObservation(child.id, 'agent-team-developer', projected))
      }
      return realObserve(id, options)
    })
    const signal = new AbortController().signal
    await expect(ctx.agentTeamRoles.assignSubordinate(coordinator.id, child.id, signal))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_CHILD_NOT_MEMBER' })
    projected = undefined
    await expect(ctx.agentTeamRoles.assignSubordinate(coordinator.id, child.id, signal))
      .resolves.toMatchObject({ childId: child.id, childRole: 'developer' })
    failChildRead = true
    await expect(ctx.agentTeamRoles.assignSubordinate(coordinator.id, child.id, signal))
      .rejects.toThrow('observation failed')
    observeSpy.mockRestore()
  })

  it('lists role sessions from a descending corpus and handles failed or vanished cold reads', async () => {
    const { ctx } = await setup()
    const coordinator = await createAgent(ctx, 'corpus-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'corpus-developer', 'agent-team-developer')
    const tester = await createAgent(ctx, 'corpus-tester', 'agent-team-tester')
    const coldTester = await createAgentHandle(ctx, 'corpus-cold-tester', 'agent-team-tester')
    const noPreset = await createAgentHandle(ctx, 'corpus-no-preset', undefined)
    materializeSession(coldTester.agent)
    materializeSession(noPreset.agent)
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, tester.id)
    await coldTester.dispose()
    await noPreset.dispose()

    const realList = ctx.sessionQuery.listSessions.bind(ctx.sessionQuery)
    const listSpy = vi.spyOn(ctx.sessionQuery, 'listSessions').mockImplementation(async signal =>
      [...(await realList(signal))].reverse())
    expect((await ctx.agentTeamRoles.listRoleSessions(coordinator)).map(member => member.sessionId))
      .toEqual([developer.id, coldTester.agent.id, tester.id])
    listSpy.mockRestore()

    const realObserve = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
    let failMode: 'gone' | 'error' | null = null
    const observeSpy = vi.spyOn(ctx.sessionQuery, 'observeSession').mockImplementation((id, options) => {
      if (id === coldTester.agent.id && failMode === 'gone') {
        return Promise.reject(new SessionQueryError('gone', 'SESSION_QUERY_SESSION_NOT_FOUND'))
      }
      if (id === coldTester.agent.id && failMode === 'error') {
        return Promise.reject(new Error('read failed'))
      }
      return realObserve(id, options)
    })
    failMode = 'gone'
    expect((await ctx.agentTeamRoles.listRoleSessions(coordinator)).map(member => member.sessionId))
      .toEqual([developer.id, tester.id])
    failMode = 'error'
    await expect(ctx.agentTeamRoles.listRoleSessions(coordinator)).rejects.toThrow('read failed')
    observeSpy.mockRestore()

    const staleCoordinator = await createAgentHandle(ctx, 'corpus-stale-coordinator', 'agent-team-coordinator')
    const roles = ctx.agentTeamRoles
    await staleCoordinator.dispose()
    await expect(roles.listRoleSessions(staleCoordinator.agent))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_UNAUTHORIZED' })
  })

  it('skips completion delivery when a subordinate loses its role mid-turn', async () => {
    const pool = new MemoryMediaPool()
    seedAssignments(pool, {
      'midturn-standard': {
        leaderId: 'midturn-coordinator',
        childRole: 'developer',
        childLabel: 'Standard Midturn',
        childCapabilities: '',
        leaderLabel: 'Midturn Coordinator',
        leaderCapabilities: '',
        attachedAt: 1,
      },
      'midturn-coordinator-child': {
        leaderId: 'midturn-coordinator',
        childRole: 'developer',
        childLabel: 'Coordinator Midturn',
        childCapabilities: '',
        leaderLabel: 'Midturn Coordinator',
        leaderCapabilities: '',
        attachedAt: 2,
      },
    })
    const { ctx } = await setup([], pool)
    await mountPresets(ctx)
    const coordinator = await createAgent(ctx, 'midturn-coordinator', 'agent-team-coordinator')
    for (const [id, nextPreset] of [
      ['midturn-standard', 'standard'],
      ['midturn-coordinator-child', 'agent-team-coordinator'],
    ] as const) {
      const child = await createAgent(ctx, id, undefined, undefined, { composedPreset: 'agent-team-developer' })
      child.session.append('turn/start', { turn: 1 })
      await ctx.agentPresets.recompose(child.ctx, nextPreset)
      child.session.append('assistant/message', {
        turn: 1,
        step: 1,
        message: assistant([{ type: 'text', text: `ignored ${id}` }]),
        stream: [],
      }, { surfaceOp: 'append' })
      child.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    }
    expect(agentMessages(coordinator)).toEqual([])
  })

  it('stops a pending completion report when the service disposes', async () => {
    const { ctx, teamFiber } = await setup()
    await mountPresets(ctx)
    const coordinator = await createAgentHandle(ctx, 'dispose-coordinator', 'agent-team-coordinator')
    const child = await createAgent(ctx, 'dispose-child', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.agent.id, child.id)
    materializeSession(coordinator.agent)
    await coordinator.dispose()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const gate = Promise.withResolvers<undefined>()
    const realResume = ctx.agents.resume.bind(ctx.agents)
    const resumeSpy = vi.spyOn(ctx.agents, 'resume').mockImplementation(async (options) => {
      await gate.promise
      return realResume(options)
    })
    child.session.append('turn/start', { turn: 1 })
    child.session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: assistant([{ type: 'text', text: 'pending report' }]),
      stream: [],
    }, { surfaceOp: 'append' })
    child.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await vi.waitFor(() => { expect(resumeSpy).toHaveBeenCalledOnce() })
    await teamFiber.dispose()
    gate.resolve(undefined)
    await Promise.allSettled([resumeSpy.mock.results[0]!.value])
    await Promise.resolve()
    expect(ctx.agents.get(coordinator.agent.id)).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
  })

  it('ignores turn events for sessions without a live Agent', async () => {
    const { ctx } = await setup()
    const child = await createAgent(ctx, 'no-live-event', 'agent-team-developer')
    const realGet = ctx.agents.get.bind(ctx.agents)
    const getSpy = vi.spyOn(ctx.agents, 'get').mockImplementation(id =>
      id === child.id ? undefined : realGet(id))
    child.session.append('turn/start', { turn: 1 })
    child.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    getSpy.mockRestore()
  })

  it('shares the coordinator task board across attached role sessions and enforces change authority', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    const coordinator = await createAgent(ctx, 'board-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'board-developer', 'agent-team-developer')
    const developerTwo = await createAgent(ctx, 'board-developer-two', 'agent-team-developer')
    const tester = await createAgent(ctx, 'board-tester', 'agent-team-tester')
    const unassigned = await createAgent(ctx, 'board-unassigned', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developerTwo.id)
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, tester.id)

    expect(ctx.agentTeamRoles.canUseTaskBoard(coordinator)).toBe(true)
    expect(ctx.agentTeamRoles.canUseTaskBoard(developer)).toBe(true)
    expect(ctx.agentTeamRoles.canUseTaskBoard(unassigned)).toBe(false)
    expect(await ctx.agentTeamRoles.resolveRoleTaskOwner(coordinator, 'tester')).toBe(tester.id)
    expect(await ctx.agentTeamRoles.resolveRoleTaskOwner(coordinator, 'coordinator')).toBe(coordinator.id)
    await expect(ctx.agentTeamRoles.resolveRoleTaskOwner(coordinator, 'developer'))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_AMBIGUOUS' })
    await expect(ctx.agentTeamRoles.resolveRoleTaskOwner(coordinator, 'analyst'))
      .rejects.toMatchObject({ code: 'TEAM_MEMBER_NOT_FOUND' })

    const created = await ctx.agentTeamRoles.createRoleTask(developer, {
      subject: 'Implement retry policy',
      description: 'Add backoff and unit tests.',
      writeScopes: ['src/retry', 'tests/retry'],
    })
    expect(created).toMatchObject({ id: 'task-1', revision: 1, status: 'pending', ready: true })
    expect((await ctx.agentTeamRoles.listRoleTasks(tester)).map(task => task.id)).toEqual(['task-1'])

    const claimed = await ctx.agentTeamRoles.updateRoleTask(tester, {
      taskId: created.id,
      expectedRevision: created.revision,
      action: 'claim',
    })
    expect(claimed).toMatchObject({
      status: 'in_progress',
      ownerId: tester.id,
      ownerName: 'tester',
    })
    await expect(ctx.agentTeamRoles.updateRoleTask(tester, {
      taskId: created.id,
      expectedRevision: claimed.revision,
      action: 'reassign',
      owner: developer.id,
    })).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
    const assigned = await ctx.agentTeamRoles.updateRoleTask(coordinator, {
      taskId: created.id,
      expectedRevision: claimed.revision,
      action: 'reassign',
      owner: developer.id,
    })
    expect(assigned).toMatchObject({
      status: 'in_progress',
      ownerId: developer.id,
      ownerName: 'developer',
    })
    const completed = await ctx.agentTeamRoles.updateRoleTask(developer, {
      taskId: created.id,
      expectedRevision: assigned.revision,
      action: 'complete',
    })
    expect(completed.status).toBe('completed')
    expect(coordinator.session.snapshotEvents().filter(event => event.type === 'team/task')).toHaveLength(4)
    expect(ctx.sessionProjections.getProjections(coordinator.session).values.agentTeam).toMatchObject({
      tasks: [{ id: 'task-1', status: 'completed' }],
    })
  })

  it('restores a cold coordinator before reading or mutating the shared role task board', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    const coordinator = await createAgentHandle(ctx, 'cold-board-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'cold-board-developer', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.agent.id, developer.id)
    const created = await ctx.agentTeamRoles.createRoleTask(coordinator.agent, {
      subject: 'Cold coordinator task',
      description: 'Read and claim after coordinator unload.',
    })
    materializeSession(coordinator.agent)
    await coordinator.dispose()

    expect(await ctx.agentTeamRoles.listRoleTasks(developer)).toMatchObject([
      { id: created.id, status: 'pending', ready: true },
    ])
    expect(ctx.agents.get(coordinator.agent.id)).toBeDefined()
    const claimed = await ctx.agentTeamRoles.updateRoleTask(developer, {
      taskId: created.id,
      expectedRevision: created.revision,
      action: 'claim',
    })
    expect(claimed).toMatchObject({ status: 'in_progress', ownerId: developer.id })
  })

  it('records typed reports in the coordinator log, updates routing cards, and suppresses duplicate final text', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    registerModel(ctx, 'typed-report-coordinator', Array.from({ length: 6 }, () => textResponse('ack')))
    const coordinator = await createAgent(ctx, 'typed-report-coordinator', 'agent-team-coordinator', {
      provider: 'typed-report-coordinator',
      model: 'typed-report-coordinator',
    })
    const developer = await createAgent(ctx, 'typed-report-developer', 'agent-team-developer')
    const unassigned = await createAgent(ctx, 'typed-report-unassigned', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    ctx.provide('tokenMeter', {
      contextPressure: () => ({ pressureTokens: 25, contextWindow: 100 }),
    } as never)
    const task = await ctx.agentTeamRoles.createRoleTask(developer, {
      subject: 'Report target',
      description: 'Task referenced by the report.',
    })

    const progress = await ctx.agentTeamRoles.submitReport(developer, {
      state: 'progress',
      summary: 'Implementing the retry policy.',
    })
    expect(progress).toMatchObject({
      id: 'report-1',
      state: 'progress',
      agentId: developer.id,
      agentRole: 'developer',
    })
    expect(agentMessages(coordinator, developer.id)).toEqual([])
    let directory = await ctx.agentTeamRoles.listRoleSessions(coordinator)
    expect(directory.find(member => member.sessionId === developer.id)).toMatchObject({
      status: 'idle',
      contextUsedRatio: 0.25,
      latestReport: { reportId: 'report-1', state: 'progress' },
    })

    await expect(ctx.agentTeamRoles.submitReport(developer, {
      state: 'blocked',
      summary: 'Missing credentials.',
    })).rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
    await expect(ctx.agentTeamRoles.submitReport(developer, {
      taskId: TeamTaskId('task-99'),
      state: 'progress',
      summary: 'Unknown task.',
    })).rejects.toMatchObject({ code: 'TEAM_TASK_NOT_FOUND' })

    const blocked = await ctx.agentTeamRoles.submitReport(developer, {
      taskId: task.id,
      state: 'blocked',
      summary: 'Unit tests pass; integration needs staging credentials.',
      verification: [{ command: 'npm test', result: 'pass', summary: '42 tests passed' }],
      artifacts: [{ kind: 'branch', ref: 'agent/task-1' }],
      blocker: {
        kind: 'permission',
        detail: 'Staging credentials are outside this agent scope.',
        neededFrom: 'user',
        smallestAction: 'Grant staging read-only access.',
      },
      nextAction: 'Run integration tests after access is granted.',
      retryable: false,
    })
    expect(blocked).toMatchObject({
      id: 'report-2',
      state: 'blocked',
      taskId: task.id,
      retryable: false,
    })
    await waitForAgentMessage(coordinator, '"report_id":"report-2"')
    const [message] = agentMessages(coordinator, developer.id)
    expect(message).toContain('"state":"blocked"')
    expect(message).toContain('"task_id":"task-1"')
    expect(message).toContain('"needed_from":"user"')
    expect(message).toContain('"smallest_action":"Grant staging read-only access."')
    directory = await ctx.agentTeamRoles.listRoleSessions(coordinator)
    expect(directory.find(member => member.sessionId === developer.id)?.latestReport).toMatchObject({
      reportId: 'report-2',
      state: 'blocked',
      nextAction: 'Run integration tests after access is granted.',
      blocker: { kind: 'permission', neededFrom: 'user' },
      retryable: false,
    })

    developer.session.append('turn/start', { turn: 1 })
    await ctx.agentTeamRoles.submitReport(developer, {
      state: 'waiting',
      summary: 'Waiting for coordinator guidance.',
    })
    await waitForAgentMessage(coordinator, '"report_id":"report-3"')
    developer.session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: assistant([{ type: 'text', text: 'duplicate final text' }]),
      stream: [],
    }, { surfaceOp: 'append' })
    developer.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await Promise.resolve()
    expect(agentMessages(coordinator, developer.id).some(text => text.includes('duplicate final text'))).toBe(false)

    developer.session.append('turn/start', { turn: 2 })
    developer.session.append('assistant/message', {
      turn: 2,
      step: 1,
      message: assistant([{ type: 'text', text: 'Final result' }]),
      stream: [],
    }, { surfaceOp: 'append' })
    developer.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    await waitForAgentMessage(coordinator, 'Final result')
    expect(agentMessages(coordinator, developer.id).some(text => text.includes('finished a turn'))).toBe(true)
    await expect(ctx.agentTeamRoles.submitReport(unassigned, {
      state: 'progress',
      summary: 'No coordinator.',
    })).rejects.toMatchObject({ code: 'TEAM_ROLE_NO_LEADER' })
    await expect(ctx.agentTeamRoles.submitReport(coordinator, {
      state: 'progress',
      summary: 'Coordinator cannot report upward.',
    })).rejects.toMatchObject({ code: 'TEAM_ROLE_NOT_SUBORDINATE' })
  })

  it('stores coordinator blockers in the historical router vocabulary and reads them back as coordinator', async () => {
    const { ctx } = await setup()
    const coordinator = await createAgent(ctx, 'compat-report-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(ctx, 'compat-report-developer', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)

    const report = await ctx.agentTeamRoles.submitReport(developer, {
      state: 'blocked',
      summary: 'Need a release-branch decision.',
      blocker: {
        kind: 'decision',
        detail: 'Choose the release branch before tagging.',
        neededFrom: 'coordinator',
      },
    })
    expect(report.blocker?.neededFrom).toBe('coordinator')
    const persisted = coordinator.session.snapshotEvents().find(event =>
      event.type === 'team/report' && event.data.report.id === report.id)
    expect(persisted?.type === 'team/report' ? persisted.data.report.blocker?.neededFrom : undefined)
      .toBe('router')

    await waitForAgentMessage(coordinator, '"needed_from":"coordinator"')
    const directory = await ctx.agentTeamRoles.listRoleSessions(coordinator)
    expect(directory.find(member => member.sessionId === developer.id)?.latestReport?.blocker?.neededFrom)
      .toBe('coordinator')
  })

  it('restores role tasks and latest report cards after restart', async () => {
    const pool = new MemoryMediaPool()
    const first = await setup([], pool)
    await mountPresets(first.ctx)
    const coordinator = await createAgent(first.ctx, 'restart-role-coordinator', 'agent-team-coordinator')
    const developer = await createAgent(first.ctx, 'restart-role-developer', 'agent-team-developer')
    await first.ctx.agentTeamRoles.assignSubordinate(coordinator.id, developer.id)
    const task = await first.ctx.agentTeamRoles.createRoleTask(coordinator, {
      subject: 'Persisted role task',
      description: 'Survives restart with its report.',
    })
    await first.ctx.agentTeamRoles.submitReport(developer, {
      taskId: task.id,
      state: 'ready',
      summary: 'Persisted report.',
      verification: [{ command: 'pnpm test', result: 'pass' }],
    })
    materializeSession(developer)
    await first.ctx.sessions.flush(developer.session)
    await first.ctx.sessions.flush(coordinator.session)
    await first.ctx.fiber.dispose()
    const firstIndex = contexts.indexOf(first.ctx)
    if (firstIndex >= 0) contexts.splice(firstIndex, 1)

    const second = await setup([], pool, { root: first.root })
    await mountPresets(second.ctx)
    const resume = async (id: SessionId, preset: string) => await second.ctx.agents.resume({
      resumeSessionId: id,
      agentOptions: { provider: 'mock', model: 'mock' },
      setup: async (agentCtx) => { await second.ctx.agentPresets.mount(agentCtx, preset) },
    })
    const resumedCoordinator = await resume(coordinator.id, 'agent-team-coordinator')
    const resumedDeveloper = await resume(developer.id, 'agent-team-developer')
    expect(await second.ctx.agentTeamRoles.listRoleTasks(resumedDeveloper.agent)).toMatchObject([
      { id: task.id, subject: 'Persisted role task', status: 'pending' },
    ])
    const directory = await second.ctx.agentTeamRoles.listRoleSessions(resumedCoordinator.agent)
    expect(directory.find(member => member.sessionId === developer.id)?.latestReport).toMatchObject({
      reportId: 'report-1',
      state: 'ready',
      summary: 'Persisted report.',
      taskId: task.id,
    })
  })
})
