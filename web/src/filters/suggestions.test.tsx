import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { expectNoAxeViolations } from '@/test/axe.ts'
import { type FakeState, sentBody, stubFiltersApi, WORK } from '@/test/fake-filters-api.ts'
import { renderFiltersApp } from '@/test/filters-app.tsx'

const SENDER = { type: 'from_is', args: { addr: 'news@shop.example' } }
const MOVE = { type: 'move_to', args: { folder: ['Shops', 'Receipts'] } }

function suggestion(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 7,
    kind: 'new',
    account_id: WORK,
    folder: 'INBOX',
    folder_path: ['INBOX'],
    filter_id: null,
    filter_name: null,
    rule_set_id: null,
    keys: [{ kind: 'from', value: 'news@shop.example' }],
    action: 'move',
    destination: 'Shops/Receipts',
    spec: { criterion: SENDER, action: MOVE },
    name: 'Mail from news@shop.example',
    agree: 3,
    disagree: 1,
    matching_now: 5,
    first_at: '2026-12-01T09:00:00Z',
    last_at: '2026-12-10T09:00:00Z',
    evidence: [
      { at: '2026-12-01T09:00:00Z', sender: 'news@shop.example', folder: 'Shops/Receipts', ref: 'ref-1-Shops/Receipts-4' },
      { at: '2026-12-10T09:00:00Z', sender: 'news@shop.example', folder: 'Shops/Receipts', ref: null },
    ],
    offered: false,
    ...overrides,
  }
}

function state(overrides: Partial<FakeState> = {}): FakeState {
  return {
    accounts: [{ id: WORK, run_filters: true }],
    folders: [['INBOX'], ['Shops'], ['Shops', 'Receipts']],
    ruleSets: [
      {
        id: 1,
        account_id: WORK,
        folder: ['INBOX'],
        name: 'Inbox rules',
        trigger: 'automatic',
        interval_minutes: null,
        marker: 'none',
        enabled: false,
      },
      {
        id: 2,
        account_id: WORK,
        folder: ['Shops'],
        name: 'Shop rules',
        trigger: 'manual',
        interval_minutes: null,
        marker: 'none',
        enabled: false,
      },
    ],
    filters: [],
    runs: [],
    messages: [],
    suggestions: [suggestion()],
    ...overrides,
  }
}

async function suggestionsSection(): Promise<HTMLElement> {
  return screen.findByRole('region', { name: 'Suggestions' })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the Filters page’s suggestions', () => {
  it('says each in words, with the messages it rests on', async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters')

    const section = await suggestionsSection()
    expect(within(section).getByText('Always move mail from news@shop.example to Shops/Receipts?')).toBeInTheDocument()
    expect(within(section).getByText(/You moved 3 messages like this to Shops\/Receipts\. 1 went otherwise\./)).toBeInTheDocument()
    expect(within(section).getByText(/It would match 5 messages there now\./)).toBeInTheDocument()
    await userEvent.click(within(section).getByText('The 2 messages it rests on'))
    expect(within(section).getByRole('link', { name: 'news@shop.example' })).toHaveAttribute(
      'href',
      expect.stringContaining('message=ref-1-Shops%2FReceipts-4'),
    )
    await expectNoAxeViolations(section)
  })

  it('shows nothing while there is no suggestion', async () => {
    stubFiltersApi(state({ suggestions: [] }))
    renderFiltersApp('/filters')

    await screen.findByRole('link', { name: 'Inbox rules' })
    expect(screen.queryByRole('region', { name: 'Suggestions' })).not.toBeInTheDocument()
  })

  it('dismisses one, or everything for its sender', async () => {
    const fake = state({ suggestions: [suggestion(), suggestion({ id: 8, keys: [{ kind: 'list', value: 'deals.shop.example' }] })] })
    const fetchMock = stubFiltersApi(fake)
    renderFiltersApp('/filters')

    const section = await suggestionsSection()
    await userEvent.click(
      within(section).getByRole('button', { name: 'Dismiss: Always move mail from news@shop.example to Shops/Receipts?' }),
    )
    expect(
      await within(section).findByText('Dismissed: Always move mail from news@shop.example to Shops/Receipts? It will not be suggested again.'),
    ).toBeInTheDocument()
    expect(sentBody(fetchMock, 'POST', '/api/v1/suggestions/7/dismiss')).toEqual({ every_action: false })

    await userEvent.click(within(section).getByRole('button', { name: 'Never for this list: the list deals.shop.example' }))
    await waitFor(() => {
      expect(within(section).queryByRole('listitem')).not.toBeInTheDocument()
    })
    expect(sentBody(fetchMock, 'POST', '/api/v1/suggestions/8/dismiss')).toEqual({ every_action: true })
  })

  it('turns off the filter a disable one is about', async () => {
    const unused = suggestion({ kind: 'disable', action: 'disable', keys: [], filter_id: 30, filter_name: 'Shops', rule_set_id: 1, evidence: [] })
    const fetchMock = stubFiltersApi(state({ suggestions: [unused] }))
    renderFiltersApp('/filters')

    const section = await suggestionsSection()
    await userEvent.click(within(section).getByRole('button', { name: 'Turn off filter' }))
    expect(await within(section).findByText('The filter “Shops” is off.')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/suggestions/7/accept', expect.objectContaining({ method: 'POST' }))
  })

  it('adds senders to the filter an extend one is about', async () => {
    const extend = suggestion({ kind: 'extend', filter_id: 30, filter_name: 'Shops', rule_set_id: 1 })
    const fetchMock = stubFiltersApi(state({ suggestions: [extend] }))
    renderFiltersApp('/filters')

    const section = await suggestionsSection()
    expect(within(section).getByText('Add news@shop.example to the filter “Shops”?')).toBeInTheDocument()
    expect(within(section).getByRole('link', { name: 'Open filter' })).toHaveAttribute('href', '/filters/1')
    await userEvent.click(within(section).getByRole('button', { name: 'Add to filter' }))

    expect(await within(section).findByText('Added to the filter “Shops”.')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/suggestions/7/accept', expect.objectContaining({ method: 'POST' }))
  })

  it('only opens the filter of a review one', async () => {
    const review = suggestion({ kind: 'review', action: 'review', keys: [], filter_id: 30, filter_name: 'Shops', rule_set_id: 1, agree: 4 })
    stubFiltersApi(state({ suggestions: [review] }))
    renderFiltersApp('/filters')

    const section = await suggestionsSection()
    expect(within(section).getByText('Review the filter “Shops”?')).toBeInTheDocument()
    expect(within(section).getByText(/You took back 4 of its moves/)).toBeInTheDocument()
    expect(within(section).queryByRole('button', { name: /Never/ })).not.toBeInTheDocument()
    expect(within(section).getByRole('link', { name: 'Open filter' })).toBeInTheDocument()
  })
})

