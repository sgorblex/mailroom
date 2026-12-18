import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { UserJson } from '@/api/auth.ts'
import type { Tag } from '@/api/tags.ts'
import { bodiesTo, type FakeMailState, messageItem, messageView, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { renderMailApp, selectAllBox } from '@/test/mail-app.tsx'

const ALICE: UserJson = { username: 'alice', is_admin: false, time_zone: 'Europe/Rome', mark_read_subfolders: true, index_max_age_days: null, conversations: false, undo_send_seconds: 10 }
const TAGS: Tag[] = [
  { id: 1, name: 'Work', colour: 'blue', keyword: 'work', position: 0 },
  { id: 2, name: 'Travel', colour: 'green', keyword: 'travel', position: 1 },
]
const item = messageItem(WORK, 'INBOX', 1, { subject: 'Flight booked', tags: [1] })
const TAG = '/api/v1/mail/messages/tag'

function state(overrides: Partial<FakeMailState> = {}): FakeMailState {
  return {
    accounts: [WORK],
    folders: { [WORK]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 1 }] },
    messages: { '1/INBOX': [item] },
    views: { [item.ref]: messageView(item) },
    tags: TAGS.map((tag) => ({ ...tag })),
    ...overrides,
  }
}

function toast(): HTMLElement {
  const found = document.querySelector<HTMLElement>('#toast-status')
  if (found === null) {
    throw new Error('no toast region')
  }
  return found
}

function row(): HTMLElement {
  const link = document.querySelector<HTMLElement>(`a[data-ref="${item.ref}"]`)
  if (link === null) {
    throw new Error('no row')
  }
  return link
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('tags on the mail screen', () => {
  it('shows a row tags after its subject, and the open message its own with a × that untags it, Undo tagging again', async () => {
    const fake = state()
    const fetchMock = stubMailApi(fake)
    renderMailApp(`/mail?message=${item.ref}`, { user: ALICE, features: ['mail'] })

    await waitFor(() => {
      expect(row()).toHaveTextContent(/Flight booked.*Tags: Work/)
    })
    const chips = await screen.findByRole('list', { name: 'Tags' })
    await userEvent.click(within(chips).getByRole('button', { name: 'Remove the tag Work' }))

    await waitFor(() => {
      expect(toast()).toHaveTextContent('Removed the tag Work.')
    })
    expect(bodiesTo(fetchMock, TAG)).toEqual([{ refs: [item.ref], add: [], remove: [1] }])
    await waitFor(() => {
      expect(row()).not.toHaveTextContent('Work')
    })

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => {
      expect(row()).toHaveTextContent(/Tags: Work/)
    })
    expect(bodiesTo(fetchMock, TAG)).toEqual([
      { refs: [item.ref], add: [], remove: [1] },
      { refs: [item.ref], add: [1], remove: [] },
    ])
  })

  it('tags the open message from the picker, the l key opening it', async () => {
    const fake = state()
    const fetchMock = stubMailApi(fake)
    renderMailApp(`/mail?message=${item.ref}`, { user: ALICE, features: ['mail'] })

    await screen.findByRole('group', { name: 'Message actions' })
    await userEvent.keyboard('l')
    const dialog = await screen.findByRole('dialog', { name: 'Tags' })
    const work = within(dialog).getByRole('checkbox', { name: 'Work' })
    expect(work).toBeChecked()
    const apply = within(dialog).getByRole('button', { name: 'Apply' })
    expect(apply).toBeDisabled()
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Travel' }))
    await userEvent.click(apply)

    await waitFor(() => {
      expect(toast()).toHaveTextContent('Tagged Travel.')
    })
    expect(bodiesTo(fetchMock, TAG)).toEqual([{ refs: [item.ref], add: [2], remove: [] }])
    await waitFor(() => {
      expect(row()).toHaveTextContent(/Tags: Work\s*Travel/)
    })
    expect(fake.messages['1/INBOX']?.[0]?.tags).toEqual([1, 2])
  })

  it('shows mixed the tags some of the selected messages hold, and takes off one cleared from all', async () => {
    const other = messageItem(WORK, 'INBOX', 2, { subject: 'Hotel', tags: [] })
    const fake = state({ messages: { '1/INBOX': [item, other] }, views: { [item.ref]: messageView(item), [other.ref]: messageView(other) } })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail', { user: ALICE, features: ['mail'] })

    await screen.findByText('Hotel')
    await userEvent.click(await selectAllBox())
    await userEvent.keyboard('l')
    const dialog = await screen.findByRole('dialog', { name: 'Tags' })
    const work = within(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Work' })
    const apply = within(dialog).getByRole('button', { name: 'Apply' })
    expect(work.indeterminate).toBe(true)
    await userEvent.click(work)
    expect(work).toBeChecked()
    await userEvent.click(work)
    expect(work).not.toBeChecked()
    await userEvent.click(work)
    expect(work.indeterminate).toBe(true) // back to as they are
    expect(apply).toBeDisabled()
    await userEvent.click(work)
    await userEvent.click(work)
    expect(work).not.toBeChecked()
    await userEvent.click(apply)

    await waitFor(() => {
      expect(bodiesTo(fetchMock, TAG)).toEqual([{ refs: [item.ref, other.ref], add: [], remove: [1] }])
    })
  })
})
