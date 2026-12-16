import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { bodiesTo, stubMailApi, WORK, type FakeMailState } from '@/test/fake-mail-api.ts'
import { renderSignedIn } from '@/test/signed-in.tsx'

import { TagsSetting } from './tags-settings.tsx'

const ALICE = { username: 'alice', is_admin: false, time_zone: 'UTC', mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }

function state(overrides: Partial<FakeMailState> = {}): FakeMailState {
  return {
    accounts: [WORK],
    folders: {},
    messages: {},
    views: {},
    tags: [
      { id: 1, name: 'Work', colour: 'blue', keyword: 'work', position: 0 },
      { id: 2, name: 'Travel', colour: 'green', keyword: 'travel', position: 1 },
    ],
    ...overrides,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Settings › Tags', () => {
  it('makes a tag with a name and a colour', async () => {
    const fake = state()
    const fetchMock = stubMailApi(fake)
    renderSignedIn(<TagsSetting />, ALICE)

    await screen.findByRole('list', { name: 'Tags' })
    await userEvent.click(screen.getByRole('button', { name: 'New tag' }))
    const form = screen.getByRole('form', { name: 'New tag' })
    await userEvent.type(within(form).getByLabelText('Name'), '  Next trip ')
    await userEvent.click(within(form).getByRole('radio', { name: 'Teal' }))
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/tags').filter((body) => body !== null)).toEqual([{ name: 'Next trip', colour: 'teal' }])
    })
    const list = await screen.findByRole('list', { name: 'Tags' })
    await waitFor(() => {
      expect(within(list).getAllByRole('listitem').map((each) => each.textContent)).toEqual([
        expect.stringContaining('Work'),
        expect.stringContaining('Travel'),
        expect.stringContaining('Next trip'),
      ])
    })
  })

  it('renames a tag, moves one up, and says which filters keep one from being deleted', async () => {
    const fake = state({ refuse: { 'DELETE /api/v1/mail/tags/1': { status: 409, body: { detail: { code: 'tag_in_use', message: 'In use.', rule_sets: [{ id: 4, name: 'Newsletters' }] } } } } })
    const fetchMock = stubMailApi(fake)
    renderSignedIn(<TagsSetting />, ALICE)

    await screen.findByRole('list', { name: 'Tags' })
    await userEvent.click(screen.getByRole('button', { name: 'Edit the tag Work' }))
    const form = screen.getByRole('form', { name: 'Edit the tag Work' })
    await userEvent.clear(within(form).getByLabelText('Name'))
    await userEvent.type(within(form).getByLabelText('Name'), 'Office')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/tags/1')).toEqual([{ name: 'Office' }])
    })

    await userEvent.click(await screen.findByRole('button', { name: 'Move up: Travel' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/tags/order')).toEqual([{ ids: [2, 1] }])
    })

    await userEvent.click(await screen.findByRole('button', { name: 'Delete the tag Office' }))
    expect(screen.getByText('Delete the tag Office? Its mail keeps the keyword or label.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Filters use this tag: Newsletters. Change them first.')
  })
})
