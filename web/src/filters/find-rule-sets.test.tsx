import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { expectNoAxeViolations } from '@/test/axe.ts'
import { type FakeState, HOME, stubFiltersApi, WORK } from '@/test/fake-filters-api.ts'
import { renderFiltersApp } from '@/test/filters-app.tsx'

function state(): FakeState {
  const ruleSet = { interval_minutes: null, marker: 'none', enabled: true } as const
  return {
    accounts: [
      { id: WORK, run_filters: true, name: 'Work mail' },
      { id: HOME, run_filters: true },
    ],
    folders: [['INBOX'], ['Archive'], ['Lists', 'Nerds']],
    ruleSets: [
      { ...ruleSet, id: 1, account_id: WORK, folder: ['INBOX'], name: 'Newsletters', trigger: 'scheduled', interval_minutes: 15 },
      { ...ruleSet, id: 2, account_id: WORK, folder: ['Lists', 'Nerds'], name: 'Café club', trigger: 'automatic' },
      { ...ruleSet, id: 3, account_id: HOME, folder: ['INBOX'], name: 'Receipts', trigger: 'manual', enabled: false },
      { ...ruleSet, id: 4, account_id: 'all', folder: ['INBOX'], name: 'Spam guard', trigger: 'automatic' },
    ],
    filters: [
      {
        id: 10,
        rule_set_id: 1,
        position: 0,
        name: 'Weekly',
        enabled: true,
        spec: { criterion: { type: 'from_contains', args: { addr: 'news@' } }, action: { type: 'move_to', args: { folder: ['Archive'] } } },
      },
      {
        id: 11,
        rule_set_id: 2,
        position: 0,
        name: 'Meetings',
        enabled: true,
        spec: { criterion: { type: 'subject_contains', args: { substring: 'Réunion' } }, action: { type: 'trash' } },
      },
      {
        id: 12,
        rule_set_id: 3,
        position: 0,
        name: 'Shop receipts',
        enabled: true,
        spec: { criterion: { type: 'from_is', args: { addr: 'shop@example.com' } }, action: { type: 'move_to', args: { folder: ['Receipts', '2026'] } } },
      },
      {
        id: 13,
        rule_set_id: 4,
        position: 0,
        name: 'Old junk',
        enabled: true,
        spec: { criterion: { type: 'older_than_days', args: { days: 45 } }, action: { type: 'mark_read' } },
      },
    ],
    runs: [],
    messages: [],
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

const search = (): Promise<HTMLElement> => screen.findByRole('searchbox', { name: 'Find a rule set' })

/** The rule sets shown, by name, once the last section has listed its own. */
async function shownRuleSets(): Promise<string[]> {
  await screen.findByRole('link', { name: 'Spam guard' })
  return ruleSetLinks()
}

function ruleSetLinks(): string[] {
  return screen
    .queryAllByRole('link')
    .filter((link) => link.getAttribute('href')?.startsWith('/filters/') === true)
    .map((link) => link.textContent)
}

/** The rule sets `query` finds, by name. */
async function find(query: string): Promise<string[]> {
  const box = await search()
  await userEvent.clear(box)
  await userEvent.type(box, query)
  return ruleSetLinks()
}

describe('finding a rule set', () => {
  it('passes axe while searching', async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters')
    await screen.findByRole('link', { name: 'Spam guard' })
    await userEvent.type(await search(), 'archive')
    await expectNoAxeViolations()
  })

  it('finds by name, account, folder and trigger, case and accents aside', async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters')
    expect(await shownRuleSets()).toEqual(['Newsletters', 'Café club', 'Receipts', 'Spam guard'])

    expect(await find('NEWSL')).toEqual(['Newsletters'])
    expect(await find('cafe')).toEqual(['Café club'])
    expect(await find('home')).toEqual(['Receipts'])
    expect(await find('all accounts')).toEqual(['Spam guard'])
    expect(await find('nerds')).toEqual(['Café club'])
    expect(await find('manual')).toEqual(['Receipts'])
    expect(await find('schedule')).toEqual(['Newsletters'])
    expect(await find('every 15')).toEqual(['Newsletters'])
    expect(await find('automatic')).toEqual(['Café club', 'Spam guard'])
    expect(await find('disabled')).toEqual(['Receipts'])
  })

  it("finds by its filters' contents, saying which filters hold them", async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters')
    await screen.findByRole('link', { name: 'Spam guard' })

    expect(await find('shop@example')).toEqual(['Receipts'])
    expect(screen.getByText('Found in Shop receipts')).toBeInTheDocument()
    expect(await find('reunion')).toEqual(['Café club'])
    expect(screen.getByText('Found in Meetings')).toBeInTheDocument()
    // A move's folder, and the action by its name.
    expect(await find('receipts / 2026')).toEqual(['Receipts'])
    expect(await find('move to the trash')).toEqual(['Café club'])
    // A number, as written.
    expect(await find('45')).toEqual(['Spam guard'])
    expect(screen.getByText('Found in Old junk')).toBeInTheDocument()
    // Found by its own name: no filter named.
    expect(await find('newsletters')).toEqual(['Newsletters'])
    expect(screen.queryByText(/^Found in/)).not.toBeInTheDocument()
  })

  it('finds a rule set by its switch as it now stands, and shows it so once found again', async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters')
    await screen.findByRole('link', { name: 'Spam guard' })
    const toggle = screen.getByRole('switch', { name: 'Enable Newsletters' })
    await userEvent.click(toggle)
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'Enable Newsletters' })).not.toBeChecked()
    })

    expect(await find('disabled')).toEqual(['Newsletters', 'Receipts'])
    expect(await find('cafe')).toEqual(['Café club'])
    await userEvent.clear(await search())
    expect(screen.getByRole('switch', { name: 'Enable Newsletters' })).not.toBeChecked()
  })

  it("leaves Escape to an input method while it composes", async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters')
    const box = await search()
    await userEvent.type(box, 'cafe')
    fireEvent.keyDown(box, { key: 'Escape', isComposing: true })
    expect(box).toHaveValue('cafe')
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(box).toHaveValue('')
  })

  it('needs every word, counts what it finds and says when nothing matches', async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters')
    await screen.findByRole('link', { name: 'Spam guard' })

    expect(await find('work archive')).toEqual(['Newsletters'])
    expect(screen.getByText('1 rule set found')).toBeInTheDocument()
    // The sections with nothing found are left out, and nothing is added while searching.
    expect(screen.queryByRole('region', { name: 'home' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Add a rule set/ })).not.toBeInTheDocument()

    expect(await find('inbox')).toEqual(['Newsletters', 'Receipts', 'Spam guard'])
    expect(screen.getByText('3 rule sets found')).toBeInTheDocument()

    expect(await find('work receipts')).toEqual([])
    expect(screen.getByText('No rule set matches “work receipts”.')).toBeVisible()

    await userEvent.keyboard('{Escape}')
    expect(await search()).toHaveValue('')
    expect(await shownRuleSets()).toEqual(['Newsletters', 'Café club', 'Receipts', 'Spam guard'])
    expect(screen.getByRole('button', { name: 'Add a rule set to home' })).toBeInTheDocument()
  })

  it('takes / to the search from elsewhere on the page', async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters')
    const box = await search()
    expect(box).toHaveAttribute('aria-keyshortcuts', '/')
    await userEvent.keyboard('/')
    expect(box).toHaveFocus()
    await userEvent.keyboard('/x')
    expect(box).toHaveValue('/x')
  })

  it("jumps to each section, with how many it holds or the search found there", async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters')
    await screen.findByRole('link', { name: 'Spam guard' })
    const jump = screen.getByRole('navigation', { name: 'Jump to' })
    await waitFor(() => {
      expect(within(jump).getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual([
        'Work mail, 2 rule sets',
        'home, 1 rule set',
        'All accounts, 1 rule set',
      ])
    })

    await userEvent.click(within(jump).getByRole('link', { name: 'home, 1 rule set' }))
    expect(screen.getByRole('heading', { level: 2, name: 'home' })).toHaveFocus()

    await find('meetings')
    expect(within(jump).getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual(['Work mail, 1 rule set'])
  })

  it('has no jump links with one account', async () => {
    const one = state()
    one.accounts = [one.accounts[0] ?? { id: WORK, run_filters: true }]
    stubFiltersApi(one)
    renderFiltersApp('/filters')
    await search()
    expect(screen.queryByRole('navigation', { name: 'Jump to' })).not.toBeInTheDocument()
  })
})
