import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { UserJson } from '@/api/auth.ts'
import { bodiesTo, HOME, indexFolder, refusal, stubMailApi, WORK, type FakeMailState } from '@/test/fake-mail-api.ts'
import { openRow } from '@/test/setting-rows.ts'
import { renderSettings, loadSettingsCode } from '@/test/settings-app.tsx'
import { inTimeZone } from '@/test/time-zone.ts'

await loadSettingsCode()

const ALICE: UserJson = { username: 'alice', is_admin: false, time_zone: 'UTC', mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }
const STATUS_PATH = `/api/v1/mail/index/accounts/${String(WORK)}`
const FOLDERS_PATH = `${STATUS_PATH}/folders`

function state(fields: Partial<FakeMailState> = {}): FakeMailState {
  return {
    accounts: [WORK],
    folders: {},
    messages: {},
    views: {},
    index: {
      [WORK]: {
        folders: [
          indexFolder('INBOX', {
            role: 'inbox',
            enabled: true,
            total: 120,
            state: 'ready',
            indexed: 120,
            unread: 3,
            last_synced_at: '2026-11-20T10:00:00Z',
          }),
          indexFolder('Archive', { role: 'archive', enabled: true, total: 900, state: 'syncing', indexed: 400, unread: 0 }),
          indexFolder('Projects', { enabled: true, total: 10, state: 'failed', error: 'auth_failed' }),
          indexFolder('Junk', { role: 'junk', total: 50 }),
        ],
      },
    },
    ...fields,
  }
}

/** Work's page, where its indexed folders are. */
function renderAccount(user: UserJson = ALICE): void {
  renderSettings(`/settings/accounts/${String(WORK)}`, { user })
}

/** The accounts' page, where the age limit is, the same for every account. */
function renderAccounts(user: UserJson = ALICE): void {
  renderSettings('/settings/accounts', { user })
}

/** Work's folder list, its row opened once the folders have loaded. */
async function folderList(): Promise<HTMLElement> {
  const row = await screen.findByRole('region', { name: 'Indexed folders' })
  await within(row).findByRole('button', { name: /^\d+ folders?$/ })
  await openRow('Indexed folders')
  return screen.findByRole('list', { name: 'Folders of work' })
}

/** Work's indexed folders' row. */
const indexRow = (): HTMLElement => screen.getByRole('region', { name: 'Indexed folders' })

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function statusReads(fetchMock: ReturnType<typeof stubMailApi>): number {
  return fetchMock.mock.calls.filter(([path, init]) => {
    const method = (init as RequestInit | undefined)?.method ?? 'GET'
    return new URL(path as string, 'http://mailroom.test').pathname === STATUS_PATH && method === 'GET'
  }).length
}

