// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import {
  RoleTeamDialog,
  type RoleTeamDialogProps,
  type RoleTeamDialogRequest,
} from '../src/client/RoleTeamDialog.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

const COORDINATOR_A = brandString<SessionId>('coordinator-a')
const COORDINATOR_B = brandString<SessionId>('coordinator-b')
const DEVELOPER = brandString<SessionId>('developer-a')
const TESTER = brandString<SessionId>('tester-b')

function props(
  request: RoleTeamDialogRequest | null,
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

it('renders nothing without a request', () => {
  const view = render(<RoleTeamDialog {...props(null).props} />)
  expect(view.container.childElementCount).toBe(0)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('assigns the selected coordinator and closes on success', async () => {
  const input = props({
    kind: 'assign',
    childId: DEVELOPER,
    childLabel: 'Developer session',
    childRole: 'developer',
    coordinators: [
      { sessionId: COORDINATOR_A, label: 'Coordinator A', subordinateCount: 3 },
      { sessionId: COORDINATOR_B, label: 'Coordinator B', subordinateCount: 1 },
    ],
    currentLeaderId: COORDINATOR_A,
  })
  render(<RoleTeamDialog {...input.props} />)
  const dialog = within(screen.getByRole('dialog', { name: zh['role.assignTitle'] }))
  expect(dialog.getByRole('radio', { name: /Coordinator A/ })).toHaveProperty('checked', true)
  fireEvent.click(dialog.getByRole('radio', { name: /Coordinator B/ }))
  await act(async () => {
    fireEvent.click(dialog.getByRole('button', { name: zh['role.save'] }))
  })
  expect(input.assign).toHaveBeenCalledExactlyOnceWith(DEVELOPER, COORDINATOR_B)
  expect(input.close).toHaveBeenCalledOnce()
})

it('keeps an assignment failure visible and lets the user retry', async () => {
  const assign = vi.fn<RoleTeamDialogProps['assign']>()
    .mockResolvedValueOnce('coordinator unavailable')
    .mockResolvedValueOnce(null)
  const input = props({
    kind: 'assign',
    childId: DEVELOPER,
    childLabel: 'Developer session',
    childRole: 'developer',
    coordinators: [{ sessionId: COORDINATOR_A, label: 'Coordinator A', subordinateCount: 0 }],
  }, assign)
  render(<RoleTeamDialog {...input.props} />)
  const dialog = within(screen.getByRole('dialog', { name: zh['role.assignTitle'] }))
  await act(async () => {
    fireEvent.click(dialog.getByRole('button', { name: zh['role.save'] }))
  })
  expect(dialog.getByRole('alert').textContent)
    .toBe(input.props.t('role.updateFailed', { message: 'coordinator unavailable' }))
  expect(dialog.getByRole('button', { name: zh['role.save'] }).hasAttribute('disabled')).toBe(false)
  await act(async () => {
    fireEvent.click(dialog.getByRole('button', { name: zh['role.save'] }))
  })
  expect(assign.mock.calls).toEqual([[DEVELOPER, COORDINATOR_A], [DEVELOPER, COORDINATOR_A]])
  expect(input.close).toHaveBeenCalledOnce()
})

it('removes an existing coordinator association from the assignment dialog', async () => {
  const input = props({
    kind: 'assign',
    childId: DEVELOPER,
    childLabel: 'Developer session',
    childRole: 'developer',
    coordinators: [{ sessionId: COORDINATOR_A, label: 'Coordinator A', subordinateCount: 1 }],
    currentLeaderId: COORDINATOR_A,
  })
  render(<RoleTeamDialog {...input.props} />)
  const dialog = within(screen.getByRole('dialog', { name: zh['role.assignTitle'] }))
  await act(async () => {
    fireEvent.click(dialog.getByRole('button', { name: zh['role.remove'] }))
  })
  expect(input.unassign).toHaveBeenCalledExactlyOnceWith(DEVELOPER)
  expect(input.close).toHaveBeenCalledOnce()
})

it('shows the empty coordinator state without a save action', () => {
  const input = props({
    kind: 'assign',
    childId: DEVELOPER,
    childLabel: 'Developer session',
    childRole: 'developer',
    coordinators: [],
  })
  render(<RoleTeamDialog {...input.props} />)
  const dialog = within(screen.getByRole('dialog', { name: zh['role.assignTitle'] }))
  expect(dialog.getByText(zh['role.noCoordinators'])).toBeTruthy()
  expect(dialog.queryByRole('button', { name: zh['role.save'] })).toBeNull()
  expect(dialog.getAllByRole('button', { name: zh['role.close'] }).at(-1)).toHaveProperty('disabled', false)
})

it('lists and removes a coordinator subordinate without closing the dialog', async () => {
  const input = props({
    kind: 'manage',
    coordinatorId: COORDINATOR_A,
    coordinatorLabel: 'Coordinator A',
    subordinates: [
      { sessionId: DEVELOPER, label: 'Developer A', role: 'developer' },
      { sessionId: TESTER, label: 'Tester B', role: 'tester' },
    ],
  })
  render(<RoleTeamDialog {...input.props} />)
  const dialog = within(screen.getByRole('dialog', { name: zh['role.manageTitle'] }))
  const remove = dialog.getByRole('button', {
    name: input.props.t('role.removeSession', { name: 'Developer A' }),
  })
  await act(async () => {
    fireEvent.click(remove)
  })
  expect(input.unassign).toHaveBeenCalledExactlyOnceWith(DEVELOPER)
  expect(dialog.queryByText('Developer A')).toBeNull()
  expect(dialog.getByText('Tester B')).toBeTruthy()
  expect(input.close).not.toHaveBeenCalled()
})

it('keeps a failed coordinator removal visible and retries in place', async () => {
  const unassign = vi.fn<RoleTeamDialogProps['unassign']>()
    .mockResolvedValueOnce('coordinator unavailable')
    .mockResolvedValueOnce(null)
  const input = props({
    kind: 'manage',
    coordinatorId: COORDINATOR_A,
    coordinatorLabel: 'Coordinator A',
    subordinates: [{ sessionId: DEVELOPER, label: 'Developer A', role: 'developer' }],
  }, undefined, unassign)
  render(<RoleTeamDialog {...input.props} />)
  const dialog = within(screen.getByRole('dialog', { name: zh['role.manageTitle'] }))
  const remove = dialog.getByRole('button', {
    name: input.props.t('role.removeSession', { name: 'Developer A' }),
  })
  await act(async () => {
    fireEvent.click(remove)
  })
  expect(dialog.getByText('Developer A')).toBeTruthy()
  expect(dialog.getByRole('alert').textContent)
    .toBe(input.props.t('role.updateFailed', { message: 'coordinator unavailable' }))
  expect(remove).toHaveProperty('disabled', false)
  await act(async () => {
    fireEvent.click(remove)
  })
  expect(unassign.mock.calls).toEqual([[DEVELOPER], [DEVELOPER]])
  expect(dialog.queryByText('Developer A')).toBeNull()
  expect(unassign).toHaveBeenCalledTimes(2)
  expect(input.close).not.toHaveBeenCalled()
})

it('shows the empty manage state and closes when idle', async () => {
  const input = props({
    kind: 'manage',
    coordinatorId: COORDINATOR_A,
    coordinatorLabel: 'Coordinator A',
    subordinates: [{ sessionId: DEVELOPER, label: 'Developer A', role: 'developer' }],
  })
  render(<RoleTeamDialog {...input.props} />)
  const dialog = within(screen.getByRole('dialog', { name: zh['role.manageTitle'] }))
  const remove = dialog.getByRole('button', {
    name: input.props.t('role.removeSession', { name: 'Developer A' }),
  })
  await act(async () => { fireEvent.click(remove) })
  expect(dialog.getByText(zh['role.noSubordinates'])).toBeTruthy()
  const closeButtons = dialog.getAllByRole('button', { name: zh['role.close'] })
  expect(document.activeElement).toBe(closeButtons.at(-1))
  fireEvent.click(closeButtons.at(-1)!)
  expect(input.close).toHaveBeenCalledOnce()
})

it('keeps dialogs open while a mutation is pending', async () => {
  const pendingAssign = Promise.withResolvers<string | null>()
  const assign = vi.fn<RoleTeamDialogProps['assign']>(() => pendingAssign.promise)
  const assignInput = props({
    kind: 'assign',
    childId: DEVELOPER,
    childLabel: 'Developer session',
    childRole: 'developer',
    coordinators: [{ sessionId: COORDINATOR_A, label: 'Coordinator A', subordinateCount: 0 }],
  }, assign)
  const assignView = render(<RoleTeamDialog {...assignInput.props} />)
  const assignDialog = within(screen.getByRole('dialog', { name: zh['role.assignTitle'] }))
  await act(async () => {
    fireEvent.click(assignDialog.getByRole('button', { name: zh['role.save'] }))
  })
  fireEvent.click(assignDialog.getAllByRole('button', { name: zh['role.close'] })[0]!)
  expect(assignInput.close).not.toHaveBeenCalled()
  await act(async () => { pendingAssign.resolve(null) })
  expect(assignInput.close).toHaveBeenCalledOnce()
  assignView.unmount()

  const pendingUnassign = Promise.withResolvers<string | null>()
  const unassign = vi.fn<RoleTeamDialogProps['unassign']>(() => pendingUnassign.promise)
  const manageInput = props({
    kind: 'manage',
    coordinatorId: COORDINATOR_A,
    coordinatorLabel: 'Coordinator A',
    subordinates: [{ sessionId: TESTER, label: 'Tester B', role: 'tester' }],
  }, undefined, unassign)
  render(<RoleTeamDialog {...manageInput.props} />)
  const manageDialog = within(screen.getByRole('dialog', { name: zh['role.manageTitle'] }))
  fireEvent.click(manageDialog.getByRole('button', {
    name: manageInput.props.t('role.removeSession', { name: 'Tester B' }),
  }))
  fireEvent.click(manageDialog.getAllByRole('button', { name: zh['role.close'] })[0]!)
  expect(manageInput.close).not.toHaveBeenCalled()
  await act(async () => { pendingUnassign.resolve(null) })
  expect(manageInput.close).not.toHaveBeenCalled()
  fireEvent.click(manageDialog.getAllByRole('button', { name: zh['role.close'] }).at(-1)!)
  expect(manageInput.close).toHaveBeenCalledOnce()
})

it.each([
  ['Error', new Error('offline')],
  ['string', 'offline'],
] as const)('shows rejected assignment %s failures and allows retry', async (_kind, rejection) => {
  const assign = vi.fn<RoleTeamDialogProps['assign']>()
    .mockRejectedValueOnce(rejection)
    .mockResolvedValueOnce(null)
  const input = props({
    kind: 'assign',
    childId: DEVELOPER,
    childLabel: 'Developer session',
    childRole: 'developer',
    coordinators: [{ sessionId: COORDINATOR_A, label: 'Coordinator A', subordinateCount: 0 }],
  }, assign)
  render(<RoleTeamDialog {...input.props} />)
  const dialog = within(screen.getByRole('dialog', { name: zh['role.assignTitle'] }))
  await act(async () => {
    fireEvent.click(dialog.getByRole('button', { name: zh['role.save'] }))
  })
  expect(dialog.getByRole('alert').textContent)
    .toBe(input.props.t('role.updateFailed', { message: 'offline' }))
  await act(async () => {
    fireEvent.click(dialog.getByRole('button', { name: zh['role.save'] }))
  })
  expect(input.assign).toHaveBeenCalledTimes(2)
  expect(input.close).toHaveBeenCalledOnce()
})

it('shows rejected remove failures in assignment and management dialogs', async () => {
  const unassignAssign = vi.fn<RoleTeamDialogProps['unassign']>()
    .mockRejectedValueOnce('remove failed')
  const assignInput = props({
    kind: 'assign',
    childId: DEVELOPER,
    childLabel: 'Developer session',
    childRole: 'developer',
    coordinators: [{ sessionId: COORDINATOR_A, label: 'Coordinator A', subordinateCount: 1 }],
    currentLeaderId: COORDINATOR_A,
  }, undefined, unassignAssign)
  const assignView = render(<RoleTeamDialog {...assignInput.props} />)
  const assignDialog = within(screen.getByRole('dialog', { name: zh['role.assignTitle'] }))
  await act(async () => {
    fireEvent.click(assignDialog.getByRole('button', { name: zh['role.remove'] }))
  })
  expect(assignDialog.getByRole('alert').textContent)
    .toBe(assignInput.props.t('role.updateFailed', { message: 'remove failed' }))
  assignView.unmount()

  const unassignManage = vi.fn<RoleTeamDialogProps['unassign']>()
    .mockRejectedValueOnce(new Error('manage remove failed'))
  const manageInput = props({
    kind: 'manage',
    coordinatorId: COORDINATOR_A,
    coordinatorLabel: 'Coordinator A',
    subordinates: [{ sessionId: DEVELOPER, label: 'Developer A', role: 'developer' }],
  }, undefined, unassignManage)
  render(<RoleTeamDialog {...manageInput.props} />)
  const manageDialog = within(screen.getByRole('dialog', { name: zh['role.manageTitle'] }))
  await act(async () => {
    fireEvent.click(manageDialog.getByRole('button', {
      name: manageInput.props.t('role.removeSession', { name: 'Developer A' }),
    }))
  })
  expect(manageDialog.getByRole('alert').textContent)
    .toBe(manageInput.props.t('role.updateFailed', { message: 'manage remove failed' }))
})