describe('a suggested filter', () => {
  it('opens in the editor, goes to a rule set of its folder, and marks the suggestion accepted', async () => {
    const fake = state()
    const fetchMock = stubFiltersApi(fake)
    renderFiltersApp('/filters')

    await userEvent.click(within(await suggestionsSection()).getByRole('link', { name: 'Create filter' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Create a suggested filter' })).toBeInTheDocument()
    const form = await screen.findByRole('form', { name: 'Add a filter' })
    expect(within(form).getByLabelText('Name')).toHaveValue('Mail from news@shop.example')
    const ruleSets = await within(form).findByRole('group', { name: 'Add it to a rule set of the inbox' })
    // The rule set of Shops is not offered.
    // The rule sets load after the group shows.
    expect(await within(ruleSets).findAllByRole('radio')).toHaveLength(2)
    await userEvent.click(within(form).getByRole('button', { name: 'Add filter' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Inbox rules' })).toBeInTheDocument()
    expect(sentBody(fetchMock, 'POST', '/api/v1/rule-sets/1/filters')).toMatchObject({ spec: { criterion: SENDER, action: MOVE } })
    const added = fake.filters.at(-1)?.id
    expect(sentBody(fetchMock, 'POST', '/api/v1/suggestions/7/accepted')).toEqual({ filter_id: added })
  })

  it('makes a new rule set on a folder that is not the inbox', async () => {
    const fake = state({ ruleSets: [], suggestions: [suggestion({ folder: 'Shops', folder_path: ['Shops'] })] })
    const fetchMock = stubFiltersApi(fake)
    renderFiltersApp('/filters/new?suggestion=7')

    const form = await screen.findByRole('form', { name: 'Add a filter' })
    const ruleSets = await within(form).findByRole('group', { name: 'Add it to a rule set of Shops' })
    // The rule sets load after the group shows.
    expect(await within(ruleSets).findByLabelText('Name of the new rule set')).toHaveValue('Shops')
    await userEvent.click(within(form).getByRole('button', { name: 'Add filter' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Shops' })).toBeInTheDocument()
    expect(sentBody(fetchMock, 'POST', `/api/v1/accounts/${String(WORK)}/rule-sets`)).toMatchObject({
      folder: ['Shops'],
      trigger: 'automatic',
      enabled: false,
    })
  })

  it('says when the suggestion is gone', async () => {
    stubFiltersApi(state({ suggestions: [] }))
    renderFiltersApp('/filters/new?suggestion=7')

    expect(await screen.findByRole('alert')).toHaveTextContent('This suggestion is not there any more.')
    expect(screen.getByRole('link', { name: 'All rule sets' })).toHaveAttribute('href', '/filters')
  })
})
