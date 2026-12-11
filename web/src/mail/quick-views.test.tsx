import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { MessageItem } from '@/api/mail.ts'
import { FakeEventSource, stubEventSource } from '@/test/fake-event-source.ts'
import { bodiesTo, folderPlace, HOME, messageItem, queriesTo, quickViewRow, stubMailApi, viewPlace, WORK, type FakeMailState } from '@/test/fake-mail-api.ts'
import { renderMailApp, selectAllBox } from '@/test/mail-app.tsx'

const flags = { seen: true, flagged: false, answered: false, forwarded: false, draft: false, handled: false }
const open = messageItem(WORK, 'INBOX', 3, { subject: 'Still open', flags })
const other = messageItem(WORK, 'INBOX', 2, { subject: 'Also open', flags })
const done = messageItem(WORK, 'INBOX', 1, { subject: 'Done already', flags: { ...flags, handled: true } })
const INBOX = folderPlace(WORK, 'INBOX')
const TODO = quickViewRow(7, 'To do', { query: '-is:handled', default_in: [INBOX] })

function state(fields: Partial<FakeMailState> = {}): FakeMailState {
  return {
    accounts: [WORK, HOME],
    folders: {
      [WORK]: [
        { path: 'INBOX', role: 'inbox', unread: 0, total: 3 },
        { path: 'Archive', role: 'archive', unread: 0, total: 1 },
      ],
      [HOME]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 0 }],
    },
    messages: { '1/INBOX': [open, other, done], '1/Archive': [messageItem(WORK, 'Archive', 1, { subject: 'Filed' })], '2/INBOX': [] },
    views: {},
    quickViews: [structuredClone(TODO)],
    matchesQuick: (row: MessageItem) => !row.flags.handled,
    leftOut: 12,
    searchResult: { messages: [open, done], next_cursor: null, failures: [] },
    ...fields,
  }
}

const list = (name = 'Messages'): Promise<HTMLElement> => screen.findByRole('list', { name })
const subjects = (shown: HTMLElement): string[] =>
  within(shown)
    .getAllByRole('listitem')
    .map((row) => within(row).getByRole('link').textContent)
    .map((text) => /Still open|Also open|Done already|Filed/.exec(text)?.[0] ?? text)
const box = (): HTMLElement => screen.getByRole('combobox', { name: 'Search terms' })
/** The quick views asked to be made: the requests with a body to the list's route. */
const made = (fetchMock: Parameters<typeof bodiesTo>[0]): unknown[] =>
  bodiesTo(fetchMock, '/api/v1/mail/quick-views').filter((body) => body !== null)
/** The button named `name` of the row of quick views. */
const button = (name: string): HTMLElement => within(screen.getByRole('group', { name: 'Quick views' })).getByRole('button', { name })
/** The row's buttons, but the one adding a quick view. */
const names = (): string[] =>
  within(screen.getByRole('group', { name: 'Quick views' }))
    .getAllByRole('button')
    .map((each) => each.getAttribute('aria-label') ?? each.textContent)
    .filter((name) => name !== 'New quick view')
