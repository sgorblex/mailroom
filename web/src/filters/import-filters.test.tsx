import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type FakeState, sentBody, stubFiltersApi, WORK } from '@/test/fake-filters-api.ts'
import { renderFiltersApp } from '@/test/filters-app.tsx'

const SCRIPT = 'if header :contains "list-id" "dev.example.org" { fileinto "Lists"; }'

function state(overrides: Partial<FakeState> = {}): FakeState {
  return {
    accounts: [{ id: WORK, run_filters: true, name: 'Work mail' }],
    folders: [['INBOX'], ['Archive']],
    ruleSets: [],
    filters: [],
    runs: [],
    messages: [],
    importDraft: {
      filters: [
        {
          name: 'Lists',
          enabled: true,
          spec: {
            criterion: { type: 'list_is', args: { list_id: 'dev.example.org' } },
            action: { type: 'move_to', args: { folder: ['Lists'] } },
          },
          left_out: [],
          missing_folders: [['Lists']],
        },
        {
          name: 'Paused',
          enabled: false,
          spec: { criterion: { type: 'anything' }, action: { type: 'mark_as_read' } },
          left_out: ['redirect'],
          missing_folders: [],
        },
      ],
      skipped: [
        { name: 'Big', code: 'unsupported', reason: 'a size test' },
        { name: 'Gmail', code: 'public_provider_domain', reason: 'refused' },
      ],
    },
    ...overrides,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('importing filters', () => {
  it('previews what it would create, then creates a disabled rule set and opens it', async () => {
    const fetchMock = stubFiltersApi(state())
    renderFiltersApp('/filters')

    await userEvent.click(await screen.findByRole('button', { name: 'Import filters to Work mail' }))
    const dialog = screen.getByRole('dialog', { name: 'Import filters to Work mail' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Preview' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Choose a file or paste the filters first.')

    await userEvent.click(within(dialog).getByLabelText('Or paste it here'))
    await userEvent.paste(SCRIPT)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Preview' }))

    const toImport = await within(dialog).findByRole('list', { name: '2 filters to import' })
    expect(within(toImport).getByText('Lists')).toBeInTheDocument()
    expect(within(toImport).getByText(/No folder Lists yet/)).toBeInTheDocument()
    expect(within(toImport).getByText(/disabled, as it was/)).toBeInTheDocument()
    expect(within(toImport).getByText('Left out: redirect')).toBeInTheDocument()
    const skipped = within(dialog).getByRole('list', { name: '2 rules not imported' })
    expect(within(skipped).getByText('It uses a size test, which a filter cannot do.')).toBeInTheDocument()
    expect(sentBody(fetchMock, 'POST', `/api/v1/accounts/${String(WORK)}/filters/import-draft`)).toEqual({
      format: 'sieve',
      text: SCRIPT,
    })

    const name = within(dialog).getByLabelText('Rule set name')
    expect(name).toHaveValue('Imported from Sieve')
    await userEvent.clear(name)
    await userEvent.type(name, 'From Roundcube')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Import 2 filters' }))

    expect(await screen.findByRole('heading', { name: 'From Roundcube' })).toBeInTheDocument()
    expect(sentBody(fetchMock, 'POST', `/api/v1/accounts/${String(WORK)}/filters/import`)).toEqual({
      format: 'sieve',
      text: SCRIPT,
      name: 'From Roundcube',
    })
  })

  it('says why a text cannot be read', async () => {
    stubFiltersApi(
      state({
        refuse: {
          [`POST /api/v1/accounts/${String(WORK)}/filters/import-draft`]: {
            status: 400,
            body: { detail: { code: 'import_unreadable', message: 'This is not a Thunderbird filter file the app can read: line 1.' } },
          },
        },
      }),
    )
    renderFiltersApp('/filters')

    await userEvent.click(await screen.findByRole('button', { name: 'Import filters to Work mail' }))
    const dialog = screen.getByRole('dialog')
    await userEvent.click(within(dialog).getByLabelText('Thunderbird'))
    await userEvent.click(within(dialog).getByLabelText('Or paste it here'))
    await userEvent.paste('nonsense')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Preview' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('This is not a Thunderbird filter file the app can read: line 1.')
  })
})
