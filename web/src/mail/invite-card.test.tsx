import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Invite } from '@/api/mail.ts'
import { type FakeMailState, messageItem, messageView, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'
import { inTimeZone } from '@/test/time-zone.ts'

const item = messageItem(WORK, 'INBOX', 1, { subject: 'Invitation' })

const planning: Invite = {
  method: 'request',
  summary: 'Planning <b>1</b>',
  location: 'Room 2',
  all_day: false,
  start: '2026-12-14T09:00:00+00:00',
  end: '2026-12-14T10:30:00+00:00',
  time_zone: null,
  repeats: { frequency: 'weekly', every: 2 },
  one_of_series: false,
  organizer: { name: 'Ana', address: 'ana@example.org', answer: null },
  people: [
    { name: '', address: 'bo@example.org', answer: 'accepted' },
    { name: '', address: 'me@example.org', answer: null },
  ],
  people_count: 60,
  cancelled: false,
  answers_as: null,
  answered: null,
}

function state(invite: Partial<Invite>): FakeMailState {
  return {
    accounts: [WORK],
    folders: { [WORK]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 1 }] },
    messages: { '1/INBOX': [item] },
    views: { [item.ref]: messageView(item, { invite: { ...planning, ...invite } }) },
  }
}

async function card(invite: Partial<Invite> = {}, fake: FakeMailState = state(invite)): Promise<HTMLElement> {
  stubMailApi(fake)
  renderMailApp(`/mail?message=${item.ref}`)
  return await screen.findByRole('region', { name: invite.summary === '' ? 'Event without a title' : planning.summary })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the invitation card', () => {
  it("shows the event's own time beside the reader's", async () => {
    inTimeZone('Europe/Rome')
    const shown = await card({ time_zone: 'Asia/Bangkok' })
    expect(within(shown).getByText(/^4:00 – 5:30\sPM in Asia\/Bangkok$/)).toBeInTheDocument()
  })

  it('shows the event, the sender\'s words as plain text', async () => {
    const shown = await card()
    expect(within(shown).getByText('Invitation')).toBeInTheDocument()
    expect(within(shown).getByText('Every 2 weeks')).toBeInTheDocument()
    expect(within(shown).getByText('Room 2')).toBeInTheDocument()
    expect(within(shown).getByText('Ana <ana@example.org>')).toBeInTheDocument()
    expect(within(shown).getByText('60 people invited')).toBeInTheDocument()
    expect(within(shown).getByText('and 58 more')).toBeInTheDocument()
  })

  it('says when the event is cancelled, has no title, or has no time that could be read', async () => {
    const shown = await card({ method: 'cancel', cancelled: true, summary: '', start: null, end: null })
    expect(within(shown).getByText('Cancelled event')).toBeInTheDocument()
    expect(within(shown).getByText(/Its time could not be read/)).toBeInTheDocument()
  })

  it('says what a person answered', async () => {
    const shown = await card({ method: 'reply', people: [{ name: 'Bo', address: 'bo@example.org', answer: 'declined' }], people_count: 1 })
    expect(within(shown).getByText('Bo declined.')).toBeInTheDocument()
    expect(within(shown).queryByText('1 person invited')).not.toBeInTheDocument()
  })

  it('offers no answer where none is taken', async () => {
    const shown = await card()
    expect(within(shown).queryByRole('button', { name: 'Accept' })).not.toBeInTheDocument()
  })

  it('mails the answer pressed, one at a time, and says it went', async () => {
    const fake = { ...state({ answers_as: 'me@example.org', answered: 'tentative' }), sendingPolls: 1 }
    const shown = await card({}, fake)
    expect(within(shown).getByText(/goes to the organizer by mail, from me@example.org/)).toBeInTheDocument()
    expect(within(shown).getByRole('button', { name: 'Maybe' })).toHaveAttribute('aria-pressed', 'true')

    await userEvent.click(within(shown).getByRole('button', { name: 'Accept' }))
    await userEvent.click(within(shown).getByRole('button', { name: 'Decline' }))
    expect(await within(shown).findByText('You accepted. The organizer was told.')).toBeInTheDocument()
    expect(within(shown).getByRole('button', { name: 'Accept' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(shown).getByRole('button', { name: 'Maybe' })).toHaveAttribute('aria-pressed', 'false')
    expect(fake.invitesAnswered?.map((each) => each.answer)).toEqual(['accepted'])
  })

  it('keeps the earlier answer when the new one is not sent, or cannot be confirmed', async () => {
    const fake: FakeMailState = { ...state({ answers_as: 'me@example.org' }), sendOutcome: { state: 'failed', code: null } }
    const shown = await card({}, fake)
    await userEvent.click(within(shown).getByRole('button', { name: 'Accept' }))
    expect(await within(shown).findByText('Your answer was not sent.')).toBeInTheDocument()
    expect(within(shown).getByRole('button', { name: 'Accept' })).toHaveAttribute('aria-pressed', 'false')

    fake.sendOutcome = { state: 'unknown' }
    await userEvent.click(within(shown).getByRole('button', { name: 'Accept' }))
    expect(await within(shown).findByText(/Look in Sent before/)).toBeInTheDocument()
    // Each was a click of its own.
    expect(new Set(fake.invitesAnswered?.map((each) => each.answer_id)).size).toBe(2)
  })

  it('repeats the same click when the request was lost', async () => {
    const fake = state({ answers_as: 'me@example.org' })
    const shown = await card({}, fake)
    const answered = globalThis.fetch
    const ids: string[] = []
    let lose = true
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url.includes('/invite/answer')) {
        ids.push((JSON.parse(init?.body as string) as { answer_id: string }).answer_id)
        if (lose) {
          lose = false
          return Promise.reject(new TypeError('network'))
        }
      }
      return answered(input, init)
    })
    await userEvent.click(within(shown).getByRole('button', { name: 'Accept' }))
    expect(await within(shown).findByRole('alert')).toHaveTextContent('Your answer was not sent.')
    await userEvent.click(within(shown).getByRole('button', { name: 'Accept' }))
    expect(await within(shown).findByText('You accepted. The organizer was told.')).toBeInTheDocument()
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBe(ids[1])
  })

  it('takes no answer while the account sends nothing', async () => {
    const fake: FakeMailState = { ...state({ answers_as: 'me@example.org' }), sendModes: { [WORK]: 'off' } }
    const shown = await card({}, fake)
    const accept = within(shown).getByRole('button', { name: 'Accept' })
    expect(accept).toHaveAttribute('aria-disabled', 'true')
    expect(within(shown).getByText(/Sending is off for this account/)).toBeInTheDocument()
    await userEvent.click(accept)
    expect(fake.invitesAnswered).toBeUndefined()
  })
})