describe('The index settings', () => {
  it('lists each folder with its switch, sync state and counts', async () => {
    stubMailApi(state())
    renderAccount()
    const list = await folderList()

    const inbox = within(list).getByRole('checkbox', { name: 'INBOX' })
    expect(inbox).toBeChecked()
    expect(inbox).toHaveAccessibleDescription(/^120 messages indexed, 3 unread · updated /)
    expect(within(list).getByRole('checkbox', { name: 'Archive' })).toHaveAccessibleDescription('Indexing: 400 of 900 messages')
    expect(within(list).getByRole('checkbox', { name: 'Projects' })).toHaveAccessibleDescription(
      'Indexing failed: The mail server rejected the login for this account: use Edit in Server and password to enter its password again.',
    )
    const junk = within(list).getByRole('checkbox', { name: 'Junk' })
    expect(junk).not.toBeChecked()
    expect(junk).toHaveAccessibleDescription('Not indexed: read from the server')
    expect(screen.getByText('Every message is indexed.')).toBeInTheDocument()
  })

  it('switches a folder on and off', async () => {
    const fetchMock = stubMailApi(state())
    renderAccount()
    const list = await folderList()

    await userEvent.click(within(list).getByRole('checkbox', { name: 'Junk' }))
    expect(await within(list).findByRole('checkbox', { name: 'Junk' })).toHaveAccessibleDescription('Waiting to be indexed')
    expect(within(list).getByRole('checkbox', { name: 'Junk' })).toBeChecked()

    await userEvent.click(within(list).getByRole('checkbox', { name: 'INBOX' }))
    await waitFor(() => {
      expect(within(list).getByRole('checkbox', { name: 'INBOX' })).not.toBeChecked()
    })
    expect(bodiesTo(fetchMock, FOLDERS_PATH)).toEqual([
      { folder: 'Junk', enabled: true },
      { folder: 'INBOX', enabled: false },
    ])
  })

  it('reads the folders again while a folder switched on waits to be indexed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const fetchMock = stubMailApi(state({ index: { [WORK]: { folders: [indexFolder('Junk', { role: 'junk', total: 50 })] } } }))
    renderAccount()
    const list = await folderList()
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
    await user.click(within(list).getByRole('checkbox', { name: 'Junk' }))
    expect(await within(list).findByRole('checkbox', { name: 'Junk' })).toHaveAccessibleDescription('Waiting to be indexed')

    const before = statusReads(fetchMock)
    await act(() => vi.advanceTimersByTimeAsync(15_000))
    await vi.waitFor(() => {
      expect(statusReads(fetchMock)).toBeGreaterThan(before)
    })
  })

  it('shows the age limit day as it is, whatever the time zone', async () => {
    stubMailApi(
      state({
        index: {
          [WORK]: {
            folders: [indexFolder('INBOX', { enabled: true, state: 'ready', indexed: 1, unread: 0, oldest_indexed: '2026-05-01' })],
          },
        },
      }),
    )
    inTimeZone('America/New_York')
    renderAccount()
    const list = await folderList()
    expect(within(list).getByRole('checkbox', { name: 'INBOX' })).toHaveAccessibleDescription(/since May 1, 2026/)
  })

  it('says when a folder could not be switched', async () => {
    stubMailApi(state({ refuse: { [`PUT ${FOLDERS_PATH}`]: refusal(404, 'mailbox_missing') } }))
    renderAccount()
    const list = await folderList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Junk' }))
    expect(await within(indexRow()).findByRole('alert')).toBeInTheDocument()
    expect(within(list).getByRole('checkbox', { name: 'Junk' })).not.toBeChecked()
  })

  it('shows Gmail labels and live folders without a switch of their own', async () => {
    stubMailApi(
      state({
        index: {
          [WORK]: {
            gmail: true,
            folders: [
              indexFolder('INBOX', { role: 'inbox', indexed_as: 'label', enabled: true, state: 'ready' }),
              indexFolder('Work', { indexed_as: 'label', enabled: false }),
              indexFolder('[Gmail]/All Mail', { role: 'all', enabled: true, state: 'pending', indexed: 0, unread: 0 }),
              indexFolder('[Gmail]/Spam', { role: 'junk', indexed_as: 'live' }),
            ],
          },
        },
      }),
    )
    renderAccount()
    const list = await folderList()
    const inbox = within(list).getByRole('checkbox', { name: 'INBOX' })
    expect(inbox).toBeDisabled()
    expect(inbox).toHaveAccessibleDescription('Read from All Mail')
    // A label whose All Mail is off the index is read live.
    expect(within(list).getByRole('checkbox', { name: 'Work' })).toHaveAccessibleDescription('Not indexed: read from the server')
    expect(within(list).getByRole('checkbox', { name: '[Gmail]/Spam' })).toBeDisabled()
    expect(within(list).getByRole('checkbox', { name: '[Gmail]/All Mail' })).toBeEnabled()
    expect(screen.getByText(/On Gmail, All Mail is indexed/)).toBeInTheDocument()
  })

  it('shows the folders as a tree, a parent ticking its subfolders and showing when only some are on', async () => {
    const fetchMock = stubMailApi(
      state({
        index: {
          [WORK]: {
            folders: [
              indexFolder('INBOX', { role: 'inbox', enabled: true, state: 'ready', indexed: 1, unread: 0 }),
              indexFolder('Projects', { enabled: true, state: 'ready', indexed: 1, unread: 0 }),
              indexFolder('Projects/Alpha', { enabled: true, state: 'ready', indexed: 1, unread: 0 }),
              indexFolder('Projects/Beta'),
              indexFolder('Lists/News'),
            ],
          },
        },
      }),
    )
    renderAccount()
    const list = await folderList()

    const projects = within(list).getByRole('checkbox', { name: 'Projects' })
    expect(projects).toBePartiallyChecked()
    const branch = projects.closest('li')
    expect(branch).not.toBeNull()
    expect(within(branch as HTMLElement).getByRole('checkbox', { name: 'Projects/Beta' })).toBeInTheDocument()
    expect(within(branch as HTMLElement).getByText('Beta')).toBeInTheDocument()
    // A level the server did not list ticks what is under it.
    const lists = within(list).getByRole('checkbox', { name: 'Lists' })
    expect(lists).not.toBeChecked()
    expect(lists).toBeEnabled()

    await userEvent.click(projects)
    await waitFor(() => {
      expect(within(list).getByRole('checkbox', { name: 'Projects' })).toBeChecked()
    })
    expect(within(list).getByRole('checkbox', { name: 'Projects/Beta' })).toBeChecked()

    await userEvent.click(within(list).getByRole('checkbox', { name: 'Projects' }))
    await userEvent.click(screen.getByRole('button', { name: 'Stop indexing' }))
    await waitFor(() => {
      expect(within(list).getByRole('checkbox', { name: 'Projects' })).not.toBeChecked()
    })
    expect(within(list).getByRole('checkbox', { name: 'INBOX' })).toBeChecked()
    expect(bodiesTo(fetchMock, FOLDERS_PATH)).toEqual([
      { folder: 'Projects/Beta', enabled: true },
      { folder: 'Projects', enabled: false },
      { folder: 'Projects/Alpha', enabled: false },
      { folder: 'Projects/Beta', enabled: false },
    ])
  })

  it('filters the folders, keeping the folders above a match', async () => {
    stubMailApi(
      state({
        accounts: [WORK],
        index: {
          [WORK]: {
            folders: [
              indexFolder('INBOX', { role: 'inbox' }),
              indexFolder('Projects'),
              indexFolder('Projects/Alpha'),
              indexFolder('Projects/Beta'),
            ],
          },
        },
      }),
    )
    renderAccount()
    const list = await folderList()
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter folders' }), 'alp')

    expect(within(list).getByRole('checkbox', { name: 'Projects' })).toBeInTheDocument()
    expect(within(list).getByRole('checkbox', { name: 'Projects/Alpha' })).toBeInTheDocument()
    expect(within(list).queryByRole('checkbox', { name: 'Projects/Beta' })).not.toBeInTheDocument()
    expect(within(list).queryByRole('checkbox', { name: 'INBOX' })).not.toBeInTheDocument()

    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter folders' }), 'zzz')
    expect(screen.queryByRole('list', { name: 'Folders of work' })).not.toBeInTheDocument()
    expect(screen.getByText('No folder matches the filter.')).toBeInTheDocument()
  })

  it('switches every folder shown on or off with All and None', async () => {
    const fetchMock = stubMailApi(
      state({
        index: {
          [WORK]: {
            folders: [
              indexFolder('INBOX', { role: 'inbox', enabled: true, state: 'ready', indexed: 1, unread: 0 }),
              indexFolder('Projects'),
              indexFolder('Projects/Alpha'),
              indexFolder('[Gmail]/Spam', { role: 'junk', indexed_as: 'live' }),
            ],
          },
        },
      }),
    )
    renderAccount()
    const list = await folderList()

    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter folders' }), 'proj')
    await userEvent.click(screen.getByRole('button', { name: 'Index every folder of work shown' }))
    await waitFor(() => {
      expect(within(list).getByRole('checkbox', { name: 'Projects' })).toBeChecked()
    })
    expect(bodiesTo(fetchMock, FOLDERS_PATH)).toEqual([
      { folder: 'Projects', enabled: true },
      { folder: 'Projects/Alpha', enabled: true },
    ])

    await userEvent.clear(screen.getByRole('searchbox', { name: 'Filter folders' }))
    await userEvent.click(screen.getByRole('button', { name: 'Index no folder of work shown' }))
    expect(screen.getByText('Stop indexing 3 folders of work? Their indexed mail is dropped.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Stop indexing' }))
    await waitFor(() => {
      expect(within(list).getByRole('checkbox', { name: 'INBOX' })).not.toBeChecked()
    })
    expect(within(list).getByRole('checkbox', { name: 'Projects/Alpha' })).not.toBeChecked()
    expect(bodiesTo(fetchMock, FOLDERS_PATH)).toHaveLength(5)
    expect(screen.getByRole('button', { name: 'Index no folder of work shown' })).toBeDisabled()
  })

  it('asks before switching more than one folder off, and switches none when cancelled', async () => {
    const fetchMock = stubMailApi(
      state({
        index: {
          [WORK]: {
            folders: [
              indexFolder('INBOX', { role: 'inbox', enabled: true, state: 'ready', indexed: 1, unread: 0 }),
              indexFolder('Projects', { enabled: true, state: 'ready', indexed: 1, unread: 0 }),
            ],
          },
        },
      }),
    )
    renderAccount()
    const list = await folderList()

    await userEvent.click(screen.getByRole('button', { name: 'Index no folder of work shown' }))
    expect(screen.getByText('Stop indexing 2 folders of work? Their indexed mail is dropped.')).toBeInTheDocument()
    expect(within(list).getByRole('checkbox', { name: 'INBOX' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByText(/Stop indexing 2 folders/)).not.toBeInTheDocument()
    expect(within(list).getByRole('checkbox', { name: 'INBOX' })).toBeChecked()
    expect(within(list).getByRole('checkbox', { name: 'INBOX' })).toBeEnabled()
    expect(bodiesTo(fetchMock, FOLDERS_PATH)).toEqual([])
  })

  it('stops a batch at the first folder refused, keeping those switched before it', async () => {
    const fetchMock = stubMailApi(
      state({
        index: {
          [WORK]: {
            folders: [indexFolder('Projects'), indexFolder('Projects/Alpha'), indexFolder('Projects/Beta')],
          },
        },
      }),
    )
    const real = fetchMock.getMockImplementation()
    if (real === undefined) {
      throw new Error('stubMailApi gave no implementation')
    }
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT' && typeof init.body === 'string' && init.body.includes('"Projects/Alpha"')) {
        const { body } = refusal(404, 'mailbox_missing')
        return Promise.resolve(new Response(JSON.stringify(body), { status: 404, headers: { 'Content-Type': 'application/json' } }))
      }
      return real(input, init) as Promise<Response>
    })
    renderAccount()
    const list = await folderList()

    await userEvent.click(within(list).getByRole('checkbox', { name: 'Projects' }))
    expect(await within(indexRow()).findByRole('alert')).toBeInTheDocument()
    await waitFor(() => {
      expect(within(list).getByRole('checkbox', { name: 'Projects' })).toBeEnabled()
    })
    expect(bodiesTo(fetchMock, FOLDERS_PATH)).toEqual([
      { folder: 'Projects', enabled: true },
      { folder: 'Projects/Alpha', enabled: true },
    ])
    expect(within(list).getByRole('checkbox', { name: 'Projects' })).toBePartiallyChecked()
    expect(within(list).getByRole('checkbox', { name: 'Projects/Alpha' })).not.toBeChecked()
    expect(within(list).getByRole('checkbox', { name: 'Projects/Beta' })).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Index every folder of work shown' })).toBeEnabled()
    expect(within(indexRow()).queryByRole('status')).not.toBeInTheDocument()
  })

  it('keeps a folder the user cannot switch disabled, with switchable folders under it', async () => {
    stubMailApi(
      state({
        index: {
          [WORK]: {
            folders: [indexFolder('Junk', { role: 'junk', indexed_as: 'live' }), indexFolder('Junk/Old')],
          },
        },
      }),
    )
    renderAccount()
    const list = await folderList()
    const junk = within(list).getByRole('checkbox', { name: 'Junk' })
    expect(junk).toBeDisabled()
    expect(junk).not.toBeChecked()
    expect(junk).toHaveAccessibleDescription('Always read from the server')
    expect(within(list).getByRole('checkbox', { name: 'Junk/Old' })).toBeEnabled()
  })

  it('saves the age limit on the accounts\' page, and each account says the one in force under the cap', async () => {
    const fetchMock = stubMailApi(state({ indexMaxAgeCap: 365 }))
    renderAccounts()
    const field = await screen.findByRole('spinbutton', { name: 'Days of mail to index' })
    await userEvent.type(field, '30')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.')
    expect(bodiesTo(fetchMock, '/api/v1/auth/me/index-max-age')).toEqual([{ index_max_age_days: 30 }])
  })

  it("says on an account's row how far back the index goes under the server's cap", async () => {
    stubMailApi(state({ indexMaxAgeCap: 365 }))
    renderAccount()
    expect(
      await screen.findByText(/Messages from the last 365 days are indexed. This server indexes at most 365 days./),
    ).toBeInTheDocument()
  })

  it('says when the age limit could not be saved', async () => {
    stubMailApi(state({ refuse: { 'PUT /api/v1/auth/me/index-max-age': refusal(422, 'invalid_argument') } }))
    renderAccounts()
    const field = await screen.findByRole('spinbutton', { name: 'Days of mail to index' })
    await userEvent.type(field, '30')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('clears the age limit when the field is left empty', async () => {
    const fetchMock = stubMailApi(state({ indexMaxAgeDays: 90 }))
    renderAccounts({ ...ALICE, index_max_age_days: 90 })
    const field = await screen.findByRole('spinbutton', { name: 'Days of mail to index' })
    expect(field).toHaveValue(90)
    await userEvent.clear(field)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.')
    expect(bodiesTo(fetchMock, '/api/v1/auth/me/index-max-age')).toEqual([{ index_max_age_days: null }])
  })

  it("shows each account's own folders on its page, with no account to pick", async () => {
    stubMailApi(state({ accounts: [WORK, HOME], index: { ...state().index, [HOME]: { folders: [indexFolder('Archive/2025', { enabled: true, total: 5 })] } } }))
    renderAccount()
    const list = await folderList()
    expect(within(list).getByRole('checkbox', { name: 'Archive' })).toBeInTheDocument()
    expect(within(list).queryByRole('checkbox', { name: /2025/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /^Account for/ })).not.toBeInTheDocument()
  })

  it('opens the folders over the page from their count, with the keyboard', async () => {
    stubMailApi(state())
    renderAccount()
    const row = await screen.findByRole('region', { name: 'Indexed folders' })
    const fold = await within(row).findByRole('button', { name: '4 folders' })
    expect(within(row).getByText('Indexed: 3 of 4 folders')).toBeInTheDocument()
    expect(fold).toHaveAttribute('aria-expanded', 'false')
    expect(fold).toHaveAttribute('aria-haspopup', 'dialog')
    expect(screen.queryByRole('list', { name: 'Folders of work' })).not.toBeInTheDocument()

    fold.focus()
    await userEvent.keyboard('{Enter}')
    // A modal over the page, which would otherwise grow as tall as the list.
    const dialog = screen.getByRole('dialog', { name: 'Indexed folders of work' })
    expect(within(dialog).getByRole('list', { name: 'Folders of work' })).toBeInTheDocument()
    expect(fold).toHaveAttribute('aria-expanded', 'true')

    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }))
    expect(fold).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(fold).toHaveFocus()
  })

  it('shows the defaults: no age limit, every folder but Junk', async () => {
    stubMailApi(state())
    renderAccount()
    // On the row, under the count of folders indexed it is the default of.
    const folders = await screen.findByText(/^Default: every folder but Junk/)
    expect(await within(indexRow()).findByText('Indexed: 3 of 4 folders')).toBeInTheDocument()
    expect(indexRow()).toContainElement(folders)
  })

  it('shows no age limit of its own as the default', async () => {
    stubMailApi(state())
    renderAccounts()
    const field = await screen.findByRole('spinbutton', { name: 'Days of mail to index' })
    await waitFor(() => {
      expect(field).toHaveAttribute('placeholder', 'No limit')
    })
    expect(field).toHaveAccessibleDescription(/Default: no limit$/)
  })

  it("names the server's cap as the default where it has one", async () => {
    stubMailApi(state({ indexMaxAgeCap: 365 }))
    renderAccounts()
    const field = await screen.findByRole('spinbutton', { name: 'Days of mail to index' })
    await waitFor(() => {
      expect(field).toHaveAttribute('placeholder', "The server's cap: 365 days")
    })
    expect(field).toHaveAccessibleDescription(/Default: none of your own: the server's cap of 365 days$/)
  })
})
