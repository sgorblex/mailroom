import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { bodiesTo, HOME, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { openRow } from '@/test/setting-rows.ts'
import { renderSettings } from '@/test/settings-app.tsx'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("An account's signatures", () => {
  it("writes each of the account's identities' signature in the rich editor, from its row, and saves it", async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi({
      accounts: [WORK, HOME],
      folders: {},
      messages: {},
      views: {},
      identities: {
        [WORK]: [
          { address: 'me@work.example', name: 'Me', default: true },
          { address: 'alias@work.example', name: null },
        ],
        [HOME]: [{ address: 'me@home.example', name: 'Me' }],
      },
      signatures: { [WORK]: { 'me@work.example': { html: '<p>Me, <strong>at work</strong></p>', text: 'Me, at work' } } },
    })
    renderSettings(`/settings/accounts/${String(WORK)}`)

    // Its own page's, with no account to pick.
    await openRow('Signatures')
    const work = screen.getByRole('region', { name: 'Signatures' })
    const mine = await within(work).findByRole('textbox', { name: 'Signature of me@work.example' }, { timeout: 10_000 })
    expect(mine.querySelector('strong')).toHaveTextContent('at work')
    expect(within(work).queryByRole('button', { name: 'Plain text' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /^Account for/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Signature of me@home.example' })).not.toBeInTheDocument()

    const alias = within(work).getByRole('textbox', { name: 'Signature of alias@work.example' })
    await user.click(alias)
    await user.keyboard('The alias')
    const saveAlias = within(work).getAllByRole('button', { name: 'Save signature' }).at(1)
    if (saveAlias === undefined) {
      throw new Error('no Save button for the alias')
    }
    await user.click(saveAlias)
    expect(await within(work).findByRole('status')).toHaveTextContent('Saved.')
    await waitFor(() => {
      expect(bodiesTo(fetchMock, `/api/v1/accounts/${String(WORK)}/signatures`).filter((body) => body !== null)).toEqual([
        { address: 'alias@work.example', html: '<p>The alias</p>' },
      ])
    })
  })
})
