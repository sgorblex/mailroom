import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { MessageItem } from '@/api/mail.ts'
import { FakeEventSource, stubEventSource } from '@/test/fake-event-source.ts'
import { bodiesTo, HOME, messageItem, queriesTo, stubMailApi, WORK, type FakeMailState } from '@/test/fake-mail-api.ts'
import { renderMailApp, selectAllBox } from '@/test/mail-app.tsx'

const flags = { seen: true, flagged: false, answered: false, forwarded: false, draft: false, handled: false }
const open = messageItem(WORK, 'INBOX', 3, { subject: 'Still open', flags })
const other = messageItem(WORK, 'INBOX', 2, { subject: 'Also open', flags })
const done = messageItem(WORK, 'INBOX', 1, { subject: 'Done already', flags: { ...flags, handled: true } })
const NOT_HANDLED = { account_id: WORK, folder: 'INBOX', view_id: null, query: '-is:handled' }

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
    defaultFilters: [NOT_HANDLED],
    matchesDefault: (row: MessageItem) => !row.flags.handled,
    hidden: 12,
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
const tree = (): Promise<HTMLElement> => screen.findByRole('tree', { name: 'Folders of work' })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a default filter', () => {
  it('narrows the folder whenever it opens, saying so and how many it hides; removed, the folder shows whole for this visit', async () => {
    const fetchMock = stubMailApi(state())
    const history = renderMailApp('/mail?account=1&folder=INBOX')

    expect(subjects(await list())).toEqual(['Still open', 'Also open'])
    expect(await screen.findByText('Filter: Not handled · 12 hidden')).toBeInTheDocument()
    // Read under the filter only, ahead of the accounts too: never read whole first.
    expect(queriesTo(fetchMock, '/api/v1/mail/accounts/1/messages').map((query) => query.get('default_filter'))).toEqual(['true'])
    expect(queriesTo(fetchMock, '/api/v1/mail/accounts/1/default-filter/hidden').at(-1)?.get('folder')).toBe('INBOX')

    await userEvent.click(screen.getByRole('button', { name: 'Show all messages this time' }))
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open', 'Done already'])
    })
    expect(history.location.search).toContain('unfiltered=true')
    expect(screen.queryByText(/^Filter:/)).not.toBeInTheDocument()
    // Not cleared: the filter is still kept, and can be put back.
    expect(bodiesTo(fetchMock, '/api/v1/mail/accounts/1/default-filter')).toEqual([])
    // Focus goes from one to the other, never to the page.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Apply the default filter' })).toHaveFocus()
    })
    await userEvent.click(screen.getByRole('button', { name: 'Apply the default filter' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Show all messages this time' })).toHaveFocus()
    })
    expect(subjects(await list())).toEqual(['Still open', 'Also open'])
    // Only the chip's text is a live region: its button is outside it.
    const chip = await screen.findByText('Filter: Not handled · 12 hidden')
    expect(chip).toHaveAttribute('role', 'status')
    expect(within(chip).queryByRole('button')).not.toBeInTheDocument()

    // Another folder and back: the visit is over, the filter applies again.
    await userEvent.click(within(await tree()).getByRole('treeitem', { name: 'Archive' }))
    expect(subjects(await list())).toEqual(['Filed'])
    await userEvent.click(within(await tree()).getByRole('treeitem', { name: /^Inbox/ }))
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open'])
    })
    expect(screen.getByText('Filter: Not handled · 12 hidden')).toBeInTheDocument()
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

    const counts = (): number => queriesTo(fetchMock, '/api/v1/mail/accounts/1/default-filter/hidden').length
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

  it("shows the list whole when the default filters can't be read, saying so, and tries again", async () => {
    const fake = state({ defaultFiltersFail: true })
    stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')

    expect(subjects(await list())).toEqual(['Still open', 'Also open', 'Done already'])
    expect(await screen.findByText("The default filter couldn't load: the list shows everything.")).toBeInTheDocument()
    fake.defaultFiltersFail = false
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open'])
    })
    expect(screen.queryByText(/couldn't load/)).not.toBeInTheDocument()
  })

  it('is set and cleared from the folder menu, checked as typed', async () => {
    const fake = state({ defaultFilters: [] })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail?account=1&folder=INBOX')
    expect(subjects(await list())).toEqual(['Still open', 'Also open', 'Done already'])

    within(await tree()).getByRole('treeitem', { name: /^Inbox/ }).focus()
    await userEvent.keyboard('{Shift>}{F10}{/Shift}')
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Default filter…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Default filter of “Inbox”' })
    // The examples in the note are never broken after their minus.
    expect(within(dialog).getByText('-is:handled')).toHaveClass('whitespace-nowrap')
    const field = within(dialog).getByRole('textbox', { name: 'Terms' })
    await userEvent.type(field, 'in:Archive')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(within(dialog).getByText("No in: or account: here: the filter is this list's own.")).toBeInTheDocument()
    await userEvent.clear(field)
    await userEvent.type(field, '-is:handled')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/accounts/1/default-filter')).toEqual([{ folder: 'INBOX', query: '-is:handled' }])
    })
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open'])
    })
    expect(await screen.findByText('Filter: Not handled · 12 hidden')).toBeInTheDocument()

    within(await tree()).getByRole('treeitem', { name: /^Inbox/ }).focus()
    await userEvent.keyboard('{Shift>}{F10}{/Shift}')
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Default filter…' }))
    const again = await screen.findByRole('dialog', { name: 'Default filter of “Inbox”' })
    expect(within(again).getByRole('textbox', { name: 'Terms' })).toHaveValue('-is:handled')
    await userEvent.click(within(again).getByRole('button', { name: 'Clear filter' }))
    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open', 'Done already'])
    })
    expect(fake.defaultFilters).toEqual([])
    expect(screen.queryByText(/^Filter:/)).not.toBeInTheDocument()
  })

  it('stays on a search started in the folder, and Search all mail leaves it', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail?account=1&folder=INBOX')
    await list()

    await userEvent.type(box(), 'open{Enter}')
    expect(subjects(await list('Search results'))).toEqual(['Still open'])
    expect(bodiesTo(fetchMock, '/api/v1/mail/search').at(-1)).toEqual({ account: WORK, folder: 'INBOX', text: 'open', default_filter: true })
    // A search's hidden mail is not counted.
    expect(screen.getByText('Filter: Not handled')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Search all mail' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/search').at(-1)).toEqual({ account: '*', folder: '*', text: 'open' })
    })
    expect(subjects(await list('Search results'))).toEqual(['Still open', 'Done already'])
    expect(screen.queryByText(/^Filter:/)).not.toBeInTheDocument()
  })

  it("narrows a saved view, set from the view's menu", async () => {
    const fake = state({
      defaultFilters: [],
      savedViews: [{ id: 5, name: 'Work', sources: [{ account_id: WORK, folder: 'INBOX' }], query: null, subfolders: false, position: 0 }],
      hidden: 1,
    })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail?account=1&view=5')
    expect(subjects(await list())).toEqual(['Still open', 'Also open', 'Done already'])

    await userEvent.click(screen.getByRole('button', { name: 'Actions for Work' }))
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Default filter…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Default filter of “Work”' })
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Terms' }), '-is:handled')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(async () => {
      expect(subjects(await list())).toEqual(['Still open', 'Also open'])
    })
    expect(bodiesTo(fetchMock, '/api/v1/mail/views/5/default-filter')).toEqual([{ query: '-is:handled' }])
    expect(queriesTo(fetchMock, '/api/v1/mail/views/5/messages').at(-1)?.get('default_filter')).toBe('true')
    expect(await screen.findByText('Filter: Not handled · 1 hidden')).toBeInTheDocument()
  })
})
