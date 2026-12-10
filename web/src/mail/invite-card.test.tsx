import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Invite } from '@/api/mail.ts'
import { type FakeMailState, messageItem, messageView, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

const item = messageItem(WORK, 'INBOX', 1, { subject: 'Invitation' })

const planning: Invite = {
  method: 'request',
  summary: 'Planning <b>1</b>',
  location: 'Room 2',
  all_day: false,
  start: '2026-12-14T09:00:00+00:00',
  end: '2026-12-14T10:30:00+00:00',
  repeats: { frequency: 'weekly', every: 2 },
  one_of_series: false,
  organizer: { name: 'Ana', address: 'ana@example.org', answer: null },
  people: [
    { name: '', address: 'bo@example.org', answer: 'accepted' },
    { name: '', address: 'me@example.org', answer: null },
  ],
  people_count: 60,
  cancelled: false,
}

function state(invite: Partial<Invite>): FakeMailState {
  return {
    accounts: [WORK],
    folders: { [WORK]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 1 }] },
    messages: { '1/INBOX': [item] },
    views: { [item.ref]: messageView(item, { invite: { ...planning, ...invite } }) },
  }
}

async function card(invite: Partial<Invite> = {}): Promise<HTMLElement> {
  stubMailApi(state(invite))
  renderMailApp(`/mail?message=${item.ref}`)
  return await screen.findByRole('region', { name: invite.summary === '' ? 'Event without a title' : planning.summary })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the invitation card', () => {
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
})
