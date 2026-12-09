import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FlagChange } from '@/api/mail.ts'
import type { Action } from '@/mail/triage-context.ts'

import { closeNotifications, closesNotifications } from './close-notifications.ts'

afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker')
})

describe('closeNotifications', () => {
  it("closes this browser's notifications of the messages by their tags", async () => {
    const close = vi.fn()
    const getNotifications = vi.fn(({ tag }: { tag: string }) => Promise.resolve(tag === 'mailroom:1:INBOX:7:2' ? [{ close }] : []))
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: () => Promise.resolve({ getNotifications }) },
    })
    await closeNotifications(['1:INBOX:7:1', '1:INBOX:7:2'])
    expect(getNotifications.mock.calls.map(([options]) => options.tag)).toEqual(['mailroom:1:INBOX:7:1', 'mailroom:1:INBOX:7:2'])
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('does nothing without a service worker, and never throws', async () => {
    await expect(closeNotifications(['1:INBOX:7:1'])).resolves.toBeUndefined()
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: () => Promise.reject(new Error('gone')) },
    })
    await expect(closeNotifications(['1:INBOX:7:1'])).resolves.toBeUndefined()
  })
})

describe('closesNotifications', () => {
  it('closes for a move, a read or a Handled mark, not for unread, a star or unmarking', () => {
    const flag = (change: FlagChange): Action => ({ kind: 'flag', change })
    expect(closesNotifications({ kind: 'archive' })).toBe(true)
    expect(closesNotifications({ kind: 'trash' })).toBe(true)
    expect(closesNotifications(flag({ seen: true }))).toBe(true)
    expect(closesNotifications(flag({ handled: true }))).toBe(true)
    expect(closesNotifications(flag({ seen: false }))).toBe(false)
    expect(closesNotifications(flag({ flagged: true }))).toBe(false)
    expect(closesNotifications(flag({ handled: false }))).toBe(false)
  })
})
