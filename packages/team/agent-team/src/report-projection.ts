/** Host-only projection of structured role-team reports stored in the coordinator Session log. */

import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionEvent, SessionHeader, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { TeamError } from './error.ts'
import type {
  RoleTeamReportCard,
  TeamId,
  TeamReportId,
  TeamReportSnapshot,
  TeamTaskId,
} from './types.ts'

const nonNegativeSafeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const positiveSafeInteger = nonNegativeSafeInteger.min(1)
const sessionIdSchema = z.string().min(1).transform(value => brandString<SessionId>(value))
const teamIdSchema = z.string().min(1).transform(value => brandString<TeamId>(value))
const numericTaskIdPattern = /^task-(\d+)$/u
const numericReportIdPattern = /^report-(\d+)$/u
const teamTaskIdSchema = z.string().min(1).refine((value) => {
  const match = numericTaskIdPattern.exec(value)
  return match === null || Number.isSafeInteger(Number(match[1]))
}, { message: 'numeric task id suffix must be a safe integer' }).transform(value => brandString<TeamTaskId>(value))
const teamReportIdSchema = z.string().min(1).refine((value) => {
  const match = numericReportIdPattern.exec(value)
  return match !== null && Number.isSafeInteger(Number(match[1]))
}, { message: 'report id must use report-<n> with a safe integer' }).transform(value => brandString<TeamReportId>(value))

const verificationSchema = z.object({
  command: z.string(),
  result: z.enum(['pass', 'fail', 'not_run']),
  summary: z.string().exactOptional(),
}).strict()

const artifactSchema = z.object({
  kind: z.enum(['branch', 'commit', 'file', 'url', 'other']),
  ref: z.string(),
}).strict()

const blockerKindSchema = z.enum(['dependency', 'permission', 'decision', 'environment', 'other'])
const reportStateSchema = z.enum(['progress', 'waiting', 'ready', 'blocked', 'failed', 'dropped'])
const reportNeededFromSchema = z.enum(['coordinator', 'user', 'external'])
const persistedReportNeededFromSchema = z.enum(['router', 'user', 'external'])

const blockerFields = {
  kind: blockerKindSchema,
  detail: z.string(),
  smallestAction: z.string().exactOptional(),
}

const persistedBlockerSchema = z.object({
  ...blockerFields,
  neededFrom: persistedReportNeededFromSchema,
}).strict()

const blockerSchema = z.object({
  ...blockerFields,
  neededFrom: reportNeededFromSchema,
}).strict()

const reportSnapshotFields = {
  id: teamReportIdSchema,
  teamId: teamIdSchema,
  agentId: sessionIdSchema,
  agentRole: z.string().min(1),
  taskId: teamTaskIdSchema.exactOptional(),
  state: reportStateSchema,
  summary: z.string(),
  verification: z.array(verificationSchema),
  artifacts: z.array(artifactSchema),
  nextAction: z.string().exactOptional(),
  retryable: z.boolean(),
}

const persistedTeamReportSnapshotSchema = z.object({
  ...reportSnapshotFields,
  blocker: persistedBlockerSchema.exactOptional(),
}).strict().refine(report => report.state !== 'blocked' || report.blocker !== undefined, {
  message: 'blocked reports require a blocker',
})

const teamReportSnapshotSchema = z.object({
  ...reportSnapshotFields,
  blocker: blockerSchema.exactOptional(),
}).strict().refine(report => report.state !== 'blocked' || report.blocker !== undefined, {
  message: 'blocked reports require a blocker',
})

const teamReportEventSelectorSchema = z.object({
  version: nonNegativeSafeInteger,
  teamId: teamIdSchema,
}).loose()

const teamReportEventSchema = z.object({
  version: z.literal(1),
  teamId: teamIdSchema,
  report: persistedTeamReportSnapshotSchema,
}).strict()

/** Checkpoint-safe report state owned by one coordinator Session. */
export interface TeamReportProjectionState {
  readonly id: TeamId
  readonly nextReportNumber: number
  readonly latestByAgent: Readonly<Record<string, TeamReportSnapshot>>
}

const teamReportProjectionEntrySchema = z.object({
  id: teamIdSchema,
  nextReportNumber: positiveSafeInteger,
  latestByAgent: z.record(z.string(), teamReportSnapshotSchema),
}).strict() as z.ZodType<TeamReportProjectionState>

/** Build one visible failure for a corrupt persisted report record. */
function invalidReport(cause?: unknown): TeamError {
  return new TeamError(
    'persisted Agent Team report payload is invalid',
    'TEAM_STATE_CORRUPT',
    cause === undefined ? undefined : { cause },
  )
}

/** Extract the numeric suffix of a validated report id. */
function reportNumber(id: TeamReportId): number {
  const match = numericReportIdPattern.exec(id)
  /* v8 ignore next -- teamReportIdSchema validated this id before the projection reads it. */
  if (match === null) throw invalidReport()
  return Number(match[1])
}

/** Convert one historical router-owned blocker into the public coordinator value. */
function publicReportOf(persisted: z.infer<typeof persistedTeamReportSnapshotSchema>): TeamReportSnapshot {
  const { blocker, ...report } = persisted
  if (blocker === undefined) return report
  return {
    ...report,
    blocker: {
      ...blocker,
      neededFrom: blocker.neededFrom === 'router' ? 'coordinator' : blocker.neededFrom,
    },
  }
}

/** Fold one committed report event for the coordinator Session's own team. */
function applyReportEvent(state: TeamReportProjectionState, event: SessionEvent): TeamReportProjectionState {
  if (event.type !== 'team/report') return state
  let report: TeamReportSnapshot
  try {
    const selector = teamReportEventSelectorSchema.parse(event.data)
    if (selector.teamId !== state.id) return state
    if (selector.version !== 1) throw invalidReport()
    report = publicReportOf(teamReportEventSchema.parse(event.data).report)
  } catch (error: unknown) {
    if (error instanceof TeamError) throw error
    throw invalidReport(error)
  }
  const number = reportNumber(report.id)
  if (number < state.nextReportNumber) throw invalidReport()
  return {
    ...state,
    nextReportNumber: number + 1,
    latestByAgent: { ...state.latestByAgent, [report.agentId]: report },
  }
}

/**
 * Project the latest structured report for each reporting agent.
 * Full report history remains in the coordinator Session's append-only event log.
 */
export const teamReportProjectionDefinition = {
  key: 'teamReports',
  // Version 2 exposes the retired `router` blocker owner as `coordinator`.
  stateVersion: 2,
  stateSchema: teamReportProjectionEntrySchema,
  init: (header: SessionHeader, _inheritedEventCount: SessionLogOffset) => ({
    id: brandString<TeamId>(header.id),
    nextReportNumber: 1,
    latestByAgent: {},
  }),
  apply: applyReportEvent,
} satisfies ProjectionDefinition<'teamReports', TeamReportProjectionState>

/**
 * Reduce a durable report to the compact card carried by role-team directory entries.
 * @param report - latest durable report snapshot.
 * @returns compact report-card value.
 */
export function teamReportCardOf(report: TeamReportSnapshot): RoleTeamReportCard {
  return {
    reportId: report.id,
    state: report.state,
    summary: report.summary,
    ...(report.taskId === undefined ? {} : { taskId: report.taskId }),
    ...(report.nextAction === undefined ? {} : { nextAction: report.nextAction }),
    ...(report.blocker === undefined ? {} : { blocker: report.blocker }),
    retryable: report.retryable,
  }
}
