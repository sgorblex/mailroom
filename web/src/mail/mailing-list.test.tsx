import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { MessageView } from '@/api/mail.ts'
import { bodiesTo, type FakeMailState, messageItem, messageView, refusal, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

type MailingList = NonNullable<MessageView['headers']['mailing_list']>

const item = messageItem(WORK, 'INBOX', 1, { subject: 'Weekly' })
const unsubscribePath = `/api/v1/mail/messages/${item.ref}/unsubscribe`

function state(list: Partial<MailingList> | null, fields: Partial<MessageView> = {}, overrides: Partial<FakeMailState> = {}): FakeMailState {
  const plain = messageView(item)
  const mailingList =
    list === null
      ? null
      : {
          id: 'weekly.news.example',
          name: 'Weekly <b>news</b>',
          archive: null,
          post: null,
          help: null,
          unsubscribe_https: null,
          unsubscribe_mailto: null,
          one_click: false,
          unsubscribe_fields: 1,
          unsubscribe_post_fields: 0,
          ...list,
        }
  return {
    accounts: [WORK],
    folders: { [WORK]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 1 }] },
    messages: { '1/INBOX': [item] },
    views: { [item.ref]: { ...plain, headers: { ...plain.headers, mailing_list: mailingList }, ...fields } },
    ...overrides,
  }
}

const header = async (): Promise<HTMLElement> => {
  const heading = await screen.findByRole('heading', { name: 'Weekly' })
  const found = heading.closest('header')
  if (found === null) {
    throw new Error('no message header')
  }
  return found
}

/** The message's action bar, where Unsubscribe is a quick action. */
const bar = async (): Promise<HTMLElement> => screen.findByRole('group', { name: 'Message actions' })

/** Opens Unsubscribe from the action bar: its dialog. */
const openUnsubscribe = async (): Promise<HTMLElement> => {
  await userEvent.click(within(await bar()).getByRole('button', { name: 'Unsubscribe' }))
  return screen.findByRole('dialog')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the mailing list row', () => {
  it('is not there for a message from no list, nor is Unsubscribe', async () => {
    stubMailApi(state(null))
    renderMailApp(`/mail?message=${item.ref}`)
    await header()
    expect(screen.queryByText('Mailing list')).not.toBeInTheDocument()
    expect(within(await bar()).queryByRole('button', { name: 'Unsubscribe' })).not.toBeInTheDocument()
  })

  it('names the list as plain text and links an https archive in a new tab, without referrer', async () => {
    stubMailApi(state({ archive: 'https://news.example/archive', unsubscribe_https: 'https://news.example/u?t=1' }))
    renderMailApp(`/mail?message=${item.ref}`)
    const row = await header()
    expect(within(row).getByText('Weekly <b>news</b>')).toBeInTheDocument()
    const archive = within(row).getByRole('link', { name: 'Archive' })
    expect(archive).toHaveAttribute('href', 'https://news.example/archive')
    expect(archive).toHaveAttribute('target', '_blank')
    expect(archive).toHaveAttribute('rel', 'noopener noreferrer')
    // Unsubscribe is the action bar's, not the header's.
    expect(within(row).queryByRole('button', { name: /Unsubscribe/ })).not.toBeInTheDocument()
    expect(within(row).queryByRole('link', { name: /Unsubscribe/ })).not.toBeInTheDocument()
  })

  it('links no archive that is not https, and falls back to the id', async () => {
    stubMailApi(state({ name: null, archive: 'http://news.example/archive' }))
    renderMailApp(`/mail?message=${item.ref}`)
    const row = await header()
    expect(within(row).getByText('weekly.news.example')).toBeInTheDocument()
    expect(within(row).queryByRole('link', { name: 'Archive' })).not.toBeInTheDocument()
  })

  it('offers no Unsubscribe for a list that names no way to', async () => {
    stubMailApi(state({}))
    renderMailApp(`/mail?message=${item.ref}`)
    await header()
    expect(within(await bar()).queryByRole('button', { name: 'Unsubscribe' })).not.toBeInTheDocument()
  })
})

