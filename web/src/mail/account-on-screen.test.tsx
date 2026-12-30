import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_APPEARANCE, type UserJson } from '@/api/auth.ts'
import { LG_QUERY, SPLIT_QUERY, SPLIT_ROOM_QUERY, XL_QUERY } from '@/lib/media-query.ts'
import { HOME, messageItem, messageView, stubMailApi, WORK, type FakeMailState } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

const mine = messageItem(WORK, 'INBOX', 9)
const other = messageItem(HOME, 'INBOX', 5)

function state(accounts = [WORK, HOME]): FakeMailState {
  return {
    accounts,
    names: { [WORK]: { name: 'Work mail', colour: 'teal' }, [HOME]: { name: 'Home', colour: null } },
    folders: {
      [WORK]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 1 }],
      [HOME]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 1 }],
    },
    messages: { '1/INBOX': [mine], '2/INBOX': [other] },
    views: { [mine.ref]: messageView(mine), [other.ref]: messageView(other) },
  }
}

/** A window the media queries `matching` match, with a mouse. */
function windowOf(...matching: string[]): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: matching.includes(query),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}
const PHONE: string[] = []
const LAPTOP = [LG_QUERY]
const DESKTOP = [LG_QUERY, XL_QUERY]

const READING_OFF: UserJson = {
  username: 'alice',
  is_admin: false,
  time_zone: null,
  mark_read_subfolders: true,
  index_max_age_days: null,
  conversations: false,
  undo_send_seconds: 10,
  appearance: { ...DEFAULT_APPEARANCE, reading_pane: 'off' },
}

const readingPane = (): HTMLElement => screen.getByRole('region', { name: 'Message' })
const mailHeader = async (): Promise<HTMLElement> => (await screen.findByRole('button', { name: 'Folders' })).closest('header') ?? document.body

/** The message pane once `subject` is open in it. */
async function opened(subject: string): Promise<HTMLElement> {
  await screen.findByRole('heading', { name: subject })
  return readingPane()
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("the account's name on a phone", () => {
  it("is under the folder's in the header, and on an open message, which hides it", async () => {
    windowOf(...PHONE)
    stubMailApi(state())
    renderMailApp('/mail')
    const top = await mailHeader()
    expect(await within(top).findByRole('heading', { name: 'Inbox' })).toBeInTheDocument()
    expect(within(top).getByText('Work mail')).toBeInTheDocument()

    await userEvent.click(await screen.findByRole('link', { name: /Message 9/ }))
    expect(within(await opened('Message 9')).getByText('Work mail')).toBeInTheDocument()
    expect(top).not.toBeVisible()
  })

  it("is on a view's rows and its open message, not in the header, which is no account's", async () => {
    windowOf(...PHONE)
    stubMailApi(state())
    renderMailApp('/mail?account=1&view=all_inboxes')
    const row = await screen.findByRole('link', { name: /Message 5/ })
    expect(within(row).getByText('Home')).toBeInTheDocument()
    const top = await mailHeader()
    expect(within(top).queryByText('Work mail')).not.toBeInTheDocument()

    await userEvent.click(row)
    expect(within(await opened('Message 5')).getByText('Home')).toBeInTheDocument()
  })

  it('is nowhere for a user of a single one', async () => {
    windowOf(...PHONE)
    stubMailApi(state([WORK]))
    renderMailApp('/mail')
    expect(within(await mailHeader()).queryByText('Work mail')).not.toBeInTheDocument()

    await userEvent.click(await screen.findByRole('link', { name: /Message 9/ }))
    expect(within(await opened('Message 9')).queryByText('Work mail')).not.toBeInTheDocument()
  })
})

describe("the account's name elsewhere", () => {
  it('is not repeated on a message beside the header that names it, in the split view', async () => {
    windowOf(SPLIT_QUERY, SPLIT_ROOM_QUERY)
    stubMailApi(state())
    renderMailApp('/mail')
    await userEvent.click(await screen.findByRole('link', { name: /Message 9/ }))
    expect(within(await opened('Message 9')).queryByText('Work mail')).not.toBeInTheDocument()
    expect(within(await mailHeader()).getByText('Work mail')).toBeVisible()
  })

  it('is not repeated on a message on the desktop, the folder pane open or folded', async () => {
    windowOf(...DESKTOP)
    stubMailApi(state())
    renderMailApp('/mail')
    await userEvent.click(await screen.findByRole('link', { name: /Message 9/ }))
    expect(within(await opened('Message 9')).queryByText('Work mail')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Fold the folder pane' }))
    await screen.findByRole('navigation', { name: 'Main folders' })
    // The search's scope names it, above the list.
    expect(screen.getByText('Searching in: Inbox · Work mail')).toBeVisible()
    expect(within(readingPane()).queryByText('Work mail')).not.toBeInTheDocument()
  })

  it('is on a message over the list, the pane folded', async () => {
    windowOf(...LAPTOP)
    stubMailApi(state())
    renderMailApp('/mail', { user: READING_OFF })
    await userEvent.click(await screen.findByRole('link', { name: /Message 9/ }))
    expect(within(await opened('Message 9')).getByText('Work mail')).toBeInTheDocument()
  })

  it("is on a message of another account than the folder pane's", async () => {
    windowOf(...DESKTOP)
    stubMailApi(state())
    renderMailApp('/mail?account=1&view=all_inboxes')
    await userEvent.click(await screen.findByRole('link', { name: /Message 5/ }))
    expect(within(await opened('Message 5')).getByText('Home')).toBeInTheDocument()
  })
})
