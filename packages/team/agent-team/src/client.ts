/** Client-safe Agent Teams task and role-team views plus the `agentTeam` projection vocabulary. */

export {
  AGENT_TEAM_ROLE_PRESET_ALIAS_PREFIX,
  AGENT_TEAM_ROLE_PRESET_PREFIX,
  AGENT_TEAM_ROUTER_ROLE,
  agentTeamPositionOfRole,
  agentTeamRoleOfPreset,
} from './role.ts'
export type {
  RoleTeamAssignmentView,
  RoleTeamContext,
  RoleTeamDirectoryMember,
  RoleTeamMember,
  TeamMemberPhase,
  TeamProjection,
  TeamTaskId,
  TeamTaskStatus,
  TeamTaskView,
} from './types.ts'
