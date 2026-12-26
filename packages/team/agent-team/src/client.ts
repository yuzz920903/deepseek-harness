/** Client-safe Agent Teams task and role-team views plus the `agentTeam` projection vocabulary. */

export {
  AGENT_TEAM_ROLE_PRESET_ALIAS_PREFIX,
  AGENT_TEAM_ROLE_PRESET_PREFIX,
  AGENT_TEAM_COORDINATOR_ROLE,
  agentTeamPositionOfRole,
  agentTeamRoleOfPreset,
} from './role.ts'
export type {
  RoleTeamAssignmentView,
  RoleTeamContext,
  RoleTeamDirectoryMember,
  RoleTeamMember,
  RoleTeamMemberStatus,
  RoleTeamReportCard,
  TeamMemberPhase,
  TeamProjection,
  TeamReportBlocker,
  TeamReportBlockerKind,
  TeamReportId,
  TeamReportNeededFrom,
  TeamReportSnapshot,
  TeamReportState,
  TeamTaskId,
  TeamTaskStatus,
  TeamTaskView,
} from './types.ts'
