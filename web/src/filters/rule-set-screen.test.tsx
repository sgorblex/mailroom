import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { expectNoAxeViolations } from '@/test/axe.ts'
import { FILTER_EDITED, type FakeState, HOME, sentBody, stubFiltersApi, WORK } from '@/test/fake-filters-api.ts'
import { formatDay } from '@/lib/format.ts'
import { chooseFolder, folderChoices, renderFiltersApp } from '@/test/filters-app.tsx'
import { createQueryClient } from '@/lib/query-client.ts'

import { ruleSetsKey } from './queries.ts'

const NEWS_SPEC = {
  criterion: { type: 'from_contains', args: { addr: 'news@' } },
  action: { type: 'move_to', args: { folder: ['Archive'] } },
}
const OLD_SPEC = {
  criterion: { and: [{ type: 'older_than_days', args: { days: 30 } }, { not: { type: 'is_starred' } }] },
  action: { type: 'trash' },
}

function state(overrides: Partial<FakeState> = {}): FakeState {
  return {
    accounts: [{ id: WORK, run_filters: true }],
    folders: [['INBOX'], ['Archive'], ['Lists', 'Nerds']],
    ruleSets: [
      {
        id: 1,
        account_id: WORK,
        folder: ['INBOX'],
        name: 'Inbox sorting',
        trigger: 'automatic',
        interval_minutes: null,
        marker: 'none',
        enabled: true,
      },
    ],
    filters: [
      { id: 10, rule_set_id: 1, position: 0, name: 'Newsletters', enabled: true, spec: NEWS_SPEC },
      { id: 11, rule_set_id: 1, position: 1, name: 'Old mail', enabled: true, spec: OLD_SPEC },
    ],
    runs: [],
    messages: [
      { uid: 7, from: 'News <news@example.org>', subject: 'Weekly digest', date: '2026-10-19T08:30:00' },
      { uid: 9, from: 'news@example.org', subject: null, date: null },
    ],
    ...overrides,
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function filterList(): Promise<HTMLElement> {
  return screen.findByRole('list', { name: 'Filters' })
}

describe('RuleSetScreen', () => {
  it('marks the cached lists of rule sets stale once it changes one', async () => {
    stubFiltersApi(state())
    const queryClient = createQueryClient()
    renderFiltersApp('/filters/1', { queryClient })
    await filterList()
    queryClient.setQueryData(ruleSetsKey(WORK), [])
    expect(queryClient.getQueryState(ruleSetsKey(WORK))?.isInvalidated).toBe(false)
    await userEvent.click(within(await filterList()).getByRole('switch', { name: 'Enable Newsletters' }))
    await waitFor(() => {
      expect(queryClient.getQueryState(ruleSetsKey(WORK))?.isInvalidated).toBe(true)
    })
  })

  it('passes axe, a filter open in the editor', async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters/1')
    const list = await filterList()
    await expectNoAxeViolations()
    await userEvent.click(within(list).getByRole('button', { name: 'Edit Old mail' }))
    screen.getByRole('form', { name: 'Edit Old mail' })
    await expectNoAxeViolations()
  })

  it('shows the rule set and its filters in order, each summed up', async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters/1')

    expect(await screen.findByRole('heading', { level: 1, name: 'Inbox sorting' })).toBeInTheDocument()
    expect(screen.getByText('work · INBOX · automatic · enabled')).toBeInTheDocument()
    const items = within(await filterList()).getAllByRole('listitem')
    expect(items.map((item) => within(item).getByText(/^If/).textContent)).toEqual([
      'If the sender contains “news@”, move to Archive',
      'If older than 30 days and not starred, move to the trash',
    ])
  })

  it('says why the app turned the rule set off, beside its summary', async () => {
    const base = state()
    stubFiltersApi({
      ...base,
      ruleSets: base.ruleSets.map((item) => ({
        ...item,
        enabled: false,
        disabled_reason: 'copied_not_removed: Some messages were copied to the destination.',
      })),
    })
    renderFiltersApp('/filters/1')

    expect(await screen.findByText('work · INBOX · automatic · disabled')).toBeInTheDocument()
    expect(screen.getByText(/^Mailroom turned it off\. Some messages were copied but may not have been removed/)).toBeInTheDocument()
  })

  it('shows each filter’s matches over 30 days beside the date of its last edit, kept by an edit', async () => {
    const filters = state().filters.map((filter) => (filter.id === 11 ? { ...filter, matches_30d: 12 } : filter))
    stubFiltersApi(state({ filters, editedAt: '2026-11-18T12:00:00Z' }))
    renderFiltersApp('/filters/1')

    const edited = `edited ${formatDay('en', FILTER_EDITED, undefined)}`
    const [news, old] = within(await filterList()).getAllByRole('listitem')
    expect(news).toHaveTextContent(`No matches in 30 days · ${edited}`)
    expect(old).toHaveTextContent(`12 matches in 30 days · ${edited}`)

    await userEvent.click(screen.getByRole('switch', { name: 'Enable Old mail' }))
    await waitFor(() => {
      expect(old).toHaveTextContent('12 matches in 30 days · edited Nov 18, 2026')
    })
  })

  it('gives a filter’s text the first line of a phone and wraps its named controls below, touch-sized', async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters/1')

    const [news] = within(await filterList()).getAllByRole('listitem')
    if (news === undefined) {
      throw new Error('no filter row')
    }
    const text = within(news).getByText('If the sender contains “news@”, move to Archive').parentElement
    expect(text).toHaveClass('min-w-0', 'flex-1')
    // Number and text: the whole first line on a phone, the free width beside the controls above it.
    expect(text?.parentElement).toHaveClass('min-w-0', 'flex-1', 'basis-full', 'sm:basis-0')
    expect(text?.parentElement?.parentElement).toHaveClass('flex-wrap')
    expect(within(news).getByText('Newsletters')).toHaveClass('break-words')

    const toggle = within(news).getByRole('switch', { name: 'Enable Newsletters' })
    expect(toggle.parentElement).toHaveClass('ml-auto', 'flex-wrap', 'sm:shrink-0')
    expect(toggle).toHaveClass('pointer-coarse:after:-inset-y-2.5')
    for (const name of ['Move Newsletters up', 'Move Newsletters down']) {
      expect(within(news).getByRole('button', { name })).toHaveClass('pointer-coarse:size-11')
    }
    for (const name of ['Edit Newsletters', 'Remove Newsletters']) {
      const button = within(news).getByRole('button', { name })
      expect(button).toHaveClass('pointer-coarse:min-h-11', 'max-sm:pointer-coarse:size-11')
      // Below `sm`, on a touch screen, an icon alone: its word kept for screen readers.
      expect(button.querySelector('svg')).toHaveClass('hidden', 'max-sm:pointer-coarse:block')
      expect(button.querySelector('span')).toHaveClass('max-sm:pointer-coarse:sr-only')
    }
  })

  it('moves a filter down, keeping focus on it, and saves the order', async () => {
    const fetchMock = stubFiltersApi(state())
    renderFiltersApp('/filters/1')

    const down = within(await filterList()).getByRole('button', { name: 'Move Newsletters down' })
    expect(within(await filterList()).getByRole('button', { name: 'Move Newsletters up' })).toBeDisabled()
    await userEvent.click(down)

    const names = within(await filterList())
      .getAllByRole('listitem')
      .map((item) => item.querySelector('.font-medium')?.textContent)
    expect(names).toEqual(['Old mail', 'Newsletters'])
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Move Newsletters up' })).toHaveFocus()
    })
    expect(sentBody(fetchMock, 'PUT', '/api/v1/rule-sets/1/order')).toEqual({ filter_ids: [11, 10] })
  })

  it('turns a filter off and removes another once confirmed', async () => {
    const fetchMock = stubFiltersApi(state())
    renderFiltersApp('/filters/1')

    const toggle = within(await filterList()).getByRole('switch', { name: 'Enable Old mail' })
    await userEvent.click(toggle)
    await waitFor(() => {
      expect(toggle).not.toBeChecked()
    })
    expect(sentBody(fetchMock, 'PATCH', '/api/v1/filters/11')).toEqual({ enabled: false })

    await userEvent.click(screen.getByRole('button', { name: 'Remove Newsletters' }))
    await userEvent.click(screen.getByRole('button', { name: 'Remove for good' }))
    await waitFor(() => {
      expect(screen.queryByText('Newsletters')).not.toBeInTheDocument()
    })
  })

  it('stops adding filters at the most a rule set holds, saying why', async () => {
    const filters = Array.from({ length: 100 }, (_, n) => ({
      id: 100 + n,
      rule_set_id: 1,
      position: n,
      name: `Filter ${String(n)}`,
      enabled: true,
      spec: NEWS_SPEC,
    }))
    stubFiltersApi(state({ filters }))
    renderFiltersApp('/filters/1')

    await filterList()
    const add = screen.getByRole('button', { name: 'Add a filter' })
    expect(add).toBeDisabled()
    expect(add).toHaveAccessibleDescription(
      'This rule set holds 100 filters, the most it can: remove one to add another.',
    )
  })

  it('adds a filter built in the tree editor', async () => {
    const fetchMock = stubFiltersApi(state({ filters: [] }))
    renderFiltersApp('/filters/1')

    expect(await screen.findByText(/No filters yet/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Add a filter' }))
    const form = screen.getByRole('form', { name: 'Add a filter' })
    await userEvent.type(within(form).getByLabelText('Name'), 'Nerds')

    // The criterion: from is someone, and unread.
    const root = within(form).getByRole('group', { name: 'Condition' })
    await userEvent.selectOptions(within(root).getByLabelText('Type of Condition'), 'From is')
    await userEvent.type(within(root).getByLabelText('Address'), 'list@nerds.edu')
    await userEvent.selectOptions(within(root).getByLabelText('Type of Condition'), 'All of these')
    await userEvent.click(within(root).getByRole('button', { name: 'Add a condition to Condition' }))
    const second = within(root).getByRole('group', { name: 'Condition 2' })
    await userEvent.selectOptions(within(second).getByLabelText('Type of Condition 2'), 'Is unread')

    // The actions: mark as read, then move to a folder.
    const first = within(form).getByRole('group', { name: 'Action 1' })
    await waitFor(() => {
      expect(within(first).getByLabelText('Folder')).toBeEnabled()
    })
    await userEvent.click(within(form).getByRole('button', { name: 'Add an action' }))
    await userEvent.click(within(form).getByRole('button', { name: 'Move Action 2 up' }))
    expect(within(within(form).getByRole('group', { name: 'Action 1' })).getByLabelText('Type of Action 1')).toHaveValue(
      'leaf:mark_as_read',
    )
    const move = within(form).getByRole('group', { name: 'Action 2' })
    await chooseFolder(within(move).getByLabelText('Folder'), 'Lists / Nerds')
    await userEvent.click(within(form).getByRole('button', { name: 'Add filter' }))

    const list = await filterList()
    expect(within(list).getByText('Nerds')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add a filter' })).toBeInTheDocument()
    expect(sentBody(fetchMock, 'POST', '/api/v1/rule-sets/1/filters')).toEqual({
      name: 'Nerds',
      enabled: true,
      spec: {
        criterion: { and: [{ type: 'from_is', args: { addr: 'list@nerds.edu' } }, { type: 'is_unread' }] },
        action: { seq: [{ type: 'mark_as_read' }, { type: 'move_to', args: { folder: ['Lists', 'Nerds'] } }] },
      },
    })
  })

  it('edits a filter as JSON, showing what the server refused', async () => {
    const fetchMock = stubFiltersApi(state())
    renderFiltersApp('/filters/1')

    await userEvent.click(within(await filterList()).getByRole('button', { name: 'Edit Old mail' }))
    const form = screen.getByRole('form', { name: 'Edit Old mail' })
    const tree = within(form).getByRole('tab', { name: 'Conditions and actions' })
    expect(tree).toHaveAttribute('aria-selected', 'true')
    const not = within(form).getByRole('group', { name: 'Condition 2' })
    expect(within(not).getByLabelText('Type of Condition 2')).toHaveValue('not')

    await userEvent.click(within(form).getByRole('tab', { name: 'JSON' }))
    const json = within(form).getByLabelText('Filter spec (JSON)')
    expect(JSON.parse((json as HTMLTextAreaElement).value)).toEqual(OLD_SPEC)

    await userEvent.clear(json)
    await userEvent.type(json, '{{"criterion": {{"type": "bogus"}, "action": {{"type": "star"}}')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      "The filter is not valid: unknown criterion type 'bogus'",
    )

    await userEvent.clear(json)
    await userEvent.type(json, '{{"criterion": {{"nope": 1}, "action": {{"type": "star"}}')
    await userEvent.click(tree)
    expect(within(form).getByRole('alert')).toHaveTextContent('cannot be shown as conditions and actions')
    expect(within(form).getByRole('tab', { name: 'JSON' })).toHaveAttribute('aria-selected', 'true')

    await userEvent.clear(json)
    await userEvent.type(json, '{{"criterion": {{"type": "is_starred"}, "action": {{"type": "unstar"}}')
    await userEvent.click(tree)
    expect(within(form).getByLabelText('Type of Condition')).toHaveValue('leaf:is_starred')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('button', { name: 'Edit Old mail' })).toBeInTheDocument()
    expect(sentBody(fetchMock, 'PATCH', '/api/v1/filters/11')).toEqual({
      name: 'Old mail',
      enabled: true,
      spec: { criterion: { type: 'is_starred' }, action: { type: 'unstar' } },
    })
  })

  it('dry-runs the rule set and lists what each filter matched', async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Dry run' }))
    const result = await screen.findByRole('region', { name: 'Dry run' })
    const news = within(result).getByRole('region', { name: 'Newsletters' })
    expect(within(news).getByText('Would move to Archive')).toBeInTheDocument()
    expect(within(news).getByText('2 messages matched')).toBeInTheDocument()
    const rows = within(news).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(rows[1]).toHaveTextContent('Weekly digest')
    expect(rows[2]).toHaveTextContent('(no subject)')
    expect(within(result).getByRole('region', { name: 'Old mail' })).toBeInTheDocument()

    // Dry runs are recorded in the history too.
    const history = await screen.findByRole('list', { name: 'Run history' })
    expect(within(history).getByText('Dry run')).toBeInTheDocument()
  })

  it('runs now, and refuses while Run filters is off', async () => {
    const fake = state({ accounts: [{ id: WORK, run_filters: false, name: 'Work mail', colour: 'teal' }] })
    const fetchMock = stubFiltersApi(fake)
    renderFiltersApp('/filters/1')

    const run = await screen.findByRole('button', { name: 'Run now' })
    expect(run).toBeDisabled()
    expect(run).toHaveAccessibleDescription(
      'Run filters is off for Work mail: turn it on in Accounts to run this rule set.',
    )
    expect(await screen.findByText('No runs yet.')).toBeInTheDocument()
    expect(screen.getByText('Work mail · INBOX · automatic · enabled')).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([path]) => path === '/api/v1/rule-sets/1/run')).toBe(false)
  })

  it('names a removed account so, never by its id, and cannot run its rule set', async () => {
    stubFiltersApi(state({ accounts: [] }))
    renderFiltersApp('/filters/1')

    const run = await screen.findByRole('button', { name: 'Run now' })
    expect(run).toBeDisabled()
    expect(run).toHaveAccessibleDescription("This rule set's account was removed: it cannot run.")
    expect(screen.getByText('Removed account · INBOX · automatic · enabled')).toBeInTheDocument()
    expect(screen.queryByText(/\bwork\b/)).not.toBeInTheDocument()
  })

  it('words the refusal when Run filters was turned off meanwhile', async () => {
    const fake = state()
    stubFiltersApi(fake)
    renderFiltersApp('/filters/1')

    const run = await screen.findByRole('button', { name: 'Run now' })
    fake.accounts = [{ id: WORK, run_filters: false }]
    await userEvent.click(run)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Run filters is off for this account: turn it on in Accounts first.',
    )
  })

  it('queues a run and shows it in the history', async () => {
    stubFiltersApi(
      state({
        runs: [
          {
            id: 50,
            rule_set_id: 1,
            trigger: 'automatic',
            cause: 'arrival',
            created_at: '2026-10-19T09:00:00Z',
            started_at: '2026-10-19T09:00:00Z',
            finished_at: '2026-10-19T09:00:02Z',
            dry_run: false,
            result: {
              account: WORK,
              folder: ['INBOX'],
              dry_run: false,
              filters: [
                {
                  filter_id: 10,
                  spec: NEWS_SPEC,
                  action: 'move_to',
                  matched: [{ uid: 3, from: 'news@example.org', subject: 'Hello', date: null }],
                  matched_total: 250,
                  executed: true,
                },
                {
                  filter_id: 11,
                  spec: OLD_SPEC,
                  action: 'trash',
                  matched: [],
                  executed: false,
                },
              ],
              error: null,
            },
            error: null,
          },
          {
            id: 49,
            rule_set_id: 1,
            trigger: 'scheduled',
            cause: 'schedule',
            created_at: '2026-10-19T08:00:00Z',
            started_at: '2026-10-19T08:00:00Z',
            finished_at: '2026-10-19T08:00:01Z',
            dry_run: false,
            result: null,
            error: 'login failed',
          },
        ],
      }),
    )
    renderFiltersApp('/filters/1')

    const history = await screen.findByRole('list', { name: 'Run history' })
    const [newest, older] = within(history)
      .getAllByRole('listitem')
      .map((item) => within(item).getByText(/Oct/).parentElement)
    expect(newest).toHaveTextContent('New mail')
    // A run's report keeps the first matches only, with the total.
    expect(newest).toHaveTextContent('250 messages matched')
    expect(older).toHaveTextContent('Scheduled')
    expect(older).toHaveTextContent('Failed')
    await userEvent.click(within(history).getByText('New mail'))
    expect(within(history).getByText('Did: move to Archive')).toBeVisible()
    expect(within(history).getByText('…and 249 more messages.')).toBeVisible()
    expect(within(history).getByText('Nothing to do.')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: 'Run now' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Run queued')
    await waitFor(() => {
      expect(within(screen.getByRole('list', { name: 'Run history' })).getByText('Queued')).toBeInTheDocument()
    })
  })

  it('follows a queued run until it finishes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const fake = state({
      runs: [
        {
          id: 60,
          rule_set_id: 1,
          trigger: 'manual',
          created_at: '2026-10-19T09:00:00Z',
          started_at: null,
          finished_at: null,
          dry_run: false,
          result: null,
          error: null,
        },
      ],
    })
    stubFiltersApi(fake)
    renderFiltersApp('/filters/1')

    const history = await screen.findByRole('list', { name: 'Run history' })
    expect(within(history).getByText('Queued')).toBeInTheDocument()
    const [queued] = fake.runs
    if (queued === undefined) {
      throw new Error('no queued run')
    }
    fake.runs[0] = {
      ...queued,
      started_at: '2026-10-19T09:00:01Z',
      finished_at: '2026-10-19T09:00:02Z',
      result: { account: WORK, folder: ['INBOX'], dry_run: false, filters: [], error: null },
    }
    await vi.advanceTimersByTimeAsync(2000)
    await vi.waitFor(() => {
      expect(within(history).getByText('0 messages matched')).toBeInTheDocument()
    })
  })

  it('edits the rule set settings', async () => {
    const fetchMock = stubFiltersApi(state())
    renderFiltersApp('/filters/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Edit settings' }))
    const form = screen.getByRole('form', { name: 'Edit Inbox sorting' })
    await userEvent.click(within(form).getByLabelText('Only on Run now'))
    await userEvent.click(within(form).getByLabelText('Enabled'))
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('work · INBOX · only on Run now · disabled')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Run now' })).toHaveAccessibleDescription(
      'This rule set is disabled: enable it to run it.',
    )
    expect(sentBody(fetchMock, 'PATCH', '/api/v1/rule-sets/1')).toMatchObject({
      trigger: 'manual',
      interval_minutes: null,
      enabled: false,
    })
  })

  it('keeps Handled on a rule set that has it, though the server cannot keep it', async () => {
    const fake = state({ accounts: [{ id: WORK, run_filters: true, handled: 'keyword:$MailroomSort', keywords: false }] })
    for (const ruleSet of fake.ruleSets) {
      ruleSet.marker = 'handled'
    }
    const fetchMock = stubFiltersApi(fake)
    renderFiltersApp('/filters/1')

    expect(await screen.findByText('work · INBOX · automatic · Handled only · enabled')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Edit settings' }))
    const form = screen.getByRole('form', { name: 'Edit Inbox sorting' })
    expect(within(form).getByLabelText('Only marked messages')).toBeChecked()
    expect(within(form).getByLabelText('Handled')).toBeEnabled()
    await userEvent.click(within(form).getByLabelText('Star'))
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('work · INBOX · automatic · starred only · enabled')).toBeInTheDocument()
    expect(sentBody(fetchMock, 'PATCH', '/api/v1/rule-sets/1')).toMatchObject({ marker: 'starred' })
  })

  it('moves to a folder of another account, picked once the account is', async () => {
    const fetchMock = stubFiltersApi(
      state({
        accounts: [
          { id: WORK, run_filters: true },
          { id: HOME, run_filters: true },
        ],
        accountFolders: { [HOME]: [['INBOX'], ['Family']] },
        filters: [],
      }),
    )
    renderFiltersApp('/filters/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Add a filter' }))
    const form = screen.getByRole('form', { name: 'Add a filter' })
    await userEvent.type(within(form).getByLabelText('Name'), 'Family')
    await userEvent.type(within(form).getByLabelText('Address'), 'mum@')
    const action = within(form).getByRole('group', { name: 'Action 1' })
    await waitFor(() => {
      expect(within(action).getByLabelText('Folder')).toBeEnabled()
    })
    await chooseFolder(within(action).getByLabelText('Folder'), 'Archive')
    await userEvent.selectOptions(within(action).getByLabelText('Type of Action 1'), 'Move to another account')

    // Only the other accounts; the folder waits for one, and the work account's is not kept.
    const account = within(action).getByLabelText('Account')
    expect(within(account).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Choose an account',
      'home',
    ])
    expect(within(action).getByLabelText('Folder')).toBeDisabled()
    expect(within(action).getByLabelText('Folder')).toHaveTextContent('Choose the account first')
    expect(account).toBeRequired()

    await userEvent.selectOptions(account, 'home')
    const folder = within(action).getByLabelText('Folder')
    await waitFor(() => {
      expect(folder).toBeEnabled()
    })
    expect(folder).toHaveTextContent('Choose a folder')
    expect(await folderChoices(folder)).toEqual(['INBOX', 'Family'])
    await chooseFolder(folder, 'Family')
    await userEvent.click(within(form).getByRole('button', { name: 'Add filter' }))

    const list = await filterList()
    expect(within(list).getByText('If the sender contains “mum@”, move to Family in account home')).toBeInTheDocument()
    expect(sentBody(fetchMock, 'POST', '/api/v1/rule-sets/1/filters')).toEqual({
      name: 'Family',
      enabled: true,
      spec: {
        criterion: { type: 'from_contains', args: { addr: 'mum@' } },
        action: { type: 'move_to_account', args: { account: HOME, folder: ['Family'] } },
      },
    })
  })

  it('greys out a move to another account when the user has no other one', async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Add a filter' }))
    const form = screen.getByRole('form', { name: 'Add a filter' })
    const type = within(within(form).getByRole('group', { name: 'Action 1' })).getByLabelText('Type of Action 1')
    expect(
      within(type).getByRole('option', { name: 'Move to another account (add another account first)' }),
    ).toBeDisabled()
  })

  it('words the refusal of a move to an account that is gone', async () => {
    const spec = {
      criterion: { type: 'from_contains', args: { addr: 'mum@' } },
      action: { type: 'move_to_account', args: { account: 9, folder: ['Family'] } },
    }
    const fetchMock = stubFiltersApi(
      state({
        filters: [{ id: 10, rule_set_id: 1, position: 0, name: 'Family', enabled: true, spec }],
        refuse: {
          'PATCH /api/v1/filters/10': {
            status: 400,
            body: { detail: { code: 'move_target_not_found', message: 'A filter can move mail only to another of your accounts.' } },
          },
        },
      }),
    )
    renderFiltersApp('/filters/1')

    const list = await filterList()
    expect(list).toHaveTextContent('move to Family in account Removed account')
    await userEvent.click(within(list).getByRole('button', { name: 'Edit Family' }))
    const form = screen.getByRole('form', { name: 'Edit Family' })
    expect(within(form).getByLabelText('Account')).toHaveDisplayValue('Removed account')
    // Its folders are not asked for: the stored one stays, with nothing else to pick.
    const folder = within(within(form).getByRole('group', { name: 'Action 1' })).getByLabelText('Folder')
    expect(folder).toBeDisabled()
    expect(folder).toHaveTextContent('Family')
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain('/api/v1/accounts/9/folders')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'A filter moves mail to an account that is not one of yours any more',
    )
  })

  it('words the refusal of a move to the account the rule set runs on', async () => {
    const spec = {
      criterion: { type: 'from_contains', args: { addr: 'mum@' } },
      action: { type: 'move_to_account', args: { account: HOME, folder: ['Family'] } },
    }
    stubFiltersApi(
      state({
        filters: [{ id: 10, rule_set_id: 1, position: 0, name: 'Family', enabled: true, spec }],
        refuse: {
          'PATCH /api/v1/filters/10': {
            status: 400,
            body: { detail: { code: 'move_target_same_account', message: 'Not to its own account.' } },
          },
        },
      }),
    )
    renderFiltersApp('/filters/1')

    const list = await filterList()
    await userEvent.click(within(list).getByRole('button', { name: 'Edit Family' }))
    const form = screen.getByRole('form', { name: 'Edit Family' })
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'A filter cannot move mail to the account its rule set runs on (use Move to), nor from a rule set for all accounts.',
    )
  })

  it('greys out the Handled actions where the server cannot keep the mark', async () => {
    stubFiltersApi(state({ accounts: [{ id: WORK, run_filters: true, handled: 'keyword:$MailroomSort', keywords: false }] }))
    renderFiltersApp('/filters/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Add a filter' }))
    const form = screen.getByRole('form', { name: 'Add a filter' })
    const type = within(within(form).getByRole('group', { name: 'Action 1' })).getByLabelText('Type of Action 1')
    const reason = "(this account's mail server cannot keep its Handled mark)"
    expect(within(type).getByRole('option', { name: `Mark Handled ${reason}` })).toBeDisabled()
    expect(within(type).getByRole('option', { name: `Clear Handled ${reason}` })).toBeDisabled()
    expect(within(type).getByRole('option', { name: 'Star' })).toBeEnabled()
  })

  it('shows a filter’s own To sort, which no other is offered', async () => {
    const filter = { criterion: { type: 'is_to_sort' }, action: { type: 'mark_to_sort' } }
    const fake = state()
    const [first] = fake.filters
    if (first === undefined) {
      throw new Error('no filter')
    }
    fake.filters = [{ ...first, name: 'Old', spec: filter }]
    stubFiltersApi(fake)
    renderFiltersApp('/filters/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Edit Old' }))
    const form = screen.getByRole('form', { name: 'Edit Old' })
    expect(within(form).getByRole('option', { name: 'Has the To sort keyword', selected: true })).toBeInTheDocument()
    expect(within(form).getByRole('option', { name: 'Set the To sort keyword', selected: true })).toBeInTheDocument()
    expect(within(form).queryByRole('option', { name: 'Lacks the To sort keyword' })).not.toBeInTheDocument()
    expect(within(form).getByRole('option', { name: 'Is Handled' })).toBeInTheDocument()
  })

  it('shows mail content as text, never as markup', async () => {
    stubFiltersApi(
      state({
        messages: [{ uid: 1, from: '<b>Eve</b>', subject: '<img src=x onerror=alert(1)>', date: null }],
        limitedToNewest: 500,
      }),
    )
    renderFiltersApp('/filters/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Dry run' }))
    const result = await screen.findByRole('region', { name: 'Dry run' })
    expect(within(result).getAllByText('<img src=x onerror=alert(1)>')).not.toHaveLength(0)
    expect(within(result).getAllByText('<b>Eve</b>')).not.toHaveLength(0)
    expect(result.querySelector('img, b')).toBeNull()
    expect(within(result).getByText('Only the newest 500 messages were looked at.')).toBeInTheDocument()
  })

  it('puts the order back when the server refuses it', async () => {
    stubFiltersApi(
      state({
        refuse: {
          'PUT /api/v1/rule-sets/1/order': {
            status: 400,
            body: { detail: { code: 'invalid_order', message: 'The filters changed.' } },
          },
        },
      }),
    )
    renderFiltersApp('/filters/1')

    await userEvent.click(within(await filterList()).getByRole('button', { name: 'Move Newsletters down' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The filters changed meanwhile.')
    const names = within(await filterList())
      .getAllByRole('listitem')
      .map((item) => item.querySelector('.font-medium')?.textContent)
    expect(names).toEqual(['Newsletters', 'Old mail'])
  })

  it('keeps both of two changes that overlap', async () => {
    let release = (): void => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    stubFiltersApi(state({ gates: { 'PATCH /api/v1/filters/10': gate } }))
    renderFiltersApp('/filters/1')

    const list = await filterList()
    const news = within(list).getByRole('switch', { name: 'Enable Newsletters' })
    const old = within(list).getByRole('switch', { name: 'Enable Old mail' })
    await userEvent.click(news)
    await userEvent.click(old)
    await waitFor(() => {
      expect(old).not.toBeChecked()
    })
    release()
    await waitFor(() => {
      expect(news).not.toBeChecked()
    })
    expect(old).not.toBeChecked()
  })

  it('says why the folders cannot be listed when a certificate did not verify', async () => {
    stubFiltersApi(
      state({
        refuse: {
          'GET /api/v1/accounts/1/folders': {
            status: 502,
            body: {
              detail: {
                code: 'unreachable',
                message: 'The mail server for this account could not be reached. Its TLS certificate did not verify.',
              },
            },
          },
        },
      }),
    )
    renderFiltersApp('/filters/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Edit settings' }))
    const form = screen.getByRole('form', { name: 'Edit Inbox sorting' })
    expect(within(form).getByLabelText('Folder')).toHaveAccessibleDescription(
      /could not be reached\. Its TLS certificate did not verify\./,
    )
  })

  it('takes a typed folder path when the folders cannot be listed', async () => {
    const fetchMock = stubFiltersApi(
      state({
        refuse: {
          'GET /api/v1/accounts/1/folders': {
            status: 502,
            body: { detail: { code: 'unreachable', message: 'The mail server for this account could not be reached.' } },
          },
        },
      }),
    )
    renderFiltersApp('/filters/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Edit settings' }))
    const form = screen.getByRole('form', { name: 'Edit Inbox sorting' })
    const folder = within(form).getByLabelText('Folder')
    expect(folder).toHaveAccessibleDescription(/The mail server for this account could not be reached\./)
    await userEvent.clear(folder)
    await userEvent.type(folder, 'Archive/2026')
    expect(folder).toHaveValue('Archive/2026')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(sentBody(fetchMock, 'PATCH', '/api/v1/rule-sets/1')).toMatchObject({ folder: ['Archive', '2026'] })
    })
  })

  it('shows the error of a run stopped part-way once, in the reader’s words', async () => {
    stubFiltersApi(
      state({
        runs: [
          {
            id: 70,
            rule_set_id: 1,
            trigger: 'scheduled',
            created_at: '2026-10-19T09:00:00Z',
            started_at: '2026-10-19T09:00:00Z',
            finished_at: '2026-10-19T09:00:02Z',
            dry_run: false,
            result: {
              account: WORK,
              folder: ['INBOX'],
              dry_run: false,
              filters: [],
              error: 'auth_failed: The mail server rejected the login for this account.',
            },
            error: 'auth_failed: The mail server rejected the login for this account.',
          },
        ],
      }),
    )
    renderFiltersApp('/filters/1')

    const history = await screen.findByRole('list', { name: 'Run history' })
    await userEvent.click(within(history).getByText('Scheduled'))
    expect(
      within(history).getAllByText(
        'Stopped by an error: The mail server rejected the login for this account. Check its password in Accounts.',
      ),
    ).toHaveLength(1)
  })

  it('says so when the rule set does not exist', async () => {
    stubFiltersApi(state())
    renderFiltersApp('/filters/abc')
    expect(await screen.findByRole('alert')).toHaveTextContent('There is no such rule set')
  })
})

