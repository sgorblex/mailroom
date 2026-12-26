import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, vi } from 'vitest'

import { type FakeMailState, HOME, messageItem, messageView, savesOf, stubMailApi, WORK } from '@/test/fake-mail-api.ts'

type User = ReturnType<typeof userEvent.setup>
type MailFetch = ReturnType<typeof stubMailApi>

export const inbox = [messageItem(WORK, 'INBOX', 2), messageItem(WORK, 'INBOX', 1)]
export const [first] = inbox
export const firstRef = first?.ref ?? ''
export const firstLink = /Message 2/

export function state(overrides: Partial<FakeMailState> = {}): FakeMailState {
  return {
    accounts: [WORK, HOME],
    folders: {
      [WORK]: [
        { path: 'INBOX', role: 'inbox', unread: 0, total: 2 },
        { path: 'Sent', role: 'sent', unread: 0, total: 0 },
        { path: 'Drafts', role: 'drafts', unread: 0, total: 0 },
        { path: 'Trash', role: 'trash', unread: 0, total: 0 },
      ],
      [HOME]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 0 }],
    },
    messages: { '1/INBOX': inbox, '1/Sent': [], '1/Drafts': [], '2/INBOX': [] },
    views: Object.fromEntries(inbox.map((item) => [item.ref, messageView(item)])),
    ...overrides,
  }
}

export const composer = (name: string | RegExp = 'New message'): Promise<HTMLElement> => screen.findByRole('form', { name })
export const compose = async (user: User): Promise<HTMLElement> => {
  await user.click(await screen.findByRole('button', { name: 'Compose' }))
  return composer()
}
/** The visible notice; the live region says the same. Three polls of a send take 4 s, so wait past them. */
export const sentNotice = (text: string | RegExp = 'Sent.'): Promise<HTMLElement> => screen.findByText(text, { selector: 'p' })
/** A recipient field is a combobox (it suggests addresses), the rest text boxes. */
export const field = (form: HTMLElement, name: string): HTMLElement =>
  within(form).queryByRole('combobox', { name }) ?? within(form).getByRole('textbox', { name })
/** The body: a rich-text editor loads on its own, after the rest of the form, the first time at some length. */
export const body = (form: HTMLElement): Promise<HTMLElement> => within(form).findByRole('textbox', { name: 'Message' })

/** The compose live regions: the last of each kind, after the toast's and the toolbar's. */
export function live(kind: 'polite' | 'assertive'): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>(`[aria-live="${kind}"]`)].at(-1)
}

/** A `hold` for the first `target` request, and what lets it go. */
export function holdFirst(target: string): { hold: NonNullable<FakeMailState['hold']>; release: () => void } {
  let release = (): void => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let held = false
  return {
    hold: (request) => {
      if (request !== target || held) {
        return undefined
      }
      held = true
      return gate
    },
    release: () => {
      release()
    },
  }
}

export const SAVE = 'POST /api/v1/mail/drafts'
/** The first autosave has gone out, unanswered or not. */
export const firstSave = (fetchMock: MailFetch): Promise<void> =>
  waitFor(() => {
    expect(savesOf(fetchMock)).toHaveLength(1)
  })
export const sendsOf = (fetchMock: MailFetch): MailFetch['mock']['calls'] =>
  fetchMock.mock.calls.filter(([path]) => String(path).endsWith('/send'))
export const sendBodies = (fetchMock: MailFetch): unknown[] =>
  sendsOf(fetchMock).map(([, init]) => JSON.parse((init as RequestInit).body as string) as unknown)

/**
 * A user on a fake clock, which still runs with the real one: `pass` moves it on at once past an
 * autosave's debounce. Call it before the first render; `vi.useRealTimers()` ends it.
 */
export function userOnFakeClock(): User {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
}
export const pass = (ms: number): Promise<unknown> => act(() => vi.advanceTimersByTimeAsync(ms))
