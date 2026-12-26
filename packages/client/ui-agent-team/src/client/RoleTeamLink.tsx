/** New-session Agent Team association dropdown beside the preset chip. */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { errorMessage } from '@deepseek-ai/dsh-error'
import {
  IconChevronDownOutlineRegular,
  Menu,
  type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  AGENT_TEAM_ROLE_PRESET_ALIAS_PREFIX,
  agentTeamPositionOfRole,
} from '@deepseek-ai/dsh-agent-team/client'
import {
  isRoleTeamAssociated,
  roleTeamLinkOptions,
  roleTeamRoleOfSummary,
  roleTeamWorkspaceItems,
  type RoleTeamAssignmentsState,
  type RoleTeamLinkOption,
} from './role-team-link.ts'
import type { NS } from './locales.ts'
import css from './RoleTeamLink.module.css'

const RETRY_ENTRY = '@role-team-link/retry'
const CONFIRM_ENTRY = '@role-team-link/confirm'

/** Injected assignment state and mutation callbacks for the hero-row menu. */
export interface RoleTeamLinkInjected {
  readonly hooks: {
    readonly roleTeamAssignments: SnapshotStore<RoleTeamAssignmentsState>
  }
  readonly retry: () => Promise<void>
  readonly confirm: (targets: readonly SessionId[]) => Promise<string | null>
}

/** Props of the new-session Agent Team association dropdown. */
export type RoleTeamLinkProps = PropsRuntime<'conversation.hero.options'>
  & PropsLocale<typeof NS>
  & InjectFace<RoleTeamLinkInjected>

function roleLabel(role: string): string {
  return `${AGENT_TEAM_ROLE_PRESET_ALIAS_PREFIX}${role}`
}

function OptionLabel({ option }: { readonly option: RoleTeamLinkOption }): ReactNode {
  return (
    <span className={css.menuItem}>
      <span className={css.menuLabel}>{option.label}</span>
      <span className={css.menuMeta}>
        {roleLabel(option.role)} · <code>{option.sessionId}</code>
      </span>
    </span>
  )
}

/**
 * Render the association dropdown for one blank Agent Team Session.
 * @param props - Session, assignment state, mutation callbacks, and localized copy.
 * @returns The dropdown trigger and menu, or null when the Session is no longer eligible.
 */
