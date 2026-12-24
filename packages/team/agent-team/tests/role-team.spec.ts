import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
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
  { id: 'agent-team-router', description: 'Routes and delegates work.' },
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

describe('router-led Agent Team roles', () => {
  it('classifies the router as leader and every other AT role as a subordinate', () => {
    expect(agentTeamRoleOfPreset('agent-team-router')).toBe('router')
    expect(agentTeamRoleOfPreset('AT-developer')).toBe('developer')
    expect(agentTeamRoleOfPreset('standard')).toBeUndefined()
    expect(agentTeamRoleOfPreset('AT-')).toBeUndefined()
    expect(agentTeamPositionOfRole('router')).toBe('leader')
    expect(agentTeamPositionOfRole('developer')).toBe('subordinate')
    expect(agentTeamPositionOfRole('tester')).toBe('subordinate')
  })

  it('accepts AT-prefixed role preset identifiers for router-led associations', async () => {
    const { ctx } = await setup()
    const router = await createAgent(ctx, 'at-prefix-router', 'AT-router')
    const developer = await createAgent(ctx, 'at-prefix-developer', 'AT-developer')
    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
    expect(ctx.agentTeamRoles.roleTeamOf(router)?.subordinates).toEqual([
      expect.objectContaining({ sessionId: developer.id, role: 'developer' }),
    ])
  })

  it('associates non-router roles with routers and exposes both sides of the relationship', async () => {
    const { ctx } = await setup()
    const router = await createAgent(ctx, 'router-role', 'agent-team-router')
    const developer = await createAgent(ctx, 'developer-role', 'agent-team-developer')
    const tester = await createAgent(ctx, 'tester-role', 'agent-team-tester')

    const assigned = await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(router.id, tester.id)

    expect(assigned).toMatchObject({
      leaderId: router.id,
      childId: developer.id,
      leaderRole: 'router',
      childRole: 'developer',
    })
    expect(assigned.childCapabilities).toContain('code')
    const routerTeam = ctx.agentTeamRoles.roleTeamOf(router)
    expect(routerTeam).toMatchObject({
      role: 'router',
      subordinates: [
        { sessionId: developer.id, role: 'developer' },
        { sessionId: tester.id, role: 'tester' },
      ],
    })
    expect(routerTeam?.subordinates[0]?.capabilities).toContain('code')
    expect(routerTeam?.subordinates[1]?.capabilities).toContain('deployment')
    expect(ctx.agentTeamRoles.roleTeamOf(developer)).toMatchObject({
      role: 'developer',
      leader: { sessionId: router.id, role: 'router' },
      subordinates: [],
    })
  })

  it('lets only a router lead and rejects router children, self-association, and missing sessions', async () => {
    const { ctx } = await setup()
    const router = await createAgent(ctx, 'router-role-invalid', 'agent-team-router')
    const otherRouter = await createAgent(ctx, 'router-other-invalid', 'agent-team-router')
    const developer = await createAgent(ctx, 'developer-role-invalid', 'agent-team-developer')
    const tester = await createAgent(ctx, 'tester-role-invalid', 'agent-team-tester')

    await expect(ctx.agentTeamRoles.assignSubordinate(developer.id, tester.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_LEADER_NOT_ROUTER' })
    await expect(ctx.agentTeamRoles.assignSubordinate(router.id, otherRouter.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_CHILD_NOT_ELIGIBLE' })
    await expect(ctx.agentTeamRoles.assignSubordinate(router.id, router.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_SELF' })
    await expect(ctx.agentTeamRoles.assignSubordinate(router.id, brandString<SessionId>('missing')))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_SESSION_NOT_FOUND' })
    await expect(ctx.agentTeamRoles.assignSubordinate(router.id, developer.id))
      .resolves.toMatchObject({ childId: developer.id })
  })

  it('reassigns and detaches a subordinate and updates both routers', async () => {
    const { ctx } = await setup()
    const first = await createAgent(ctx, 'router-first', 'agent-team-router')
    const second = await createAgent(ctx, 'router-second', 'agent-team-router')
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
    const router = await createAgent(first.ctx, 'router-persist', 'agent-team-router')
    const developer = await createAgent(first.ctx, 'developer-persist', 'agent-team-developer')
    await first.ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
    contexts.splice(contexts.indexOf(first.ctx), 1)
    await first.ctx.fiber.dispose()

    const second = await setup([], pool)
    expect(await second.ctx.agentTeamRoles.listAssignments()).toEqual([
      expect.objectContaining({
        leaderId: router.id,
        childId: developer.id,
        childRole: 'developer',
      }),
    ])
  })

  it('delivers router messages to subordinates and subordinate replies to the router', async () => {
    const { ctx } = await setup()
    const routerAdapter = new MockAdapter([textResponse('router acknowledged')])
    const developerAdapter = new MockAdapter([textResponse('implemented the task')])
    ctx.llm.registerAdapter(['router-model'], routerAdapter)
    ctx.llm.registerAdapter(['developer-model'], developerAdapter)
    const router = await createAgent(ctx, 'router-message', 'agent-team-router', {
      provider: 'router-model',
      model: 'router-model',
    })
    const developer = await createAgent(ctx, 'developer-message', 'agent-team-developer', {
      provider: 'developer-model',
      model: 'developer-model',
    })
    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)

    const accepted = await ctx.agentTeamRoles.sendMessage(
      router,
      developer.id,
      [{ type: 'text', text: 'Implement the feature.' }],
      { signal: new AbortController().signal },
    )
    expect(typeof accepted).toBe('string')

    await vi.waitFor(() => {
      const delivered = router.session.snapshotEvents().some((event) => {
        if (event.type !== 'user/message' || event.data.source.kind !== 'agent-message') return false
        return event.data.source.senderSessionId === developer.id
          && event.data.content.some(block => block.type === 'text' && block.text.includes('implemented the task'))
      })
      expect(delivered).toBe(true)
    }, { timeout: 5_000 })
    expect(developer.session.snapshotEvents().some(event =>
      event.type === 'user/message'
      && event.data.source.kind === 'agent-message'
      && event.data.source.senderSessionId === router.id)).toBe(true)
  })

  it('lists other ordinary role sessions for every role member', async () => {
    const { ctx } = await setup()
    const router = await createAgent(ctx, 'directory-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'directory-developer', 'agent-team-developer')
    const tester = await createAgent(ctx, 'directory-tester', 'agent-team-tester')
    const analyst = await createAgent(ctx, 'directory-analyst', 'agent-team-analyst')
    const plain = await createAgent(ctx, 'directory-plain', 'standard')

    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)

    const fromRouter = await ctx.agentTeamRoles.listRoleSessions(router)
    expect(fromRouter.map(member => member.sessionId)).toEqual([analyst.id, developer.id, tester.id])
    expect(fromRouter.find(member => member.sessionId === developer.id)).toMatchObject({
      role: 'developer',
      leaderId: router.id,
    })
    expect(fromRouter.find(member => member.sessionId === developer.id)?.capabilities).toContain('code')
    expect(fromRouter.find(member => member.sessionId === analyst.id)).toMatchObject({
      role: 'analyst',
      capabilities: 'Agent Team role: analyst.',
    })
    expect(fromRouter.some(member => member.sessionId === plain.id)).toBe(false)

    const fromTester = await ctx.agentTeamRoles.listRoleSessions(tester)
    expect(fromTester.find(member => member.sessionId === router.id)).toMatchObject({
      role: 'router',
    })
    expect(fromTester.find(member => member.sessionId === router.id)?.capabilities).toContain('dispatches')
    await expect(ctx.agentTeamRoles.listRoleSessions(plain))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_NOT_MEMBER' })
  })

  it('rejects messages across unrelated role teams', async () => {
    const { ctx } = await setup()
    const first = await createAgent(ctx, 'router-team-a', 'agent-team-router')
    const second = await createAgent(ctx, 'router-team-b', 'agent-team-router')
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
    const router = await createAgent(ctx, 'router-report', 'agent-team-router', { provider: 'mock', model: 'mock' })
    const plain = await createAgent(ctx, 'plain-session', 'standard', { provider: 'mock', model: 'mock' })
    await expect(ctx.agentTeamRoles.assignSubordinate(router.id, plain.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_CHILD_NOT_MEMBER' })
  })

  it('lists live and cold role sessions with titles, capabilities, and fallback labels', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    await mountTitles(ctx)
    const routerB = await createAgent(ctx, 'router-b', 'agent-team-router')
    const routerA = await createAgent(ctx, 'router-a', 'agent-team-router')
    const routerD = await createAgent(ctx, 'router-d', 'agent-team-router')
    const routerC = await createAgentHandle(ctx, 'router-c', 'agent-team-router')
    const developerB = await createAgent(ctx, 'developer-b', 'agent-team-developer')
    const developerA = await createAgent(ctx, 'developer-a', 'agent-team-developer')
    const coldDeveloper = await createAgentHandle(ctx, 'cold-developer', 'agent-team-developer')
    const tester = await createAgent(ctx, 'tester-a', 'agent-team-tester')
    const plain = await createAgent(ctx, 'plain-live', 'standard')
    const coldPlain = await createAgentHandle(ctx, 'plain-cold', 'standard')
    const subagent = await createAgent(ctx, 'subagent-dev', 'agent-team-developer', undefined, { origin: 'subagent' })
    const side = await createAgent(ctx, 'side-tester', 'agent-team-tester', undefined, { origin: 'side' })
    ctx.sessionTitle.rename(routerA.session, 'Same Router')
    ctx.sessionTitle.rename(routerB.session, 'Same Router')
    ctx.sessionTitle.rename(routerD.session, 'Same Router')
    ctx.sessionTitle.rename(developerA.session, 'Beta')
    ctx.sessionTitle.rename(developerB.session, 'Alpha')
    materializeSession(routerC.agent)
    materializeSession(coldDeveloper.agent)
    materializeSession(coldPlain.agent)
    await coldDeveloper.dispose()
    await coldPlain.dispose()

    await ctx.agentTeamRoles.assignSubordinate(routerA.id, developerA.id)
    await ctx.agentTeamRoles.assignSubordinate(routerB.id, developerB.id)
    await ctx.agentTeamRoles.assignSubordinate(routerC.agent.id, coldDeveloper.agent.id)
    await routerC.dispose()

    const members = await ctx.agentTeamRoles.listRoleSessions(routerA, new AbortController().signal)
    expect(members.map(member => [member.sessionId, member.label, member.role])).toEqual([
      ['router-b', 'Same Router', 'router'],
      ['router-d', 'Same Router', 'router'],
      ['router-c', 'router-c', 'router'],
      ['developer-b', 'Alpha', 'developer'],
      ['developer-a', 'Beta', 'developer'],
      ['cold-developer', 'cold-developer', 'developer'],
      ['tester-a', 'tester-a', 'tester'],
    ])
    expect(members.find(member => member.sessionId === routerB.id)?.capabilities)
      .toBe('Routes and delegates work.')
    expect(members.find(member => member.sessionId === developerB.id)?.capabilities)
      .toBe('Writes code and unit tests.')
    expect(members.find(member => member.sessionId === tester.id)?.capabilities)
      .toContain('Handles deployment')
    expect(members.find(member => member.sessionId === developerB.id)?.leaderId).toBe(routerB.id)
    expect(members.find(member => member.sessionId === 'cold-developer')?.leaderId).toBe(routerC.agent.id)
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
        leaderId: 'seed-router',
        childRole: 'developer',
        childLabel: 'Ghost B',
        childCapabilities: '',
        leaderLabel: 'Seed Router',
        leaderCapabilities: '',
        attachedAt: 10,
      },
      'ghost-a': {
        leaderId: 'seed-router',
        childRole: 'tester',
        childLabel: 'Ghost A',
        childCapabilities: '',
        leaderLabel: 'Seed Router',
        leaderCapabilities: '',
        attachedAt: 10,
      },
    })
    const { ctx } = await setup([], pool)
    const router = await createAgent(ctx, 'seed-router', 'agent-team-router')
    expect(await ctx.agentTeamRoles.listAssignments()).toEqual([
      {
        leaderId: 'seed-router',
        childId: 'ghost-a',
        leaderRole: 'router',
        leaderLabel: 'Seed Router',
        childRole: 'tester',
        childLabel: 'Ghost A',
        attachedAt: 10,
      },
      {
        leaderId: 'seed-router',
        childId: 'ghost-b',
        leaderRole: 'router',
        leaderLabel: 'Seed Router',
        childRole: 'developer',
        childLabel: 'Ghost B',
        attachedAt: 10,
      },
    ])
    expect(ctx.agentTeamRoles.roleTeamOf(router)?.subordinates).toEqual([
      { sessionId: 'ghost-a', role: 'tester', label: 'Ghost A' },
      { sessionId: 'ghost-b', role: 'developer', label: 'Ghost B' },
    ])
  })

  it('removes archived role links, excludes archived sessions, and does not restore links on unarchive', async () => {
    const { ctx } = await setup([], new MemoryMediaPool(), { workspaceRegistry: true })
    const router = await createAgent(ctx, 'archive-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'archive-developer', 'agent-team-developer')
    const tester = await createAgent(ctx, 'archive-tester', 'agent-team-tester')
    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(router.id, tester.id)
    const changes: [SessionId, SessionId | undefined][] = []
    const off = ctx.on('agent-team/roles-changed', (childId, leaderId) => {
      changes.push([childId, leaderId])
    })

    await ctx.workspaceRegistry.archiveSession(developer.id)
    expect(ctx.agentTeamRoles.roleTeamOf(router)?.subordinates.map(member => member.sessionId))
      .toEqual([tester.id])
    expect(changes).toContainEqual([developer.id, undefined])
    await vi.waitFor(async () => {
      expect((await ctx.agentTeamRoles.listAssignments()).map(item => item.childId)).toEqual([tester.id])
    })
    expect((await ctx.agentTeamRoles.listRoleSessions(router)).map(member => member.sessionId))
      .not.toContain(developer.id)
    await expect(ctx.agentTeamRoles.assignSubordinate(router.id, developer.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_SESSION_NOT_ELIGIBLE' })
    await expect(ctx.agentTeamRoles.sendMessage(
      router,
      developer.id,
      [{ type: 'text', text: 'stale task' }],
      { signal: new AbortController().signal },
    )).rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_UNAVAILABLE' })

    await ctx.workspaceRegistry.unarchiveSession(developer.id)
    expect(ctx.agentTeamRoles.roleTeamOf(router)?.subordinates.map(member => member.sessionId))
      .toEqual([tester.id])
    expect(await ctx.agentTeamRoles.listAssignments()).toHaveLength(1)

    await ctx.workspaceRegistry.archiveSession(router.id)
    expect(ctx.agentTeamRoles.roleTeamOf(tester)).toMatchObject({ role: 'tester', subordinates: [] })
    expect(ctx.agentTeamRoles.roleTeamOf(tester)?.leader).toBeUndefined()
    await vi.waitFor(async () => {
      expect(await ctx.agentTeamRoles.listAssignments()).toEqual([])
    })
    expect((await ctx.agentTeamRoles.listRoleSessions(tester)).map(member => member.sessionId))
      .not.toContain(router.id)
    off()
  })

  it('hides stored archived links before background cleanup runs', async () => {
    const pool = new MemoryMediaPool()
    seedAssignments(pool, {
      'archived-child': {
        leaderId: 'seed-router',
        childRole: 'developer',
        childLabel: 'Archived Child',
        childCapabilities: '',
        leaderLabel: 'Seed Router',
        leaderCapabilities: '',
        attachedAt: 1,
      },
      'archived-router-child': {
        leaderId: 'archived-router',
        childRole: 'tester',
        childLabel: 'Archived Router Child',
        childCapabilities: '',
        leaderLabel: 'Archived Router',
        leaderCapabilities: '',
        attachedAt: 2,
      },
      'active-child': {
        leaderId: 'seed-router',
        childRole: 'tester',
        childLabel: 'Active Child',
        childCapabilities: '',
        leaderLabel: 'Seed Router',
        leaderCapabilities: '',
        attachedAt: 3,
      },
    })
    const { ctx } = await setup([], pool)
    ctx.provide('workspaceRegistry', {
      archivedSessionIds: [
        brandString<SessionId>('archived-child'),
        brandString<SessionId>('archived-router'),
      ],
    } as never)
    const router = await createAgent(ctx, 'seed-router', 'agent-team-router')

    expect(ctx.agentTeamRoles.roleTeamOf(router)?.subordinates.map(member => member.sessionId))
      .toEqual(['active-child'])
    expect((await ctx.agentTeamRoles.listAssignments()).map(item => item.childId))
      .toEqual(['active-child'])
  })

  it('refreshes stored metadata when the same subordinate changes role, label, or capabilities', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    await mountTitles(ctx)
    const router = await createAgent(ctx, 'update-router', 'agent-team-router')
    const child = await createAgent(ctx, 'update-child', 'agent-team-developer')
    ctx.sessionTitle.rename(router.session, 'Router One')
    ctx.sessionTitle.rename(child.session, 'Child One')
    const first = await ctx.agentTeamRoles.assignSubordinate(router.id, child.id)
    expect(await ctx.agentTeamRoles.assignSubordinate(router.id, child.id)).toEqual(first)

    ctx.sessionTitle.rename(router.session, 'Router Two')
    ctx.sessionTitle.rename(child.session, 'Child Two')
    await ctx.agentPresets.select(child, 'agent-team-tester')
    const updated = await ctx.agentTeamRoles.assignSubordinate(router.id, child.id)
    expect(updated).toMatchObject({
      leaderLabel: 'Router Two',
      childLabel: 'Child Two',
      childRole: 'tester',
      attachedAt: first.attachedAt,
    })
    expect(updated.childCapabilities).toContain('Handles deployment')
  })

  it('filters ineligible sessions and stale live role changes from relationships and discovery', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    const router = await createAgent(ctx, 'edge-router', 'agent-team-router')
    const otherRouter = await createAgent(ctx, 'edge-other-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'edge-developer', 'agent-team-developer')
    const promoted = await createAgent(ctx, 'edge-promoted', 'agent-team-tester')
    const subagent = await createAgent(ctx, 'edge-subagent', 'agent-team-developer', undefined, { origin: 'subagent' })
    const side = await createAgent(ctx, 'edge-side', 'agent-team-tester', undefined, { origin: 'side' })

    await expect(ctx.agentTeamRoles.assignSubordinate(router.id, subagent.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_SESSION_NOT_ELIGIBLE' })
    await expect(ctx.agentTeamRoles.assignSubordinate(side.id, developer.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_SESSION_NOT_ELIGIBLE' })
    expect(ctx.agentTeamRoles.roleTeamOf(subagent)).toBeUndefined()
    expect(ctx.agentTeamRoles.roleTeamOf(side)).toBeUndefined()
    const directory = await ctx.agentTeamRoles.listRoleSessions(router)
    expect(directory.some(member => member.sessionId === subagent.id || member.sessionId === side.id)).toBe(false)

    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(router.id, promoted.id)
    const coldChild = await createAgentHandle(ctx, 'edge-cold-child', 'agent-team-developer')
    const coldLeader = await createAgentHandle(ctx, 'edge-cold-leader', 'agent-team-router')
    const coldSubordinate = await createAgent(ctx, 'edge-cold-subordinate', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(router.id, coldChild.agent.id)
    await ctx.agentTeamRoles.assignSubordinate(coldLeader.agent.id, coldSubordinate.id)
    await coldChild.dispose()
    await coldLeader.dispose()

    await ctx.agentPresets.select(developer, 'standard')
    await ctx.agentPresets.select(promoted, 'agent-team-router')
    await ctx.agentPresets.select(otherRouter, 'standard')

    expect(ctx.agentTeamRoles.roleTeamOf(router)?.subordinates.map(member => member.sessionId))
      .toEqual([coldChild.agent.id])
    expect(ctx.agentTeamRoles.roleTeamOf(developer)).toBeUndefined()
    expect(ctx.agentTeamRoles.roleTeamOf(promoted)?.role).toBe('router')
    expect(ctx.agentTeamRoles.roleTeamOf(coldSubordinate)?.leader?.sessionId).toBe(coldLeader.agent.id)
    expect(ctx.agentTeamRoles.roleTeamOf(otherRouter)).toBeUndefined()
  })

  it('wraps storage failures, tolerates observer errors, and rejects calls after service disposal', async () => {
    const pool = new MemoryMediaPool()
    const { ctx, teamFiber } = await setup([], pool)
    const router = await createAgent(ctx, 'storage-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'storage-developer', 'agent-team-developer')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const off = ctx.on('agent-team/roles-changed', () => { throw new Error('observer failed') })

    pool.failNextWrites = 1
    await expect(ctx.agentTeamRoles.assignSubordinate(router.id, developer.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_STORAGE_FAILED' })
    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('observer failed'))
    off()

    pool.failNextWrites = 1
    await expect(ctx.agentTeamRoles.unassignSubordinate(developer.id))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_STORAGE_FAILED' })
    await ctx.agentTeamRoles.unassignSubordinate(developer.id)
    await expect(ctx.agentTeamRoles.unassignSubordinate(developer.id)).resolves.toBeUndefined()

    const roles = ctx.agentTeamRoles
    await teamFiber.dispose()
    expect(roles.roleTeamOf(router)).toBeUndefined()
    expect(() => roles.listAssignments()).toThrow('Agent Team role storage is unavailable')
    await expect(roles.assignSubordinate(router.id, developer.id))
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
    const router = await createAgent(ctx, 'message-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'message-developer', 'agent-team-developer')
    const plain = await createAgent(ctx, 'message-plain', 'standard')
    const stale = await createAgentHandle(ctx, 'message-stale', 'agent-team-developer')
    await stale.dispose()
    const signal = new AbortController().signal
    const content = [{ type: 'text' as const, text: 'hello' }]

    const aborted = new AbortController()
    aborted.abort(new Error('aborted send'))
    await expect(ctx.agentTeamRoles.sendMessage(router, developer.id, content, { signal: aborted.signal }))
      .rejects.toThrow('aborted send')
    await expect(ctx.agentTeamRoles.sendMessage(stale.agent, undefined, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_UNAUTHORIZED' })
    await expect(ctx.agentTeamRoles.sendMessage(router, developer.id, [
      { type: 'reasoning', text: 'thinking' },
      { type: 'text', text: '   ' },
    ], { signal })).rejects.toMatchObject({ code: 'TEAM_ROLE_INVALID_MESSAGE' })
    await expect(ctx.agentTeamRoles.sendMessage(plain, undefined, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_NOT_MEMBER' })
    await expect(ctx.agentTeamRoles.sendMessage(router, undefined, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_REQUIRED' })
    await expect(ctx.agentTeamRoles.sendMessage(router, developer.id, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_NOT_SUBORDINATE' })
    await expect(ctx.agentTeamRoles.sendMessage(developer, undefined, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_NO_LEADER' })

    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
    await ctx.agentPresets.select(router, 'standard')
    await expect(ctx.agentTeamRoles.sendMessage(developer, undefined, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_NO_LEADER' })
  })

  it('sends subordinate messages to the router and suppresses duplicate completion reports', async () => {
    const { ctx } = await setup()
    registerModel(ctx, 'dedupe-router-model', Array.from({ length: 4 }, () => textResponse('ack')))
    const router = await createAgent(ctx, 'dedupe-router', 'agent-team-router', {
      provider: 'dedupe-router-model',
      model: 'dedupe-router-model',
    })
    const developer = await createAgent(ctx, 'dedupe-developer', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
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
    expect(agentMessages(router, developer.id).filter(text => text.includes('completed its turn'))).toEqual([])

    developer.session.append('turn/start', { turn: 2 })
    developer.session.append('assistant/message', {
      turn: 2,
      step: 1,
      message: assistant([{ type: 'text', text: 'Other result' }]),
      stream: [],
    }, { surfaceOp: 'append' })
    developer.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    await waitForAgentMessage(router, 'Other result')
  })

  it('rejects messages when the caller or recipient relationship changes during target resolution', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    const router = await createAgent(ctx, 'assert-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'assert-developer', 'agent-team-developer')
    const signal = new AbortController().signal
    const content = [{ type: 'text' as const, text: 'hello' }]
    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id, signal)

    const realRoleTeamOf = ctx.agentTeamRoles.roleTeamOf.bind(ctx.agentTeamRoles)
    const teamSpy = vi.spyOn(ctx.agentTeamRoles, 'roleTeamOf')
      .mockImplementationOnce(agent => realRoleTeamOf(agent))
      .mockReturnValueOnce(undefined)
    await expect(ctx.agentTeamRoles.sendMessage(router, developer.id, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_RELATION_CHANGED' })
    teamSpy.mockRestore()

    const originalResume = ctx.agents.resume.bind(ctx.agents)
    const variants = ['unassign', 'standard', 'router'] as const
    for (const variant of variants) {
      const child = await createAgentHandle(ctx, `assert-cold-${variant}`, 'agent-team-developer')
      await ctx.agentTeamRoles.assignSubordinate(router.id, child.agent.id)
      materializeSession(child.agent)
      await child.dispose()
      const resumeSpy = vi.spyOn(ctx.agents, 'resume').mockImplementation(async (options) => {
        const handle = await originalResume(options)
        if (variant === 'unassign') await ctx.agentTeamRoles.unassignSubordinate(child.agent.id)
        if (variant === 'standard') handle.agent.session.append('agent-preset/selected', { agentPreset: 'standard' })
        if (variant === 'router') handle.agent.session.append('agent-preset/selected', { agentPreset: 'agent-team-router' })
        return handle
      })
      await expect(ctx.agentTeamRoles.sendMessage(router, child.agent.id, content, { signal }))
        .rejects.toMatchObject({ code: 'TEAM_ROLE_RELATION_CHANGED' })
      resumeSpy.mockRestore()
    }

    const coldLeader = await createAgentHandle(ctx, 'assert-cold-leader', 'agent-team-router')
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
    registerModel(ctx, 'resume-router-model', [textResponse('router ack')])
    const childAdapter = registerModel(ctx, 'child-model', [textResponse('child work')])
    const router = await createAgent(ctx, 'resume-router', 'agent-team-router', {
      provider: 'resume-router-model',
      model: 'resume-router-model',
    })
    const childHandle = await createAgentHandle(ctx, 'resume-child', 'agent-team-developer', {
      provider: 'child-model',
      model: 'child-model',
    })
    const childId = childHandle.agent.id
    await ctx.agentTeamRoles.assignSubordinate(router.id, childId)
    materializeSession(childHandle.agent)
    await childHandle.dispose()

    const selection = vi.spyOn(ctx.agentDefaultModel, 'currentSelection')
    const realResume = ctx.agents.resume.bind(ctx.agents)
    const resumeSpy = vi.spyOn(ctx.agents, 'resume').mockImplementation(options => realResume(options))
    const signal = new AbortController().signal
    await Promise.all([
      ctx.agentTeamRoles.sendMessage(router, childId, [{ type: 'text', text: 'first' }], { signal }),
      ctx.agentTeamRoles.sendMessage(router, childId, [{ type: 'text', text: 'second' }], { signal }),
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
      && event.data.source.senderSessionId === router.id)).toBe(true)
  })

  it('reports cold target failures, races, and cancellation while restoring', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    const router = await createAgent(ctx, 'failure-router', 'agent-team-router')
    const makeColdChild = async (id: string, preset = 'agent-team-developer') => {
      const handle = await createAgentHandle(ctx, id, preset)
      await ctx.agentTeamRoles.assignSubordinate(router.id, handle.agent.id)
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
    await expect(ctx.agentTeamRoles.sendMessage(router, readFailure.id, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_UNAVAILABLE' })
    observeSpy.mockRestore()

    const noCwd = await createAgentHandle(ctx, 'resume-no-cwd', 'agent-team-developer', undefined, { withCwd: false })
    await ctx.agentTeamRoles.assignSubordinate(router.id, noCwd.agent.id)
    materializeSession(noCwd.agent)
    await noCwd.dispose()
    await expect(ctx.agentTeamRoles.sendMessage(router, noCwd.agent.id, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_UNAVAILABLE' })

    const genericFailure = await makeColdChild('resume-generic-failure')
    const realResume = ctx.agents.resume.bind(ctx.agents)
    const resumeSpy = vi.spyOn(ctx.agents, 'resume')
    resumeSpy.mockRejectedValueOnce(new Error('resume failed'))
    await expect(ctx.agentTeamRoles.sendMessage(router, genericFailure.id, content, { signal }))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_UNAVAILABLE' })
    resumeSpy.mockImplementationOnce(async (options) => {
      await realResume(options)
      throw new Error('raced restore')
    })
    await expect(ctx.agentTeamRoles.sendMessage(router, genericFailure.id, content, { signal }))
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
    const sending = ctx.agentTeamRoles.sendMessage(router, cancelled.id, content, { signal: controller.signal })
    await vi.waitFor(() => { expect(delayedResume).toHaveBeenCalledOnce() })
    controller.abort(new Error('wake cancelled'))
    await expect(sending).rejects.toThrow('wake cancelled')
    gate.resolve(undefined)
    await vi.waitFor(() => { expect(ctx.agents.get(cancelled.id)).toBeDefined() })
  })

  it('rejects cold targets whose preset roster or resume eligibility is unavailable', async () => {
    const noPreset = await setup()
    const routerNoRoster = await createAgent(noPreset.ctx, 'noroster-router', 'agent-team-router')
    const childNoRoster = await createAgentHandle(noPreset.ctx, 'noroster-child', 'agent-team-developer')
    await noPreset.ctx.agentTeamRoles.assignSubordinate(routerNoRoster.id, childNoRoster.agent.id)
    materializeSession(childNoRoster.agent)
    await childNoRoster.dispose()
    await expect(noPreset.ctx.agentTeamRoles.sendMessage(
      routerNoRoster,
      childNoRoster.agent.id,
      [{ type: 'text', text: 'hello' }],
      { signal: new AbortController().signal },
    )).rejects.toMatchObject({ code: 'TEAM_ROLE_TARGET_UNAVAILABLE' })

    const pool = new MemoryMediaPool()
    seedAssignments(pool, {
      'origin-subagent': {
        leaderId: 'origin-router',
        childRole: 'developer',
        childLabel: 'Subagent',
        childCapabilities: '',
        leaderLabel: 'Origin Router',
        leaderCapabilities: '',
        attachedAt: 1,
      },
      'origin-side': {
        leaderId: 'origin-router',
        childRole: 'developer',
        childLabel: 'Side',
        childCapabilities: '',
        leaderLabel: 'Origin Router',
        leaderCapabilities: '',
        attachedAt: 2,
      },
    })
    const { ctx } = await setup([], pool)
    const router = await createAgent(ctx, 'origin-router', 'agent-team-router')
    for (const [id, origin] of [['origin-subagent', 'subagent'], ['origin-side', 'side']] as const) {
      const child = await createAgentHandle(ctx, id, 'agent-team-developer', undefined, { origin })
      materializeSession(child.agent)
      await child.dispose()
      await expect(ctx.agentTeamRoles.sendMessage(
        router,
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
        leaderId: 'presetless-router',
        childRole: 'developer',
        childLabel: 'Presetless Child',
        childCapabilities: '',
        leaderLabel: 'Presetless Router',
        leaderCapabilities: '',
        attachedAt: 1,
      },
    })
    const { ctx } = await setup([textResponse('child reply'), textResponse('router ack')], pool)
    const router = await createAgent(ctx, 'presetless-router', 'agent-team-router')
    const child = await createAgentHandle(ctx, 'presetless-child', undefined)
    materializeSession(child.agent)
    await child.dispose()
    await expect(ctx.agentTeamRoles.sendMessage(
      router,
      brandString<SessionId>('presetless-child'),
      [{ type: 'text', text: 'hello' }],
      { signal: new AbortController().signal },
    )).rejects.toMatchObject({ code: 'TEAM_ROLE_RELATION_CHANGED' })
    await vi.waitFor(() => { expect(ctx.agents.get(brandString<SessionId>('presetless-child'))).toBeDefined() })
  })

  it('reports streamed fallback and terminal outcomes while skipping empty and non-text turns', async () => {
    const { ctx } = await setup()
    registerModel(ctx, 'report-router-model', Array.from({ length: 12 }, () => textResponse('ack')))
    const router = await createAgent(ctx, 'report-router', 'agent-team-router', {
      provider: 'report-router-model',
      model: 'report-router-model',
    })
    const developer = await createAgent(ctx, 'report-developer', 'agent-team-developer')
    const unassigned = await createAgent(ctx, 'report-unassigned', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
    const reports = () => agentMessages(router, developer.id)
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
    expect(agentMessages(router)).not.toContainEqual(expect.stringContaining('unassigned output'))
  })

  it('skips completion delivery when the router role or assignment changes mid-delivery', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    registerModel(ctx, 'change-router-model', Array.from({ length: 6 }, () => textResponse('ack')))
    const router = await createAgent(ctx, 'change-router', 'agent-team-router', {
      provider: 'change-router-model',
      model: 'change-router-model',
    })
    const developer = await createAgent(ctx, 'change-developer', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
    developer.session.append('turn/start', { turn: 1 })
    developer.session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: assistant([{ type: 'text', text: 'lost role report' }]),
      stream: [],
    }, { surfaceOp: 'append' })
    developer.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    router.session.append('agent-preset/selected', { agentPreset: 'standard' })
    await Promise.resolve()
    await Promise.resolve()
    expect(agentMessages(router, developer.id)).not.toContainEqual(expect.stringContaining('lost role report'))

    const realResume = ctx.agents.resume.bind(ctx.agents)
    for (const variant of ['unassign', 'reassign'] as const) {
      const coldRouter = await createAgentHandle(ctx, `change-cold-router-${variant}`, 'agent-team-router')
      const coldChild = await createAgentHandle(ctx, `change-cold-child-${variant}`, 'agent-team-developer')
      await ctx.agentTeamRoles.assignSubordinate(coldRouter.agent.id, coldChild.agent.id)
      materializeSession(coldRouter.agent)
      materializeSession(coldChild.agent)
      await coldRouter.dispose()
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
        const replacement = await createAgent(ctx, `change-replacement-${variant}`, 'agent-team-router')
        await ctx.agentTeamRoles.assignSubordinate(replacement.id, coldChild.agent.id)
      }
      gate.resolve(undefined)
      await vi.waitFor(() => { expect(ctx.agents.get(coldRouter.agent.id)).toBeDefined() })
      resumeSpy.mockRestore()
      const resumedRouter = ctx.agents.get(coldRouter.agent.id)
      expect(resumedRouter).toBeDefined()
      expect(agentMessages(resumedRouter!, coldChild.agent.id))
        .not.toContainEqual(expect.stringContaining(`report ${variant}`))
    }
  })

  it('logs a completion report that cannot resolve its cold router', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    const router = await createAgentHandle(ctx, 'failed-report-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'failed-report-developer', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(router.agent.id, developer.id)
    materializeSession(router.agent)
    await router.dispose()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    vi.spyOn(ctx.agents, 'resume').mockRejectedValueOnce(new Error('router unavailable'))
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
    const router = await createAgent(ctx, 'projection-router', 'agent-team-router')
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
    await expect(ctx.agentTeamRoles.assignSubordinate(router.id, child.id, signal))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_CHILD_NOT_MEMBER' })
    projected = undefined
    await expect(ctx.agentTeamRoles.assignSubordinate(router.id, child.id, signal))
      .resolves.toMatchObject({ childId: child.id, childRole: 'developer' })
    failChildRead = true
    await expect(ctx.agentTeamRoles.assignSubordinate(router.id, child.id, signal))
      .rejects.toThrow('observation failed')
    observeSpy.mockRestore()
  })

  it('lists role sessions from a descending corpus and handles failed or vanished cold reads', async () => {
    const { ctx } = await setup()
    const router = await createAgent(ctx, 'corpus-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'corpus-developer', 'agent-team-developer')
    const tester = await createAgent(ctx, 'corpus-tester', 'agent-team-tester')
    const coldTester = await createAgentHandle(ctx, 'corpus-cold-tester', 'agent-team-tester')
    const noPreset = await createAgentHandle(ctx, 'corpus-no-preset', undefined)
    materializeSession(coldTester.agent)
    materializeSession(noPreset.agent)
    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(router.id, tester.id)
    await coldTester.dispose()
    await noPreset.dispose()

    const realList = ctx.sessionQuery.listSessions.bind(ctx.sessionQuery)
    const listSpy = vi.spyOn(ctx.sessionQuery, 'listSessions').mockImplementation(async signal =>
      [...(await realList(signal))].reverse())
    expect((await ctx.agentTeamRoles.listRoleSessions(router)).map(member => member.sessionId))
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
    expect((await ctx.agentTeamRoles.listRoleSessions(router)).map(member => member.sessionId))
      .toEqual([developer.id, tester.id])
    failMode = 'error'
    await expect(ctx.agentTeamRoles.listRoleSessions(router)).rejects.toThrow('read failed')
    observeSpy.mockRestore()

    const staleRouter = await createAgentHandle(ctx, 'corpus-stale-router', 'agent-team-router')
    const roles = ctx.agentTeamRoles
    await staleRouter.dispose()
    await expect(roles.listRoleSessions(staleRouter.agent))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_UNAUTHORIZED' })
  })

  it('skips completion delivery when a subordinate loses its role mid-turn', async () => {
    const pool = new MemoryMediaPool()
    seedAssignments(pool, {
      'midturn-standard': {
        leaderId: 'midturn-router',
        childRole: 'developer',
        childLabel: 'Standard Midturn',
        childCapabilities: '',
        leaderLabel: 'Midturn Router',
        leaderCapabilities: '',
        attachedAt: 1,
      },
      'midturn-router-child': {
        leaderId: 'midturn-router',
        childRole: 'developer',
        childLabel: 'Router Midturn',
        childCapabilities: '',
        leaderLabel: 'Midturn Router',
        leaderCapabilities: '',
        attachedAt: 2,
      },
    })
    const { ctx } = await setup([], pool)
    await mountPresets(ctx)
    const router = await createAgent(ctx, 'midturn-router', 'agent-team-router')
    for (const [id, nextPreset] of [
      ['midturn-standard', 'standard'],
      ['midturn-router-child', 'agent-team-router'],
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
    expect(agentMessages(router)).toEqual([])
  })

  it('stops a pending completion report when the service disposes', async () => {
    const { ctx, teamFiber } = await setup()
    await mountPresets(ctx)
    const router = await createAgentHandle(ctx, 'dispose-router', 'agent-team-router')
    const child = await createAgent(ctx, 'dispose-child', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(router.agent.id, child.id)
    materializeSession(router.agent)
    await router.dispose()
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
    expect(ctx.agents.get(router.agent.id)).toBeUndefined()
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

  it('shares the router task board across attached role sessions and enforces change authority', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    const router = await createAgent(ctx, 'board-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'board-developer', 'agent-team-developer')
    const developerTwo = await createAgent(ctx, 'board-developer-two', 'agent-team-developer')
    const tester = await createAgent(ctx, 'board-tester', 'agent-team-tester')
    const unassigned = await createAgent(ctx, 'board-unassigned', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
    await ctx.agentTeamRoles.assignSubordinate(router.id, developerTwo.id)
    await ctx.agentTeamRoles.assignSubordinate(router.id, tester.id)

    expect(ctx.agentTeamRoles.canUseTaskBoard(router)).toBe(true)
    expect(ctx.agentTeamRoles.canUseTaskBoard(developer)).toBe(true)
    expect(ctx.agentTeamRoles.canUseTaskBoard(unassigned)).toBe(false)
    expect(await ctx.agentTeamRoles.resolveRoleTaskOwner(router, 'tester')).toBe(tester.id)
    expect(await ctx.agentTeamRoles.resolveRoleTaskOwner(router, 'router')).toBe(router.id)
    await expect(ctx.agentTeamRoles.resolveRoleTaskOwner(router, 'developer'))
      .rejects.toMatchObject({ code: 'TEAM_ROLE_AMBIGUOUS' })
    await expect(ctx.agentTeamRoles.resolveRoleTaskOwner(router, 'analyst'))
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
    const assigned = await ctx.agentTeamRoles.updateRoleTask(router, {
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
    expect(router.session.snapshotEvents().filter(event => event.type === 'team/task')).toHaveLength(4)
    expect(ctx.sessionProjections.getProjections(router.session).values.agentTeam).toMatchObject({
      tasks: [{ id: 'task-1', status: 'completed' }],
    })
  })

  it('restores a cold router before reading or mutating the shared role task board', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    const router = await createAgentHandle(ctx, 'cold-board-router', 'agent-team-router')
    const developer = await createAgent(ctx, 'cold-board-developer', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(router.agent.id, developer.id)
    const created = await ctx.agentTeamRoles.createRoleTask(router.agent, {
      subject: 'Cold router task',
      description: 'Read and claim after router unload.',
    })
    materializeSession(router.agent)
    await router.dispose()

    expect(await ctx.agentTeamRoles.listRoleTasks(developer)).toMatchObject([
      { id: created.id, status: 'pending', ready: true },
    ])
    expect(ctx.agents.get(router.agent.id)).toBeDefined()
    const claimed = await ctx.agentTeamRoles.updateRoleTask(developer, {
      taskId: created.id,
      expectedRevision: created.revision,
      action: 'claim',
    })
    expect(claimed).toMatchObject({ status: 'in_progress', ownerId: developer.id })
  })

  it('records typed reports in the router log, updates routing cards, and suppresses duplicate final text', async () => {
    const { ctx } = await setup()
    await mountPresets(ctx)
    registerModel(ctx, 'typed-report-router', Array.from({ length: 6 }, () => textResponse('ack')))
    const router = await createAgent(ctx, 'typed-report-router', 'agent-team-router', {
      provider: 'typed-report-router',
      model: 'typed-report-router',
    })
    const developer = await createAgent(ctx, 'typed-report-developer', 'agent-team-developer')
    const unassigned = await createAgent(ctx, 'typed-report-unassigned', 'agent-team-developer')
    await ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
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
    expect(agentMessages(router, developer.id)).toEqual([])
    let directory = await ctx.agentTeamRoles.listRoleSessions(router)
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
    await waitForAgentMessage(router, '"report_id":"report-2"')
    const [message] = agentMessages(router, developer.id)
    expect(message).toContain('"state":"blocked"')
    expect(message).toContain('"task_id":"task-1"')
    expect(message).toContain('"needed_from":"user"')
    expect(message).toContain('"smallest_action":"Grant staging read-only access."')
    directory = await ctx.agentTeamRoles.listRoleSessions(router)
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
      summary: 'Waiting for router guidance.',
    })
    await waitForAgentMessage(router, '"report_id":"report-3"')
    developer.session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: assistant([{ type: 'text', text: 'duplicate final text' }]),
      stream: [],
    }, { surfaceOp: 'append' })
    developer.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await Promise.resolve()
    expect(agentMessages(router, developer.id).some(text => text.includes('duplicate final text'))).toBe(false)

    developer.session.append('turn/start', { turn: 2 })
    developer.session.append('assistant/message', {
      turn: 2,
      step: 1,
      message: assistant([{ type: 'text', text: 'Final result' }]),
      stream: [],
    }, { surfaceOp: 'append' })
    developer.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    await waitForAgentMessage(router, 'Final result')
    expect(agentMessages(router, developer.id).some(text => text.includes('finished a turn'))).toBe(true)
    await expect(ctx.agentTeamRoles.submitReport(unassigned, {
      state: 'progress',
      summary: 'No router.',
    })).rejects.toMatchObject({ code: 'TEAM_ROLE_NO_LEADER' })
    await expect(ctx.agentTeamRoles.submitReport(router, {
      state: 'progress',
      summary: 'Router cannot report upward.',
    })).rejects.toMatchObject({ code: 'TEAM_ROLE_NOT_SUBORDINATE' })
  })

  it('restores role tasks and latest report cards after restart', async () => {
    const pool = new MemoryMediaPool()
    const first = await setup([], pool)
    await mountPresets(first.ctx)
    const router = await createAgent(first.ctx, 'restart-role-router', 'agent-team-router')
    const developer = await createAgent(first.ctx, 'restart-role-developer', 'agent-team-developer')
    await first.ctx.agentTeamRoles.assignSubordinate(router.id, developer.id)
    const task = await first.ctx.agentTeamRoles.createRoleTask(router, {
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
    await first.ctx.sessions.flush(router.session)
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
    const resumedRouter = await resume(router.id, 'agent-team-router')
    const resumedDeveloper = await resume(developer.id, 'agent-team-developer')
    expect(await second.ctx.agentTeamRoles.listRoleTasks(resumedDeveloper.agent)).toMatchObject([
      { id: task.id, subject: 'Persisted role task', status: 'pending' },
    ])
    const directory = await second.ctx.agentTeamRoles.listRoleSessions(resumedRouter.agent)
    expect(directory.find(member => member.sessionId === developer.id)?.latestReport).toMatchObject({
      reportId: 'report-1',
      state: 'ready',
      summary: 'Persisted report.',
      taskId: task.id,
    })
  })
})