const tree = (): Promise<HTMLElement> => screen.findByRole('tree', { name: 'Folders of work' })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a quick view', () => {
  it('is what the folder opens with where it is its default, All showing the folder whole for this visit', async () => {
    const fetchMock = stubMailApi(state())
    const history = renderMailApp('/mail?account=1&folder=INBOX')

    expect(subjects(await list())).toEqual(['Still open', 'Also open'])
    expect(button('To do')).toHaveAttribute('aria-pressed', 'true')
    expect(button('All')).toHaveAttribute('aria-pressed', 'false')
    expect(await screen.findByText('Filter: Not handled · 12 hidden')).toBeInTheDocument()
    // Read with it only, ahead of the accounts too: never read whole first.
    expect(queriesTo(fetchMock, '/api/v1/mail/accounts/1/messages').map((query) => query.get('quick_view'))).toEqual(['7'])
    expect(queriesTo(fetchMock, '/api/v1/mail/accounts/1/quick-views/7/left-out').at(-1)?.get('folder')).toBe('INBOX')

    await userEvent.click(button('All'))
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open', 'Done already'])
    })
    expect(history.location.search).toContain('quick=all')
    expect(button('All')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByText(/^Filter:/)).not.toBeInTheDocument()
    await userEvent.click(button('To do'))
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open'])
    })
    // The list's own again: the URL needs not say it.
    expect(history.location.search).not.toContain('quick')

    // Another folder and back: the visit is over, the default applies again.
    await userEvent.click(button('All'))
    await userEvent.click(within(await tree()).getByRole('treeitem', { name: 'Archive' }))
    expect(subjects(await list())).toEqual(['Filed'])
    expect(button('All')).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(within(await tree()).getByRole('treeitem', { name: /^Inbox/ }))
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open'])
    })
  })

  it('reads the list oldest first, and says so where the list cannot', async () => {
    const fake = state({ quickViews: [quickViewRow(3, 'Oldest', { order: 'oldest' })] })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')
    await list()
    await userEvent.click(button('Oldest'))
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Done already', 'Also open', 'Still open'])
    })
    // It leaves nothing out: no line, and nothing to count.
    expect(screen.queryByText(/^Filter:/)).not.toBeInTheDocument()
    expect(queriesTo(fetchMock, '/api/v1/mail/accounts/1/quick-views/3/left-out')).toEqual([])
    expect(screen.queryByText(/^Newest first here/)).not.toBeInTheDocument()

    fake.newestOnly = true
    await userEvent.click(within(await tree()).getByRole('treeitem', { name: 'Archive' }))
    await list()
    await userEvent.click(button('Oldest'))
    expect(await screen.findByText(/^Newest first here/)).toBeInTheDocument()
  })

  it('is offered only above the lists chosen for it', async () => {
    stubMailApi(
      state({
        quickViews: [
          quickViewRow(1, 'Archive only', { places: [folderPlace(WORK, 'Archive')] }),
          quickViewRow(2, 'Inboxes', { places: [viewPlace('all_inboxes')] }),
          quickViewRow(3, 'Anywhere'),
        ],
      }),
    )
    renderMailApp('/mail?account=1&folder=Archive')
    await list()
    expect(names()).toEqual(['All', 'Archive only', 'Anywhere'])
    await userEvent.click(screen.getByRole('link', { name: /^All inboxes/ }))
    await waitFor(() => {
      expect(names()).toEqual(['All', 'Inboxes', 'Anywhere'])
    })
  })

  it('past the first four goes in More, coming out while it is on', async () => {
    stubMailApi(state({ quickViews: [1, 2, 3, 4, 5, 6].map((id) => quickViewRow(id, `View ${String(id)}`)) }))
    renderMailApp('/mail?account=1&folder=INBOX')
    await list()
    expect(names()).toEqual(['All', 'View 1', 'View 2', 'View 3', 'View 4', 'More'])
    await userEvent.click(button('More'))
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'View 6' }))
    await waitFor(() => {
      expect(names()).toEqual(['All', 'View 1', 'View 2', 'View 3', 'View 4', 'View 6', 'Actions for View 6', 'More'])
    })
  })

  it('is made from the + button, checked as typed, and shown at once', async () => {
    const fake = state({ quickViews: [] })
    const fetchMock = stubMailApi(fake)
    const history = renderMailApp('/mail?account=1&folder=INBOX')
    expect(subjects(await list())).toEqual(['Still open', 'Also open', 'Done already'])

    await userEvent.click(button('New quick view'))
    const dialog = await screen.findByRole('dialog', { name: 'New quick view' })
    // The examples in the note are never broken after their minus.
    expect(within(dialog).getByText('-is:handled')).toHaveClass('whitespace-nowrap')
    const save = within(dialog).getByRole('button', { name: 'Save' })
    await userEvent.click(save)
    expect(within(dialog).getByText('Give the quick view a name.')).toBeInTheDocument()
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'foobar')
    const field = within(dialog).getByRole('textbox', { name: 'Filter' })
    await userEvent.type(field, 'in:Archive')
    await userEvent.click(save)
    expect(within(dialog).getByText('No in: or account: here: choose where it is offered below.')).toBeInTheDocument()
    await userEvent.clear(field)
    await userEvent.type(field, '-is:handled')
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Oldest first' }))
    await userEvent.click(save)

    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Also open', 'Still open'])
    })
    expect(made(fetchMock)).toEqual([{ name: 'foobar', query: '-is:handled', order: 'oldest', hidden: [], places: null }])
    expect(button('foobar')).toHaveAttribute('aria-pressed', 'true')
    expect(history.location.search).toContain('quick=1')
  })

  it('shows in its rows only what its form has checked, the subject always', async () => {
    const busy = messageItem(WORK, 'INBOX', 5, {
      subject: 'Still open',
      from: { name: 'Ada', address: 'ada@example.org' },
      preview: 'Opening words',
      has_attachments: true,
      flags: { ...flags, seen: false, flagged: true, answered: true, forwarded: true, handled: true },
    })
    const fake = state({ quickViews: [quickViewRow(1, 'Bare')] })
    fake.messages['1/INBOX'] = [busy]
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')
    const row = async (): Promise<HTMLElement> => within(await list()).getByRole('link')
    const icons = async (): Promise<(string | null)[]> =>
      within(await row())
        .queryAllByRole('img')
        .map((each) => each.getAttribute('aria-label'))
    await list()
    await userEvent.click(button('Bare'))
    await waitFor(() => {
      expect(button('Bare')).toHaveAttribute('aria-pressed', 'true')
    })
    expect(await row()).toHaveTextContent(/^Ada.*Unread: Still open.*Opening words$/)
    expect(await icons()).toHaveLength(5)

    const uncheck = async (...parts: string[]): Promise<void> => {
      fireEvent.contextMenu(button('Bare'))
      await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Edit…' }))
      const shown = within(await screen.findByRole('dialog', { name: 'Edit “Bare”' }))
      for (const part of parts) {
        await userEvent.click(within(shown.getByRole('group', { name: 'Rows show' })).getByRole('checkbox', { name: part }))
      }
      await userEvent.click(shown.getByRole('button', { name: 'Save' }))
    }
    await uncheck('Preview', 'Star')
    await waitFor(async () => {
      expect(await icons()).toHaveLength(4)
    })
    expect(await row()).not.toHaveTextContent('Opening words')
    await uncheck('Sender', 'Date', 'Attachment icon', 'Replied and forwarded icons', 'Handled mark')
    await waitFor(async () => {
      expect((await row()).textContent).toBe('Unread: Still open')
    })
    expect(await icons()).toEqual([])
    expect(bodiesTo(fetchMock, '/api/v1/mail/quick-views/1').at(-1)).toMatchObject({
      hidden: ['sender', 'preview', 'date', 'attachment', 'answered', 'star', 'handled'],
    })

    // *All* shows everything again.
    await userEvent.click(button('All'))
    await waitFor(async () => {
      expect(await icons()).toHaveLength(5)
    })
  })

  it('is limited to the lists checked, at least one', async () => {
    const fake = state({ quickViews: [] })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')
    await list()
    await userEvent.click(button('New quick view'))
    const dialog = await screen.findByRole('dialog', { name: 'New quick view' })
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Mine')
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Only the ones chosen' }))
    const work = within(dialog).getByRole('group', { name: 'work' })
    // Where it is made is checked to start with.
    const inbox = await within(work).findByRole('checkbox', { name: 'Inbox' })
    expect(inbox).toBeChecked()
    await userEvent.click(inbox)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Choose at least one folder or view.')
    await userEvent.click(inbox)
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'All sent' }))
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Open Inbox (work) with it' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(made(fetchMock)).toEqual([
        {
          name: 'Mine',
          query: null,
          order: 'newest',
          hidden: [],
          places: [{ account_id: WORK, folder: 'INBOX' }, { view: 'all_sent' }],
          default_here: { place: { account_id: WORK, folder: 'INBOX' }, on: true },
        },
      ])
    })
  })

  it('is edited, moved and made the default from its menu', async () => {
    const fake = state({ quickViews: [quickViewRow(1, 'One'), quickViewRow(2, 'Two', { query: '-is:handled' })] })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')
    await list()
    const openMenu = (name: string): HTMLElement => {
      fireEvent.contextMenu(button(name))
      return screen.getByRole('menu', { name: `Actions for ${name}` })
    }

    await userEvent.click(within(openMenu('Two')).getByRole('menuitem', { name: 'Move left' }))
    await waitFor(() => {
      expect(names()).toEqual(['All', 'Two', 'One'])
    })
    expect(bodiesTo(fetchMock, '/api/v1/mail/quick-views/order')).toEqual([{ quick_view_ids: [2, 1] }])

    // The list stays as it is shown: only how it opens changes.
    await userEvent.click(within(openMenu('Two')).getByRole('menuitemcheckbox', { name: 'Default here' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/quick-views/default')).toEqual([{ place: { account_id: WORK, folder: 'INBOX' }, quick_view_id: 2 }])
    })
    expect(button('All')).toHaveAttribute('aria-pressed', 'true')

    await userEvent.click(within(openMenu('Two')).getByRole('menuitem', { name: 'Edit…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit “Two”' })
    expect(within(dialog).getByRole('textbox', { name: 'Filter' })).toHaveValue('-is:handled')
    expect(within(dialog).getByRole('checkbox', { name: 'Open Inbox (work) with it' })).toBeChecked()
    const field = within(dialog).getByRole('textbox', { name: 'Name' })
    await userEvent.clear(field)
    await userEvent.type(field, 'One')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('You already have a quick view with that name.')
    await userEvent.type(field, ' more')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(names()).toEqual(['All', 'One more', 'One'])
    })
  })

  it('is deleted once confirmed, naming the lists that open with it, which show everything then', async () => {
    const fake = state()
    stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')
    expect(subjects(await list())).toEqual(['Still open', 'Also open'])
    // The one on has its menu under its own button too.
    await userEvent.click(button('Actions for To do'))
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Delete…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete the quick view “To do”' })
    expect(within(dialog).getByRole('listitem')).toHaveTextContent('Inbox (work)')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open', 'Done already'])
    })
    expect(names()).toEqual(['All'])
    expect(fake.quickViews).toEqual([])
  })

  it('is made of a search, its terms without where it searched, and shown on the list searched', async () => {
    const fetchMock = stubMailApi(state({ quickViews: [] }))
    const history = renderMailApp('/mail?account=1&folder=INBOX')
    await list()
    await userEvent.type(box(), 'from:foo@bar.org{Enter}')
    await userEvent.click(await screen.findByRole('button', { name: 'Save as quick view' }))
    const dialog = await screen.findByRole('dialog', { name: 'New quick view' })
    expect(within(dialog).getByRole('textbox', { name: 'Filter' })).toHaveValue('from:foo@bar.org')
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'foobar')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(history.location.search).toContain('quick=1')
    })
    expect(history.location.search).not.toContain('q=')
    await list()
    expect(queriesTo(fetchMock, '/api/v1/mail/accounts/1/messages').at(-1)?.get('quick_view')).toBe('1')
  })

  it('keeps a row that stops matching on show until the list is refreshed, live updates adding none that does not match', async () => {
    stubEventSource()
    const fake = state({ refreshing: null })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')
    const shown = await list()
    expect(subjects(shown)).toEqual(['Still open', 'Also open'])

    // Marked Handled on another device, and new mail that is handled already: the list is read again.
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
    const arrived = messageItem(WORK, 'INBOX', 4, { subject: 'Done already', flags: { ...flags, handled: true } })
    fake.messages['1/INBOX'] = [arrived, { ...open, flags: { ...flags, handled: true } }, other, done]
    const reads = (): number => queriesTo(fetchMock, '/api/v1/mail/accounts/1/messages').length
    const before = reads()
    act(() => {
      source.send('new_mail', { account: WORK, folder: 'INBOX', count: 1, messages: [] })
    })
    await waitFor(() => {
      expect(reads()).toBeGreaterThan(before)
    })
    // Read again: the arrival is not added, and the row handled elsewhere stays where it was.
    await waitFor(() => {
      expect(screen.getByText('Filter: Not handled · 12 hidden')).toBeInTheDocument()
    })
    expect(subjects(shown)).toEqual(['Still open', 'Also open'])

    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Also open'])
    })
  })

  it('keeps every row that stopped matching across reads again, not only those of the last one', async () => {
    stubEventSource()
    const fake = state({ refreshing: null })
    stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')
    const shown = await list()
    expect(subjects(shown)).toEqual(['Still open', 'Also open'])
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
    // Each read again brings new mail too: once it is shown, the read is.
    const readAgain = async (rows: MessageItem[], arrived: string, uid: number): Promise<void> => {
      fake.messages['1/INBOX'] = [messageItem(WORK, 'INBOX', uid, { subject: arrived, flags }), ...rows]
      act(() => {
        source.send('new_mail', { account: WORK, folder: 'INBOX', count: 1, messages: [] })
      })
      expect(await within(shown).findByText(arrived)).toBeInTheDocument()
    }
    const showing = (subject: string): boolean => within(shown).queryByText(subject) !== null

    // One row handled elsewhere, read again; then the other, read again: the first stays on show too.
    const handled = { ...flags, handled: true }
    await readAgain([{ ...open, flags: handled }, other, done], 'New one', 5)
    expect([showing('Still open'), showing('Also open')]).toEqual([true, true])
    await readAgain([{ ...open, flags: handled }, { ...other, flags: handled }, done], 'Newer', 6)
    expect([showing('Still open'), showing('Also open')]).toEqual([true, true])

    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => {
      expect(screen.queryByText('Also open')).not.toBeInTheDocument()
    })
    expect(screen.queryByText('Still open')).not.toBeInTheDocument()
  })

  it('lets go of the rows kept only at a refresh, not at a live update read while one runs', async () => {
    stubEventSource()
    // The refresh says once that it is still running: its sync takes a while.
    const fake = state({ refreshing: 1 })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')
    const shown = await list()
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
    fake.messages['1/INBOX'] = [{ ...open, flags: { ...flags, handled: true } }, other, done]

    const counts = (): number => queriesTo(fetchMock, '/api/v1/mail/accounts/1/quick-views/7/left-out').length
    await waitFor(() => {
      expect(counts()).toBe(1)
    })
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    const reads = (): number => queriesTo(fetchMock, '/api/v1/mail/accounts/1/messages').length
    const before = reads()
    act(() => {
      source.send('new_mail', { account: WORK, folder: 'INBOX', count: 1, messages: [] })
    })
    await waitFor(() => {
      expect(reads()).toBeGreaterThan(before)
    })
    // Read again by the live update, during the refresh: the row handled elsewhere stays, and the
    // count of hidden mail is not read again for it.
    expect(subjects(shown)).toEqual(['Still open', 'Also open'])
    expect(counts()).toBe(1)
    // The refresh's own read lets go of it.
    await waitFor(
      async () => {
        expect(subjects(await list())).toEqual(['Also open'])
      },
      { timeout: 5000 },
    )
    // The refresh reads it again.
    expect(counts()).toBe(2)
  })

  it('deleted on another device gives way to the whole list once a read is refused for it', async () => {
    const fake = state()
    stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')
    expect(subjects(await list())).toEqual(['Still open', 'Also open'])
    fake.quickViews = []
    await userEvent.click(within(await tree()).getByRole('treeitem', { name: 'Archive' }))
    await list()
    await userEvent.click(within(await tree()).getByRole('treeitem', { name: /^Inbox/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open', 'Done already'])
    })
    expect(names()).toEqual(['All'])
  })

  it('given another filter on another device acts on nothing matching, and is read again', async () => {
    const many = Array.from({ length: 30 }, (_, index) => messageItem(WORK, 'INBOX', 100 - index, { flags }))
    const fake = state({ messages: { '1/INBOX': many, '2/INBOX': [] }, matching: { total: 30 } })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')
    await list()
    await userEvent.click(await selectAllBox())
    await userEvent.click(await screen.findByRole('button', { name: 'Select all 30 matching' }))
    fake.quickViews = [quickViewRow(7, 'To do', { query: 'is:read', default_in: [INBOX] })]
    await userEvent.click(within(await screen.findByRole('group', { name: 'Selected messages' })).getByRole('button', { name: 'Mark as unread' }))
    expect(await screen.findAllByText(/^The quick view's filter was changed on another device/)).not.toHaveLength(0)
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/count').at(-1)).toMatchObject({ quick_view: 7, quick_view_query: '-is:handled' })
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/bulk')).toEqual([])
    expect(await screen.findByText(/^Filter: Read/)).toBeInTheDocument()
  })

  it('cannot be the default of a list it is no longer offered above', async () => {
    const fake = state({ quickViews: [quickViewRow(7, 'To do', { query: '-is:handled', places: [INBOX, folderPlace(WORK, 'Archive')], default_in: [INBOX] })] })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')
    await list()
    await userEvent.click(button('Actions for To do'))
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Edit…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit “To do”' })
    const opens = within(dialog).getByRole('checkbox', { name: 'Open Inbox (work) with it' })
    expect(opens).toBeChecked()
    await userEvent.click(await within(within(dialog).getByRole('group', { name: 'work' })).findByRole('checkbox', { name: 'Inbox' }))
    expect(opens).not.toBeChecked()
    expect(opens).toBeDisabled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/quick-views/7').at(-1)).toMatchObject({
        places: [{ account_id: WORK, folder: 'Archive' }],
        default_here: { place: { account_id: WORK, folder: 'INBOX' }, on: false },
      })
    })
  })

  it('of a search under another takes both filters', async () => {
    stubMailApi(state({ quickViews: [quickViewRow(7, 'To do', { query: 'is:unread OR is:flagged', default_in: [INBOX] })] }))
    renderMailApp('/mail?account=1&folder=INBOX')
    await list()
    await userEvent.type(box(), 'from:a@x.org OR from:b@x.org{Enter}')
    await userEvent.click(await screen.findByRole('button', { name: 'Save as quick view' }))
    const dialog = await screen.findByRole('dialog', { name: 'New quick view' })
    expect(within(dialog).getByRole('textbox', { name: 'Filter' })).toHaveValue('(from:a@x.org OR from:b@x.org) (is:unread OR is:flagged)')
  })

  it('leaves a row kept on show out of all matching, and a bulk action lets go of the rows it moved', async () => {
    stubEventSource()
    const many = Array.from({ length: 30 }, (_, index) => messageItem(WORK, 'INBOX', 100 - index, { flags }))
    const fake = state({
      folders: {
        [WORK]: [
          { path: 'INBOX', role: 'inbox', unread: 0, total: 30 },
          { path: 'Trash', role: 'trash', unread: 0, total: 0 },
        ],
        [HOME]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 0 }],
      },
      messages: { '1/INBOX': many, '2/INBOX': [] },
      matching: { total: 29 },
    })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')
    await list()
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
    // Message 100 handled elsewhere: read again, the list keeps it on show.
    const [first, ...rest] = many
    if (first === undefined) {
      throw new Error('no messages')
    }
    fake.messages['1/INBOX'] = [{ ...first, flags: { ...flags, handled: true } }, ...rest]
    const reads = (): number => queriesTo(fetchMock, '/api/v1/mail/accounts/1/messages').length
    const before = reads()
    act(() => {
      source.send('new_mail', { account: WORK, folder: 'INBOX', count: 0, messages: [] })
    })
    await waitFor(() => {
      expect(reads()).toBeGreaterThan(before)
    })
    const held = await screen.findByRole('checkbox', { name: 'Select Message 100' })

    // Every loaded row selected: the 25 the list matches are what it counts.
    await userEvent.click(await selectAllBox())
    expect(await screen.findByText('All 25 loaded messages are selected.')).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: 'Select all 29 matching' }))
    expect(screen.getByRole('checkbox', { name: 'Select Message 99' })).toBeChecked()
    expect(held).not.toBeChecked()

    // Trashed, every one: the list read again shows none, the row kept before included.
    const toolbar = await screen.findByRole('group', { name: 'Selected messages' })
    await userEvent.click(within(toolbar).getByRole('button', { name: 'Move to Trash' }))
    const dialog = await screen.findByRole('dialog', { name: 'Act on every matching message' })
    fake.messages['1/INBOX'] = []
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Move to Trash' }))
    await waitFor(() => {
      expect(screen.queryByText('Message 100')).not.toBeInTheDocument()
    })
    expect(screen.queryByText('Message 99')).not.toBeInTheDocument()
  })

  it("shows the list whole when the quick views can't be read, saying so, and tries again", async () => {
    const fake = state({ quickViewsFail: true })
    stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')

    expect(subjects(await list())).toEqual(['Still open', 'Also open', 'Done already'])
    expect(await screen.findByText("The quick views couldn't load: the list shows everything.")).toBeInTheDocument()
    fake.quickViewsFail = false
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open'])
    })
    expect(screen.queryByText(/couldn't load/)).not.toBeInTheDocument()
  })

  it("is chosen as a folder's default from the folder's menu, or made there", async () => {
    const fake = state({ quickViews: [quickViewRow(7, 'To do', { query: '-is:handled' })] })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')
    expect(subjects(await list())).toEqual(['Still open', 'Also open', 'Done already'])
    const openDialog = async (): Promise<HTMLElement> => {
      within(await tree()).getByRole('treeitem', { name: /^Inbox/ }).focus()
      await userEvent.keyboard('{Shift>}{F10}{/Shift}')
      await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Default quick view…' }))
      return screen.findByRole('dialog', { name: 'Default quick view of “Inbox”' })
    }

    const dialog = await openDialog()
    expect(within(dialog).getByRole('radio', { name: 'All (the whole list)' })).toBeChecked()
    await userEvent.click(within(dialog).getByRole('radio', { name: 'To do' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open'])
    })
    expect(await screen.findByText('INBOX now opens with “To do”.')).toBeInTheDocument()
    expect(bodiesTo(fetchMock, '/api/v1/mail/quick-views/default').at(-1)).toEqual({
      place: { account_id: WORK, folder: 'INBOX' },
      quick_view_id: 7,
    })

    const again = await openDialog()
    expect(within(again).getByRole('radio', { name: 'To do' })).toBeChecked()
    await userEvent.click(within(again).getByRole('button', { name: 'New quick view' }))
    const form = await screen.findByRole('dialog', { name: 'New quick view' })
    expect(within(form).getByRole('checkbox', { name: 'Open Inbox (work) with it' })).toBeChecked()
    await userEvent.type(within(form).getByRole('textbox', { name: 'Name' }), 'Everything')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open', 'Done already'])
    })
    expect(button('Everything')).toHaveAttribute('aria-pressed', 'true')
  })

  it('stays on a search started in the folder, and Search all mail leaves it', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail?account=1&folder=INBOX')
    await list()

    await userEvent.type(box(), 'open{Enter}')
    expect(subjects(await list('Search results'))).toEqual(['Still open'])
    expect(bodiesTo(fetchMock, '/api/v1/mail/search').at(-1)).toEqual({ account: WORK, folder: 'INBOX', text: 'open', quick_view: 7 })
    // A search's hidden mail is not counted.
    expect(screen.getByText('Filter: Not handled')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Search all mail' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/search').at(-1)).toEqual({ account: '*', folder: '*', text: 'open' })
    })
    expect(subjects(await list('Search results'))).toEqual(['Still open', 'Done already'])
    expect(screen.queryByText(/^Filter:/)).not.toBeInTheDocument()
  })

  it("is a saved view's default, chosen from the view's menu", async () => {
    const fake = state({
      quickViews: [quickViewRow(7, 'To do', { query: '-is:handled' })],
      savedViews: [{ id: 5, name: 'Work', sources: [{ account_id: WORK, folder: 'INBOX' }], query: null, subfolders: false, position: 0 }],
      leftOut: 1,
    })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail?account=1&view=5')
    expect(subjects(await list())).toEqual(['Still open', 'Also open', 'Done already'])

    await userEvent.click(screen.getByRole('button', { name: 'Actions for Work' }))
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Default quick view…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Default quick view of “Work”' })
    await userEvent.click(within(dialog).getByRole('radio', { name: 'To do' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open'])
    })
    expect(bodiesTo(fetchMock, '/api/v1/mail/quick-views/default')).toEqual([{ place: { view: 5 }, quick_view_id: 7 }])
    expect(queriesTo(fetchMock, '/api/v1/mail/views/5/messages').at(-1)?.get('quick_view')).toBe('7')
    expect(await screen.findByText('Filter: Not handled · 1 hidden')).toBeInTheDocument()
  })
})
