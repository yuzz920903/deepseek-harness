// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import {
  ComposerSubmissionPolicy, DEFAULT_BUSY_ENTER_BEHAVIOR, resolveSubmitMode,
} from '../src/client/input/submission-policy.ts'
import type { ConversationSettings } from '../src/submission-settings.ts'

describe('resolveSubmitMode', () => {
  it('queues outside steer-capable busy state and applies the preference to the primary gesture', () => {
    expect(resolveSubmitMode('queue', false, 'primary', true)).toBe('queue')
    expect(resolveSubmitMode('queue', false, 'alternate', true)).toBe('queue')
    expect(resolveSubmitMode('queue', true, 'primary', true)).toBe('queue')
    expect(resolveSubmitMode('queue', true, 'alternate', true)).toBe('steer')
    expect(resolveSubmitMode('queue', true, 'primary', false)).toBe('queue')
    expect(resolveSubmitMode('queue', true, 'alternate', false)).toBe('queue')

    expect(resolveSubmitMode('steer', true, 'primary', true)).toBe('steer')
    expect(resolveSubmitMode('steer', true, 'alternate', true)).toBe('queue')
    expect(resolveSubmitMode('steer', false, 'primary', true)).toBe('queue')
    expect(resolveSubmitMode('steer', false, 'alternate', true)).toBe('queue')
    expect(resolveSubmitMode('steer', true, 'primary', false)).toBe('queue')
  })
})

describe('ComposerSubmissionPolicy', () => {
  it('defaults to Queue and publishes preference changes', () => {
    const policy = new ComposerSubmissionPolicy()
    expect(policy.busyEnter.getSnapshot()).toBe(DEFAULT_BUSY_ENTER_BEHAVIOR)

    const changed = vi.fn()
    policy.busyEnter.subscribe(changed)
    policy.setBusyEnter('steer')
    expect(changed).toHaveBeenCalledTimes(1)
    expect(policy.busyEnter.getSnapshot()).toBe('steer')
  })

  it('writes an explicit change through the scope after publishing it locally', () => {
    const host = stubConfigForm<ConversationSettings>()
    const observed: string[] = []
    let liveBehavior = (): string => 'unconstructed'
    const scope: typeof host.scope = {
      ...host.scope,
      set: (field, value) => {
        observed.push(`${field}=${String(value)}:${liveBehavior()}`)
        return host.scope.set(field, value)
      },
    }
    const policy = new ComposerSubmissionPolicy(scope)
    liveBehavior = () => policy.busyEnter.getSnapshot()
    policy.setBusyEnter('steer')
    expect(observed).toEqual(['busyEnter=steer:steer'])
    expect(host.set).toHaveBeenCalledWith('busyEnter', 'steer')
    expect(host.set).toHaveBeenCalledOnce()
  })

  it('adopts a Host preference without writing it back and leaves an identical write untouched', () => {
    const host = stubConfigForm<ConversationSettings>()
    const policy = new ComposerSubmissionPolicy(host.scope)
    host.publish({ status: 'ready', value: { busyEnter: 'steer' }, revision: 1, writable: true })
    expect(policy.busyEnter.getSnapshot()).toBe('steer')
    policy.setBusyEnter('steer')
    expect(host.set).not.toHaveBeenCalled()
    host.publish({ value: { busyEnter: 'steer' }, revision: 2 })
    expect(policy.busyEnter.getSnapshot()).toBe('steer')
  })

  it('adopts a section already standing at construction', () => {
    const host = stubConfigForm<ConversationSettings>()
    host.publish({ status: 'ready', value: { busyEnter: 'steer' }, revision: 1, writable: true })
    const policy = new ComposerSubmissionPolicy(host.scope)
    expect(policy.busyEnter.getSnapshot()).toBe('steer')
  })
})
