/** Browser entry registering task-board and coordinator-led role-team controls. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { registerAgentTeamUi } from './mount.ts'

export { inject } from './mount.ts'
export type { TeamKey } from './locales.ts'

/**
 * Register the task-board locale dictionaries, team-mode controls, shared-tasks
 * activity source, and role-team controls on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  registerAgentTeamUi(ctx)
}
