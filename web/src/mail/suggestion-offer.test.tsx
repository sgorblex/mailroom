import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { FakeEventSource, stubEventSource } from '@/test/fake-event-source.ts'
import { messageItem, queriesTo, stubMailApi, WORK, type FakeMailState } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

const ALICE = { username: 'alice', is_admin: false, time_zone: 'UTC', mark_read_subfolders: true, index_max_age_days: null, conversations: false, undo_send_seconds: 10 }
const QUESTION = 'Always move mail from news@shop.example to Shops/Receipts?'

function suggestion(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 7,
    kind: 'new',
    account_id: WORK,
    folder: 'INBOX',
    filter_id: null,
    filter_name: null,
    keys: [{ kind: 'from', value: 'news@shop.example' }],
    action: 'move',
    destination: 'Shops/Receipts',
    spec: null,
    name: 'Mail from news@shop.example',
    agree: 3,
    disagree: 0,
    matching_now: 2,
    first_at: null,
    last_at: null,
    evidence: [],
    offered: false,
    ...overrides,
  }
}

function state(fields: Partial<FakeMailState> = {}): FakeMailState {
  return {
    accounts: [WORK],
    folders: { [WORK]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 1 }] },
    messages: { '1/INBOX': [messageItem(WORK, 'INBOX', 1)] },
    views: {},
    suggestions: [suggestion()],
    ...fields,
  }
}

/** The stream open now, opened, once the mail screen shows. */
async function opened(): Promise<FakeEventSource> {
  await screen.findByRole('list', { name: 'Messages' })
  const source = await waitFor(() => {
    const current = FakeEventSource.current()
    if (current === undefined) {
      throw new Error('no stream open')
    }
    return current
  })
  act(() => {
    source.open()
  })
  return source
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the offer of a new filter suggestion', () => {
  it('shows once, beside the other toasts, and opens the suggested filter', async () => {
    stubEventSource()
    const fake = state()
    const fetchMock = stubMailApi(fake)
    const history = renderMailApp('/mail', { user: ALICE, features: ['mail', 'filters'] })
    const source = await opened()

    act(() => {
      source.send('suggestion', { id: 7 })
    })
    // Shown, and said in the pinned toasts' live region.
    const shown = (await screen.findAllByText(QUESTION)).length
    expect(shown).toBe(2)
    await waitFor(() => {
      expect(fake.suggestions?.[0]?.['offered']).toBe(true)
    })
    act(() => {
      source.send('suggestion', { id: 7 })
    })
    expect(screen.getAllByText(QUESTION)).toHaveLength(shown)
    expect(queriesTo(fetchMock, '/api/v1/suggestions/7/offered')).toHaveLength(1)

    await userEvent.click(screen.getByRole('button', { name: 'Create filter' }))
    expect(await screen.findByText('Filter draft page')).toBeInTheDocument()
    expect(history.location.search).toBe('?suggestion=7')
  })

  it('is not shown for one offered already, nor where the instance runs no filters', async () => {
    stubEventSource()
    stubMailApi(state({ suggestions: [suggestion({ offered: true }), suggestion({ id: 8 })] }))
    renderMailApp('/mail', { user: ALICE, features: ['mail'] })
    const source = await opened()

    act(() => {
      source.send('suggestion', { id: 8 })
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument()
  })

  it('is not shown where another tab claimed it first', async () => {
    stubEventSource()
    const fetchMock = stubMailApi(state({ offeredElsewhere: true }))
    renderMailApp('/mail', { user: ALICE, features: ['mail', 'filters'] })
    const source = await opened()

    act(() => {
      source.send('suggestion', { id: 7 })
    })
    await waitFor(() => {
      expect(queriesTo(fetchMock, '/api/v1/suggestions/7/offered')).toHaveLength(1)
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument()
  })

  it('offers one about a filter for review on the Filters page', async () => {
    stubEventSource()
    stubMailApi(
      state({ suggestions: [suggestion({ kind: 'review', action: 'review', keys: [], filter_id: 30, filter_name: 'Shops', agree: 3 })] }),
    )
    const history = renderMailApp('/mail', { user: ALICE, features: ['mail', 'filters'] })
    const source = await opened()

    act(() => {
      source.send('suggestion', { id: 7 })
    })
    await screen.findAllByText('Review the filter “Shops”?')
    await userEvent.click(screen.getByRole('button', { name: 'Review' }))
    await waitFor(() => {
      expect(history.location.hash).toBe('#filter-suggestions')
    })
  })
})