export function RoleTeamLink({
  sessionId, useSessions, useWorkspaces, useRoleTeamAssignments, retry, confirm, t,
}: RoleTeamLinkProps) {
  const sessions = useSessions(state => state)
  const workspaces = useWorkspaces(roleTeamWorkspaceItems)
  const archivedSessionIds = useWorkspaces(state => state.archivedSessionIds)
  const assignments = useRoleTeamAssignments(state => state)
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<readonly SessionId[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const summary = sessions.byId[sessionId]
  const role = roleTeamRoleOfSummary(summary)
  const eligible = summary?.blank === true && role !== undefined && !archivedSessionIds.includes(sessionId)
  const associated = eligible && assignments.status === 'ready'
    && isRoleTeamAssociated(sessionId, role, assignments.items, workspaces)
  const leader = role !== undefined && agentTeamPositionOfRole(role) === 'leader'
  const options = useMemo(
    () => eligible
      ? roleTeamLinkOptions(sessions, assignments.items, sessionId, role, archivedSessionIds, workspaces)
      : [],
    [archivedSessionIds, assignments.items, eligible, role, sessionId, sessions, workspaces],
  )
  const selectedOptions = useMemo(
    () => options.filter(option => selected.includes(option.sessionId)),
    [options, selected],
  )
  const selectedOne = selectedOptions[0]
  const chosenIds = useMemo((): SessionId[] => {
    if (leader) return selectedOptions.map(option => option.sessionId)
    return selectedOne === undefined ? [] : [selectedOne.sessionId]
  }, [leader, selectedOne, selectedOptions])

  useEffect(() => {
    if (eligible && !associated && assignments.status === 'idle') void retry()
  }, [assignments.status, associated, eligible, retry])

  const closeMenu = useCallback((): void => { setOpen(false) }, [])
  const toggleMenu = useCallback((): void => { setOpen(value => !value) }, [])
  const retryLoad = useCallback((): void => {
    setError(null)
    void retry()
  }, [retry])
  const submit = useCallback((): void => {
    if (busy || chosenIds.length === 0) return
    setBusy(true)
    setError(null)
    void confirm(chosenIds).then((failure) => {
      if (failure === null) setOpen(false)
      else setError(failure)
      setBusy(false)
    }, (reason: unknown) => {
      setError(errorMessage(reason))
      setBusy(false)
    })
  }, [busy, chosenIds, confirm])
  const select = useCallback((entryId: string): void => {
    if (entryId === RETRY_ENTRY) {
      retryLoad()
      return
    }
    if (entryId === CONFIRM_ENTRY) {
      submit()
      return
    }
    const target = brandString<SessionId>(entryId)
    if (leader) {
      setSelected(current => current.includes(target)
        ? current.filter(value => value !== target)
        : [...current, target])
      return
    }
    setSelected([target])
  }, [leader, retryLoad, submit])

  const menuItems = useMemo((): MenuEntry[] => {
    if (assignments.status !== 'ready' || options.length === 0) return []
    return [
      {
        type: 'label',
        id: 'role-team-link-heading',
        text: t(leader ? 'link.selectSubagents' : 'link.selectCoordinator'),
      },
      ...options.map(option => ({
        id: option.sessionId,
        label: <OptionLabel option={option} />,
        disabled: busy,
      })),
    ]
  }, [assignments.status, busy, leader, options, t])

  const menuFooter = useMemo((): readonly MenuEntry[] => {
    if (assignments.status === 'error') {
      return [{ id: RETRY_ENTRY, label: t('link.retry') }]
    }
    if (assignments.status !== 'ready' || options.length === 0) return []
    return [{
      id: CONFIRM_ENTRY,
      label: t('link.confirm'),
      disabled: busy || chosenIds.length === 0,
    }]
  }, [assignments.status, busy, chosenIds.length, options.length, t])

  if (!eligible || associated) return null

  let content: ReactNode
  if (assignments.status === 'idle' || assignments.status === 'loading') {
    content = <p className={css.status} role="status" aria-busy="true">{t('link.loading')}</p>
  } else if (assignments.status === 'error') {
    content = (
      <p className={css.error} role="alert">
        {t('link.loadFailed', { message: assignments.error ?? '' })}
      </p>
    )
  } else if (options.length === 0) {
    content = (
      <p className={css.status} role="status">
        {t(leader ? 'link.emptySubagents' : 'link.emptyCoordinators')}
      </p>
    )
  } else {
    content = (
      <>
        {error !== null && (
          <p className={css.error} role="alert">
            {t('link.confirmFailed', { message: error })}
          </p>
        )}
        <p className={css.hint}>{t('link.confirmHint')}</p>
      </>
    )
  }

  return (
    <Menu
      open={open}
      onClose={closeMenu}
      items={menuItems}
      footer={menuFooter}
      selectedId={leader ? undefined : selectedOne?.sessionId}
      selectedIds={leader ? chosenIds : undefined}
      onSelect={select}
      align="end"
      side="bottom"
      dense
      portal
      maxVisibleRows={8}
      className={css.anchor}
      listClassName={css.menu}
      anchor={(
        <button
          type="button"
          className={css.trigger}
          data-role-team-link=""
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={toggleMenu}
        >
          <span className={css.triggerLabel}>{t('link.trigger')}</span>
          <IconChevronDownOutlineRegular className={css.chevron} size={14} />
        </button>
      )}
    >
      {content}
    </Menu>
  )
}
