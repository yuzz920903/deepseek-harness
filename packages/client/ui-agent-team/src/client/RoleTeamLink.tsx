/** New-session Agent Team association picker shown in the right Sidebar. */

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Button, IconChevronDownOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import {
  AGENT_TEAM_ROLE_PRESET_ALIAS_PREFIX,
  agentTeamPositionOfRole,
} from '@deepseek-ai/dsh-agent-team/client'
import {
  isRoleTeamAssociated,
  roleTeamLinkOptions,
  roleTeamRoleOfSummary,
  type RoleTeamAssignmentsState,
  type RoleTeamLinkOption,
} from './role-team-link.ts'
import type { NS } from './locales.ts'
import css from './RoleTeamLink.module.css'

/** Injected assignment state and mutation callbacks for the link tab. */
export interface RoleTeamLinkInjected {
  readonly hooks: {
    readonly roleTeamAssignments: SnapshotStore<RoleTeamAssignmentsState>
    readonly archivedSessionIds: SnapshotStore<readonly SessionId[]>
  }
  readonly retry: () => Promise<void>
  readonly confirm: (targets: readonly SessionId[]) => Promise<string | null>
}

/** Props of the new-session link tab body. */
export type RoleTeamLinkProps = PropsRuntime<'sidebar.right.pane.tab'>
  & PropsLocale<typeof NS>
  & InjectFace<RoleTeamLinkInjected>

/** Props of the live link-tab title. */
export type RoleTeamLinkTitleProps = PropsRuntime<'sidebar.right.pane.tab.title'>
  & PropsLocale<typeof NS>

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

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
 * Render the association picker for one blank Agent Team Session.
 * @param props - Session, assignment state, mutation callbacks, and localized copy.
 * @returns The picker, or null when the Session is no longer eligible.
 */
export function RoleTeamLink({
  sessionId, useSessions, useTabInfo, useRoleTeamAssignments, useArchivedSessionIds, retry, confirm, t,
}: RoleTeamLinkProps) {
  const { tab } = useTabInfo()
  const sessions = useSessions(state => state)
  const assignments = useRoleTeamAssignments(state => state)
  const archivedSessionIds = useArchivedSessionIds(state => state)
  const summary = sessions.byId[sessionId]
  const role = roleTeamRoleOfSummary(summary)
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<readonly SessionId[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const leader = role !== undefined && agentTeamPositionOfRole(role) === 'leader'
  const options = useMemo(
    () => role === undefined
      ? []
      : roleTeamLinkOptions(sessions, assignments.items, sessionId, role, archivedSessionIds),
    [archivedSessionIds, assignments.items, role, sessionId, sessions],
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

  const closeMenu = useCallback((): void => { setOpen(false) }, [])
  const closeTab = useCallback((): void => { tab.actions.close() }, [tab.actions])
  const toggleMenu = useCallback((): void => { setOpen(value => !value) }, [])
  const retryLoad = useCallback((): void => {
    setError(null)
    void retry()
  }, [retry])
  const submit = useCallback((): void => {
    if (busy || chosenIds.length === 0) return
    setOpen(false)
    setBusy(true)
    setError(null)
    void confirm(chosenIds).then((failure) => {
      if (failure === null) {
        closeTab()
        return
      }
      setError(failure)
      setBusy(false)
    }, (reason: unknown) => {
      setError(errorMessage(reason))
      setBusy(false)
    })
  }, [busy, chosenIds, closeTab, confirm])
  const toggle = useCallback((id: string): void => {
    const target = brandString<SessionId>(id)
    if (role !== undefined && agentTeamPositionOfRole(role) === 'leader') {
      setSelected(current => current.includes(target)
        ? current.filter(value => value !== target)
        : [...current, target])
      return
    }
    setSelected([target])
    setOpen(false)
  }, [role])

  if (summary === undefined || !summary.blank || role === undefined
    || archivedSessionIds.includes(sessionId)) return null
  if (assignments.status === 'ready' && isRoleTeamAssociated(sessionId, role, assignments.items)) return null

  const description = t(leader ? 'link.routerDescription' : 'link.subagentDescription')
  let content: ReactNode
  if (assignments.status === 'idle' || assignments.status === 'loading') {
    content = <p className={css.status} role="status" aria-busy="true">{t('link.loading')}</p>
  } else if (assignments.status === 'error') {
    content = (
      <>
        <p className={css.notice} role="alert">
          {t('link.loadFailed', { message: assignments.error ?? '' })}
        </p>
        <div className={css.actions}>
          <Button variant="outline" onClick={closeTab}>{t('link.later')}</Button>
          <Button variant="primary" onClick={retryLoad}>{t('link.retry')}</Button>
        </div>
      </>
    )
  } else {
    if (options.length === 0) {
      content = (
        <>
          <p className={css.empty}>{t(leader ? 'link.emptySubagents' : 'link.emptyRouters')}</p>
          <div className={css.actions}>
            <Button variant="outline" onClick={closeTab}>{t('link.later')}</Button>
          </div>
        </>
      )
    } else {
      const placeholder = t(leader ? 'link.selectSubagents' : 'link.selectRouter')
      let triggerText = placeholder
      if (chosenIds.length > 0) {
        if (leader) {
          triggerText = t('link.selectedCount', { count: chosenIds.length })
        } else if (selectedOne !== undefined) {
          triggerText = selectedOne.label
        }
      }
      const selectLabel = triggerText === placeholder ? placeholder : `${placeholder}: ${triggerText}`
      const menuItems = options.map(option => ({
        id: option.sessionId,
        label: <OptionLabel option={option} />,
      }))
      content = (
        <>
          <div className={css.field}>
            <span className={css.label}>{placeholder}</span>
            <Menu
              open={open && !busy}
              onClose={closeMenu}
              items={menuItems}
              selectedIds={leader ? chosenIds : undefined}
              selectedId={leader ? undefined : selectedOne?.sessionId}
              onSelect={toggle}
              align="start"
              side="bottom"
              portal
              minWidthFromAnchor
              maxVisibleRows={8}
              anchor={(
                <Button
                  variant="outline"
                  className={css.select}
                  aria-haspopup="menu"
                  aria-expanded={open && !busy}
                  aria-label={selectLabel}
                  disabled={busy}
                  onClick={toggleMenu}
                >
                  <span className={css.selectText}>{triggerText}</span>
                  <IconChevronDownOutlineRegular className={css.chevron} size={14} />
                </Button>
              )}
            />
          </div>
          <p className={css.hint}>{t('link.confirmHint')}</p>
          {error !== null && (
            <p className={css.error} role="alert">{t('link.confirmFailed', { message: error })}</p>
          )}
          <div className={css.actions}>
            <Button variant="outline" disabled={busy} onClick={closeTab}>{t('link.later')}</Button>
            <Button variant="primary" disabled={busy || chosenIds.length === 0} onClick={submit}>
              {t('link.confirm')}
            </Button>
          </div>
        </>
      )
    }
  }

  return (
    <div className={css.root} data-role-team-link="">
      <header className={css.header}>
        <h2 className={css.title}>{t('link.tabTitle')}</h2>
        <p className={css.description}>{description}</p>
      </header>
      {content}
    </div>
  )
}

/**
 * Render the live title of the new-session team-link tab.
 * @param props - localized copy.
 * @returns The tab title.
 */
export function RoleTeamLinkTitle({ t }: RoleTeamLinkTitleProps): ReactNode {
  return t('link.tabTitle')
}
