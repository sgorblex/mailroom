import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MAX_VIEW_FOLDERS, type SavedView } from '@/api/mail.ts'
import { FakeEventSource, stubEventSource } from '@/test/fake-event-source.ts'
import { bodiesTo, HOME, messageItem, queriesTo, stubMailApi, WORK, type FakeMailState } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

const LISTS: SavedView = { id: 4, name: 'Lists', sources: [{ account_id: WORK, folder: 'Lists' }], query: null, subfolders: false, position: 0 }
const UNREAD: SavedView = { id: 5, name: 'Unread from Ada', sources: null, query: 'from:ada is:unread', subfolders: false, position: 1 }

function state(fields: Partial<FakeMailState> = {}): FakeMailState {
  return {
    accounts: [WORK, HOME],
    folders: {
      [WORK]: [
        { path: 'INBOX', role: 'inbox', unread: 1, total: 1 },
        { path: 'Lists', role: null, unread: 4, total: 4 },
      ],
      [HOME]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 1 }],
    },
    messages: {
      '1/INBOX': [messageItem(WORK, 'INBOX', 3, { subject: 'From work' })],
      '1/Lists': [messageItem(WORK, 'Lists', 1, { subject: 'A list post' })],
      '2/INBOX': [messageItem(HOME, 'INBOX', 2, { subject: 'From home' })],
    },
    views: {},
    savedViews: [{ ...LISTS }, { ...UNREAD }],
    ...fields,
  }
}

const views = (): HTMLElement => screen.getByRole('list', { name: 'Views' })
const viewNames = (): string[] => within(views()).getAllByRole('link').map((link) => link.textContent)

