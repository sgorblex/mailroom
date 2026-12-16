import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { RuleSetListed } from '@/api/filters.ts'
import { createQueryClient } from '@/lib/query-client.ts'
import { type FakeState, stubFiltersApi, WORK } from '@/test/fake-filters-api.ts'
import { renderFiltersApp } from '@/test/filters-app.tsx'

import { ruleSetsKey } from './queries.ts'

const NEWSLETTERS: FakeState['ruleSets'][number] = {
  id: 1,
  account_id: WORK,
  folder: ['INBOX'],
  name: 'Newsletters',
  trigger: 'automatic',
  interval_minutes: null,
  marker: 'none',
  enabled: true,
}

function state(): FakeState {
  return {
    accounts: [{ id: WORK, run_filters: true }],
    folders: [['INBOX']],
    ruleSets: [{ ...NEWSLETTERS }],
    filters: [],
    runs: [],
    messages: [],
  }
}

/** The list cached before the screen opens, as the preload leaves it. */
const cachedAs = (name: string): RuleSetListed[] => [{ ...NEWSLETTERS, name, sources: null, disabled_reason: null, schedule_kept: false, filters: [] }]

/**
 * The fake API, but `WORK`'s rule sets read (after the first `free` reads) only once the returned
 * function lets them go.
 */
function holdRuleSets(free = 0): () => void {
  const api = stubFiltersApi(state())
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let left = free
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === `/api/v1/accounts/${String(WORK)}/rule-sets` && init?.method === undefined) {
        if (left === 0) {
          await held
        } else {
          left -= 1
        }
      }
      return api(url, init) as Promise<Response>
    }),
  )
  return release
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the Filters screen on the cache', () => {
  it('shows the cached rule sets at once, then what the API answers now', async () => {
    const release = holdRuleSets()
    const queryClient = createQueryClient()
    queryClient.setQueryData(ruleSetsKey(WORK), cachedAs('Old name'))
    renderFiltersApp('/filters', { queryClient })
    expect(await screen.findByRole('link', { name: 'Old name' })).toBeInTheDocument()
    release()
    expect(await screen.findByRole('link', { name: 'Newsletters' })).toBeInTheDocument()
  })

  it('writes a switch turned into the cached list', async () => {
    stubFiltersApi(state())
    const queryClient = createQueryClient()
    renderFiltersApp('/filters', { queryClient })
    await userEvent.click(await screen.findByRole('switch', { name: 'Enable Newsletters' }))
    await waitFor(() => {
      expect(queryClient.getQueryData<RuleSetListed[]>(ruleSetsKey(WORK))?.[0]?.enabled).toBe(false)
    })
    expect(screen.getByRole('switch', { name: 'Enable Newsletters' })).not.toBeChecked()
  })

  it('drops a rule set removed from the cached list before it is read again', async () => {
    holdRuleSets(1)
    const queryClient = createQueryClient()
    renderFiltersApp('/filters', { queryClient })
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Newsletters' }))
    await userEvent.click(screen.getByRole('button', { name: 'Remove for good' }))
    await waitFor(() => {
      expect(queryClient.getQueryData<RuleSetListed[]>(ruleSetsKey(WORK))).toEqual([])
    })
  })

  it('says a list could not be read again, still showing the one cached', async () => {
    const api = stubFiltersApi(state())
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) =>
        url === `/api/v1/accounts/${String(WORK)}/rule-sets`
          ? Promise.resolve(Response.json({ detail: 'down' }, { status: 503 }))
          : (api(url, init) as Promise<Response>),
      ),
    )
    const queryClient = createQueryClient()
    queryClient.setQueryData(ruleSetsKey(WORK), cachedAs('Newsletters'))
    renderFiltersApp('/filters', { queryClient })
    const list = await screen.findByRole('list', { name: /rule sets/i })
    expect(within(list).getByRole('link', { name: 'Newsletters' })).toBeInTheDocument()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(within(list).getByRole('link', { name: 'Newsletters' })).toBeInTheDocument()
  })
})
