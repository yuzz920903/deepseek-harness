// @vitest-environment jsdom

import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  RoleTeamDialog,
  type RoleTeamDialogProps,
  type RoleTeamDialogRequest,
} from '../src/client/RoleTeamDialog.tsx'
import { zh } from '../src/client/locales.ts'

vi.mock('../src/client/RoleTeamDialog.module.css', () => ({ default: {} }))
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-client-ui-primitives/client')>()
  return {
    ...actual,
    // Deliver repeated activations even while the native button is marked disabled.
    Button: (props: ComponentProps<typeof Button>) => (
      <actual.Button {...props} disabled={false} aria-disabled={props.disabled} />
    ),
  }
})

afterEach(cleanup)

const COORDINATOR_A = brandString<SessionId>('coordinator-a')
const COORDINATOR_B = brandString<SessionId>('coordinator-b')
const DEVELOPER = brandString<SessionId>('developer-a')
const TESTER = brandString<SessionId>('tester-b')

function props(
  request: RoleTeamDialogRequest,
  assign = vi.fn<RoleTeamDialogProps['assign']>(async () => null),
  unassign = vi.fn<RoleTeamDialogProps['unassign']>(async () => null),
) {
  const close = vi.fn<RoleTeamDialogProps['close']>()
  return {
    props: {
      useRoleTeamRequest: select => select(request),
      close,
      assign,
      unassign,
      t: makeTranslate(zh),
    } as RoleTeamDialogProps,
    close,
    assign,
    unassign,
  }
}

it('ignores repeated assignment activations and missing coordinator selections', async () => {
  const missingSelection = props({
    kind: 'assign',
    childId: DEVELOPER,
    childLabel: 'Developer',
    childRole: 'developer',
    currentLeaderId: COORDINATOR_B,
    coordinators: [{ sessionId: COORDINATOR_A, label: 'Coordinator A', subordinateCount: 0 }],
  })
  const missingView = render(<RoleTeamDialog {...missingSelection.props} />)
  const missingDialog = within(screen.getByRole('dialog', { name: zh['role.assignTitle'] }))
  const missingSave = missingDialog.getByRole('button', { name: zh['role.save'] })
  expect(missingSave.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(missingSave)
  expect(missingSelection.assign).not.toHaveBeenCalled()
  fireEvent.click(missingDialog.getAllByRole('button', { name: zh['role.close'] })[0]!)
  expect(missingSelection.close).toHaveBeenCalledOnce()
  missingView.unmount()

  const pending = Promise.withResolvers<string | null>()
  const assign = vi.fn<RoleTeamDialogProps['assign']>(() => pending.promise)
  const input = props({
    kind: 'assign',
    childId: DEVELOPER,
    childLabel: 'Developer',
    childRole: 'developer',
    coordinators: [{ sessionId: COORDINATOR_A, label: 'Coordinator A', subordinateCount: 0 }],
  }, assign)
  render(<RoleTeamDialog {...input.props} />)
  const dialog = within(screen.getByRole('dialog', { name: zh['role.assignTitle'] }))
  const save = dialog.getByRole('button', { name: zh['role.save'] })
  fireEvent.click(save)
  fireEvent.click(save)
  expect(assign).toHaveBeenCalledExactlyOnceWith(DEVELOPER, COORDINATOR_A)
  fireEvent.click(dialog.getAllByRole('button', { name: zh['role.close'] })[0]!)
  expect(input.close).not.toHaveBeenCalled()
  await act(async () => { pending.resolve(null) })
  expect(input.close).toHaveBeenCalledOnce()
})

it('ignores repeated removal activations while a coordinator dialog is saving', async () => {
  const pending = Promise.withResolvers<string | null>()
  const unassign = vi.fn<RoleTeamDialogProps['unassign']>(() => pending.promise)
  const input = props({
    kind: 'manage',
    coordinatorId: COORDINATOR_A,
    coordinatorLabel: 'Coordinator A',
    subordinates: [
      { sessionId: DEVELOPER, label: 'Developer', role: 'developer' },
      { sessionId: TESTER, label: 'Tester', role: 'tester' },
    ],
  }, undefined, unassign)
  render(<RoleTeamDialog {...input.props} />)
  const dialog = within(screen.getByRole('dialog', { name: zh['role.manageTitle'] }))
  const remove = dialog.getByRole('button', {
    name: input.props.t('role.removeSession', { name: 'Developer' }),
  })
  fireEvent.click(remove)
  expect(unassign).toHaveBeenCalledExactlyOnceWith(DEVELOPER)
  fireEvent.click(dialog.getByRole('button', {
    name: input.props.t('role.removeSession', { name: 'Tester' }),
  }))
  expect(unassign).toHaveBeenCalledOnce()
  fireEvent.click(dialog.getAllByRole('button', { name: zh['role.close'] })[0]!)
  expect(input.close).not.toHaveBeenCalled()
  await act(async () => { pending.resolve(null) })
  fireEvent.click(dialog.getAllByRole('button', { name: zh['role.close'] }).at(-1)!)
  expect(input.close).toHaveBeenCalledOnce()
})

it('keeps assignment removal retryable when the mutation returns a failure', async () => {
  const pending = Promise.withResolvers<string | null>()
  const unassign = vi.fn<RoleTeamDialogProps['unassign']>(() => pending.promise)
  const input = props({
    kind: 'assign',
    childId: DEVELOPER,
    childLabel: 'Developer',
    childRole: 'developer',
    currentLeaderId: COORDINATOR_A,
    coordinators: [{ sessionId: COORDINATOR_A, label: 'Coordinator A', subordinateCount: 1 }],
  }, undefined, unassign)
  render(<RoleTeamDialog {...input.props} />)
  const dialog = within(screen.getByRole('dialog', { name: zh['role.assignTitle'] }))
  const remove = dialog.getByRole('button', { name: zh['role.remove'] })
  fireEvent.click(remove)
  fireEvent.click(remove)
  expect(unassign).toHaveBeenCalledOnce()
  await act(async () => { pending.resolve('cannot remove') })
  expect(dialog.getByRole('alert').textContent)
    .toBe(input.props.t('role.updateFailed', { message: 'cannot remove' }))
  expect(input.close).not.toHaveBeenCalled()
})
