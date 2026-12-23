/**
 * Model-facing messaging and relationship context for router-led Agent Team
 * role groups.
 *
 * @module @deepseek-ai/dsh-tool-agent-team/role-tools
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { RoleTeamContext, RoleTeamMember } from '@deepseek-ai/dsh-agent-team'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'

/** Tools shown only to role Sessions that have a router or direct subordinate. */
export const ROLE_TEAM_TOOL_NAMES: readonly string[] = ['team_send_message']
/** Tool shown to every Agent Team role Session for role-group discovery. */
export const ROLE_TEAM_DISCOVERY_TOOL_NAMES: readonly string[] = ['team_list_role_sessions']
const ROUTER_ROLE = 'router'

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
  if (team.role === ROUTER_ROLE) {
    const lines = [
      'You are the router for an Agent Team role group.',
      'Understand the user request, split it into concrete tasks, delegate each task to a subordinate whose role and capabilities fit, and integrate their reports.',
    ]
    if (team.subordinates.length === 0) {
      lines.push('No subordinate sessions are attached yet. Ask the user to attach role sessions to this router.')
    } else {
      lines.push('Attached subordinate sessions:')
      for (const member of team.subordinates) lines.push(memberLine(member, 'subordinate'))
      lines.push('When a subordinate finishes a turn, its final answer is delivered to you automatically.')
    }
    return lines.join('\n')
  }
  const lines = [`You are the ${team.role} role in an Agent Team role group.`]
  if (team.leader === undefined) {
    lines.push('No router is attached to this session yet. Wait for the user or router instructions.')
  } else {
    lines.push(`Your router leader: ${JSON.stringify(team.leader.label)} (${team.leader.sessionId}); role: ${team.leader.role}${capabilitySuffix(team.leader)}.`)
    lines.push('When your turn completes, your final answer is delivered to your router automatically. Put the complete result and relevant evidence in your final answer.')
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
      + 'A router must pass session_id naming one of its direct subordinate sessions. '
      + 'A subordinate role session may omit session_id to message its router, or pass its router session id. '
      + 'A working recipient receives the message at its next step; an idle recipient starts a new turn. '
      + 'Acceptance confirms inbox delivery, not a reply. '
      + 'A subordinate\'s final answer is reported to its router automatically when its turn completes.',
    parameters: {
      session_id: {
        type: 'string',
        description: 'Target session id from your team context. Required for a router; subordinate role sessions may omit it to message their router.',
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
      if (args.session_id !== undefined && args.session_id.trim() === '') {
        throw new ToolArgsError(['session_id must be nonblank when supplied'])
      }
      const target = args.session_id === undefined ? undefined : brandString<SessionId>(args.session_id)
      const roles = ctx.get('agentTeamRoles')
      if (roles === undefined) {
        throw new ToolContextUnavailableError('team_send_message requires Agent Team role storage')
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
