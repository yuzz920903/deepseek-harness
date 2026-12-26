/** Browser-safe Agent Team role preset helpers. */

/** Prefix shared by shipped Agent Team role preset identifiers. */
export const AGENT_TEAM_ROLE_PRESET_PREFIX = 'agent-team-'

/** Alternate prefix accepted for Agent Team role preset identifiers. */
export const AGENT_TEAM_ROLE_PRESET_ALIAS_PREFIX = 'AT-'

/** Role suffix reserved for the session that leads a role group. */
export const AGENT_TEAM_COORDINATOR_ROLE = 'coordinator'

/** Historical leader role and preset suffix retained for Session and report compatibility. */
const LEGACY_AGENT_TEAM_COORDINATOR_ROLE = 'router'

const ROLE_PRESET_PREFIXES = [
  AGENT_TEAM_ROLE_PRESET_PREFIX,
  AGENT_TEAM_ROLE_PRESET_ALIAS_PREFIX,
] as const

/**
 * Read the role suffix from an Agent Team role preset identifier.
 * @param presetId - Session preset identifier, or null/undefined when none is recorded.
 * @returns The non-empty role suffix, or undefined for a preset outside the Agent Team role group.
 */
export function agentTeamRoleOfPreset(presetId: string | null | undefined): string | undefined {
  if (presetId === null || presetId === undefined) return undefined
  for (const prefix of ROLE_PRESET_PREFIXES) {
    if (!presetId.startsWith(prefix)) continue
    const role = presetId.slice(prefix.length)
    if (role === '') return undefined
    return role === LEGACY_AGENT_TEAM_COORDINATOR_ROLE ? AGENT_TEAM_COORDINATOR_ROLE : role
  }
  return undefined
}

/**
 * Read whether an Agent Team role is the main agent or a subagent.
 * @param role - Agent Team role suffix.
 * @returns `leader` for the coordinator role and `subordinate` for every other Agent Team role.
 */
export function agentTeamPositionOfRole(role: string): 'leader' | 'subordinate' {
  return role === AGENT_TEAM_COORDINATOR_ROLE || role === LEGACY_AGENT_TEAM_COORDINATOR_ROLE
    ? 'leader'
    : 'subordinate'
}
