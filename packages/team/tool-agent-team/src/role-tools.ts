/**
 * Model-facing messaging and relationship context for router-led Agent Team
 * role groups.
 *
 * @module @deepseek-ai/dsh-tool-agent-team/role-tools
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  TeamError,
  agentTeamPositionOfRole,
  type RoleTeamContext,
  type RoleTeamMember,
} from '@deepseek-ai/dsh-agent-team'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'

/** Tools shown only to role Sessions that have a router or direct subordinate. */
export const ROLE_TEAM_TOOL_NAMES: readonly string[] = ['team_send_message']
/** Tool shown to every Agent Team role Session for role-group discovery. */
export const ROLE_TEAM_DISCOVERY_TOOL_NAMES: readonly string[] = ['team_list_role_sessions']
const ROLE_DIRECTORY_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sessions: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          session_id: { type: 'string', required: true },
          role: { type: 'string', required: true },
          label: { type: 'string', required: true },
          capabilities: { type: 'string' },
          leader_session_id: { type: 'string' },
        },
      },
    },
  },
} as const

function capabilitySuffix(member: RoleTeamMember): string {
  if (member.capabilities === undefined || member.capabilities === '') return ''
  return `; capabilities: ${member.capabilities}`
}

function memberLine(member: RoleTeamMember, label: string): string {
  return `- ${label}: ${JSON.stringify(member.label)} (${member.sessionId}); role: ${member.role}${capabilitySuffix(member)}`
}

/**
 * Render the dynamic role-team relationship context. Tool usage belongs in
 * `team_send_message`'s schema; this text supplies only the current members.
 * @param team - caller's role and related Sessions.
 * @returns model-visible relationship text.
 */
function roleContextText(team: RoleTeamContext): string {
  if (agentTeamPositionOfRole(team.role) === 'leader') {
    const lines = [
      'You are the main agent (AT-router) for this Agent Team.',
      'Understand the request, split it into concrete tasks, delegate each to a currently attached subagent whose role fits, and integrate their reports.',
    ]
    if (team.subordinates.length === 0) {
      lines.push('No subagents are currently attached. If a required role is missing, report it as an error instead of doing that role\'s work yourself.')
    } else {
      lines.push('Current attached subagents (this list updates after attach, detach, or archive):')
      for (const member of team.subordinates) lines.push(memberLine(member, 'subordinate'))
      lines.push('Use only this current list. If a required role is missing, reassign the work to a suitable attached role; if none fits, report the missing role as an error and do not do that work yourself.')
      lines.push('When a subordinate finishes a turn, its final answer is delivered to you automatically.')
    }
    return lines.join('\n')
  }
  const lines = [`You are the ${team.role} subagent in an Agent Team.`]
  if (team.leader === undefined) {
    lines.push('No main agent is attached. Report that the team is incomplete and wait for user or router instructions.')
  } else {
    lines.push(`Your main agent: ${JSON.stringify(team.leader.label)} (${team.leader.sessionId}); role: ${team.leader.role}${capabilitySuffix(team.leader)}.`)
    lines.push('Complete assigned work within your role. Your final answer is delivered to the main agent automatically; include results, evidence, and blockers.')
  }
  return lines.join('\n')
}

/**
 * Whether an Agent currently has a role-team communication channel.
 * @param ctx - context carrying the optional role-association service.
 * @param agent - candidate Agent.
 * @returns true when the Agent is a router with subordinates or a subordinate with a router.
 */
export function hasRoleTeamChannel(ctx: Context, agent: Agent | undefined): boolean {
  if (agent === undefined) return false
  const roles = ctx.get('agentTeamRoles')
  if (roles === undefined) return false
  const team = roles.roleTeamOf(agent)
  if (team === undefined) return false
  return team.leader !== undefined || team.subordinates.length > 0
}

/**
 * Whether an Agent belongs to the Agent Team role group, even before attachment.
 * @param ctx - context carrying the optional role-association service.
 * @param agent - candidate Agent.
 * @returns true for any ordinary `agent-team-*` Session.
 */
export function isRoleTeamSession(ctx: Context, agent: Agent | undefined): boolean {
  if (agent === undefined) return false
  return ctx.get('agentTeamRoles')?.roleTeamOf(agent) !== undefined
}

/**
 * Register the dynamic role-team relationship context.
 * @param ctx - context carrying role associations and prompt assembly.
 */
export function registerRoleTeamContext(ctx: Context): void {
  ctx.systemPrompt.context({
    name: 'agent-team:roles',
    order: ctx.systemPrompt.getContextOrder('AGENT_TEAM_ROLES'),
    required: true,
    interpolate: false,
    text: ({ agent }) => {
      if (agent === undefined) return ''
      const roles = ctx.get('agentTeamRoles')
      if (roles === undefined) return ''
      const team = roles.roleTeamOf(agent)
      if (team === undefined) return ''
      return roleContextText(team)
    },
  })
}

