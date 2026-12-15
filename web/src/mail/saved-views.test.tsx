import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { UserJson } from '@/api/auth.ts'
import { MAX_VIEW_FOLDERS, type SavedView } from '@/api/mail.ts'
import { FakeEventSource, stubEventSource } from '@/test/fake-event-source.ts'
import { bodiesTo, HOME, messageItem, queriesTo, stubMailApi, WORK, type FakeMailState } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

const LISTS: SavedView = { id: 4, name: 'Lists', sources: [{ account_id: WORK, folder: 'Lists' }], query: null, subfolders: false, position: 0 }
const UNREAD: SavedView = { id: 5, name: 'Unread from Ada', sources: null, query: 'from:ada is:unread', subfolders: false, position: 1 }
const FLAGGED_LISTS: SavedView = { id: 6, name: 'Starred lists', sources: [{ account_id: WORK, folder: 'Lists' }], query: 'is:flagged', subfolders: false, position: 2 }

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

  it.each([
    ['All inboxes', 'all_inboxes'],
    ['a saved view', '6'],
  ])('keep a trashed Gmail row listed under Inbox hidden in %s', async (_, key) => {
    const ALL_MAIL = '[Gmail]/All Mail'
    const inbox: SavedView = { id: 6, name: 'Inbox', sources: [{ account_id: WORK, folder: 'INBOX' }], query: null, subfolders: false, position: 2 }
    // The server acts on the message's copy in the folder the row was listed under, and answers
    // for that folder, not All Mail; its index lists the message until it has caught up: here, always.
    const answered = {
      results: [{ account: WORK, folder: 'INBOX', ok: true, count: 1, new_refs: [], destination_account: null, junk: null, flags: [], error: null }],
    }
    stubMailApi(
      state({
        savedViews: [inbox],
        viewPages: {
          [key]: {
            messages: [
              messageItem(WORK, ALL_MAIL, 8, { subject: 'Kept', listed_folder: 'INBOX' }),
              messageItem(WORK, ALL_MAIL, 7, { subject: 'Trashed', listed_folder: 'INBOX' }),
            ],
            next_cursor: null,
            failures: [],
            not_indexed: [],
          },
        },
        refuse: { 'POST /api/v1/mail/messages/trash': { status: 200, body: answered } },
      }),
    )
    renderMailApp(`/mail?view=${key}`)

    const list = await screen.findByRole('list', { name: 'Messages' })
    await userEvent.click(await within(list).findByRole('checkbox', { name: 'Select Trashed' }))
    await userEvent.keyboard('#')
    await waitFor(() => {
      expect(document.getElementById('toast-status')).toHaveTextContent('Moved 1 message to Trash.')
    })
    expect(within(list).queryByRole('link', { name: /Trashed/ })).not.toBeInTheDocument()
    expect(within(list).getByRole('link', { name: /Kept/ })).toBeInTheDocument()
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
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Edit…', 'Default quick view…', 'Move up', 'Delete…'])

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

  it("lists Gmail's system folders at the top level, by role, chosen by their real path", async () => {
    const listed = state({ savedViews: [] })
    listed.folders[HOME] = [
      { path: 'INBOX', role: 'inbox', unread: 0, total: 1 },
      { path: '[Gmail]', role: null, unread: 0, total: 0, selectable: false },
      { path: '[Gmail]/Tutti i messaggi', role: 'all', unread: 0, total: 1 },
      { path: '[Gmail]/Posta inviata', role: 'sent', unread: 0, total: 1 },
      { path: '[Gmail]/Mine', role: null, unread: 0, total: 1 },
    ]
    const fetchMock = stubMailApi(listed)
    renderMailApp('/mail')

    await screen.findByRole('list', { name: 'Messages' })
    await userEvent.click(screen.getByRole('button', { name: 'New view' }))
    const dialog = screen.getByRole('dialog', { name: 'New view' })
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Sent')
    const home = await within(dialog).findByRole('group', { name: 'home' })
    await waitFor(() => {
      expect(within(home).getAllByRole('checkbox').map((box) => box.closest('label')?.textContent)).toEqual(['Inbox', 'Sent', 'All mail', 'Mine'])
    })
    expect(within(home).queryByText('[Gmail]')).not.toBeInTheDocument()
    await userEvent.click(folderBox(dialog, 'home', 'Sent'))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/views').filter(Boolean)).toEqual([
        { name: 'Sent', sources: [{ account_id: HOME, folder: '[Gmail]/Posta inviata' }] },
      ])
    })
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

  it('keeping a search in them, counts nothing and is edited keeping its search, or without it once cleared', async () => {
    const fetchMock = stubMailApi(state({ savedViews: [{ ...LISTS }, { ...UNREAD }, { ...FLAGGED_LISTS }] }))
    renderMailApp('/mail?view=6')

    expect(await screen.findByText('No messages in this view.')).toBeInTheDocument()
    // Its folders' unread counts would count what its search leaves out.
    await waitFor(() => {
      expect(viewNames()).toEqual(['All inboxes1', 'Lists4', 'Unread from Ada', 'Starred lists'])
    })
    await userEvent.click(within(await openMenu('Starred lists')).getByRole('menuitem', { name: 'Edit…' }))
    let dialog = screen.getByRole('dialog', { name: 'Edit “Starred lists”' })
    expect(within(dialog).getByRole('textbox', { name: 'Search in these folders' })).toHaveValue('is:flagged')
    await userEvent.click(await waitFor(() => folderBox(dialog, 'work', 'Inbox')))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    const both = [
      { account_id: WORK, folder: 'Lists' },
      { account_id: WORK, folder: 'INBOX' },
    ]
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/views/6')).toEqual([{ sources: both, query: 'is:flagged' }])
    })

    await userEvent.click(within(await openMenu('Starred lists')).getByRole('menuitem', { name: 'Edit…' }))
    dialog = screen.getByRole('dialog', { name: 'Edit “Starred lists”' })
    await userEvent.clear(within(dialog).getByRole('textbox', { name: 'Search in these folders' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/views/6').at(-1)).toEqual({ sources: both })
    })
  })

  it('is made with a search in its folders', async () => {
    const fetchMock = stubMailApi(state({ savedViews: [] }))
    renderMailApp('/mail')

    await screen.findByRole('list', { name: 'Messages' })
    await userEvent.click(screen.getByRole('button', { name: 'New view' }))
    const dialog = screen.getByRole('dialog', { name: 'New view' })
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Unread lists')
    await userEvent.click(await waitFor(() => folderBox(dialog, 'work', 'Lists')))
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Search in these folders' }), ' is:unread ')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    const lists = [{ account_id: WORK, folder: 'Lists' }]
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/views').filter(Boolean)).toEqual([{ name: 'Unread lists', query: 'is:unread', sources: lists }])
    })
    await waitFor(() => {
      expect(within(views()).getByRole('link', { name: /^Unread lists/ })).toHaveAttribute('aria-current', 'page')
    })
  })

  it('offers a search to a view of folders, empty, and keeps it one of folders left so', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail?view=4')

    await screen.findByRole('link', { name: /A list post/ })
    await userEvent.click(within(await openMenu('Lists')).getByRole('menuitem', { name: 'Edit…' }))
    let dialog = screen.getByRole('dialog', { name: 'Edit “Lists”' })
    expect(within(dialog).getByRole('textbox', { name: 'Search in these folders' })).toHaveValue('')
    await userEvent.click(await waitFor(() => folderBox(dialog, 'work', 'Inbox')))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    const both = [
      { account_id: WORK, folder: 'Lists' },
      { account_id: WORK, folder: 'INBOX' },
    ]
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/views/4')).toEqual([{ sources: both }])
    })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    await userEvent.click(within(await openMenu('Lists')).getByRole('menuitem', { name: 'Edit…' }))
    dialog = screen.getByRole('dialog', { name: 'Edit “Lists”' })
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Search in these folders' }), 'is:flagged')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/views/4').at(-1)).toEqual({ sources: both, query: 'is:flagged' })
    })
  })

  it.each([
    ['in:Archive is:unread', "No in: or account: here: the view's folders say where its search reads."],
    ['board meeting', "Words to search for can't be kept in a view: views read the mail index. Use from:, subject:, is: or has: terms."],
    ['is:nothing', 'is: takes unread, read, flagged, handled.'],
  ])('checks the search %s as typed, on its field, sending nothing', async (line, text) => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail?view=4')

    await screen.findByRole('link', { name: /A list post/ })
    await userEvent.click(within(await openMenu('Lists')).getByRole('menuitem', { name: 'Edit…' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit “Lists”' })
    const search = within(dialog).getByRole('textbox', { name: 'Search in these folders' })
    await userEvent.type(search, line)
    expect(search).not.toHaveAttribute('aria-invalid')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(search).toHaveAttribute('aria-invalid', 'true')
    expect(search).toHaveAccessibleDescription(expect.stringContaining(text))
    expect(search).toHaveFocus()
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    expect(bodiesTo(fetchMock, '/api/v1/mail/views/4')).toEqual([])
    // Mended, the error goes as it is typed.
    await userEvent.clear(search)
    await userEvent.type(search, 'is:unread')
    expect(search).not.toHaveAttribute('aria-invalid')
  })

  it('says a search the server refuses on the search field, not as its name and folders', async () => {
    const refusal = { status: 400, body: { detail: { code: 'invalid_argument', field: 'query', message: 'x' } } }
    stubMailApi(state({ refuse: { 'PATCH /api/v1/mail/views/4': refusal } }))
    renderMailApp('/mail?view=4')

    await screen.findByRole('link', { name: /A list post/ })
    await userEvent.click(within(await openMenu('Lists')).getByRole('menuitem', { name: 'Edit…' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit “Lists”' })
    const search = within(dialog).getByRole('textbox', { name: 'Search in these folders' })
    await userEvent.type(search, 'is:unread')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(search).toHaveAttribute('aria-invalid', 'true')
    })
    expect(search).toHaveAccessibleDescription(expect.stringContaining("The view can't keep this search."))
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    await userEvent.type(search, ' is:flagged')
    expect(search).not.toHaveAttribute('aria-invalid')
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
    expect(screen.getByRole('combobox', { name: 'Search terms' })).toHaveValue('from:ada')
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

describe('the built-in views by role', () => {
  const ALICE: UserJson = { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: false, undo_send_seconds: 10 }

  function withRoles(fields: Partial<FakeMailState> = {}): FakeMailState {
    const base = state(fields)
    base.folders[WORK]?.push({ path: 'Sent', role: 'sent', unread: 2, total: 3 }, { path: 'Junk', role: 'junk', unread: 6, total: 6 })
    base.folders[HOME]?.push({ path: 'Sent Items', role: 'sent', unread: 0, total: 1 })
    base.messages['1/Sent'] = [messageItem(WORK, 'Sent', 9, { subject: 'Sent from work' })]
    base.messages['2/Sent Items'] = [messageItem(HOME, 'Sent Items', 8, { subject: 'Sent from home' })]
    return base
  }

  it('are hidden until shown from the sidebar, then listed after All inboxes without a count or a menu', async () => {
    const fetchMock = stubMailApi(withRoles())
    renderMailApp('/mail', { user: ALICE })

    await screen.findByRole('list', { name: 'Messages' })
    await waitFor(() => {
      expect(viewNames()).toEqual(['All inboxes1', 'Lists4', 'Unread from Ada'])
    })
    const eye = screen.getByRole('button', { name: 'Show in sidebar' })
    expect(eye).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(eye)
    expect(eye).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu', { name: 'Show in sidebar' })
    expect(within(menu).getByRole('menuitemcheckbox', { name: 'All inboxes' })).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(within(menu).getByRole('menuitemcheckbox', { name: 'All sent' }))

    await waitFor(() => {
      expect(viewNames()).toEqual(['All inboxes1', 'All sent', 'Lists4', 'Unread from Ada'])
    })
    expect(bodiesTo(fetchMock, '/api/v1/auth/me/shown-views')).toEqual([{ shown_views: ['all_inboxes', 'all_sent'] }])
    expect(within(views()).queryByRole('button', { name: 'Actions for All sent' })).not.toBeInTheDocument()

    // Its list: each account's Sent, read as a view.
    await userEvent.click(within(views()).getByRole('link', { name: 'All sent' }))
    const list = await screen.findByRole('list', { name: 'Messages' })
    await within(list).findByRole('link', { name: /Sent from home/ })
    expect(within(list).getByRole('link', { name: /Sent from work/ })).toBeInTheDocument()
    expect(queriesTo(fetchMock, '/api/v1/mail/views/all_sent/messages')).toHaveLength(1)
  })

  it('keep both of two quick choices, the second made before the first is saved', async () => {
    let release = (): void => undefined
    const first = new Promise<void>((resolve) => {
      release = resolve
    })
    let held = false
    const fetchMock = stubMailApi(
      withRoles({
        hold: (request) => {
          if (request !== 'PUT /api/v1/auth/me/shown-views' || held) {
            return undefined
          }
          held = true
          return first
        },
      }),
    )
    renderMailApp('/mail', { user: ALICE })

    await screen.findByRole('list', { name: 'Messages' })
    const pick = async (name: string): Promise<void> => {
      if (screen.queryByRole('menu', { name: 'Show in sidebar' }) === null) {
        await userEvent.click(screen.getByRole('button', { name: 'Show in sidebar' }))
      }
      await userEvent.click(within(screen.getByRole('menu', { name: 'Show in sidebar' })).getByRole('menuitemcheckbox', { name }))
    }
    await pick('All sent')
    await pick('All junk')
    release()
    await waitFor(() => {
      expect(viewNames()).toEqual(['All inboxes1', 'All sent', 'All junk', 'Lists4', 'Unread from Ada'])
    })
    expect(bodiesTo(fetchMock, '/api/v1/auth/me/shown-views')).toEqual([
      { shown_views: ['all_inboxes', 'all_sent'] },
      { shown_views: ['all_inboxes', 'all_sent', 'all_junk'] },
    ])
  })

  it('name a junk folder already switched on, still being indexed, rather than offer it', async () => {
    stubMailApi(
      withRoles({
        viewPages: {
          all_junk: {
            messages: [],
            next_cursor: null,
            failures: [],
            not_indexed: [],
            read_live: [
              { account_id: WORK, folder: 'Junk', building: false },
              { account_id: HOME, folder: 'Spam', building: true },
            ],
          },
        },
      }),
    )
    renderMailApp('/mail?view=all_junk', { user: { ...ALICE, shown_views: ['all_inboxes', 'all_junk'] } })

    expect(await screen.findByText('The junk folder of work is read from the server each time, as it is not indexed.')).toBeInTheDocument()
    expect(screen.getByText('Still being indexed, read from the server until then: home: Spam.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Index it' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Index home' })).not.toBeInTheDocument()
  })

  it("name the archive's mail left out by the index's age limit", async () => {
    stubMailApi(
      withRoles({
        viewPages: {
          all_archive: {
            messages: [],
            next_cursor: null,
            failures: [],
            not_indexed: [],
            age_limited: [{ account_id: HOME, folder: '[Gmail]/All Mail' }],
          },
        },
      }),
    )
    renderMailApp('/mail?view=all_archive', { user: { ...ALICE, shown_views: ['all_inboxes', 'all_archive'] } })

    expect(await screen.findByText("Mail older than the index's age limit is left out of: home: [Gmail]/All Mail.")).toBeInTheDocument()
  })

  it('stop saying indexing started once the folders are built', async () => {
    const junk = { messages: [], next_cursor: null, failures: [], not_indexed: [], read_live: [{ account_id: WORK, folder: 'Junk', building: false }] }
    const fake = withRoles({
      viewPages: { all_junk: junk },
      index: { [String(WORK)]: { folders: [] } },
      hold: (request) => {
        if (request === `PUT /api/v1/mail/index/accounts/${String(WORK)}/folders`) {
          junk.read_live = [{ account_id: WORK, folder: 'Junk', building: true }]
        }
        return undefined
      },
    })
    stubMailApi(fake)
    renderMailApp('/mail?view=all_junk', { user: { ...ALICE, shown_views: ['all_inboxes', 'all_junk'] } })

    await userEvent.click(await screen.findByRole('button', { name: 'Index it' }))
    expect(await screen.findByText(/Indexing started/)).toBeInTheDocument()
    expect(await screen.findByText('Still being indexed, read from the server until then: work: Junk.')).toBeInTheDocument()
    // Built: the view reads it from the index, nothing live.
    junk.read_live = []
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => {
      expect(screen.queryByText(/Indexing started/)).not.toBeInTheDocument()
    })
    expect(screen.queryByText(/Still being indexed/)).not.toBeInTheDocument()
  })

  it('offer to index the junk folders read live, per account or all', async () => {
    const fetchMock = stubMailApi(
      withRoles({
        viewPages: {
          all_junk: {
            messages: [messageItem(WORK, 'Junk', 4, { subject: 'Cheap watches' })],
            next_cursor: null,
            failures: [],
            not_indexed: [],
            read_live: [
              { account_id: WORK, folder: 'Junk', building: false },
              { account_id: HOME, folder: 'Spam', building: false },
            ],
          },
        },
        index: {
          [String(WORK)]: { folders: [] },
          [String(HOME)]: { folders: [] },
        },
      }),
    )
    renderMailApp('/mail?view=all_junk', { user: { ...ALICE, shown_views: ['all_inboxes', 'all_junk'] } })

    expect(await screen.findByText('The junk folders of work, home are read from the server each time, as they are not indexed.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Index settings' })).toBeInTheDocument()
    // No unread count for junk, which asks nothing of the user.
    expect(within(views()).getByRole('link', { name: 'All junk' })).toHaveAttribute('aria-current', 'page')
    await userEvent.click(screen.getByRole('button', { name: 'Index home' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, `/api/v1/mail/index/accounts/${String(HOME)}/folders`)).toEqual([{ folder: 'Spam', enabled: true }])
    })
    expect(await screen.findByText(/Indexing started/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Index all' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, `/api/v1/mail/index/accounts/${String(WORK)}/folders`)).toEqual([{ folder: 'Junk', enabled: true }])
    })
  })
})
