import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type FakeState, HOME, sentBody, stubFiltersApi, WORK } from '@/test/fake-filters-api.ts'
import { chooseFolder, renderFiltersApp } from '@/test/filters-app.tsx'

const ALL = 'all'

function state(overrides: Partial<FakeState> = {}): FakeState {
  return {
    accounts: [
      { id: WORK, run_filters: true, name: 'Work mail', colour: 'teal' },
      { id: HOME, run_filters: false },
    ],
    folders: [['INBOX'], ['Archive']],
    ruleSets: [
      {
        id: 1,
        account_id: WORK,
        folder: ['INBOX'],
        name: 'Work sorting',
        trigger: 'automatic',
        interval_minutes: null,
        marker: 'none',
        enabled: true,
      },
      {
        id: 2,
        account_id: ALL,
        folder: ['INBOX'],
        name: 'Everywhere',
        trigger: 'automatic',
        interval_minutes: null,
        marker: 'none',
        enabled: true,
      },
    ],
    filters: [
      {
        id: 20,
        rule_set_id: 2,
        position: 0,
        name: 'Newsletters',
        enabled: true,
        spec: {
          criterion: { type: 'from_contains', args: { addr: 'news@' } },
          action: { type: 'move_to', args: { folder: ['Archive'] } },
        },
      },
    ],
    runs: [],
    messages: [{ uid: 7, from: 'news@example.org', subject: 'Weekly digest', date: null }],
    ...overrides,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('rule sets for all accounts on the Filters screen', () => {
  it('lists them apart from each account’s own', async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters')

    const all = await screen.findByRole('list', { name: 'Rule sets for all accounts' })
    expect(within(all).getByRole('link', { name: 'Everywhere' })).toHaveAttribute('href', '/filters/2')
    expect(within(all).getByText('INBOX · automatic')).toBeInTheDocument()
    const work = await screen.findByRole('list', { name: 'Rule sets of Work mail' })
    expect(within(work).queryByText('Everywhere')).not.toBeInTheDocument()
    const region = screen.getByRole('region', { name: 'All accounts' })
    expect(within(region).getByText(/every account whose Run filters is on/)).toBeInTheDocument()
  })

  it('says nothing runs while Run filters is off for every account', async () => {
    stubFiltersApi(state({ accounts: [{ id: WORK, run_filters: false }] }))
    renderFiltersApp('/filters')

    const region = await screen.findByRole('region', { name: 'All accounts' })
    expect(within(region).getByText(/it is off for every account/)).toBeInTheDocument()
    expect(within(region).getByRole('link', { name: 'Go to Accounts' })).toHaveAttribute('href', '/settings/accounts')
  })

  it('adds one on INBOX, Handled on each account, and opens it', async () => {
    const fetchMock = stubFiltersApi(state())
    renderFiltersApp('/filters')

    await userEvent.click(await screen.findByRole('button', { name: 'Add a rule set for all accounts' }))
    const form = screen.getByRole('form', { name: 'Add a rule set' })
    await userEvent.type(within(form).getByLabelText('Name'), 'Spam everywhere')
    const folder = within(form).getByLabelText('Folder')
    expect(folder).toHaveValue('INBOX')
    expect(folder).toHaveAttribute('readonly')
    expect(folder).toHaveAccessibleDescription("A rule set for all accounts sorts each account's inbox.")
    await userEvent.click(within(form).getByLabelText('Only marked messages'))
    expect(within(form).getByLabelText('Handled')).toBeChecked()
    expect(within(form).getByLabelText('Star')).toBeEnabled()
    await userEvent.click(within(form).getByRole('button', { name: 'Add rule set' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Spam everywhere' })).toBeInTheDocument()
    expect(sentBody(fetchMock, 'POST', '/api/v1/accounts/all/rule-sets')).toEqual({
      name: 'Spam everywhere',
      folder: ['INBOX'],
      trigger: 'automatic',
      interval_minutes: null,
      marker: 'handled',
      enabled: false,
    })
    expect(fetchMock.mock.calls.some(([path]) => path === '/api/v1/accounts/all/folders')).toBe(false)
  })
})

describe('a rule set on chosen folders', () => {
  const chosenRuleSet = {
    id: 3,
    account_id: ALL as typeof ALL,
    folder: [],
    sources: [
      { account_id: WORK, folder: ['Lists', 'Nerds'] },
      { account_id: HOME, folder: ['INBOX'] },
    ],
    name: 'Lists everywhere',
    trigger: 'automatic' as const,
    interval_minutes: null,
    marker: 'none' as const,
    enabled: true,
  }

  it('is made on folders of any accounts, each picked from its account’s', async () => {
    const fetchMock = stubFiltersApi(state({ accountFolders: { [HOME]: [['INBOX'], ['Receipts']] } }))
    renderFiltersApp('/filters')

    await userEvent.click(await screen.findByRole('button', { name: 'Add a rule set for all accounts' }))
    const form = screen.getByRole('form', { name: 'Add a rule set' })
    await userEvent.type(within(form).getByLabelText('Name'), 'Receipts and lists')
    await userEvent.click(within(form).getByLabelText('Folders I choose'))
    await userEvent.click(within(form).getByRole('button', { name: 'Add rule set' }))
    expect(within(form).getByRole('alert')).toHaveTextContent('Add at least one folder this rule set sorts.')

    const add = within(form).getByRole('button', { name: 'Add folder' })
    const pick = async (path: string): Promise<void> => {
      const picker = within(form).getByLabelText('Folder', { selector: 'button' })
      await vi.waitFor(() => {
        expect(picker).toBeEnabled()
      })
      await chooseFolder(picker, path)
      await userEvent.click(add)
    }
    await pick('Archive')
    await userEvent.selectOptions(within(form).getByLabelText('Account'), 'home')
    await pick('Receipts')
    const chosen = within(form).getByRole('list', { name: 'Folders' })
    expect(within(chosen).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'ArchiveWork mail',
      'Receiptshome',
    ])
    await userEvent.click(within(form).getByRole('button', { name: 'Add rule set' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Receipts and lists' })).toBeInTheDocument()
    expect(sentBody(fetchMock, 'POST', '/api/v1/accounts/all/rule-sets')).toEqual({
      name: 'Receipts and lists',
      sources: [
        { account_id: WORK, folder: ['Archive'] },
        { account_id: HOME, folder: ['Receipts'] },
      ],
      trigger: 'automatic',
      interval_minutes: null,
      marker: 'none',
      enabled: false,
    })
  })

  it('is listed by its folders, dry-runs on the one picked and runs on each running account’s', async () => {
    const fetchMock = stubFiltersApi(state({ ruleSets: [chosenRuleSet] }))
    renderFiltersApp('/filters/3')

    expect(await screen.findByText('All accounts · 2 folders: Lists / Nerds, INBOX · automatic · enabled')).toBeInTheDocument()
    const tryOn = screen.getByLabelText('Try on')
    await userEvent.selectOptions(tryOn, 'INBOX (home)')
    await userEvent.click(screen.getByRole('button', { name: 'Dry run' }))
    expect(await screen.findByRole('region', { name: 'Dry run on INBOX (home)' })).toBeInTheDocument()
    expect(
      fetchMock.mock.calls.some(
        ([path]) => path === `/api/v1/rule-sets/3/dry-run?account_id=${String(HOME)}&folder=INBOX`,
      ),
    ).toBe(true)

    // Run filters is on for Work mail only: its one folder runs.
    const run = screen.getByRole('button', { name: 'Run now' })
    expect(run).toHaveAccessibleDescription(/on the 1 folder whose account’s Run filters is on|on the 1 folder whose account's Run filters is on/)
    await userEvent.click(run)
    expect(await screen.findByText('Run queued on 1 folder: follow it in the run history.')).toBeInTheDocument()
    const history = await screen.findByRole('list', { name: 'Run history' })
    await vi.waitFor(() => {
      expect(within(history).getAllByRole('listitem')).toHaveLength(2)
    })
    expect(within(history).getByText('Lists / Nerds')).toBeInTheDocument()
    expect(within(history).getByText('INBOX')).toBeInTheDocument()
  })
})

describe('the editor of a rule set for all accounts', () => {
  it('names no one account', async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters/2')

    expect(await screen.findByRole('heading', { level: 1, name: 'Everywhere' })).toBeInTheDocument()
    expect(screen.getByText('All accounts · INBOX · automatic · enabled')).toBeInTheDocument()
  })

  it('takes a move’s folder as a path, warning that an account without it fails', async () => {
    const fetchMock = stubFiltersApi(state({ filters: [] }))
    renderFiltersApp('/filters/2')

    await userEvent.click(await screen.findByRole('button', { name: 'Add a filter' }))
    const form = screen.getByRole('form', { name: 'Add a filter' })
    await userEvent.type(within(form).getByLabelText('Name'), 'Receipts')
    await userEvent.type(within(form).getByLabelText('Address'), 'shop@example.com')
    const action = within(form).getByRole('group', { name: 'Action 1' })
    await userEvent.selectOptions(within(action).getByLabelText('Type of Action 1'), 'Move to')
    const folder = within(action).getByLabelText('Folder')
    expect(folder).toBeRequired()
    expect(folder).toHaveAccessibleDescription(/on one without it the move fails/)
    await userEvent.type(folder, 'Receipts/2026')
    await userEvent.click(within(form).getByRole('button', { name: 'Add filter' }))

    await vi.waitFor(() => {
      expect(sentBody(fetchMock, 'POST', '/api/v1/rule-sets/2/filters')).toMatchObject({
        spec: { action: { type: 'move_to', args: { folder: ['Receipts', '2026'] } } },
      })
    })
  })

  it('moves to each account’s own trash unless a path is chosen', async () => {
    const fetchMock = stubFiltersApi(state({ filters: [] }))
    renderFiltersApp('/filters/2')

    await userEvent.click(await screen.findByRole('button', { name: 'Add a filter' }))
    const form = screen.getByRole('form', { name: 'Add a filter' })
    await userEvent.type(within(form).getByLabelText('Name'), 'Old')
    await userEvent.type(within(form).getByLabelText('Address'), 'old@example.com')
    const action = within(form).getByRole('group', { name: 'Action 1' })
    await userEvent.selectOptions(within(action).getByLabelText('Type of Action 1'), 'Move to the trash')
    const way = within(action).getByLabelText('Folder')
    expect(way).toHaveValue('role')
    expect(within(action).queryByLabelText('Folder path')).not.toBeInTheDocument()

    await userEvent.selectOptions(way, 'A folder by its path')
    const path = within(action).getByLabelText('Folder path')
    expect(path).toHaveAccessibleDescription(/no folder is created/)
    await userEvent.type(path, 'Bin')
    await userEvent.selectOptions(way, "Each account's own trash")
    await userEvent.click(within(form).getByRole('button', { name: 'Add filter' }))

    await vi.waitFor(() => {
      expect(sentBody(fetchMock, 'POST', '/api/v1/rule-sets/2/filters')).toMatchObject({
        spec: { action: { type: 'trash' } },
      })
    })
  })

  it('offers Handled, kept as each account does, and never To sort, which it replaced', async () => {
    stubFiltersApi(state({ accounts: [{ id: WORK, run_filters: true, keywords: true }] }))
    renderFiltersApp('/filters/2')

    await userEvent.click(await screen.findByRole('button', { name: 'Add a filter' }))
    const form = screen.getByRole('form', { name: 'Add a filter' })
    const type = within(within(form).getByRole('group', { name: 'Action 1' })).getByLabelText('Type of Action 1')
    expect(within(type).getByRole('option', { name: 'Mark Handled' })).toBeEnabled()
    expect(within(type).queryByRole('option', { name: /To sort/ })).not.toBeInTheDocument()
    expect(
      within(type).getByRole('option', {
        name: 'Move to another account (a rule set for all accounts also runs on the other account: put the move in a rule set of each account)',
      }),
    ).toBeDisabled()
    expect(within(type).getByRole('option', { name: 'Star' })).toBeEnabled()
  })

  it('dry-runs on the account the user picks', async () => {
    const fetchMock = stubFiltersApi(state())
    renderFiltersApp('/filters/2')

    const tryOn = await screen.findByLabelText('Try on')
    expect(tryOn).toHaveValue(String(WORK))
    await userEvent.selectOptions(tryOn, 'home')
    await userEvent.click(screen.getByRole('button', { name: 'Dry run' }))

    const result = await screen.findByRole('region', { name: 'Dry run on home' })
    expect(within(result).getByText('Weekly digest')).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([path]) => path === `/api/v1/rule-sets/2/dry-run?account_id=${String(HOME)}`)).toBe(
      true,
    )
    const history = await screen.findByRole('list', { name: 'Run history' })
    expect(within(history).getByText('home')).toBeInTheDocument()
  })

  it('runs now on each account whose Run filters is on, naming each run’s account', async () => {
    const fake = state({
      accounts: [
        { id: WORK, run_filters: true, name: 'Work mail' },
        { id: HOME, run_filters: true },
      ],
    })
    stubFiltersApi(fake)
    renderFiltersApp('/filters/2')

    const run = await screen.findByRole('button', { name: 'Run now' })
    expect(run).toHaveAccessibleDescription(/inboxes of the 2 accounts whose Run filters is on/)
    await userEvent.click(run)

    expect(await screen.findByText('Runs queued on 2 accounts: follow them in the run history.')).toBeInTheDocument()
    const history = await screen.findByRole('list', { name: 'Run history' })
    await vi.waitFor(() => {
      expect(within(history).getAllByRole('listitem')).toHaveLength(2)
    })
    expect(within(history).getByText('Work mail')).toBeInTheDocument()
    expect(within(history).getByText('home')).toBeInTheDocument()
  })

  it('cannot run while Run filters is off for every account', async () => {
    stubFiltersApi(state({ accounts: [{ id: WORK, run_filters: false }] }))
    renderFiltersApp('/filters/2')

    const run = await screen.findByRole('button', { name: 'Run now' })
    expect(run).toBeDisabled()
    expect(run).toHaveAccessibleDescription(
      'Run filters is off for every account: turn it on for one in Accounts to run this rule set.',
    )
  })
})