/**
 * Register the role-group directory and messaging tools in an Agent-scoped registry.
 * @param ctx - context carrying Tools and the optional role-association service.
 * @param tools - Agent-scoped registry the plugin includes.
 */
export function registerRoleTeamTools(ctx: Context, tools: AgentToolRegistry): void {
  ctx.effect(() => tools.register(defineTool({
    name: 'team_list_role_sessions',
    host: 'independent',
    description:
      'List other ordinary sessions in the Agent Team role group with their role, label, capabilities, and assigned router. '
      + 'Use this to discover available role sessions; it does not change router assignments.',
    parameters: {},
    output: {
      schema: ROLE_DIRECTORY_VALUE_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      const caller = exec.agent
      if (caller === undefined) throw new ToolContextUnavailableError('team_list_role_sessions requires a calling agent')
      const roles = ctx.get('agentTeamRoles')
      if (roles === undefined) {
        throw new ToolContextUnavailableError('team_list_role_sessions requires Agent Team role storage')
      }
      const sessions = await roles.listRoleSessions(caller, exec.signal)
      return {
        sessions: sessions.map(member => ({
          session_id: member.sessionId,
          role: member.role,
          label: member.label,
          ...(member.capabilities === undefined ? {} : { capabilities: member.capabilities }),
          ...(member.leaderId === undefined ? {} : { leader_session_id: member.leaderId }),
        })),
      }
    },
  })), 'tool-agent-team.team_list_role_sessions')
  ctx.effect(() => tools.register(defineTool({
    name: 'team_send_message',
    host: 'independent',
    description:
      'Send a message to a session in your Agent Team role group. '
      + 'A router must pass session_id naming one direct subordinate, or role when exactly one direct subordinate has that role. '
      + 'A subordinate role session may omit both to message its router, or pass its router session id. '
      + 'A working recipient receives the message at its next step; an idle recipient starts a new turn. '
      + 'Acceptance confirms inbox delivery, not a reply. '
      + 'A missing role fails; it never falls back to another role. '
      + 'A subordinate\'s final answer is reported to its router automatically when its turn completes.',
    parameters: {
      session_id: {
        type: 'string',
        description: 'Target session id from your team context. A router supplies session_id or role; a subordinate may omit both to message its router.',
      },
      role: {
        type: 'string',
        description: 'For a router, the target role when exactly one direct subordinate has it. Fails when the role is absent or ambiguous.',
      },
      message: {
        type: 'string',
        required: true,
        description: 'Nonblank message to deliver.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { message_id: { type: 'string', required: true } },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const caller = exec.agent
      if (caller === undefined) throw new ToolContextUnavailableError('team_send_message requires a calling agent')
      if (args.message.trim().length === 0) throw new ToolArgsError(['message must contain non-whitespace text'])
      if (args.session_id !== undefined && args.role !== undefined) {
        throw new ToolArgsError(['pass session_id or role, not both'])
      }
      if (args.session_id !== undefined && args.session_id.trim() === '') {
        throw new ToolArgsError(['session_id must be nonblank when supplied'])
      }
      if (args.role !== undefined && args.role.trim() === '') {
        throw new ToolArgsError(['role must be nonblank when supplied'])
      }
      const roles = ctx.get('agentTeamRoles')
      if (roles === undefined) {
        throw new ToolContextUnavailableError('team_send_message requires Agent Team role storage')
      }
      let target = args.session_id === undefined ? undefined : brandString<SessionId>(args.session_id)
      if (args.role !== undefined) {
        const team = roles.roleTeamOf(caller)
        if (team === undefined) {
          throw new TeamError(`session "${caller.id}" is not an Agent Team role session`, 'TEAM_ROLE_NOT_MEMBER')
        }
        if (agentTeamPositionOfRole(team.role) !== 'leader') {
          throw new TeamError('only a router can target a subordinate role', 'TEAM_ROLE_NOT_LEADER')
        }
        const matches = team.subordinates.filter(member => member.role === args.role)
        const match = matches[0]
        if (match === undefined) {
          throw new TeamError(`no attached subordinate has role "${args.role}"`, 'TEAM_ROLE_UNAVAILABLE')
        }
        if (matches.length > 1) {
          throw new TeamError(
            `multiple attached subordinates have role "${args.role}"; pass session_id`,
            'TEAM_ROLE_AMBIGUOUS',
          )
        }
        target = match.sessionId
      }
      const messageId = await roles.sendMessage(
        caller,
        target,
        [{ type: 'text', text: args.message }],
        { signal: exec.signal },
      )
      return { message_id: messageId }
    },
  })), 'tool-agent-team.team_send_message')
}