async function openMenu(name: string): Promise<HTMLElement> {
  await userEvent.click(await within(views()).findByRole('button', { name: `Actions for ${name}` }))
  return screen.getByRole('menu')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the views in the sidebar', () => {
  it("list All inboxes and the saved views in order, with the unread count of every account's folders", async () => {
    const listed = state()
    listed.folders[HOME] = [{ path: 'INBOX', role: 'inbox', unread: 3, total: 3 }]
    stubMailApi(listed)
    renderMailApp('/mail')

    await screen.findByRole('list', { name: 'Messages' })
    // HOME's folders are listed for the counts though HOME is not open: All inboxes counts both.
    await waitFor(() => {
      expect(viewNames()).toEqual(['All inboxes4', 'Lists4', 'Unread from Ada'])
    })
    expect(within(views()).getByRole('link', { name: 'All inboxes, 4 unread' })).toBeInTheDocument()
    expect(within(views()).getByRole('link', { name: 'Lists, 4 unread' })).toBeInTheDocument()
  })

  it("open a view's list across accounts, with its rows' accounts, the folder no longer current", async () => {
    const listed = state()
    listed.folders[WORK]?.push({ path: 'Archive', role: 'archive', unread: 0, total: 0 })
    const fetchMock = stubMailApi(listed)
    renderMailApp('/mail')

    await screen.findByRole('list', { name: 'Messages' })
    await userEvent.click(within(views()).getByRole('link', { name: /^All inboxes/ }))

    const list = await screen.findByRole('list', { name: 'Messages' })
    await within(list).findByRole('link', { name: /From home/ })
    expect(within(list).getAllByRole('listitem').map((row) => /From (work|home)/.exec(row.textContent)?.[0])).toEqual(['From work', 'From home'])
    expect(within(list).getAllByText('home').length).toBeGreaterThan(0)
    expect(queriesTo(fetchMock, '/api/v1/mail/views/all_inboxes/messages')).toHaveLength(1)
    // Named with HOME's unread count too once its rows have its folders read.
    expect(within(views()).getByRole('link', { name: /^All inboxes/ })).toHaveAttribute('aria-current', 'page')
    const folders = screen.getByRole('tree', { name: 'Folders of work' })
    expect(within(folders).getByRole('treeitem', { name: /Inbox/ })).not.toHaveAttribute('aria-current')

    // The row's actions act on it as anywhere else.
    const home = within(list).getByRole('link', { name: /From home/ }).closest('li')
    expect(home).not.toBeNull()
    await userEvent.click(within(home as HTMLElement).getByRole('button', { name: 'Star' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/messages/flag')).toEqual([{ refs: ['ref-2-INBOX-2'], flagged: true }])
    })
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select From work' }))
    expect(within(list).getByRole('checkbox', { name: 'Select From work' })).toBeChecked()
    // Acted on from INBOX, where a Gmail row (listed from All Mail) is then archived.
    await userEvent.keyboard('e')
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/messages/archive')).toEqual([{ refs: ['ref-1-INBOX-3'], source_folder: 'INBOX' }])
    })
  })

  it('act on each Gmail row of a view of different folders in the folder it was listed under', async () => {
    const ALL_MAIL = '[Gmail]/All Mail'
    const mixed: SavedView = {
      id: 6,
      name: 'Mixed',
      sources: [
        { account_id: WORK, folder: 'INBOX' },
        { account_id: WORK, folder: 'Work' },
      ],
      query: null,
      subfolders: false,
      position: 2,
    }
    const fetchMock = stubMailApi(
      state({
        savedViews: [mixed],
        viewPages: {
          '6': {
            messages: [
              messageItem(WORK, ALL_MAIL, 8, { subject: 'Labelled Work', listed_folder: 'Work' }),
              messageItem(WORK, ALL_MAIL, 7, { subject: 'In the inbox', listed_folder: 'INBOX' }),
            ],
            next_cursor: null,
            failures: [],
            not_indexed: [],
          },
        },
      }),
    )
    renderMailApp('/mail?view=6')

    const list = await screen.findByRole('list', { name: 'Messages' })
    // Each row names the folder it was listed under, as the sidebar names it, not All Mail.
    const inInbox = await within(list).findByRole('link', { name: /In the inbox/ })
    await waitFor(() => {
      expect(inInbox).toHaveTextContent('work·Inbox')
    })
    expect(within(list).getByRole('link', { name: /Labelled Work/ })).toHaveTextContent('work·Work')
    expect(list).not.toHaveTextContent(ALL_MAIL)
    await userEvent.click(await within(list).findByRole('checkbox', { name: 'Select Labelled Work' }))
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select In the inbox' }))
    await userEvent.keyboard('#')
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/messages/trash')).toEqual([
        {
          refs: [`ref-1-${ALL_MAIL}-8`, `ref-1-${ALL_MAIL}-7`],
          source_folders: { [`ref-1-${ALL_MAIL}-8`]: 'Work', [`ref-1-${ALL_MAIL}-7`]: 'INBOX' },
        },
      ])
    })
  })

  it('name the folders a view leaves out, not indexed yet', async () => {
    stubMailApi(
      state({
        viewPages: {
          '4': { messages: [], next_cursor: null, failures: [], not_indexed: [{ account_id: WORK, folder: 'Lists' }, { account_id: HOME, folder: '*' }] },
        },
      }),
    )
    renderMailApp('/mail?view=4')

    expect(await screen.findByText('Left out, as they are not indexed yet: work: Lists; home: every folder.')).toBeInTheDocument()
    expect(screen.getByText('No messages in this view.')).toBeInTheDocument()
  })

  it('read the list again when one of its folders changes', async () => {
    stubEventSource()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail?view=4')

    await screen.findByRole('link', { name: /A list post/ })
    const source = await waitFor(() => {
      const current = FakeEventSource.current()
      if (current === undefined) {
        throw new Error('no stream open')
      }
      return current
    })
    act(() => {
      source.open()
      source.send('folder_changed', { account: HOME, folder: 'INBOX', unread: 1, total: 2 })
    })
    act(() => {
      source.send('folder_changed', { account: WORK, folder: 'Lists', unread: 5, total: 5 })
    })
    await waitFor(() => {
      expect(queriesTo(fetchMock, '/api/v1/mail/views/4/messages')).toHaveLength(2)
    })
  })

  it('rename, reorder and delete a view, leaving it when it is shown', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail?view=4')

    await screen.findByRole('link', { name: /A list post/ })
    // A search is renamed alone; a view of folders is edited, its name with its folders.
    await userEvent.click(within(await openMenu('Unread from Ada')).getByRole('menuitem', { name: 'Rename…' }))
    const renaming = screen.getByRole('dialog', { name: 'Rename “Unread from Ada”' })
    expect(within(renaming).queryByRole('group', { name: 'Folders' })).not.toBeInTheDocument()
    await userEvent.click(within(renaming).getByRole('button', { name: 'Cancel' }))
    await userEvent.click(within(await openMenu('Lists')).getByRole('menuitem', { name: 'Edit…' }))
    let dialog = screen.getByRole('dialog', { name: 'Edit “Lists”' })
    const name = within(dialog).getByRole('textbox', { name: 'Name' })
    await userEvent.clear(name)
    await userEvent.type(name, 'Unread from Ada')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('You already have a view with that name.')
    await userEvent.clear(name)
    await userEvent.type(name, '  Mailing lists ')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(viewNames()).toEqual(['All inboxes1', 'Mailing lists4', 'Unread from Ada'])
    })
    expect(bodiesTo(fetchMock, '/api/v1/mail/views/4').at(-1)).toEqual({ name: 'Mailing lists' })

    await userEvent.click(within(await openMenu('Mailing lists')).getByRole('menuitem', { name: 'Move down' }))
    await waitFor(() => {
      expect(viewNames()).toEqual(['All inboxes1', 'Unread from Ada', 'Mailing lists4'])
    })
    expect(bodiesTo(fetchMock, '/api/v1/mail/views/order')).toEqual([{ view_ids: [5, 4] }])
    const menu = await openMenu('Mailing lists')
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Edit…', 'Move up', 'Delete…'])

    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Delete…' }))
    dialog = screen.getByRole('dialog', { name: 'Delete the view “Mailing lists”' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => {
      expect(viewNames()).toEqual(['All inboxes1', 'Unread from Ada'])
    })
    expect(await screen.findByRole('link', { name: /From work/ })).toBeInTheDocument()
  })

  it('say a move that failed, keeping the order', async () => {
    stubMailApi(state({ refuse: { 'PUT /api/v1/mail/views/order': { status: 500, body: { detail: 'Internal Server Error' } } } }))
    renderMailApp('/mail?view=4')

    await screen.findByRole('link', { name: /A list post/ })
    await userEvent.click(within(await openMenu('Lists')).getByRole('menuitem', { name: 'Move down' }))
    expect(await screen.findByText('Could not change the view.')).toBeInTheDocument()
    expect(viewNames()).toEqual(['All inboxes1', 'Lists4', 'Unread from Ada'])
  })

  it('say a view opened from the URL is gone', async () => {
    stubMailApi(state())
    renderMailApp('/mail?view=99')

    expect(await screen.findByText('This view no longer exists, or names an account that is gone.')).toBeInTheDocument()
  })
})

