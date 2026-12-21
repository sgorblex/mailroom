import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { UserJson } from '@/api/auth.ts'
import { requestAnswered, requestFailed, resetConnection } from '@/lib/connection.ts'
import { writeConfig } from '@/offline/config.ts'
import { dropFakeCaches, fakeCaches } from '@/test/fake-caches.ts'
import { HOME, messageItem, messageView, stubMailApi, WORK, type FakeMailState } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

import { readOutbox, resetOutbox } from './outbox.ts'

const inbox = [messageItem(WORK, 'INBOX', 1)]

function state(): FakeMailState {
  return {
    accounts: [WORK, HOME],
    folders: {
      [WORK]: [
        { path: 'INBOX', role: 'inbox', unread: 0, total: 1 },
        { path: 'Sent', role: 'sent', unread: 0, total: 0 },
        { path: 'Drafts', role: 'drafts', unread: 0, total: 0 },
      ],
      [HOME]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 0 }],
    },
    messages: { '1/INBOX': inbox, '1/Sent': [], '1/Drafts': [], '2/INBOX': [] },
    views: Object.fromEntries(inbox.map((item) => [item.ref, messageView(item)])),
    heldPolls: 100,
  }
}

const UNDO_10: UserJson = {
  username: 'alice',
  is_admin: false,
  time_zone: null,
  mark_read_subfolders: true,
  index_max_age_days: null,
  conversations: true,
  undo_send_seconds: 10,
}

const sendsOf = (fetchMock: ReturnType<typeof stubMailApi>) => fetchMock.mock.calls.filter(([path]) => String(path).endsWith('/send'))

/** Mailroom cannot be reached: every request fails to go, as the page has seen. */
function goOffline(fetchMock: ReturnType<typeof stubMailApi>): () => void {
  const answering = fetchMock.getMockImplementation()
  if (answering === undefined) {
    throw new Error('the fake API answers nothing')
  }
  fetchMock.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')))
  act(() => {
    requestFailed(new TypeError('Failed to fetch'))
  })
  return () => {
    fetchMock.mockImplementation(answering)
    act(() => {
      requestAnswered()
    })
  }
}

beforeEach(async () => {
  resetConnection()
  resetOutbox()
  fakeCaches()
  await writeConfig({ user: 'alice', folders: {}, since: 0, seenAt: Date.now(), syncedAt: null })
})

afterEach(() => {
  vi.unstubAllGlobals()
  dropFakeCaches()
  resetConnection()
})

describe('the Outbox', () => {
  it('keeps a message sent offline, and sends it held for an Undo once Mailroom answers', async () => {
    const user = userEvent.setup()
    const fake = state()
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail', { user: UNDO_10 })
    await screen.findByRole('link', { name: /Message 1/ })
    const backOnline = goOffline(fetchMock)

    await user.click(screen.getByRole('button', { name: 'Compose' }))
    const form = await screen.findByRole('form', { name: 'New message' })
    expect(within(form).getByText(/Send puts this message in the Outbox/)).toBeInTheDocument()
    await user.type(within(form).getByRole('combobox', { name: 'To' }), 'ada@example.org{Enter}')
    await user.type(within(form).getByRole('textbox', { name: 'Subject' }), 'Offline hello')
    await user.click(within(form).getByRole('button', { name: 'Send' }))

    expect(await screen.findByText('In the Outbox: it is sent once Mailroom can be reached.', { selector: '#toast-status' })).toBeInTheDocument()
    expect(screen.queryByRole('form')).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /Outbox.*1 waiting to be sent/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Outbox' })
    expect(within(dialog).getByText('Offline hello')).toBeInTheDocument()
    expect(within(dialog).getByText('Waiting for a connection')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(sendsOf(fetchMock)).toEqual([])

    backOnline()

    expect(await screen.findByRole('button', { name: 'Undo' })).toBeInTheDocument()
    expect(Object.keys(fake.scheduled ?? {})).toHaveLength(1)
    expect(sendsOf(fetchMock).map(([, init]) => JSON.parse((init as RequestInit).body as string) as unknown)).toEqual([{ undoable: true }])
    expect(fake.drafts?.map((draft) => draft.subject)).toEqual(['Offline hello'])
    await waitFor(async () => {
      expect(await readOutbox()).toEqual([])
    })
    expect(screen.queryByRole('button', { name: /^Outbox/ })).not.toBeInTheDocument()
  })

  it('opens a message of the Outbox to change it, and deletes one', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    await screen.findByRole('link', { name: /Message 1/ })
    goOffline(fetchMock)
    await user.click(screen.getByRole('button', { name: 'Compose' }))
    const form = await screen.findByRole('form', { name: 'New message' })
    await user.type(within(form).getByRole('combobox', { name: 'To' }), 'ada@example.org{Enter}')
    await user.type(within(form).getByRole('textbox', { name: 'Subject' }), 'Second thoughts')
    await user.click(within(form).getByRole('button', { name: 'Send' }))

    await user.click(await screen.findByRole('button', { name: /^Outbox/ }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Outbox' })).getByRole('button', { name: 'Edit “Second thoughts”' }))
    const reopened = await screen.findByRole('form', { name: 'Message in the Outbox' })
    expect(within(reopened).getByRole('textbox', { name: 'Subject' })).toHaveValue('Second thoughts')
    await user.click(within(reopened).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(screen.queryByRole('form')).not.toBeInTheDocument()
    })

    await user.click(await screen.findByRole('button', { name: /^Outbox/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Outbox' })
    await user.click(within(dialog).getByRole('button', { name: 'Delete “Second thoughts” from the Outbox' }))
    expect(within(dialog).getByText('Delete this message for good?')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(await within(dialog).findByText('Deleted from the Outbox.')).toBeInTheDocument()
    expect(within(dialog).getByText('The Outbox is empty.')).toBeInTheDocument()
    expect(await readOutbox()).toEqual([])
  })
})
