/** Assign one role Session to a router or manage a router's attached role Sessions. */

import { useCallback, useRef, useState, type ReactNode } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { AGENT_TEAM_ROLE_PRESET_ALIAS_PREFIX } from '@deepseek-ai/dsh-agent-team/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { NS } from './locales.ts'
import css from './RoleTeamDialog.module.css'

/** One selectable router in the role-assignment dialog. */
export interface RoleTeamRouterOption {
  readonly sessionId: SessionId
  readonly label: string
  readonly subordinateCount: number
}

/** One subordinate listed in the router-management dialog. */
export interface RoleTeamSubordinateOption {
  readonly sessionId: SessionId
  readonly label: string
  readonly role: string
}

/** Captured role-team dialog request; the session target remains fixed while open. */
export type RoleTeamDialogRequest =
  | {
    readonly kind: 'assign'
    readonly childId: SessionId
    readonly childLabel: string
    readonly childRole: string
    readonly routers: readonly RoleTeamRouterOption[]
    readonly currentLeaderId?: SessionId
  }
  | {
    readonly kind: 'manage'
    readonly routerId: SessionId
    readonly routerLabel: string
    readonly subordinates: readonly RoleTeamSubordinateOption[]
  }

/** Dialog state and callbacks supplied by the role-team plugin. */
export interface RoleTeamDialogInjected {
  hooks: { roleTeamRequest: HostObservable<RoleTeamDialogRequest | null> }
  close: () => void
  assign: (childId: SessionId, routerId: SessionId) => Promise<string | null>
  unassign: (childId: SessionId) => Promise<string | null>
}

/** Root overlay props for the role-team dialog. */
export type RoleTeamDialogProps = PropsRuntime<'shell.overlay'>
  & InjectFace<RoleTeamDialogInjected>
  & PropsLocale<typeof NS>

type RoleTeamDialogBodyProps = Omit<RoleTeamDialogProps, 'useRoleTeamRequest'>

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

function roleLabel(role: string): string {
  return `${AGENT_TEAM_ROLE_PRESET_ALIAS_PREFIX}${role}`
}

interface SubordinateRowProps {
  readonly option: RoleTeamSubordinateOption
  readonly disabled: boolean
  readonly onRemove: (sessionId: SessionId) => void
  readonly t: RoleTeamDialogProps['t']
}

function SubordinateRow({ option, disabled, onRemove, t }: SubordinateRowProps) {
  const remove = useCallback((): void => {
    onRemove(option.sessionId)
  }, [onRemove, option.sessionId])
  return (
    <li className={css.subordinate}>
      <span className={css.optionBody}>
        <span className={css.optionTitle}>{option.label}</span>
        <span className={css.optionMeta}>{roleLabel(option.role)} · <code>{option.sessionId}</code></span>
      </span>
      <Button
        variant="ghost"
        size="sm"
        disabled={disabled}
        aria-label={t('role.removeSession', { name: option.label })}
        onClick={remove}
      >
        {t('role.remove')}
      </Button>
    </li>
  )
}

/**
 * Render the active role-team dialog outside the Session menu that opened it.
 * @param props - request observation, callbacks, and localized copy.
 * @returns the active dialog, or nothing while no request is pending.
 */
export function RoleTeamDialog({ useRoleTeamRequest, ...props }: RoleTeamDialogProps) {
  const request = useRoleTeamRequest(value => value)
  if (request === null) return null
  if (request.kind === 'assign') {
    return <AssignForm key={request.childId} request={request} {...props} />
  }
  return <ManageForm key={request.routerId} request={request} {...props} />
}

