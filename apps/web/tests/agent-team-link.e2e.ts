/** Keyless Web coverage for new-session Agent Team linking and archive detachment. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ReplayEntry, ReplayOverrideDoc } from '@deepseek-ai/dsh-llm-replay'
import {
  launchWebScaffold, watchConsole, type WebScaffold,
} from './scaffold.ts'
import {
  connectFreshWorkspace, newEnglishPage, saveFailureShot, writeComposerDraft,
} from './support.ts'

const COORDINATOR = 'agent-team-coordinator'
const DEVELOPER = 'agent-team-developer'
const CHILD_FIXTURE = fileURLToPath(
  new URL('../../../snapshots/web/chat-preset/session.v4.jsonl', import.meta.url),
)

function reply(text: string): ReplayEntry {
  return {
    kind: 'chunks',
    chunks: [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text },
      { type: 'block-end', index: 0, block: { type: 'text', text } },
      { type: 'usage', usage: { inputTokens: 8, outputTokens: text.length } },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  }
}

function firstUserText(agent: Agent): string {
  const event = agent.session.snapshotEvents().find(candidate =>
    candidate.type === 'user/message' && candidate.data.source.kind === 'user')
  if (event?.type !== 'user/message') return ''
  return event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

function turnEndKind(agent: Agent): string | undefined {
  const event = [...agent.session.snapshotEvents()].reverse().find(candidate => candidate.type === 'turn/end')
  return event?.type === 'turn/end' ? event.data.reason.kind : undefined
}

async function waitForBlankAgent(scaffold: WebScaffold, preset: string): Promise<Agent> {
  let found: Agent | undefined
  await expect.poll(() => {
    found = scaffold.ctx.agents.list().find(agent =>
      scaffold.ctx.agentPresets.composedPreset(agent.ctx) === preset
      && !agent.session.snapshotEvents().some(event => event.type === 'turn/start'))
    return found?.id
  }, { timeout: 15_000 }).toBeDefined()
  if (found === undefined) throw new Error(`missing blank ${preset} Agent`)
  return found
}

async function selectPreset(page: Page, current: string, next: string): Promise<void> {
  await page.getByRole('button', { name: current, exact: true }).click()
  await page.getByRole('menuitem', { name: new RegExp(`^${next} `) }).click()
  await page.getByRole('button', { name: next, exact: true }).waitFor({ timeout: 15_000 })
}

async function sendPrompt(page: Page, scaffold: WebScaffold, agent: Agent, text: string): Promise<void> {
  const composer = page.locator(`[data-conversation-session="${agent.id}"] [data-composer-input][contenteditable="true"]`)
  await composer.waitFor({ timeout: 15_000 })
  const settled = scaffold.whenTurnSettled(30_000)
  await writeComposerDraft(page, composer, text)
  await composer.press('ControlOrMeta+Enter')
  await settled
}

async function newBlankSession(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'New session', exact: true }).filter({ hasText: 'New Session' }).click()
  await page.getByRole('button', { name: 'Standard mode', exact: true }).waitFor({ timeout: 15_000 })
}

describe('web e2e: Agent Team new-session link flow', () => {
  let replayDir: string
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    replayDir = await mkdtemp(join(tmpdir(), 'dsh-web-e2e-team-link-'))
    const replayOverride = join(replayDir, 'replay.override.json')
    const script: ReplayOverrideDoc = [reply('Developer one ready.')]
    await writeFile(replayOverride, JSON.stringify(script))
    scaffold = await launchWebScaffold({
      replayFixture: join(replayDir, 'override-only.jsonl'),
      replayOverride,
      replayChildFixtures: [CHILD_FIXTURE, CHILD_FIXTURE, CHILD_FIXTURE],
    })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd, 'agent-team-link')
  }, 120_000)

  afterAll(async () => {
    try {
      await browser?.close()
    } finally {
      try {
        await scaffold?.close()
      } finally {
        await rm(replayDir, { recursive: true, force: true })
      }
    }
  })

  it('links free subagents to a new coordinator, detaches an archived child, and links a new subagent to the existing coordinator', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-agent-team-link'))
    const link = page.locator('[data-slot="conversation.hero.options"] [data-role-team-link]')

    await selectPreset(page, 'Standard mode', 'AT-developer')
    await link.waitFor({ timeout: 15_000 })
    expect(await page.locator('[data-sidebar-right-tab]').filter({ hasText: 'Link Agent Team' }).count()).toBe(0)
    await link.click()
    let menu = page.getByRole('menu')
    await menu.waitFor({ timeout: 10_000 })
    await menu.getByText('No coordinator sessions are available. Link this session later from the Session menu.').waitFor()
    await page.locator('[data-conversation-scroll]').click({ position: { x: 8, y: 8 } })
    await menu.waitFor({ state: 'detached', timeout: 10_000 })
    await link.click()
    menu = page.getByRole('menu')
    await menu.waitFor({ timeout: 10_000 })
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached', timeout: 10_000 })
    const developerOne = await waitForBlankAgent(scaffold, DEVELOPER)
    await sendPrompt(page, scaffold, developerOne, 'Prepare developer one.')
    expect(turnEndKind(developerOne)).toBe('completed')
    await expect.poll(() => link.count(), { timeout: 15_000 }).toBe(0)

    await newBlankSession(page)
    await selectPreset(page, 'Standard mode', 'AT-developer')
    await link.waitFor({ timeout: 15_000 })
    const developerTwo = await waitForBlankAgent(scaffold, DEVELOPER)
    await sendPrompt(page, scaffold, developerTwo, 'Prepare developer two.')
    expect(turnEndKind(developerTwo)).toBe('completed')
    await expect.poll(() => link.count(), { timeout: 15_000 }).toBe(0)

    await newBlankSession(page)
    await selectPreset(page, 'Standard mode', 'AT-coordinator')
    await link.waitFor({ timeout: 15_000 })
    await link.click()
    menu = page.getByRole('menu')
    await menu.waitFor({ timeout: 10_000 })
    await menu.getByRole('menuitem', { name: new RegExp(developerOne.id) }).click()
    await menu.getByRole('menuitem', { name: new RegExp(developerTwo.id) }).click()
    const coordinatorSettled = scaffold.whenTurnSettled(30_000)
    await menu.getByRole('menuitem', { name: 'Confirm', exact: true }).click()
    await coordinatorSettled
    await expect.poll(() => link.count(), { timeout: 15_000 }).toBe(0)

    const coordinator = scaffold.ctx.agents.list().find(agent =>
      scaffold.ctx.agentPresets.composedPreset(agent.ctx) === COORDINATOR)
    if (coordinator === undefined) throw new Error('new coordinator Session was not created')
    expect(turnEndKind(coordinator)).toBe('completed')
    const linkedIds = [developerOne.id, developerTwo.id].sort()
    await expect.poll(async () => (await scaffold.ctx.agentTeamRoles.listAssignments())
      .filter(item => item.leaderId === coordinator.id)
      .map(item => item.childId)
      .sort()).toEqual(linkedIds)
    const coordinatorTeam = scaffold.ctx.agentTeamRoles.roleTeamOf(coordinator)
    expect(coordinatorTeam?.subordinates.map(member => member.sessionId).sort()).toEqual(linkedIds)
    const coordinatorPrompt = firstUserText(coordinator)
    expect(coordinatorPrompt).toMatch(/^Linked to .+\.$/)
    for (const member of coordinatorTeam!.subordinates) expect(coordinatorPrompt).toContain(member.label)

    await scaffold.ctx.workspaceRegistry.archiveSession(developerOne.id)
    await expect.poll(async () => (await scaffold.ctx.agentTeamRoles.listAssignments())
      .map(item => item.childId)).toEqual([developerTwo.id])
    expect(scaffold.ctx.agentTeamRoles.roleTeamOf(coordinator)?.subordinates.map(member => member.sessionId))
      .toEqual([developerTwo.id])

    await newBlankSession(page)
    await selectPreset(page, 'Standard mode', 'AT-developer')
    await link.waitFor({ timeout: 15_000 })
    const developerThree = await waitForBlankAgent(scaffold, DEVELOPER)
    await link.click()
    menu = page.getByRole('menu')
    await menu.waitFor({ timeout: 10_000 })
    await menu.getByRole('menuitem', { name: new RegExp(coordinator.id) }).click()
    const developerSettled = scaffold.whenTurnSettled(30_000)
    await menu.getByRole('menuitem', { name: 'Confirm', exact: true }).click()
    await developerSettled
    await expect.poll(() => link.count(), { timeout: 15_000 }).toBe(0)

    await expect.poll(async () => (await scaffold.ctx.agentTeamRoles.listAssignments())
      .filter(item => item.leaderId === coordinator.id)
      .map(item => item.childId)
      .sort()).toEqual([developerTwo.id, developerThree.id].sort())
    const developerTeam = scaffold.ctx.agentTeamRoles.roleTeamOf(developerThree)
    expect(developerTeam?.leader?.sessionId).toBe(coordinator.id)
    expect(turnEndKind(developerThree)).toBe('completed')
    expect(firstUserText(developerThree)).toBe(`Linked to ${developerTeam!.leader!.label}.`)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 120_000)
})