describe('when a rule set runs', () => {
  const scheduled = (spec: Record<string, unknown>): FakeState =>
    state({
      ruleSets: [
        {
          id: 1,
          account_id: WORK,
          folder: ['Archive'],
          name: 'Archive sorting',
          trigger: 'scheduled',
          interval_minutes: 30,
          marker: 'none',
          enabled: true,
        },
      ],
      filters: [{ id: 10, rule_set_id: 1, position: 0, name: 'One', enabled: true, spec }],
    })
  const OFFER = /needs no schedule/

  it("says what Automatic means, and when other apps' changes are found outside INBOX", async () => {
    const fake = state()
    stubFiltersApi(fake)
    renderFiltersApp('/filters/1')

    expect(
      await screen.findByText(
        "Runs when something in the folder concerns it: new mail at once, a mark its filters read after a few seconds, another rule set's changes.",
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/within 5 minutes/)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Edit settings' }))
    const automatic = screen.getByRole('radio', { name: 'Automatic' })
    expect(automatic).toBeChecked()
    expect(automatic).toHaveAccessibleDescription(/^Runs when something in the folder concerns it/)
    expect(automatic).not.toHaveAccessibleDescription(/within 5 minutes/)
    const folder = screen.getByLabelText('Folder')
    await waitFor(() => {
      expect(folder).toBeEnabled()
    })
    await chooseFolder(folder, 'Archive')
    expect(automatic).toHaveAccessibleDescription(
      /Outside INBOX, changes made by other apps or by the server are found within 5 minutes\.$/,
    )
  })

  it('offers Automatic to a scheduled rule set none of whose filters reads an age, and switches only on the button', async () => {
    const fake = scheduled(NEWS_SPEC)
    const fetchMock = stubFiltersApi(fake)
    renderFiltersApp('/filters/1')

    expect(await screen.findByText(OFFER)).toBeInTheDocument()
    expect(screen.getByText('work · Archive · every 30 minutes · enabled')).toBeInTheDocument()
    await expectNoAxeViolations()
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')).toBe(false)
    expect(fake.ruleSets[0]?.trigger).toBe('scheduled')

    await userEvent.click(screen.getByRole('button', { name: 'Switch to Automatic' }))
    expect(sentBody(fetchMock, 'PATCH', '/api/v1/rule-sets/1')).toEqual({ trigger: 'automatic' })
    expect(await screen.findByText('work · Archive · automatic · enabled')).toBeInTheDocument()
    expect(screen.queryByText(OFFER)).not.toBeInTheDocument()
    expect(screen.getByText(/found within 5 minutes/)).toBeInTheDocument()
    // The run the server queued for the mail already there shows at once.
    const history = screen.getByRole('region', { name: 'Run history' })
    expect(await within(history).findByText('Queued')).toBeInTheDocument()
    expect(within(history).getByText('Run now')).toBeInTheDocument()
  })

  it('stops offering Automatic once the schedule is kept', async () => {
    const fake = scheduled(NEWS_SPEC)
    const fetchMock = stubFiltersApi(fake)
    renderFiltersApp('/filters/1')

    expect(await screen.findByText(OFFER)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Keep the schedule' }))
    expect(sentBody(fetchMock, 'PATCH', '/api/v1/rule-sets/1')).toEqual({ schedule_kept: true })
    await waitFor(() => {
      expect(screen.queryByText(OFFER)).not.toBeInTheDocument()
    })
    expect(screen.getByText('work · Archive · every 30 minutes · enabled')).toBeInTheDocument()
    cleanup()

    renderFiltersApp('/filters/1')
    expect(await screen.findByText('work · Archive · every 30 minutes · enabled')).toBeInTheDocument()
    expect(screen.queryByText(OFFER)).not.toBeInTheDocument()
  })

  it('offers nothing to a rule set reading an age, nor to one without filters', async () => {
    stubFiltersApi(scheduled(OLD_SPEC))
    renderFiltersApp('/filters/1')
    expect(await screen.findByText('work · Archive · every 30 minutes · enabled')).toBeInTheDocument()
    expect(screen.queryByText(OFFER)).not.toBeInTheDocument()
    cleanup()

    stubFiltersApi({ ...scheduled(NEWS_SPEC), filters: [] })
    renderFiltersApp('/filters/1')
    expect(await screen.findByText('work · Archive · every 30 minutes · enabled')).toBeInTheDocument()
    expect(screen.queryByText(OFFER)).not.toBeInTheDocument()
  })

  it('offers nothing where Automatic would miss the marks it reads, and says so once it is automatic', async () => {
    const fake = scheduled(NEWS_SPEC)
    const [ruleSet] = fake.ruleSets
    if (ruleSet === undefined) {
      throw new Error('no rule set')
    }
    ruleSet.automatic_misses_marks = true
    stubFiltersApi(fake)
    renderFiltersApp('/filters/1')
    expect(await screen.findByText('work · Archive · every 30 minutes · enabled')).toBeInTheDocument()
    expect(screen.queryByText(OFFER)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Edit settings' }))
    expect(screen.getByRole('radio', { name: 'Automatic' })).toHaveAccessibleDescription(
      /marks set by other apps are not seen outside INBOX/,
    )
    cleanup()

    ruleSet.trigger = 'automatic'
    ruleSet.interval_minutes = null
    stubFiltersApi(fake)
    renderFiltersApp('/filters/1')
    expect(
      await screen.findByText(
        /found within 5 minutes\. On this account, marks set by other apps are not seen outside INBOX: here it runs only for new mail\.$/,
      ),
    ).toBeInTheDocument()
    cleanup()

    ruleSet.automatic_misses_marks = false
    stubFiltersApi(fake)
    renderFiltersApp('/filters/1')
    expect(await screen.findByText(/found within 5 minutes\.$/)).toBeInTheDocument()
    expect(screen.queryByText(/not seen outside INBOX/)).not.toBeInTheDocument()
  })

  it('names what started each run', async () => {
    const run = (id: number, more: Record<string, unknown>): FakeState['runs'][number] => ({
      id,
      rule_set_id: 1,
      trigger: 'automatic',
      created_at: `2026-10-19T09:${String(id).padStart(2, '0')}:00Z`,
      started_at: `2026-10-19T09:${String(id).padStart(2, '0')}:00Z`,
      finished_at: `2026-10-19T09:${String(id).padStart(2, '0')}:01Z`,
      dry_run: false,
      result: null,
      error: null,
      ...more,
    })
    stubFiltersApi(
      state({
        runs: [
          run(19, { cause: 'arrival' }),
          run(18, { cause: 'mark' }),
          run(17, { cause: 'rule_set', woken_by_rule_set: { id: 2, name: 'Lists' }, depth: 2 }),
          run(16, { cause: 'rule_set', woken_by_rule_set: null, depth: 5, chain_stopped: true }),
          run(15, { trigger: 'scheduled', cause: 'schedule' }),
          run(14, { trigger: 'manual', cause: 'user' }),
          run(13, { trigger: 'manual', cause: 'agent' }),
          run(12, { trigger: 'manual', cause: 'agent', dry_run: true }),
          run(11, { trigger: 'manual', cause: null }),
        ],
      }),
    )
    renderFiltersApp('/filters/1')

    const history = await screen.findByRole('list', { name: 'Run history' })
    const rows = within(history)
      .getAllByRole('listitem')
      .map((item) => within(item).getByText(/Oct/).parentElement?.textContent)
    expect(rows.map((row) => row?.replace(/^.*?\d{1,2}:\d{2}(:\d{2})?\s*(AM|PM)?/, ''))).toEqual([
      'New mail0 messages matched',
      'A mark0 messages matched',
      'After “Lists”, step 20 messages matched',
      'After another rule set, step 5Stopped after 5 steps0 messages matched',
      'Scheduled0 messages matched',
      'Run now0 messages matched',
      'Run now by a connected app0 messages matched',
      'Dry run by a connected app0 messages matched',
      'Run now0 messages matched',
    ])
  })
})