function AssignForm({ request, close, assign, unassign, t }: RoleTeamDialogBodyProps & {
  request: Extract<RoleTeamDialogRequest, { kind: 'assign' }>
}) {
  let initialSelected: SessionId | undefined
  if (request.currentLeaderId !== undefined) {
    initialSelected = request.routers.find(router => router.sessionId === request.currentLeaderId)?.sessionId
  } else {
    initialSelected = request.routers[0]?.sessionId
  }
  const [selected, setSelected] = useState<SessionId | undefined>(
    initialSelected,
  )
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const closeIfIdle = useCallback((): void => {
    if (busy === null) close()
  }, [busy, close])
  const save = useCallback((): void => {
    if (busy !== null || selected === undefined) return
    setBusy('save')
    setError(null)
    void assign(request.childId, selected).then((failure) => {
      if (failure === null) {
        close()
        return
      }
      setError(failure)
      setBusy(null)
    }, (reason: unknown) => {
      setError(errorMessage(reason))
      setBusy(null)
    })
  }, [assign, busy, close, request.childId, selected])
  const remove = useCallback((): void => {
    if (busy !== null) return
    setBusy('remove')
    setError(null)
    void unassign(request.childId).then((failure) => {
      if (failure === null) {
        close()
        return
      }
      setError(failure)
      setBusy(null)
    }, (reason: unknown) => {
      setError(errorMessage(reason))
      setBusy(null)
    })
  }, [busy, close, request.childId, unassign])
  const noRouters = request.routers.length === 0
  let footer: ReactNode
  if (noRouters) {
    footer = (
      <Button variant="outline" disabled={busy !== null} data-modal-autofocus onClick={closeIfIdle}>
        {t('role.close')}
      </Button>
    )
  } else {
    footer = (
      <>
        <Button variant="outline" disabled={busy !== null} data-modal-autofocus onClick={closeIfIdle}>
          {t('role.cancel')}
        </Button>
        <Button variant="primary" disabled={busy !== null || selected === undefined} onClick={save}>
          {t('role.save')}
        </Button>
      </>
    )
  }
  let body: ReactNode
  if (noRouters) {
    body = <p className={css.empty}>{t('role.noRouters')}</p>
  } else {
    body = (
      <fieldset className={css.list}>
        <legend className={css.legend}>{t('role.routerLabel')}</legend>
        {request.routers.map(router => (
          <label
            key={router.sessionId}
            className={css.option}
            data-selected={selected === router.sessionId ? '' : undefined}
          >
            <input
              type="radio"
              name="role-team-router"
              value={router.sessionId}
              checked={selected === router.sessionId}
              disabled={busy !== null}
              onChange={() => { setSelected(router.sessionId) }}
            />
            <span className={css.optionBody}>
              <span className={css.optionTitle}>{router.label}</span>
              <span className={css.optionMeta}>
                {t('role.subordinateCount', { count: router.subordinateCount })} · <code>{router.sessionId}</code>
              </span>
            </span>
          </label>
        ))}
      </fieldset>
    )
  }
  return (
    <Modal
      open
      title={t('role.assignTitle')}
      description={t('role.assignDescription', { role: roleLabel(request.childRole) })}
      closeLabel={t('role.close')}
      onClose={closeIfIdle}
      className={css.dialog ?? ''}
      contentClassName={css.content ?? ''}
      footer={footer}
    >
      <div className={css.current}>
        <span className={css.currentLabel}>{request.childLabel}</span>
        <code className={css.sessionId}>{request.childId}</code>
      </div>
      {body}
      {request.currentLeaderId !== undefined && (
        <Button
          variant="outline"
          className={css.removeAction ?? ''}
          disabled={busy !== null}
          onClick={remove}
        >
          {t('role.remove')}
        </Button>
      )}
      {error !== null && (
        <p role="alert" className={css.error}>{t('role.updateFailed', { message: error })}</p>
      )}
    </Modal>
  )
}

function ManageForm({ request, close, unassign, t }: RoleTeamDialogBodyProps & {
  request: Extract<RoleTeamDialogRequest, { kind: 'manage' }>
}) {
  const [removed, setRemoved] = useState<readonly SessionId[]>([])
  const [busyId, setBusyId] = useState<SessionId | null>(null)
  const [error, setError] = useState<string | null>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const closeIfIdle = useCallback((): void => {
    if (busyId === null) close()
  }, [busyId, close])
  const remove = useCallback((sessionId: SessionId): void => {
    if (busyId !== null) return
    setBusyId(sessionId)
    setError(null)
    void unassign(sessionId).then((failure) => {
      if (failure === null) {
        setRemoved(current => [...current, sessionId])
        setBusyId(null)
        closeButton.current?.focus()
        return
      }
      setError(failure)
      setBusyId(null)
    }, (reason: unknown) => {
      setError(errorMessage(reason))
      setBusyId(null)
    })
  }, [busyId, unassign])
  const visible = request.subordinates.filter(option => !removed.includes(option.sessionId))
  let body: ReactNode
  if (visible.length === 0) {
    body = <p className={css.empty}>{t('role.noSubordinates')}</p>
  } else {
    body = (
      <ul className={css.subordinateList}>
        {visible.map(option => (
          <SubordinateRow
            key={option.sessionId}
            option={option}
            disabled={busyId !== null}
            onRemove={remove}
            t={t}
          />
        ))}
      </ul>
    )
  }
  return (
    <Modal
      open
      title={t('role.manageTitle')}
      description={t('role.manageDescription', { name: request.routerLabel })}
      closeLabel={t('role.close')}
      onClose={closeIfIdle}
      className={css.dialog ?? ''}
      contentClassName={css.content ?? ''}
      footer={(
        <Button ref={closeButton} variant="outline" disabled={busyId !== null} data-modal-autofocus onClick={closeIfIdle}>
          {t('role.close')}
        </Button>
      )}
    >
      {body}
      {error !== null && (
        <p role="alert" className={css.error}>{t('role.updateFailed', { message: error })}</p>
      )}
    </Modal>
  )
}