describe('a view of folders', () => {
  const folderBox = (dialog: HTMLElement, account: string, name: string): HTMLElement =>
    within(within(dialog).getByRole('group', { name: account })).getByRole('checkbox', { name })

  it('is made from folders of several accounts, named, and opened', async () => {
    const fetchMock = stubMailApi(state({ savedViews: [] }))
    renderMailApp('/mail')

    await screen.findByRole('list', { name: 'Messages' })
    await userEvent.click(screen.getByRole('button', { name: 'New view' }))
    const dialog = screen.getByRole('dialog', { name: 'New view' })
    const save = within(dialog).getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()
    expect(within(dialog).getByText('Choose at least one folder.')).toBeInTheDocument()
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Mine')
    await userEvent.click(await waitFor(() => folderBox(dialog, 'work', 'Lists')))
    await userEvent.click(await waitFor(() => folderBox(dialog, 'home', 'Inbox')))
    expect(within(dialog).getByText('2 folders chosen.')).toBeInTheDocument()
    await userEvent.click(save)

    await waitFor(() => {
      expect(within(views()).getByRole('link', { name: /^Mine/ })).toHaveAttribute('aria-current', 'page')
    })
    expect(bodiesTo(fetchMock, '/api/v1/mail/views').filter(Boolean)).toEqual([
      {
        name: 'Mine',
        sources: [
          { account_id: WORK, folder: 'Lists' },
          { account_id: HOME, folder: 'INBOX' },
        ],
      },
    ])
    const list = await screen.findByRole('list', { name: 'Messages' })
    await within(list).findByRole('link', { name: /From home/ })
    expect(within(list).getByRole('link', { name: /A list post/ })).toBeInTheDocument()
  })

  it('is edited, its name and its folders, its list read again', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail?view=4')

    await screen.findByRole('link', { name: /A list post/ })
    await userEvent.click(within(await openMenu('Lists')).getByRole('menuitem', { name: 'Edit…' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit “Lists”' })
    const lists = await waitFor(() => folderBox(dialog, 'work', 'Lists'))
    expect(lists).toBeChecked()
    await userEvent.click(lists)
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled()
    await userEvent.click(folderBox(dialog, 'work', 'Inbox'))
    const name = within(dialog).getByRole('textbox', { name: 'Name' })
    await userEvent.clear(name)
    await userEvent.type(name, 'Work')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/views/4')).toEqual([{ name: 'Work', sources: [{ account_id: WORK, folder: 'INBOX' }] }])
    })
    expect(await screen.findByText('Saved the view “Work”.')).toBeInTheDocument()
    const list = await screen.findByRole('list', { name: 'Messages' })
    await within(list).findByRole('link', { name: /From work/ })
    expect(within(list).queryByRole('link', { name: /A list post/ })).not.toBeInTheDocument()
  })

  it('edited to fewer folders, lists none of the rows of those it lost', async () => {
    const both = state({
      savedViews: [
        {
          ...LISTS,
          sources: [
            { account_id: WORK, folder: 'INBOX' },
            { account_id: WORK, folder: 'Lists' },
          ],
        },
      ],
    })
    both.messages['1/INBOX'] = [messageItem(WORK, 'INBOX', 3, { subject: 'From work', date: '2026-11-20T10:00:00Z' })]
    both.messages['1/Lists'] = [messageItem(WORK, 'Lists', 1, { subject: 'A list post', date: '2026-11-19T10:00:00Z' })]
    stubMailApi(both)
    renderMailApp('/mail?view=4')

    let list = await screen.findByRole('list', { name: 'Messages' })
    await within(list).findByRole('link', { name: /A list post/ })
    expect(within(list).getAllByRole('link').map((link) => link.textContent)).toEqual([
      expect.stringContaining('From work'),
      expect.stringContaining('A list post'),
    ])
    await userEvent.click(within(await openMenu('Lists')).getByRole('menuitem', { name: 'Edit…' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit “Lists”' })
    await userEvent.click(await waitFor(() => folderBox(dialog, 'work', 'Lists')))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    list = await screen.findByRole('list', { name: 'Messages' })
    await within(list).findByRole('link', { name: /From work/ })
    await waitFor(() => {
      expect(within(list).queryByRole('link', { name: /A list post/ })).not.toBeInTheDocument()
    })
  })

  it(`holds ${String(MAX_VIEW_FOLDERS)} folders at most`, async () => {
    const paths = Array.from({ length: MAX_VIEW_FOLDERS + 1 }, (_, at) => `F${String(at)}`)
    const listed = state({
      savedViews: [{ ...LISTS, sources: paths.slice(0, MAX_VIEW_FOLDERS).map((folder) => ({ account_id: WORK, folder })) }],
    })
    listed.folders[WORK]?.push(...paths.map((path) => ({ path, role: null, unread: 0, total: 0 })))
    stubMailApi(listed)
    renderMailApp('/mail')

    await screen.findByRole('list', { name: 'Messages' })
    await userEvent.click(within(await openMenu('Lists')).getByRole('menuitem', { name: 'Edit…' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit “Lists”' })
    const last = await waitFor(() => folderBox(dialog, 'work', `F${String(MAX_VIEW_FOLDERS)}`))
    expect(last).toBeDisabled()
    expect(within(dialog).getByText('A view holds at most 100 folders: uncheck one to choose another.')).toBeInTheDocument()
    await userEvent.click(folderBox(dialog, 'work', 'F0'))
    expect(last).toBeEnabled()
    expect(within(dialog).getByText('99 folders chosen.')).toBeInTheDocument()
    await userEvent.click(last)
    expect(folderBox(dialog, 'work', 'F0')).toBeDisabled()
  })

  it('lists a chosen folder the account no longer shows, checked, to be unchecked', async () => {
    const fetchMock = stubMailApi(
      state({
        savedViews: [
          {
            ...LISTS,
            sources: [
              { account_id: WORK, folder: 'Lists' },
              { account_id: WORK, folder: 'Gone' },
            ],
          },
        ],
      }),
    )
    renderMailApp('/mail')

    await screen.findByRole('list', { name: 'Messages' })
    await userEvent.click(within(await openMenu('Lists')).getByRole('menuitem', { name: 'Edit…' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit “Lists”' })
    const gone = await waitFor(() => folderBox(dialog, 'work', 'Gone: not found'))
    expect(gone).toBeChecked()
    expect(within(dialog).getByText('2 folders chosen.')).toBeInTheDocument()
    await userEvent.click(gone)
    expect(within(dialog).queryByRole('checkbox', { name: 'Gone: not found' })).not.toBeInTheDocument()
    expect(within(dialog).getByText('1 folder chosen.')).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/views/4')).toEqual([{ sources: [{ account_id: WORK, folder: 'Lists' }] }])
    })
  })

  it('saved unchanged sends nothing', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail?view=4')

    await screen.findByRole('link', { name: /A list post/ })
    await userEvent.click(within(await openMenu('Lists')).getByRole('menuitem', { name: 'Edit…' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit “Lists”' })
    await waitFor(() => folderBox(dialog, 'work', 'Lists'))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    expect(bodiesTo(fetchMock, '/api/v1/mail/views/4')).toEqual([])
  })

  it.each([
    ['invalid_argument', 400, 'The view cannot be saved as it is: check its name and folders.'],
    ['account_not_found', 404, 'An account of this view was removed.'],
  ])('says a change refused with %s', async (code, status, text) => {
    stubMailApi(state({ refuse: { 'PATCH /api/v1/mail/views/4': { status, body: { detail: { code, message: 'x' } } } } }))
    renderMailApp('/mail?view=4')

    await screen.findByRole('link', { name: /A list post/ })
    await userEvent.click(within(await openMenu('Lists')).getByRole('menuitem', { name: 'Edit…' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit “Lists”' })
    await userEvent.click(await waitFor(() => folderBox(dialog, 'work', 'Inbox')))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(text)
  })

  it('left with no folders says so, and is given others from there', async () => {
    const fetchMock = stubMailApi(state({ savedViews: [{ ...LISTS, sources: [] }] }))
    renderMailApp('/mail?view=4')

    expect(await screen.findByText(/This view has no folders left/)).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Messages' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Edit view' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit “Lists”' })
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled()
    await userEvent.click(await waitFor(() => folderBox(dialog, 'work', 'Lists')))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/views/4')).toEqual([{ sources: [{ account_id: WORK, folder: 'Lists' }] }])
    })
    expect(await screen.findByRole('link', { name: /A list post/ })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe("a view's unread count", () => {
  it('counts a Gmail message under two of its labels once, as the server counts them', async () => {
    const gmail: SavedView = {
      id: 7,
      name: 'Labels',
      sources: [
        { account_id: WORK, folder: 'INBOX' },
        { account_id: WORK, folder: 'Work' },
      ],
      query: null,
      subfolders: false,
      position: 0,
    }
    const listed = state({ savedViews: [gmail], foldersUnread: { [WORK]: 2 } })
    listed.folders[WORK] = [
      { path: 'INBOX', role: 'inbox', unread: 1, total: 1 },
      { path: '[Gmail]/All Mail', role: 'all', unread: 3, total: 3 },
      { path: 'Work', role: null, unread: 2, total: 2 },
    ]
    const fetchMock = stubMailApi(listed)
    renderMailApp('/mail')

    await screen.findByRole('list', { name: 'Messages' })
    expect(await within(views()).findByRole('link', { name: 'Labels, 2 unread' })).toBeInTheDocument()
    expect(queriesTo(fetchMock, '/api/v1/mail/accounts/1/folders/unread').map((query) => query.getAll('folder'))).toEqual([['INBOX', 'Work']])
  })
})

describe('the quick filters in a view', () => {
  it('narrow its list as the server reads it, kept until another list is opened', async () => {
    const listed = state()
    listed.messages['1/Lists'] = [
      messageItem(WORK, 'Lists', 2, { subject: 'Unread post', flags: { seen: false, flagged: false, answered: false, forwarded: false, draft: false, handled: false } }),
      messageItem(WORK, 'Lists', 1, { subject: 'A list post' }),
    ]
    const fetchMock = stubMailApi(listed)
    renderMailApp('/mail?view=4')

    const list = await screen.findByRole('list', { name: 'Messages' })
    await within(list).findByRole('link', { name: /A list post/ })
    await userEvent.click(within(screen.getByRole('group', { name: 'Show only' })).getByRole('button', { name: 'Unread' }))

    await waitFor(() => {
      expect(within(screen.getByRole('list', { name: 'Messages' })).queryByRole('link', { name: /A list post/ })).not.toBeInTheDocument()
    })
    expect(within(screen.getByRole('list', { name: 'Messages' })).getByRole('link', { name: /Unread post/ })).toBeInTheDocument()
    expect(queriesTo(fetchMock, '/api/v1/mail/views/4/messages').map((query) => query.get('unread'))).toEqual([null, 'true'])
  })
})

describe('Save as view', () => {
  it("keeps a search of a folder with its subfolders so", async () => {
    const listed = state({ savedViews: [] })
    listed.folders[WORK]?.push({ path: 'Lists/Deep', role: null, unread: 0, total: 0 })
    const fetchMock = stubMailApi(listed)
    renderMailApp(`/mail?account=1&folder=Lists&sub=true&q=${encodeURIComponent(JSON.stringify({ account: '1', folder: 'Lists', from: 'ada' }))}`)

    await userEvent.click(await screen.findByRole('button', { name: 'Save as view' }))
    const dialog = screen.getByRole('dialog', { name: 'Save this search as a view' })
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Ada in lists')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/views').filter(Boolean)).toEqual([
        { name: 'Ada in lists', query: 'from:ada in:Lists account:1', subfolders: true },
      ])
    })
  })

  it('keeps the search shown as a view, named, and opens it', async () => {
    const fetchMock = stubMailApi(
      state({ savedViews: [], searchResult: { messages: [messageItem(WORK, 'INBOX', 3, { subject: 'From Ada' })], next_cursor: null, failures: [] } }),
    )
    renderMailApp(`/mail?q=${encodeURIComponent(JSON.stringify({ account: '1', folder: 'INBOX', from: 'ada' }))}`)

    await screen.findByRole('list', { name: 'Search results' })
    await userEvent.click(screen.getByRole('button', { name: 'Save as view' }))
    const dialog = screen.getByRole('dialog', { name: 'Save this search as a view' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(within(dialog).getByText('Give the view a name.')).toBeInTheDocument()
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Ada')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(within(views()).getByRole('link', { name: 'Ada' })).toHaveAttribute('aria-current', 'page')
    })
    expect(bodiesTo(fetchMock, '/api/v1/mail/views').filter(Boolean)).toEqual([{ name: 'Ada', query: 'from:ada in:INBOX account:1' }])
    expect(screen.getByRole('searchbox', { name: 'Search terms' })).toHaveValue('from:ada')
  })

  it('keeps the quick filters on as terms of the line saved', async () => {
    const fetchMock = stubMailApi(state({ savedViews: [] }))
    renderMailApp(`/mail?q=${encodeURIComponent(JSON.stringify({ account: '1', folder: 'INBOX', from: 'ada' }))}&only=%5B%22unread%22%5D`)

    await screen.findByText('No message matches.')
    await userEvent.click(screen.getByRole('button', { name: 'Save as view' }))
    const dialog = screen.getByRole('dialog', { name: 'Save this search as a view' })
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Unread from Ada')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/views').filter(Boolean)).toEqual([
        { name: 'Unread from Ada', query: 'from:ada is:unread in:INBOX account:1' },
      ])
    })
  })

  it('says a name already taken, keeping the dialog open', async () => {
    stubMailApi(state())
    renderMailApp(`/mail?q=${encodeURIComponent(JSON.stringify({ account: '1', folder: 'INBOX', from: 'ada' }))}`)

    await userEvent.click(await screen.findByRole('button', { name: 'Save as view' }))
    const dialog = screen.getByRole('dialog', { name: 'Save this search as a view' })
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Lists')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('You already have a view with that name.')
    expect(screen.getByRole('dialog', { name: 'Save this search as a view' })).toBeInTheDocument()
  })

  it('is not offered for a search of words, which the index cannot answer', async () => {
    stubMailApi(state())
    renderMailApp(`/mail?q=${encodeURIComponent(JSON.stringify({ account: '1', text: 'invoice' }))}`)

    const button = await screen.findByRole('button', { name: 'Save as view' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(button)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