describe('the Unsubscribe quick action', () => {
  it('unsubscribes in one click only once the reader confirms', async () => {
    const fetchMock = stubMailApi(
      state({ unsubscribe_https: 'https://news.example/u?t=1', one_click: true, unsubscribe_post_fields: 1 }, { one_click_unsubscribe: true }),
    )
    renderMailApp(`/mail?message=${item.ref}`)
    const dialog = await openUnsubscribe()
    expect(dialog).toHaveAccessibleName('Unsubscribe from Weekly <b>news</b>?')
    expect(within(dialog).getByText(/Mailroom will ask news\.example to unsubscribe you/)).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(bodiesTo(fetchMock, unsubscribePath)).toEqual([])

    const again = await openUnsubscribe()
    await userEvent.click(within(again).getByRole('button', { name: 'Unsubscribe' }))
    expect(await within(again).findByText('news.example accepted the request: you should get no more mail from this list.')).toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([path]) => String(path).endsWith('/unsubscribe'))).toHaveLength(1)
    await userEvent.click(within(again).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it.each([
    ['rejected', 410, 'news.example refused the request (status 410): you may still be subscribed.'],
    ['failed', null, 'news.example did not answer: you may still be subscribed.'],
  ])('says when the list %s the request', async (outcome, status, text) => {
    stubMailApi(
      state({ unsubscribe_https: 'https://news.example/u', one_click: true }, { one_click_unsubscribe: true }, {
        refuse: { [`POST ${unsubscribePath}`]: { status: 200, body: { outcome, status, list_id: null } } },
      }),
    )
    renderMailApp(`/mail?message=${item.ref}`)
    await userEvent.click(within(await openUnsubscribe()).getByRole('button', { name: 'Unsubscribe' }))
    expect(await screen.findByText(text)).toHaveAttribute('role', 'alert')
  })

  it("words the server's refusal", async () => {
    stubMailApi(
      state({ unsubscribe_https: 'https://news.example/u', one_click: true }, { one_click_unsubscribe: true }, {
        refuse: { [`POST ${unsubscribePath}`]: refusal(400, 'unsubscribe_unverified') },
      }),
    )
    renderMailApp(`/mail?message=${item.ref}`)
    await userEvent.click(within(await openUnsubscribe()).getByRole('button', { name: 'Unsubscribe' }))
    expect(
      await screen.findByText("Set the account's authentication server on the Accounts page to unsubscribe in one click."),
    ).toHaveAttribute('role', 'alert')
  })

  it('opens the composer on the unsubscribe mail, which it does not send', async () => {
    const fetchMock = stubMailApi(state({ unsubscribe_mailto: 'mailto:leave@news.example?subject=stop' }))
    renderMailApp(`/mail?message=${item.ref}`)
    await userEvent.click(within(await openUnsubscribe()).getByRole('button', { name: 'Unsubscribe by mail' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const form = await screen.findByRole('form', { name: 'Unsubscribe' })
    expect(within(form).getByRole('list', { name: 'To recipients' })).toHaveTextContent('leave@news.example')
    expect(within(form).getByRole('textbox', { name: 'Subject' })).toHaveValue('stop')
    // Its fields fold on a phone: the body takes the focus, not To.
    expect(within(form).getByRole('button', { name: /Show From, To and Subject/ })).toBeInTheDocument()
    await waitFor(() => {
      expect(within(form).getByRole('textbox', { name: 'Message' })).toHaveFocus()
    })
    expect(bodiesTo(fetchMock, '/api/v1/mail/drafts/prefill')).toEqual([{ ref: item.ref, mode: 'unsubscribe' }])
    expect(fetchMock.mock.calls.filter(([path]) => String(path).includes('/send'))).toEqual([])
  })

  it("opens the list's own page in a new tab, without referrer, when sending is off", async () => {
    stubMailApi(
      state({ unsubscribe_mailto: 'mailto:leave@news.example', unsubscribe_https: 'https://news.example/u' }, {}, { sendModes: { [WORK]: 'off' } }),
    )
    renderMailApp(`/mail?message=${item.ref}`)
    const dialog = await openUnsubscribe()
    expect(within(dialog).queryByRole('button', { name: 'Unsubscribe by mail' })).not.toBeInTheDocument()
    const site = within(dialog).getByRole('link', { name: "Unsubscribe on the list's site" })
    expect(site).toHaveAttribute('href', 'https://news.example/u')
    expect(site).toHaveAttribute('target', '_blank')
    expect(site).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('says why it cannot write the unsubscribe mail when sending is off', async () => {
    stubMailApi(state({ unsubscribe_mailto: 'mailto:leave@news.example' }, {}, { sendModes: { [WORK]: 'off' } }))
    renderMailApp(`/mail?message=${item.ref}`)
    const dialog = await openUnsubscribe()
    const button = within(dialog).getByRole('button', { name: 'Unsubscribe by mail' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleDescription("Sending is off for this account, so it can't write mail. Change that in Accounts.")
    await userEvent.click(button)
    expect(screen.queryByRole('form', { name: 'Unsubscribe' })).not.toBeInTheDocument()
  })

  it('offers no filter where the instance runs none', async () => {
    stubMailApi(state({ unsubscribe_https: 'https://news.example/u' }))
    renderMailApp(`/mail?message=${item.ref}`)
    expect(within(await openUnsubscribe()).queryByRole('link', { name: 'Filter instead' })).not.toBeInTheDocument()
  })
})
