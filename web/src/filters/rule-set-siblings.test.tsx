import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { expectNoAxeViolations } from '@/test/axe.ts'
import { type FakeRuleSet, type FakeState, stubFiltersApi, WORK } from '@/test/fake-filters-api.ts'
import { renderFiltersApp } from '@/test/filters-app.tsx'

const base = { trigger: 'automatic', interval_minutes: null, marker: 'none', enabled: true } as const

function state(ruleSets: FakeRuleSet[]): FakeState {
  return {
    accounts: [{ id: WORK, run_filters: true }],
    folders: [['INBOX'], ['Archive']],
    ruleSets,
    filters: [],
    runs: [],
    messages: [],
  }
}

const INBOX_SETS: FakeRuleSet[] = [
  { ...base, id: 1, account_id: WORK, folder: ['INBOX'], name: 'Inbox sorting' },
  { ...base, id: 2, account_id: WORK, folder: ['Archive'], name: 'Archive cleanup' },
  { ...base, id: 3, account_id: WORK, folder: ['INBOX'], name: 'Lists', enabled: false },
  { ...base, id: 5, account_id: 'all', folder: ['INBOX'], name: 'Spam guard' },
]

/** A phone's window (below `md`) where `phone`, else a desktop's; jsdom has no `matchMedia`. */
function stubWindow(phone: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({ matches: !phone, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

const siblings = (folder = 'INBOX'): Promise<HTMLElement> =>
  screen.findByRole('navigation', { name: `Rule sets on ${folder}, oldest first, as automatic ones run when woken together` })

describe('RuleSetSiblings', () => {
  it("lists the folder's rule sets in run order, the current one marked, those for all accounts on INBOX", async () => {
    stubWindow(false)
    stubFiltersApi(state(INBOX_SETS))
    renderFiltersApp('/filters/1')

    const nav = await siblings()
    const links = within(nav).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual(['Inbox sorting', 'Lists, disabled', 'Spam guard (all accounts)'])
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/filters/1', '/filters/3', '/filters/5'])
    expect(within(nav).getByRole('link', { current: 'page' })).toHaveAccessibleName('Inbox sorting')
    await expectNoAxeViolations()

    await userEvent.click(within(nav).getByRole('link', { name: 'Lists, disabled' }))
    const title = await screen.findByRole('heading', { level: 1, name: 'Lists' })
    // The focus on the page opened, not left behind on the link it replaced.
    expect(title).toHaveFocus()
    expect(within(await siblings()).getByRole('link', { current: 'page' })).toHaveAccessibleName('Lists, disabled')
  })

  it('shows with the page, not after it, so as not to push it down', async () => {
    stubWindow(false)
    stubFiltersApi(state(INBOX_SETS))
    renderFiltersApp('/filters/1')
    await screen.findByRole('heading', { level: 1, name: 'Inbox sorting' })
    expect(screen.getByRole('navigation', { name: /^Rule sets on INBOX/ })).toBeInTheDocument()
  })

  it('is left out where a rule set is alone on its folder', async () => {
    stubFiltersApi(state(INBOX_SETS))
    renderFiltersApp('/filters/2')
    await screen.findByRole('heading', { level: 1, name: 'Archive cleanup' })
    await screen.findByText('No runs yet.')
    expect(screen.queryByRole('navigation', { name: /^Rule sets on/ })).not.toBeInTheDocument()
  })

  it("lists only the other rule sets for all accounts on one for all accounts", async () => {
    stubFiltersApi(state([...INBOX_SETS, { ...base, id: 6, account_id: 'all', folder: ['INBOX'], name: 'Bounces' }]))
    renderFiltersApp('/filters/6')

    const nav = await siblings()
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Spam guard', 'Bounces'])
  })

  it('is a menu in a sheet on a phone', async () => {
    stubWindow(true)
    stubFiltersApi(state(INBOX_SETS))
    renderFiltersApp('/filters/3')

    const button = await screen.findByRole('button', { name: '2 of 3 on INBOX' })
    expect(screen.queryByRole('navigation', { name: /^Rule sets on/ })).not.toBeInTheDocument()
    await userEvent.click(button)
    const sheet = screen.getByRole('dialog', { name: 'Rule sets on INBOX, oldest first, as automatic ones run when woken together' })
    // A title short enough for a phone's width; the name says the rest.
    expect(within(sheet).getByText('Rule sets on INBOX')).toBeInTheDocument()
    // Plain items, the current one saying so.
    const items = within(sheet).getAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual(['Inbox sorting', 'Lists (this one) · disabled', 'Spam guard (all accounts)'])

    await userEvent.click(within(sheet).getByRole('menuitem', { name: 'Inbox sorting' }))
    const title = await screen.findByRole('heading', { level: 1, name: 'Inbox sorting' })
    await waitFor(() => {
      expect(title).toHaveFocus()
    })
  })
})
