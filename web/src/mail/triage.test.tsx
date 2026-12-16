import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_APPEARANCE, type UserJson } from '@/api/auth.ts'
import { FakeEventSource, stubEventSource } from '@/test/fake-event-source.ts'
import { bodiesTo, type FakeMailState, HOME, messageItem, messageView, refusal, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { scrollListToEnd } from '@/test/fake-virtualizer.ts'
import { renderMailApp, selectAllBox } from '@/test/mail-app.tsx'

const UNREAD = { seen: false, flagged: false, answered: false, forwarded: false, draft: false, handled: false }
const inbox = Array.from({ length: 5 }, (_, index) =>
  messageItem(WORK, 'INBOX', 10 - index, index === 0 ? { flags: UNREAD } : {}),
)
const [unread, second, third] = inbox

function state(overrides: Partial<FakeMailState> = {}): FakeMailState {
  return {
    accounts: [WORK, HOME],
    folders: {
      [WORK]: [
        { path: 'INBOX', role: 'inbox', unread: 3, total: 5 },
        { path: 'Sent', role: 'sent', unread: 0, total: 4 },
        { path: 'Drafts', role: 'drafts', unread: 0, total: 1 },
        { path: 'Archive', role: 'archive', unread: 0, total: 2 },
        { path: 'Trash', role: 'trash', unread: 0, total: 0 },
        { path: 'Projects', role: null, unread: 0, total: 0 },
        // Holds only folders: never a destination.
        { path: 'Lists', role: null, unread: 0, total: 0, selectable: false },
      ],
      [HOME]: [
        { path: 'INBOX', role: 'inbox', unread: 0, total: 1 },
        { path: 'Trash', role: 'trash', unread: 0, total: 0 },
      ],
    },
    messages: {
      '1/INBOX': inbox,
      '2/INBOX': [messageItem(HOME, 'INBOX', 1, { subject: 'From home' })],
    },
    views: Object.fromEntries(inbox.map((item) => [item.ref, messageView(item)])),
    ...overrides,
  }
}

// The first wait after a render: on a busy CI runner the cold mount of the mail screen alone can take a second.
const messagesList = (): Promise<HTMLElement> => screen.findByRole('list', { name: 'Messages' })
const FLAG = '/api/v1/mail/messages/flag'
const TRASH = '/api/v1/mail/messages/trash'

/** Where an outcome is announced: the toast's `polite` region for a result, the toolbar's `assertive` one for a failure. */
function report(live: 'polite' | 'assertive'): HTMLElement {
  const region = document.getElementById(live === 'polite' ? 'toast-status' : 'triage-outcome-alert')
  if (region === null) {
    throw new Error(`no ${live} live region`)
  }
  return region
}

async function reported(live: 'polite' | 'assertive', text: string): Promise<void> {
  await waitFor(() => {
    expect(report(live)).toHaveTextContent(text)
  })
}

/** A promise the test resolves itself, for an answer the fake holds back. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** The live updates stream, opened. */
async function openStream(): Promise<FakeEventSource> {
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
  return source
}

/** A live `folder_changed` event: the folder's counts as the server has them now. */
function sendCounts(source: FakeEventSource, folder: string, unread: number, total: number): void {
  act(() => {
    source.send('folder_changed', { account: WORK, folder, unread, total })
  })
}
const actions = (): Promise<HTMLElement> => screen.findByRole('group', { name: 'Message actions' })
const selection = (): Promise<HTMLElement> => screen.findByRole('group', { name: 'Selected messages' })
const rowLink = (list: HTMLElement, subject: string): HTMLElement =>
  within(list).getByRole('link', { name: new RegExp(`${subject}Preview`) })
/** The row of the message with `subject`, its checkbox and star toggle included. */
function row(list: HTMLElement, subject: string): HTMLElement {
  const item = rowLink(list, subject).closest('li')
  if (item === null) {
    throw new Error(`no row for ${subject}`)
  }
  return item
}
const starToggle = (list: HTMLElement, subject: string): HTMLElement =>
  within(row(list, subject)).getByRole('button', { name: 'Star' })
const handledToggle = (list: HTMLElement, subject: string): HTMLElement =>
  within(row(list, subject)).getByRole('button', { name: 'Handled' })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('triage', () => {
  it('selects rows one by one and all at once', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    expect(screen.queryByRole('group', { name: 'Selected messages' })).not.toBeInTheDocument()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 8' }))
    expect(await selection()).toHaveTextContent('2 selected')

    const all = screen.getByRole('checkbox', { name: 'Select all' })
    expect(all).toHaveProperty('indeterminate', true)
    await userEvent.click(all)
    expect(await selection()).toHaveTextContent('5 selected')
    await userEvent.click(all)
    expect(within(list).queryAllByRole('checkbox', { checked: true })).toHaveLength(0)
    // Select mode stays, nothing selected, until it is left.
    expect(await selection()).toHaveTextContent('0 selected')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: 'Selected messages' })).not.toBeInTheDocument()
  })

  it('selects every row between two checkboxes with Shift+click, and unselects them so', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    const user = userEvent.setup()
    await user.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    await user.keyboard('{Shift>}')
    await user.click(within(list).getByRole('checkbox', { name: 'Select Message 7' }))
    await user.keyboard('{/Shift}')
    expect(await selection()).toHaveTextContent('3 selected')
    expect(within(list).getByRole('checkbox', { name: 'Select Message 8' })).toBeChecked()

    await user.keyboard('{Shift>}')
    await user.click(within(list).getByRole('checkbox', { name: 'Select Message 8' }))
    await user.keyboard('{/Shift}')
    expect(await selection()).toHaveTextContent('1 selected')
    expect(within(list).getByRole('checkbox', { name: 'Select Message 9' })).toBeChecked()
  })

  it('archives the selection: its rows go and the counts follow, without a reload', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 10' }))
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Archive' }))

    await reported('polite', 'Archived 2 messages.')
    expect(within(list).queryByRole('link', { name: /Message 10Preview/ })).not.toBeInTheDocument()
    expect(within(list).queryByRole('link', { name: /Message 9Preview/ })).not.toBeInTheDocument()
    expect(within(list).getAllByRole('listitem')).toHaveLength(3)
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/archive')).toEqual([
      { refs: [unread?.ref, second?.ref], source_folder: 'INBOX' },
    ])
    const folders = screen.getByRole('tree', { name: 'Folders of work' })
    expect(within(folders).getByRole('treeitem', { name: 'Inbox, 2 unread' })).toBeInTheDocument()
    expect(within(folders).getByRole('treeitem', { name: 'Archive, 1 unread' })).toBeInTheDocument()
    // Only the first load of the list and of the folders (each account's once, the sidebar's
    // counts listing them all): nothing was read again.
    expect(fetchMock.mock.calls.filter(([path]) => String(path).includes(`/accounts/${String(WORK)}/folders`))).toHaveLength(1)
  })

  it.each([
    ['folder=Archive', { source_folder: 'Archive' }],
    [`q=${encodeURIComponent(JSON.stringify({ folder: 'Projects', subject: 'x' }))}`, { source_folder: 'Projects' }],
    [`q=${encodeURIComponent(JSON.stringify({ subject: 'x' }))}`, { source_folder: 'INBOX' }],
    [`q=${encodeURIComponent(JSON.stringify({ folder: '*', subject: 'x' }))}`, {}],
  ])('names the folder shown with %s, none over every folder', async (shown, named) => {
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?${shown}&message=${String(second?.ref)}`)

    await screen.findByRole('region', { name: 'Message body' })
    await userEvent.click(within(await actions()).getByRole('button', { name: 'Move to Trash' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/messages/trash')).toEqual([{ refs: [second?.ref], ...named }])
    })
  })

  it('trashes the open message when nothing is selected, and closes it', async () => {
    const fetchMock = stubMailApi(state())
    const history = renderMailApp(`/mail?message=${String(second?.ref)}`)

    await screen.findByRole('region', { name: 'Message body' })
    // The list's toolbar is for a selection; the open message has its own bar.
    expect(screen.queryByRole('group', { name: 'Selected messages' })).not.toBeInTheDocument()
    await userEvent.click(within(await actions()).getByRole('button', { name: 'Move to Trash' }))
    await reported('polite', 'Moved 1 message to Trash.')
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/trash')).toEqual([{ refs: [second?.ref], source_folder: 'INBOX' }])
    await waitFor(() => {
      expect(history.location.search).not.toContain('message=')
    })
    expect(within(await messagesList()).queryByRole('link', { name: /Message 9Preview/ })).not.toBeInTheDocument()
  })

  it('offers no Archive when the archive folder only holds folders', async () => {
    const folders = {
      ...state().folders,
      [WORK]: (state().folders[WORK] ?? []).map((folder) =>
        folder.role === 'archive' ? { ...folder, selectable: false } : folder,
      ),
    }
    stubMailApi(state({ folders }))
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 8' }))
    expect(within(await selection()).getByRole('button', { name: 'Move to Trash' })).toBeInTheDocument()
    expect(within(await selection()).queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument()
  })

  it('moves to a folder from the picker, without Drafts, Sent, the folder they are in or a level holding only folders', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 8' }))
    const move = within(await selection()).getByRole('button', { name: 'Move to…' })
    await userEvent.click(move)
    expect(move).toHaveAttribute('aria-expanded', 'true')
    const picker = screen.getByRole('dialog', { name: 'Move to' })
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Archive',
      'Trash',
      'Projects',
    ])
    // The search box has focus, the first folder highlighted: Enter would choose it.
    expect(within(picker).getByRole('combobox', { name: 'Search Move to' })).toHaveFocus()
    expect(within(picker).getByRole('option', { name: 'Archive' })).toHaveAttribute('aria-selected', 'true')
    await userEvent.click(within(picker).getByRole('option', { name: 'Projects' }))

    await reported('polite', 'Moved 1 message to Projects.')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/move')).toEqual([
      { refs: [third?.ref], folder: 'Projects', source_folder: 'INBOX' },
    ])
    expect(within(list).queryByRole('link', { name: /Message 8Preview/ })).not.toBeInTheDocument()
  })

  it("offers the actions in the user's order, on the bar and, on a phone, under More", async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: !query.includes('min-width'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    stubMailApi(state())
    renderMailApp('/mail', {
      user: {
        username: 'alice',
        is_admin: false,
        time_zone: null,
        mark_read_subfolders: true,
        index_max_age_days: null,
        conversations: true,
        undo_send_seconds: 10,
        appearance: { ...DEFAULT_APPEARANCE, quick_actions: ['handled', 'move', 'archive'] },
      },
    })

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 8' }))
    // Those the saved order lacks come where the default order has them, after the one before them there.
    const order = ['Mark Handled', 'Tag…', 'Move to…', 'Move to another account…', 'Archive', 'Move to Trash', 'Star', 'Mark as unread']
    const bar = await selection()
    expect(within(bar).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual([
      'Stop selecting',
      ...order,
      'More',
    ])
    await userEvent.click(within(bar).getByRole('button', { name: 'More' }))
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([...order, 'Edit actions…'])
  })

  it('moves once on a double tap of a picker entry on a phone, going back once', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: !query.includes('min-width'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    const fetchMock = stubMailApi(state())
    const history = renderMailApp('/mail')
    const back = vi.spyOn(history, 'back')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 8' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Move to…' }))
    const projects = within(screen.getByRole('dialog', { name: 'Move to' })).getByRole('option', { name: 'Projects' })
    act(() => {
      projects.click()
      projects.click()
    })

    await reported('polite', 'Moved 1 message to Projects.')
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/move')).toHaveLength(1)
    expect(back).toHaveBeenCalledOnce()
  })

  it('shows a failed group in the mail wording and updates the others', async () => {
    const results = {
      messages: [messageItem(HOME, 'INBOX', 1, { subject: 'From home' }), messageItem(WORK, 'INBOX', 9)],
      next_cursor: null,
      failures: [],
    }
    stubMailApi(
      state({
        searchResult: results,
        messages: { '1/INBOX': inbox, '2/INBOX': [results.messages[0] ?? messageItem(HOME, 'INBOX', 1)] },
        groupFailures: { '1/INBOX': 'stale_reference' },
      }),
    )
    renderMailApp('/mail?q=%7B%7D')

    const list = await screen.findByRole('list', { name: 'Search results' })
    await userEvent.click(await selectAllBox())
    // Not every account of the selection has an Archive folder.
    expect(within(await selection()).queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument()
    // Two accounts: no one folder list to move to.
    expect(within(await selection()).queryByRole('button', { name: 'Move to…' })).not.toBeInTheDocument()
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Move to Trash' }))

    await reported('assertive', 'Moved 1 message to Trash.')
    const alert = report('assertive')
    expect(alert).toHaveAttribute('role', 'alert')
    expect(alert).toHaveTextContent('Some messages could not be changed:')
    // The folder as the sidebar names it.
    expect(alert).toHaveTextContent('work, Inbox: This message is out of date')
    expect(alert).not.toHaveTextContent('Server text')
    expect(report('polite')).toBeEmptyDOMElement()
    expect(within(list).queryByRole('link', { name: /From home/ })).not.toBeInTheDocument()
    // Every row left the list at once, the failed one back on it: a list drawn anew.
    expect(rowLink(await screen.findByRole('list', { name: 'Search results' }), 'Message 9')).toBeInTheDocument()
    // The failed row stays selected, for another try.
    expect(await selection()).toHaveTextContent('1 selected')
  })

  it('words a batch where every group failed as the refusal', async () => {
    stubMailApi(state({ groupFailures: { '1/INBOX': 'not_found' } }))
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Archive' }))
    await reported('assertive', 'Not every message is still in that folder. Reload the list.')
    expect(rowLink(list, 'Message 9')).toBeInTheDocument()
    // The notice's text is hidden from screen readers; the region holding it describes the button.
    expect(screen.getByRole('button', { name: 'Dismiss' })).toHaveAccessibleDescription(
      'Not every message is still in that folder. Reload the list.',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(report('assertive')).toBeEmptyDOMElement()
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument()
  })

  it('stars, unstars and marks read and unread in place', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    const group = await selection()
    await userEvent.click(within(group).getByRole('button', { name: 'Star' }))
    await reported('polite', 'Starred 1 message.')
    // In select mode the row's own toggles are away: its marks say it.
    expect(rowLink(list, 'Message 9')).toHaveAccessibleName(/Starred/)
    await userEvent.click(within(group).getByRole('button', { name: 'Unstar' }))
    await waitFor(() => {
      expect(rowLink(list, 'Message 9')).not.toHaveAccessibleName(/Starred/)
    })

    await userEvent.click(within(group).getByRole('button', { name: 'Mark as unread' }))
    expect(await within(list).findByRole('link', { name: /Unread:\s*Message 9Preview/ })).toBeInTheDocument()
    const folders = screen.getByRole('tree', { name: 'Folders of work' })
    expect(within(folders).getByRole('treeitem', { name: 'Inbox, 4 unread' })).toBeInTheDocument()
    await userEvent.click(within(group).getByRole('button', { name: 'Mark as read' }))
    expect(await within(folders).findByRole('treeitem', { name: 'Inbox, 3 unread' })).toBeInTheDocument()
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/flag')).toEqual([
      { refs: [second?.ref], flagged: true },
      { refs: [second?.ref], flagged: false },
      { refs: [second?.ref], seen: false },
      { refs: [second?.ref], seen: true },
    ])
  })

  it('marks and clears Handled from the toolbar and from the row, in place', async () => {
    const fetchMock = stubMailApi(state({ keywords: { [WORK]: true } }))
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    const group = await selection()
    await userEvent.click(within(group).getByRole('button', { name: 'Mark Handled' }))
    await reported('polite', 'Marked 1 message Handled.')
    expect(rowLink(list, 'Message 9')).toHaveAccessibleName(/Handled/)
    await userEvent.click(within(group).getByRole('button', { name: 'Clear Handled' }))
    await reported('polite', 'Cleared Handled on 1 message.')
    expect(rowLink(list, 'Message 9')).not.toHaveAccessibleName(/Handled/)

    // Out of select mode, the row's own toggle.
    await userEvent.click(within(group).getByRole('button', { name: 'Stop selecting' }))
    expect(handledToggle(list, 'Message 9')).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(handledToggle(list, 'Message 8'))
    await reported('polite', 'Marked 1 message Handled.')
    expect(handledToggle(list, 'Message 8')).toHaveAttribute('aria-pressed', 'true')
    expect(handledToggle(list, 'Message 8')).toHaveAttribute('title', 'Clear Handled')
    expect(starToggle(list, 'Message 8')).toHaveAttribute('aria-pressed', 'false')
    expect(bodiesTo(fetchMock, FLAG)).toEqual([
      { refs: [second?.ref], handled: true },
      { refs: [second?.ref], handled: false },
      { refs: [third?.ref], handled: true },
    ])
  })

  it('marks Handled as the star where the account keeps it so, the two toggles going together, with one mark', async () => {
    const fetchMock = stubMailApi(state({ handled: { [WORK]: 'star' }, keywords: { [WORK]: false } }))
    renderMailApp('/mail')

    const list = await messagesList()
    expect(handledToggle(list, 'Message 9')).toHaveAttribute('aria-disabled', 'false')
    expect(starToggle(list, 'Message 9')).toHaveAttribute('title', "Star (the star is this account's Handled mark)")
    const select9 = async (): Promise<HTMLElement> => {
      await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
      return selection()
    }
    const stop = async (): Promise<void> => {
      await userEvent.click(within(await selection()).getByRole('button', { name: 'Stop selecting' }))
    }
    await userEvent.click(within(await select9()).getByRole('button', { name: 'Mark Handled' }))
    await reported('polite', 'Marked 1 message Handled.')
    expect(within(row(list, 'Message 9')).getByRole('img', { name: 'Starred' })).toBeInTheDocument()
    expect(within(row(list, 'Message 9')).queryByRole('img', { name: 'Handled' })).not.toBeInTheDocument()
    await stop()
    expect(starToggle(list, 'Message 9')).toHaveAttribute('aria-pressed', 'true')
    expect(handledToggle(list, 'Message 9')).toHaveAttribute('aria-pressed', 'true')

    // Starred, it is Handled.
    await userEvent.click(starToggle(list, 'Message 9'))
    expect(await within(await select9()).findByRole('button', { name: 'Mark Handled' })).toBeInTheDocument()
    await stop()
    await userEvent.click(starToggle(list, 'Message 9'))
    await userEvent.click(await within(await select9()).findByRole('button', { name: 'Clear Handled' }))
    await reported('polite', 'Cleared Handled on 1 message.')
    await stop()
    expect(starToggle(list, 'Message 9')).toHaveAttribute('aria-pressed', 'false')
    expect(handledToggle(list, 'Message 9')).toHaveAttribute('aria-pressed', 'false')
    expect(bodiesTo(fetchMock, FLAG)).toEqual([
      { refs: [second?.ref], handled: true },
      { refs: [second?.ref], flagged: false },
      { refs: [second?.ref], flagged: true },
      { refs: [second?.ref], handled: false },
    ])
  })

  it("greys Handled out, saying why, where the account's server keeps no keywords", async () => {
    const fetchMock = stubMailApi(state({ keywords: { [WORK]: false } }))
    renderMailApp(`/mail?message=${String(second?.ref)}`)

    const list = await messagesList()
    const button = within(await actions()).getByRole('button', { name: 'Mark Handled' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleDescription('Mark Handled (t): the mail server cannot keep the Handled mark')
    await userEvent.click(button)
    await userEvent.keyboard('t')
    const toggle = handledToggle(list, 'Message 9')
    expect(toggle).toHaveAttribute('aria-disabled', 'true')
    expect(toggle).toHaveAccessibleDescription('Mark Handled: the mail server cannot keep the Handled mark')
    await userEvent.click(toggle)
    // The star is still there to mark with.
    await userEvent.keyboard('s')
    await reported('polite', 'Starred 1 message.')
    expect(bodiesTo(fetchMock, FLAG)).toEqual([{ refs: [second?.ref], flagged: true }])
  })

  it("offers Handled where keywords are not known, and reports the server's refusal", async () => {
    stubMailApi(state({ groupFailures: { '1/INBOX': 'unsupported' } }))
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Mark Handled' }))
    await reported('assertive', 'The mail server does not support this.')
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Stop selecting' }))
    expect(handledToggle(list, 'Message 9')).toHaveAttribute('aria-pressed', 'false')

    await userEvent.click(handledToggle(list, 'Message 8'))
    await reported('assertive', 'The mail server does not support this.')
    expect(handledToggle(list, 'Message 8')).toHaveAttribute('aria-pressed', 'false')
  })

  it("stars and unstars one row from its star, leaving the open message as it is and selecting nothing", async () => {
    const fetchMock = stubMailApi(state())
    const history = renderMailApp(`/mail?message=${String(third?.ref)}`)

    const list = await messagesList()
    const star = starToggle(list, 'Message 9')
    expect(star).toHaveAccessibleName('Star')
    expect(star).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(star)

    await reported('polite', 'Starred 1 message.')
    expect(starToggle(list, 'Message 9')).toHaveAccessibleName('Star')
    expect(starToggle(list, 'Message 9')).toHaveAttribute('title', 'Unstar')
    expect(starToggle(list, 'Message 9')).toHaveAttribute('aria-pressed', 'true')
    expect(history.location.search).toContain(`message=${String(third?.ref)}`)
    expect(screen.queryByRole('group', { name: 'Selected messages' })).not.toBeInTheDocument()
    expect(within(list).getByRole('checkbox', { name: 'Select Message 9' })).not.toBeChecked()

    await userEvent.click(starToggle(list, 'Message 9'))
    await reported('polite', 'Unstarred 1 message.')
    expect(starToggle(list, 'Message 9')).toHaveAttribute('aria-pressed', 'false')
    expect(bodiesTo(fetchMock, FLAG)).toEqual([
      { refs: [second?.ref], flagged: true },
      { refs: [second?.ref], flagged: false },
    ])
    expect(history.location.search).toContain(`message=${String(third?.ref)}`)
  })

  it("reports a row's star that failed in the toolbar's notice, leaving the row as it was", async () => {
    stubMailApi(state({ groupFailures: { '1/INBOX': 'not_found' } }))
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(starToggle(list, 'Message 9'))
    await reported('assertive', 'Not every message is still in that folder. Reload the list.')
    expect(starToggle(list, 'Message 9')).toHaveAttribute('aria-pressed', 'false')
  })

  it("leaves the s shortcut on the open message after a row's star was clicked", async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?message=${String(third?.ref)}`)

    const list = await messagesList()
    await userEvent.click(starToggle(list, 'Message 9'))
    await reported('polite', 'Starred 1 message.')
    // Focus is on the row's star: a button, so s is still a shortcut, and it acts on the open message.
    expect(document.activeElement).toBe(starToggle(list, 'Message 9'))
    await userEvent.keyboard('s')
    await waitFor(() => {
      expect(starToggle(list, 'Message 8')).toHaveAttribute('aria-pressed', 'true')
    })
    expect(bodiesTo(fetchMock, FLAG)).toEqual([
      { refs: [second?.ref], flagged: true },
      { refs: [third?.ref], flagged: true },
    ])
  })

  it('stars a row at once while another action runs, and sends the star once that one has answered', async () => {
    const archive = deferred()
    const fetchMock = stubMailApi(
      state({
        hold: (request) => (request === 'POST /api/v1/mail/messages/archive' ? archive.promise : undefined),
      }),
    )
    renderMailApp(`/mail?message=${String(third?.ref)}`)

    const list = await messagesList()
    await userEvent.click(within(await actions()).getByRole('button', { name: 'Archive' }))
    const star = starToggle(list, 'Message 9')
    expect(star).toHaveAttribute('aria-disabled', 'false')
    await userEvent.click(star)
    expect(starToggle(list, 'Message 9')).toHaveAttribute('aria-pressed', 'true')
    // In the order given: the star waits for the archive's answer.
    expect(bodiesTo(fetchMock, FLAG)).toEqual([])

    archive.resolve()
    // The toast is the last action's.
    await reported('polite', 'Starred 1 message.')
    expect(bodiesTo(fetchMock, FLAG)).toEqual([{ refs: [second?.ref], flagged: true }])
    expect(starToggle(list, 'Message 9')).toHaveAttribute('aria-pressed', 'true')
  })

  it('takes the rows off the list at once, before the server answers', async () => {
    const archive = deferred()
    stubMailApi(state({ hold: (request) => (request === 'POST /api/v1/mail/messages/archive' ? archive.promise : undefined) }))
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Archive' }))
    await waitFor(() => {
      expect(within(list).queryByRole('link', { name: /Message 9Preview/ })).not.toBeInTheDocument()
    })
    expect(report('polite')).toBeEmptyDOMElement()

    archive.resolve()
    await reported('polite', 'Archived 1 message.')
    expect(within(list).queryByRole('link', { name: /Message 9Preview/ })).not.toBeInTheDocument()
  })

  it('brings the rows back, still selected, when the server refuses the move', async () => {
    stubMailApi(state({ refuse: { 'POST /api/v1/mail/messages/trash': { status: 503, body: { code: 'server_error', message: 'x' } } } }))
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Move to Trash' }))

    await waitFor(() => {
      expect(report('assertive')).not.toBeEmptyDOMElement()
    })
    expect(rowLink(await messagesList(), 'Message 9')).toBeInTheDocument()
    expect(await selection()).toHaveTextContent('1 selected')
  })

  it("keeps a trashed Gmail row hidden though the server answers for the Inbox it was listed under, not All Mail", async () => {
    const ALL_MAIL = '[Gmail]/All Mail'
    // Gmail's Inbox lists All Mail's rows; the server acts on the Inbox copy and answers for INBOX,
    // and its index lists the message until it has caught up: here, always.
    const answered = {
      results: [{ account: WORK, folder: 'INBOX', ok: true, count: 1, new_refs: [], destination_account: null, junk: null, flags: [], error: null }],
    }
    stubMailApi(
      state({
        messages: {
          '1/INBOX': [
            messageItem(WORK, ALL_MAIL, 8, { subject: 'Kept', listed_folder: 'INBOX' }),
            messageItem(WORK, ALL_MAIL, 7, { subject: 'Trashed', listed_folder: 'INBOX' }),
          ],
        },
        refuse: { 'POST /api/v1/mail/messages/trash': { status: 200, body: answered } },
      }),
    )
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(await within(list).findByRole('checkbox', { name: 'Select Trashed' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Move to Trash' }))
    await reported('polite', 'Moved 1 message to Trash.')
    expect(within(list).queryByRole('link', { name: /TrashedPreview/ })).not.toBeInTheDocument()
    expect(rowLink(list, 'Kept')).toBeInTheDocument()
  })

  it('keeps a trashed row hidden when Mail is opened again while the server still lists it', async () => {
    // The server's lists (its index) can list a message for a while after it moved: here, always.
    const answered = {
      results: [
        { account: WORK, folder: 'INBOX', ok: true, count: 1, new_refs: [], destination_account: null, junk: null, flags: [], error: null },
      ],
    }
    stubMailApi(state({ refuse: { 'POST /api/v1/mail/messages/trash': { status: 200, body: answered } } }))
    const history = renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Move to Trash' }))
    await reported('polite', 'Moved 1 message to Trash.')

    act(() => {
      history.push('/')
    })
    await waitFor(() => {
      expect(screen.queryByRole('list', { name: 'Messages' })).not.toBeInTheDocument()
    })
    act(() => {
      history.push('/mail')
    })
    const again = await messagesList()
    expect(rowLink(again, 'Message 8')).toBeInTheDocument()
    expect(within(again).queryByRole('link', { name: /Message 9Preview/ })).not.toBeInTheDocument()
  })

  it('shows a row again when the answer leaves it out: what became of it is not known', async () => {
    stubMailApi(state({ refuse: { 'POST /api/v1/mail/messages/trash': { status: 200, body: { results: [] } } } }))
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Move to Trash' }))

    await waitFor(async () => {
      expect(rowLink(await messagesList(), 'Message 9')).toBeInTheDocument()
    })
  })

  it('shows a star at once, before the server answers', async () => {
    const flag = deferred()
    stubMailApi(state({ hold: (request) => (request === 'POST /api/v1/mail/messages/flag' ? flag.promise : undefined) }))
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(starToggle(list, 'Message 9'))
    await waitFor(() => {
      expect(starToggle(list, 'Message 9')).toHaveAttribute('aria-pressed', 'true')
    })
    flag.resolve()
    await reported('polite', 'Starred 1 message.')
  })

  it('takes back a star the server refuses', async () => {
    stubMailApi(state({ refuse: { 'POST /api/v1/mail/messages/flag': { status: 503, body: { code: 'server_error', message: 'x' } } } }))
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(starToggle(list, 'Message 9'))
    await waitFor(() => {
      expect(report('assertive')).not.toBeEmptyDOMElement()
    })
    expect(starToggle(list, 'Message 9')).toHaveAttribute('aria-pressed', 'false')
  })

  it('announces the same outcome again: the region empties while the next action runs', async () => {
    const secondArchive = deferred()
    let archives = 0
    stubMailApi(
      state({
        hold: (request) => {
          if (request === 'POST /api/v1/mail/messages/archive') {
            archives += 1
            return archives === 2 ? secondArchive.promise : undefined
          }
          return undefined
        },
      }),
    )
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Archive' }))
    await reported('polite', 'Archived 1 message.')
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 8' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Archive' }))
    await waitFor(() => {
      expect(report('polite')).toBeEmptyDOMElement()
    })
    secondArchive.resolve()
    await reported('polite', 'Archived 1 message.')
    expect(within(list).queryByRole('link', { name: /Message 8Preview/ })).not.toBeInTheDocument()
  })

  it('lists a folder that failed in several batches once', async () => {
    const many = (account: number, count: number): ReturnType<typeof messageItem>[] =>
      Array.from({ length: count }, (_, index) => messageItem(account, 'INBOX', 1000 - index))
    const work = many(WORK, 60)
    const home = many(HOME, 50)
    stubMailApi(
      state({
        messages: { '1/INBOX': work, '2/INBOX': home },
        searchResult: { messages: [...work, ...home], next_cursor: null, failures: [] },
        // The first batch is all work: refused whole; the second fails work's group in a 200.
        groupFailures: { '1/INBOX': 'stale_reference' },
      }),
    )
    renderMailApp('/mail?q=%7B%7D')

    await screen.findByRole('list', { name: 'Search results' })
    await userEvent.click(await selectAllBox())
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Move to Trash' }))

    await reported('assertive', 'Moved 50 messages to Trash.')
    expect(within(report('assertive')).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('work, Inbox: This message is out of date'),
    ])
  })

  it('sends a large selection 50 at a time, and reports a refused batch without stopping', async () => {
    const many = (account: number, folder: string, count: number): ReturnType<typeof messageItem>[] =>
      Array.from({ length: count }, (_, index) => messageItem(account, folder, 1000 - index))
    const work = many(WORK, 'INBOX', 50)
    const projects = many(WORK, 'Projects', 50)
    const home = many(HOME, 'INBOX', 10)
    const fetchMock = stubMailApi(
      state({
        messages: { '1/INBOX': work, '1/Projects': projects, '2/INBOX': home },
        searchResult: { messages: [...work, ...projects, ...home], next_cursor: null, failures: [] },
        // The second batch is all Projects: refused as a whole.
        groupFailures: { '1/Projects': 'stale_reference' },
      }),
    )
    renderMailApp('/mail?q=%7B%7D')

    await screen.findByRole('list', { name: 'Search results' })
    await userEvent.click(await selectAllBox())
    expect(await selection()).toHaveTextContent('110 selected')
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Move to Trash' }))

    await reported('assertive', 'Moved 60 messages to Trash.')
    expect(report('assertive')).toHaveTextContent('work, Projects: This message is out of date')
    expect((bodiesTo(fetchMock, TRASH) as { refs: string[] }[]).map((body) => body.refs)).toEqual([
      work.map((item) => item.ref),
      projects.map((item) => item.ref),
      home.map((item) => item.ref),
    ])
    expect(await selection()).toHaveTextContent('50 selected')
  })

  it('starts a new folder from what it reads: no selection, no flags changed before', async () => {
    const fake = state({ messages: { '1/INBOX': inbox, '1/Projects': [] } })
    stubMailApi(fake)
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Mark as unread' }))
    expect(await within(list).findByRole('link', { name: /Unread:\s*Message 9Preview/ })).toBeInTheDocument()
    // Another client reads it meanwhile.
    fake.messages['1/INBOX'] = (fake.messages['1/INBOX'] ?? []).map((item) =>
      item.ref === second?.ref ? { ...item, flags: { ...item.flags, seen: true } } : item,
    )

    const folders = screen.getByRole('tree', { name: 'Folders of work' })
    await userEvent.click(within(folders).getByRole('treeitem', { name: 'Projects' }))
    expect(await screen.findByText('No messages in this folder.')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Selected messages' })).not.toBeInTheDocument()
    await userEvent.click(within(folders).getByRole('treeitem', { name: /^Inbox/ }))

    const again = await messagesList()
    expect(within(again).getByRole('checkbox', { name: 'Select Message 9' })).not.toBeChecked()
    expect(rowLink(again, 'Message 9')).not.toHaveAccessibleName(/Unread:/)
  })

  it('reads on, without calling the folder empty, once every loaded row moved away', async () => {
    const long = Array.from({ length: 26 }, (_, index) => messageItem(WORK, 'INBOX', 100 - index))
    stubMailApi(state({ messages: { '1/INBOX': long } }))
    renderMailApp('/mail')

    await messagesList()
    await userEvent.click(await selectAllBox())
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Archive' }))
    await reported('polite', 'Archived 25 messages.')
    expect(screen.queryByText('No messages in this folder.')).not.toBeInTheDocument()
    expect(rowLink(await messagesList(), 'Message 75')).toBeInTheDocument()
  })

  it('goes on below the last loaded row once it moved away, showing no row twice', async () => {
    const long = Array.from({ length: 26 }, (_, index) => messageItem(WORK, 'INBOX', 100 - index))
    stubMailApi(state({ messages: { '1/INBOX': long } }))
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 76' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Archive' }))
    await reported('polite', 'Archived 1 message.')

    scrollListToEnd()
    expect(await within(list).findByRole('link', { name: /Message 75Preview/ })).toBeInTheDocument()
    const subjects = within(list)
      .getAllByRole('link')
      .map((link) => /Message \d+/.exec(link.textContent)?.[0])
    expect(subjects).toEqual(long.filter((item) => item.subject !== 'Message 76').map((item) => item.subject))
  })

  it('hides Archive for an account without an Archive folder', async () => {
    stubMailApi(state())
    renderMailApp('/mail?account=2')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select From home' }))
    const group = await selection()
    expect(within(group).getByRole('button', { name: 'Move to Trash' })).toBeInTheDocument()
    expect(within(group).queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument()
  })
})

describe('rows', () => {
  const STARRED = { seen: true, flagged: true, answered: false, forwarded: false, draft: false, handled: true }
  const ALICE: UserJson = {
    username: 'alice',
    is_admin: false,
    time_zone: null,
    mark_read_subfolders: true,
    index_max_age_days: null,
    conversations: true,
    undo_send_seconds: 10,
    appearance: { ...DEFAULT_APPEARANCE, density: 'compact' },
  }
  const box = (list: HTMLElement, subject: string): HTMLElement => within(list).getByRole('checkbox', { name: `Select ${subject}` })

  it('keeps a hidden real checkbox per row, named for its subject, and draws no box', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    expect(box(list, 'Message 9')).toHaveClass('sr-only')
    expect(box(list, 'Message 9')).not.toBeChecked()
    expect(list).toHaveAttribute('data-density', 'comfortable')
    expect(within(list).getByText('Preview of 9')).toBeInTheDocument()
    // No marks until select mode starts.
    expect(list.querySelector('[data-select-mark]')).toBeNull()
    await userEvent.click(box(list, 'Message 9'))
    expect(box(list, 'Message 9')).toBeChecked()
    expect(box(list, 'Message 9')).toHaveClass('sr-only')
    // The row outlines itself while its hidden checkbox has the keyboard's focus.
    expect(row(list, 'Message 9')).toHaveClass('has-[input:focus-visible]:outline-2')
  })

  it('shows a set star and Handled as marks by the date, the toggles over the row', async () => {
    stubMailApi(state({ messages: { '1/INBOX': [messageItem(WORK, 'INBOX', 3, { flags: STARRED }), ...inbox.slice(1)] } }))
    renderMailApp('/mail')

    const list = await messagesList()
    const marked = row(list, 'Message 3')
    expect(within(marked).getByRole('img', { name: 'Starred' })).toHaveClass('text-star')
    expect(within(marked).getByRole('img', { name: 'Handled' })).toBeInTheDocument()
    const toggles = within(marked).getByRole('button', { name: 'Star', pressed: true }).parentElement
    expect(toggles).toHaveClass('absolute', 'opacity-0', 'pointer-events-none')
    // Not on a touch screen, where they would crowd the row: the message's actions and a swipe do it.
    expect(toggles).toHaveClass('pointer-coarse:sr-only')
    expect(toggles).not.toHaveClass('pointer-coarse:opacity-100')
    // The date under them shows none of itself past their edge, but only where they show.
    const date = within(marked).getByRole('img', { name: 'Starred' }).nextElementSibling
    expect(date).toHaveClass(
      'group-has-data-row-actions/row:group-hover/row:text-transparent',
      'group-has-data-row-actions/row:group-focus-within/row:text-transparent',
      'pointer-coarse:text-muted-foreground!',
    )
    expect(within(row(list, 'Message 9')).queryByRole('img', { name: 'Starred' })).not.toBeInTheDocument()
  })

  it('starts select mode with the row a finger is held on selected, opening nothing', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    const link = rowLink(list, 'Message 9')
    fireEvent.pointerDown(link, { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 20 })
    await waitFor(() => {
      expect(box(list, 'Message 9')).toBeChecked()
    })
    // The browser's own long press (a menu) does nothing, and the lifted finger's click opens nothing.
    expect(fireEvent.contextMenu(link)).toBe(false)
    fireEvent.pointerUp(link, { pointerId: 1, pointerType: 'touch' })
    fireEvent.click(link)
    expect(link).not.toHaveAttribute('aria-current')
    // Select mode started with it: the other rows show an empty circle.
    expect(await selection()).toHaveTextContent('1 selected')
    expect(row(list, 'Message 8').querySelector('[data-select-mark]')).not.toBeNull()
  })

  it('highlights the whole open row, its checkbox gutter too', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    expect(row(list, 'Message 9')).not.toHaveClass('bg-accent')
    await userEvent.click(rowLink(list, 'Message 9'))
    await waitFor(() => {
      expect(row(list, 'Message 9')).toHaveClass('bg-accent')
    })
    expect(row(list, 'Message 8')).not.toHaveClass('bg-accent')
  })

  /** A row's sender, date and subject, as its link draws them. */
  function parts(link: HTMLElement): { sender: Element | null; date: Element | null; subject: Element | null } {
    const [top, subject] = link.children
    return { sender: top?.firstElementChild ?? null, date: top?.lastElementChild ?? null, subject: subject ?? null }
  }

  it('marks an unread row with a dot before its subject, bold text and a date in the accent, and dims a read one', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    const fresh = rowLink(list, 'Message 10')
    const { sender, date, subject } = parts(fresh)
    // The dot comes first in the subject's line, and a screen reader reads it as a word.
    const dot = subject?.firstElementChild
    expect(dot).toHaveAttribute('data-unread-dot')
    expect(dot).toHaveClass('rounded-full', 'bg-primary', 'inline-block')
    expect(dot).toHaveTextContent('Unread:')
    expect(within(fresh).getByText('Unread:')).toHaveClass('sr-only')
    expect(sender).toHaveClass('font-bold')
    expect(subject).toHaveClass('font-bold')
    expect(subject).not.toHaveClass('text-muted-foreground')
    // In the accent on a touch screen too, where the date hides under nothing; over it, the row's
    // actions still hide it.
    expect(date).toHaveClass('text-primary', 'pointer-coarse:text-primary!', 'group-has-data-row-actions/row:group-hover/row:text-transparent')
    expect(date).not.toHaveClass('text-muted-foreground')

    const read = rowLink(list, 'Message 9')
    const dimmed = parts(read)
    expect(read.querySelector('[data-unread-dot]')).toBeNull()
    expect(read).not.toHaveTextContent('Unread:')
    for (const part of [dimmed.sender, dimmed.subject, dimmed.date]) {
      expect(part).toHaveClass('text-muted-foreground')
      expect(part).not.toHaveClass('font-bold')
    }
    expect(dimmed.date).toHaveClass('pointer-coarse:text-muted-foreground!')
  })

  it('keeps the unread marks on the open row and in a compact list', async () => {
    // Marking it read fails: the open row stays unread.
    stubMailApi(state({ refuse: { 'POST /api/v1/mail/messages/flag': refusal(429, 'busy') } }))
    renderMailApp(`/mail?message=${String(unread?.ref)}`, { user: ALICE })

    await screen.findByRole('region', { name: 'Message body' })
    const list = await messagesList()
    expect(list).toHaveAttribute('data-density', 'compact')
    const link = within(list).getByRole('link', { name: /Unread:\s*Message 10/ })
    await waitFor(() => {
      expect(link.closest('li')).toHaveClass('bg-accent', 'hover:bg-accent')
    })
    const { sender, date, subject } = parts(link)
    expect(subject?.firstElementChild).toHaveAttribute('data-unread-dot')
    expect(sender).toHaveClass('font-bold')
    expect(date).toHaveClass('text-primary')
  })

  it('leaves the opening out of a compact row', async () => {
    stubMailApi(state())
    renderMailApp('/mail', { user: ALICE })

    const list = await messagesList()
    expect(list).toHaveAttribute('data-density', 'compact')
    expect(within(list).getByRole('link', { name: /Message 9/ })).toBeInTheDocument()
    expect(within(list).queryByText('Preview of 9')).not.toBeInTheDocument()
  })

  it('puts a one-line row on one line where the list is wide enough, the opening after the subject', async () => {
    stubMailApi(state())
    renderMailApp('/mail', { user: { ...ALICE, appearance: { ...DEFAULT_APPEARANCE, density: 'one_line' } } })

    const list = await messagesList()
    expect(list).toHaveAttribute('data-density', 'one_line')
    expect(list.parentElement).toHaveClass('@container')
    const link = within(list).getByRole('link', { name: /Message 9/ })
    expect(link).toHaveClass('@md:flex-row', 'px-3', 'py-1.5')
    const { sender, subject } = parts(link)
    expect(sender).toHaveClass('@md:-order-2', '@md:w-32')
    expect(subject).toHaveClass('@md:-order-1', '@md:flex-1')
    // The opening only on one line: a narrow list shows the row as compact, without it.
    const opening = within(link).getByText('· Preview of 9')
    expect(opening).toHaveClass('hidden', '@md:inline')
  })
})

describe('marking read on open', () => {
  it('marks an unread message read once its view loads, and updates the row and count', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    const folders = await screen.findByRole('tree', { name: 'Folders of work' })
    expect(within(folders).getByRole('treeitem', { name: 'Inbox, 3 unread' })).toBeInTheDocument()
    await userEvent.click(within(list).getByRole('link', { name: /Unread:\s*Message 10Preview/ }))
    expect(await within(folders).findByRole('treeitem', { name: 'Inbox, 2 unread' })).toBeInTheDocument()
    expect(within(list).queryByRole('link', { name: /Unread:/ })).not.toBeInTheDocument()
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/flag')).toEqual([{ refs: [unread?.ref], seen: true }])
    // Nothing reported: it is not an action of the user's.
    expect(report('polite')).toBeEmptyDOMElement()

    // Marked unread again while open, it stays so.
    await userEvent.click(screen.getByRole('button', { name: 'Mark as unread' }))
    expect(await within(list).findByRole('link', { name: /Unread:\s*Message 10Preview/ })).toBeInTheDocument()
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/flag')).toHaveLength(2)
  })

  it('leaves a read message alone', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?message=${String(second?.ref)}`)

    await screen.findByRole('region', { name: 'Message body' })
    await actions()
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/flag')).toEqual([])
  })

  it('leaves it unread, without a word, when marking fails', async () => {
    stubMailApi(state({ refuse: { 'POST /api/v1/mail/messages/flag': refusal(429, 'busy') } }))
    renderMailApp(`/mail?message=${String(unread?.ref)}`)

    await screen.findByRole('region', { name: 'Message body' })
    const list = await messagesList()
    expect(await screen.findByRole('button', { name: 'Mark as read' })).toBeInTheDocument()
    expect(within(list).getByRole('link', { name: /Unread:\s*Message 10Preview/ })).toBeInTheDocument()
    for (const alert of screen.getAllByRole('alert')) {
      expect(alert).toBeEmptyDOMElement()
    }
  })

  it('sends the next action on that message only once the mark-read has answered', async () => {
    const markRead = deferred()
    let held = false
    const fetchMock = stubMailApi(
      state({
        hold: (request) => {
          if (request === `POST ${FLAG}` && !held) {
            held = true
            return markRead.promise
          }
          return undefined
        },
      }),
    )
    renderMailApp(`/mail?message=${String(unread?.ref)}`)
    await screen.findByRole('region', { name: 'Message body' })
    const folders = await screen.findByRole('tree', { name: 'Folders of work' })
    await waitFor(() => {
      expect(bodiesTo(fetchMock, FLAG)).toHaveLength(1)
    })

    await userEvent.keyboard('u')
    // The reader's choice waits for the mark-read still in flight.
    expect(bodiesTo(fetchMock, FLAG)).toEqual([{ refs: [unread?.ref], seen: true }])
    markRead.resolve()
    await waitFor(() => {
      expect(bodiesTo(fetchMock, FLAG)).toEqual([
        { refs: [unread?.ref], seen: true },
        { refs: [unread?.ref], seen: false },
      ])
    })
    // Applied in that order too: unread, as chosen, and the count as it started.
    expect(await within(await messagesList()).findByRole('link', { name: /Unread:\s*Message 10Preview/ })).toBeInTheDocument()
    await waitFor(() => {
      expect(within(folders).getByRole('treeitem', { name: 'Inbox, 3 unread' })).toBeInTheDocument()
    })
  })
})

describe('live counts over guessed ones', () => {
  /** The fake's state, the first answer to `request` held back until the returned `release`. */
  function holding(request: string): { fake: FakeMailState; release: () => void } {
    const answer = deferred()
    let held = false
    const fake = state({
      hold: (each) => {
        if (each === request && !held) {
          held = true
          return answer.promise
        }
        return undefined
      },
    })
    return { fake, release: answer.resolve }
  }

  it('keeps the live count that arrived before the mark-read answered, instead of taking one off it again', async () => {
    stubEventSource()
    const { fake, release } = holding(`POST ${FLAG}`)
    const fetchMock = stubMailApi(fake)
    renderMailApp(`/mail?message=${String(unread?.ref)}`)
    const source = await openStream()
    const folders = await screen.findByRole('tree', { name: 'Folders of work' })
    await waitFor(() => {
      expect(bodiesTo(fetchMock, FLAG)).toHaveLength(1)
    })

    sendCounts(source, 'INBOX', 2, 5)
    expect(await within(folders).findByRole('treeitem', { name: 'Inbox, 2 unread' })).toBeInTheDocument()
    release()
    const list = await messagesList()
    await waitFor(() => {
      expect(within(list).queryByRole('link', { name: /Unread:/ })).not.toBeInTheDocument()
    })
    expect(within(folders).getByRole('treeitem', { name: 'Inbox, 2 unread' })).toBeInTheDocument()
  })

  it('takes the live count that arrives after the answer as it is', async () => {
    stubEventSource()
    stubMailApi(state())
    renderMailApp(`/mail?message=${String(unread?.ref)}`)
    const source = await openStream()
    const folders = await screen.findByRole('tree', { name: 'Folders of work' })

    expect(await within(folders).findByRole('treeitem', { name: 'Inbox, 2 unread' })).toBeInTheDocument()
    sendCounts(source, 'INBOX', 2, 5)
    expect(within(folders).getByRole('treeitem', { name: 'Inbox, 2 unread' })).toBeInTheDocument()
  })

  it('still guesses the folders no live count came for since the request started', async () => {
    stubEventSource()
    const { fake, release } = holding('POST /api/v1/mail/messages/archive')
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail')
    const list = await messagesList()
    const source = await openStream()
    const folders = await screen.findByRole('tree', { name: 'Folders of work' })

    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 10' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Archive' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/messages/archive')).toHaveLength(1)
    })
    sendCounts(source, 'Archive', 1, 3)
    release()

    await reported('polite', 'Archived 1 message.')
    // Archive as the server said, not one more; Inbox by the guess, as nothing live came for it.
    expect(within(folders).getByRole('treeitem', { name: 'Archive, 1 unread' })).toBeInTheDocument()
    expect(within(folders).getByRole('treeitem', { name: 'Inbox, 2 unread' })).toBeInTheDocument()
  })

  it('guesses again for a request started after the live count arrived', async () => {
    stubEventSource()
    stubMailApi(state())
    renderMailApp('/mail')
    const list = await messagesList()
    const source = await openStream()
    const folders = await screen.findByRole('tree', { name: 'Folders of work' })

    sendCounts(source, 'INBOX', 4, 6)
    expect(await within(folders).findByRole('treeitem', { name: 'Inbox, 4 unread' })).toBeInTheDocument()
    await userEvent.click(within(list).getByRole('link', { name: /Unread:\s*Message 10Preview/ }))
    expect(await within(folders).findByRole('treeitem', { name: 'Inbox, 3 unread' })).toBeInTheDocument()
  })
})

describe('message context menu', () => {
  it('acts on the row alone outside select mode', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    fireEvent.contextMenu(rowLink(list, 'Message 8'), { clientX: 40, clientY: 60 })
    const menu = screen.getByRole('menu', { name: 'Actions for Message 8' })
    expect(within(menu).getByRole('menuitem', { name: 'Reply' })).toHaveFocus()
    expect(within(menu).getByRole('menuitem', { name: 'Archive' })).toHaveAttribute('aria-keyshortcuts', 'e')
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Archive' }))

    await reported('polite', 'Archived 1 message.')
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/archive')).toEqual([{ refs: [third?.ref], source_folder: 'INBOX' }])
    expect(within(list).queryAllByRole('checkbox', { checked: true })).toHaveLength(0)
  })

  it('acts on the selection in select mode, which an unselected row joins', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 10' }))
    fireEvent.contextMenu(rowLink(list, 'Message 8'), { clientX: 40, clientY: 60 })
    expect(within(list).getByRole('checkbox', { name: 'Select Message 8' })).toBeChecked()
    const menu = screen.getByRole('menu', { name: 'Actions for Message 8' })
    expect(within(menu).queryByRole('menuitem', { name: 'Reply' })).not.toBeInTheDocument()
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Archive' }))

    await reported('polite', 'Archived 2 messages.')
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/archive')).toEqual([
      { refs: [unread?.ref, third?.ref], source_folder: 'INBOX' },
    ])
  })

  it('acts on the whole selection from a selected row, with no reply to several', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 10' }))
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    fireEvent.contextMenu(rowLink(list, 'Message 9'))
    const menu = screen.getByRole('menu')
    expect(within(menu).queryByRole('menuitem', { name: 'Reply' })).not.toBeInTheDocument()
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Star' }))

    await reported('polite', 'Starred 2 messages.')
    expect(bodiesTo(fetchMock, FLAG)).toEqual([{ refs: [unread?.ref, second?.ref], flagged: true }])
  })

  it('opens the move picker on an unselected row, which becomes the selection', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    fireEvent.contextMenu(rowLink(list, 'Message 8'))
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Move to…' }))

    expect(await screen.findByRole('dialog', { name: 'Move to' })).toBeInTheDocument()
    expect(within(list).queryAllByRole('checkbox', { checked: true })).toEqual([
      within(list).getByRole('checkbox', { name: 'Select Message 8' }),
    ])
    // Closed unused, it leaves the list as it was: nothing selected, not in select mode.
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Move to' })).not.toBeInTheDocument()
    expect(within(list).queryAllByRole('checkbox', { checked: true })).toEqual([])
    expect(screen.getByRole('button', { name: 'Select' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Selected messages' })).not.toBeInTheDocument()
  })

  it('opens the move picker on the selection in select mode, an unselected row joining it', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    // Another row already selected.
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 10' }))
    fireEvent.contextMenu(rowLink(list, 'Message 8'))
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Move to…' }))
    const picker = await screen.findByRole('dialog', { name: 'Move to' })
    expect(within(list).queryAllByRole('checkbox', { checked: true })).toHaveLength(2)
    // Escape closes the picker first, select mode staying.
    await userEvent.keyboard('{Escape}')
    expect(picker).not.toBeInTheDocument()
    expect(within(list).queryAllByRole('checkbox', { checked: true })).toHaveLength(2)
    expect(await selection()).toHaveTextContent('2 selected')

    await userEvent.click(within(await selection()).getByRole('button', { name: 'Move to…' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Move to' })).getByRole('option', { name: 'Projects' }))
    await reported('polite', 'Moved 2 messages to Projects.')
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/move')).toEqual([
      { refs: [unread?.ref, third?.ref], folder: 'Projects', source_folder: 'INBOX' },
    ])
    // The move took the last selected rows away: select mode ended with them.
    expect(screen.getByRole('button', { name: 'Select' })).toBeInTheDocument()
  })

  it('leaves Shift+right-click to the browser', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    const shown = fireEvent.contextMenu(rowLink(list, 'Message 8'), { shiftKey: true })
    expect(shown).toBe(true)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('opens from the keyboard and closes back onto the row', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    const link = rowLink(list, 'Message 8')
    link.focus()
    await userEvent.keyboard('{Shift>}{F10}{/Shift}')
    expect(screen.getByRole('menu', { name: 'Actions for Message 8' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(link).toHaveFocus()
  })
})

describe('keyboard shortcuts', () => {
  it('moves through the list with j and k', async () => {
    const history = renderAt('/mail')
    await messagesList()

    await userEvent.keyboard('j')
    await waitFor(() => {
      expect(history.location.search).toContain(`message=${String(unread?.ref)}`)
    })
    await userEvent.keyboard('j')
    await waitFor(() => {
      expect(history.location.search).toContain(`message=${String(second?.ref)}`)
    })
    await userEvent.keyboard('k')
    await waitFor(() => {
      expect(history.location.search).toContain(`message=${String(unread?.ref)}`)
    })
  })

  it('selects with x and clears with Escape', async () => {
    renderAt(`/mail?message=${String(second?.ref)}`)
    const list = await messagesList()
    await actions()

    await userEvent.keyboard('x')
    expect(within(list).getByRole('checkbox', { name: 'Select Message 9' })).toBeChecked()
    expect(await selection()).toHaveTextContent('1 selected')
    await userEvent.keyboard('{Escape}')
    expect(within(list).getByRole('checkbox', { name: 'Select Message 9' })).not.toBeChecked()
  })

  it.each([
    ['e', '/api/v1/mail/messages/archive', { refs: [second?.ref], source_folder: 'INBOX' }],
    ['#', '/api/v1/mail/messages/trash', { refs: [second?.ref], source_folder: 'INBOX' }],
    ['s', '/api/v1/mail/messages/flag', { refs: [second?.ref], flagged: true }],
    ['t', '/api/v1/mail/messages/flag', { refs: [second?.ref], handled: true }],
    ['u', '/api/v1/mail/messages/flag', { refs: [second?.ref], seen: false }],
  ])('%s acts on the open message', async (key, path, body) => {
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?message=${String(second?.ref)}`)
    await actions()

    await userEvent.keyboard(key)
    await waitFor(() => {
      expect(bodiesTo(fetchMock, path)).toEqual([body])
    })
  })

  it('opens the move picker with v and closes it with Escape before clearing the selection', async () => {
    renderAt('/mail')
    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))
    await selection()

    await userEvent.keyboard('v')
    expect(await screen.findByRole('dialog', { name: 'Move to' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Move to…' })).toHaveFocus()
    expect(within(list).getByRole('checkbox', { name: 'Select Message 9' })).toBeChecked()
    await userEvent.keyboard('{Escape}')
    expect(within(list).getByRole('checkbox', { name: 'Select Message 9' })).not.toBeChecked()
  })

  it('moves on with each j while the next message is still loading', async () => {
    const views = deferred()
    stubMailApi(state({ hold: (request) => (request.startsWith('GET /api/v1/mail/messages/') ? views.promise : undefined) }))
    const history = renderMailApp('/mail')
    await messagesList()

    await userEvent.keyboard('jjj')
    await waitFor(() => {
      expect(history.location.search).toContain(`message=${String(third?.ref)}`)
    })
    views.resolve()
  })

  it.each([
    ['AltGr (Ctrl and Alt, as on Windows)', { ctrlKey: true, altKey: true }, true],
    ['Option (Alt, as on a Mac)', { altKey: true }, false],
  ])('trashes with a # typed with %s, as on an Italian keyboard', async (_name, modifiers, altGraph) => {
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?message=${String(second?.ref)}`)
    await actions()

    const event = new KeyboardEvent('keydown', { key: '#', bubbles: true, cancelable: true, ...modifiers })
    Object.defineProperty(event, 'getModifierState', { value: (key: string) => altGraph && key === 'AltGraph' })
    fireEvent(document.body, event)
    await waitFor(() => {
      expect(bodiesTo(fetchMock, TRASH)).toEqual([{ refs: [second?.ref], source_folder: 'INBOX' }])
    })
  })

  it('gives focus to the row after the message archived from its own bar', async () => {
    stubMailApi(state())
    renderMailApp(`/mail?message=${String(second?.ref)}`)
    const list = await messagesList()
    const archive = within(await actions()).getByRole('button', { name: 'Archive' })
    archive.focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => {
      expect(archive).not.toBeInTheDocument()
    })
    await waitFor(() => {
      expect(within(list).getByRole('link', { name: /Message 8/ })).toHaveFocus()
    })
  })

  it('works right after ticking a checkbox', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 9' }))

    await userEvent.keyboard('e')
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/messages/archive')).toEqual([{ refs: [second?.ref], source_folder: 'INBOX' }])
    })
  })

  it('is ignored while typing, with Ctrl or Meta, with Alt on a letter and on a held key', async () => {
    const fetchMock = stubMailApi(state())
    const history = renderMailApp(`/mail?message=${String(second?.ref)}`)
    await actions()

    await userEvent.type(screen.getByRole('combobox', { name: 'Search terms' }), 'jkxes#uv')
    await userEvent.click(screen.getByRole('button', { name: 'More options' }))
    await userEvent.selectOptions(screen.getByLabelText('Account'), 'All accounts')
    screen.getByLabelText('Account').focus()
    await userEvent.keyboard('e')
    ;(document.activeElement as HTMLElement | null)?.blur()
    await userEvent.keyboard('{Control>}e{/Control}{Meta>}#{/Meta}{Alt>}s{/Alt}{Control>}j{/Control}')
    // A key held down repeats: only j and k move on with it.
    fireEvent.keyDown(document.body, { key: 'e', repeat: true })
    fireEvent.keyDown(document.body, { key: '#', repeat: true })
    // An action reaches fetch only after an await: let any have started before looking.
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(history.location.search).toContain(`message=${String(second?.ref)}`)
    const writes = (): unknown[] =>
      fetchMock.mock.calls.filter(([path]) => /\/messages\/(move|archive|trash|flag)$/.test(String(path)))
    expect(writes()).toEqual([])
    // The same key pressed, not held, does act: the check above would have seen it.
    fireEvent.keyDown(document.body, { key: 'e' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/archive')).toEqual([{ refs: [second?.ref], source_folder: 'INBOX' }])
  })
})

function renderAt(path: string): ReturnType<typeof renderMailApp> {
  stubMailApi(state())
  return renderMailApp(path)
}

describe("the open message's action bar", () => {
  it('reorders the quick actions in place from Edit actions… at the end of More, undoing a move refused', async () => {
    const fake = state()
    const fetchMock = stubMailApi(fake)
    renderMailApp(`/mail?message=${String(second?.ref)}`, {
      user: { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 },
    })
    const bar = await actions()
    const icons = (): (string | null)[] =>
      within(bar)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label') ?? button.textContent)
        .slice(3, 5)
    expect(icons()).toEqual(['Archive', 'Move to Trash'])

    await userEvent.click(within(bar).getByRole('button', { name: 'More actions' }))
    const items = within(screen.getByRole('menu', { name: 'More actions' })).getAllByRole('menuitem')
    expect(items.at(-1)).toHaveTextContent('Edit actions…')
    await userEvent.click(within(screen.getByRole('menu', { name: 'More actions' })).getByRole('menuitem', { name: 'Edit actions…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Quick actions' })
    const list = within(within(dialog).getByRole('list', { name: 'Quick actions' }))

    await userEvent.click(list.getByRole('button', { name: 'Move up: Move to Trash' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/auth/me/appearance').at(-1)).toEqual({
        quick_actions: ['unsubscribe', 'trash', 'archive', 'star', 'read', 'move', 'move_to_account', 'report_spam', 'handled', 'snooze', 'mute', 'tag'],
      })
    })
    // The bar behind follows at once.
    await waitFor(() => {
      expect(icons()).toEqual(['Move to Trash', 'Archive'])
    })

    fake.failSave = true
    await userEvent.click(list.getByRole('button', { name: 'Move down: Move to Trash' }))
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
    expect(list.getAllByRole('listitem')[1]).toHaveTextContent('Move to Trash')
    expect(icons()).toEqual(['Move to Trash', 'Archive'])

    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog', { name: 'Quick actions' })).not.toBeInTheDocument()
  })

  it('has the replies, the quick actions in their order and a More menu of the rest, all from the registry', async () => {
    stubMailApi(state())
    renderMailApp(`/mail?message=${String(second?.ref)}`)

    const bar = await actions()
    expect(within(bar).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual([
      'Reply',
      'Reply all',
      'Forward',
      'Archive',
      'Move to Trash',
      'Star',
      'Mark as unread',
      'Move to…',
      'Move to another account…',
      'Mark Handled',
      'Snooze',
      'Tag…',
      'More actions',
    ])
    expect(within(bar).getByRole('button', { name: 'Archive' })).toHaveAttribute('title', 'Archive (e)')
    const more = within(bar).getByRole('button', { name: 'More actions' })
    await userEvent.click(more)
    const menu = screen.getByRole('menu', { name: 'More actions' })
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Print', 'Download .eml', 'Edit actions…'])
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(more).toHaveFocus()
  })

  it('acts on the open message, not on the rows selected, which keep their own toolbar', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?message=${String(second?.ref)}`)

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 8' }))
    expect(await selection()).toHaveTextContent('1 selected')
    // The keys act on the selection now, so the bar's buttons do not name them.
    const archive = within(await actions()).getByRole('button', { name: 'Archive' })
    expect(archive).not.toHaveAttribute('aria-keyshortcuts')
    expect(archive).toHaveAttribute('title', 'Archive')
    expect(within(await selection()).getByRole('button', { name: 'Archive' })).toHaveAttribute('aria-keyshortcuts', 'e')
    await userEvent.click(within(await actions()).getByRole('button', { name: 'Star' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, FLAG)).toEqual([{ refs: [second?.ref], flagged: true }])
    })
    expect(within(list).getByRole('checkbox', { name: 'Select Message 8' })).toBeChecked()
  })

  it('opens its own move picker beside a selection, Escape closing it and keeping the selection', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?message=${String(second?.ref)}`)

    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 8' }))
    const move = within(await actions()).getByRole('button', { name: 'Move to…' })
    await userEvent.click(move)
    expect(move).toHaveAttribute('aria-expanded', 'true')
    expect(within(await selection()).getByRole('button', { name: 'Move to…' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getAllByRole('dialog', { name: 'Move to' })).toHaveLength(1)
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(move).toHaveFocus()
    expect(within(list).getByRole('checkbox', { name: 'Select Message 8' })).toBeChecked()

    await userEvent.click(move)
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Move to' })).getByRole('option', { name: 'Projects' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/messages/move')).toEqual([
        { refs: [second?.ref], folder: 'Projects', source_folder: 'INBOX' },
      ])
    })
  })

  it('keeps to one row, the actions that do not fit going to the top of the More menu', async () => {
    // jsdom lays nothing out: every button 40 px wide, the bar `room` wide, its observer fired by hand.
    let room = 360
    const fits: (() => void)[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private readonly fit: () => void
        constructor(fit: () => void) {
          this.fit = fit
        }
        observe(): void {
          fits.push(this.fit)
        }
        disconnect(): void {
          fits.splice(fits.indexOf(this.fit), 1)
        }
      },
    )
    const offsetWidth = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(40)
    const clientWidth = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
      return this.getAttribute('aria-label') === 'Message actions' ? room : 0
    })
    try {
      const fetchMock = stubMailApi(state())
      renderMailApp(`/mail?message=${String(second?.ref)}`)

      const bar = await actions()
      // Fourteen buttons, the separator counted as one, are 560 px: the quick actions after the
      // first four go first, last first.
      await waitFor(() => {
        expect(within(bar).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual([
          'Reply',
          'Reply all',
          'Forward',
          'Archive',
          'Move to Trash',
          'Star',
          'Mark as unread',
          'More actions',
        ])
      })
      const more = within(bar).getByRole('button', { name: 'More actions' })
      await userEvent.click(more)
      const menu = screen.getByRole('menu', { name: 'More actions' })
      const items = within(menu).getAllByRole('menuitem')
      expect(items.map((item) => item.textContent)).toEqual([
        'Move to…v',
        'Move to another account…',
        'Mark Handledt',
        'Snooze',
        'Tag…l',
        'Print',
        'Download .eml',
        'Edit actions…',
      ])
      // Nothing is selected: the keys act on the open message, and the moved items name theirs.
      expect(items.map((item) => item.getAttribute('aria-keyshortcuts'))).toEqual(['v', null, 't', null, 'l', null, null, null])
      // Chosen there, the move picker opens on the open message, and gives focus back to More.
      await userEvent.click(within(menu).getByRole('menuitem', { name: /Move to…/ }))
      const picker = await screen.findByRole('dialog', { name: 'Move to' })
      await userEvent.keyboard('{Escape}')
      expect(picker).not.toBeInTheDocument()
      expect(more).toHaveFocus()
      await userEvent.click(more)
      await userEvent.click(within(screen.getByRole('menu', { name: 'More actions' })).getByRole('menuitem', { name: /Mark Handled/ }))
      await waitFor(() => {
        expect(bodiesTo(fetchMock, FLAG)).toEqual([{ refs: [second?.ref], handled: true }])
      })

      // Room again: they come back to the bar.
      room = 1000
      act(() => {
        for (const fit of [...fits]) {
          fit()
        }
      })
      expect(within(bar).getByRole('button', { name: 'Move to…' })).toBeVisible()
    } finally {
      offsetWidth.mockRestore()
      clientWidth.mockRestore()
    }
  })

  it('shows the move picker v opens when nothing is selected', async () => {
    stubMailApi(state())
    renderMailApp(`/mail?message=${String(second?.ref)}`)

    const bar = await actions()
    await waitFor(() => {
      expect(within(bar).getByRole('button', { name: 'Move to…' })).toBeInTheDocument()
    })
    await userEvent.keyboard('v')
    expect(await screen.findByRole('dialog', { name: 'Move to' })).toBeInTheDocument()
    expect(within(bar).getByRole('button', { name: 'Move to…' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.queryByRole('group', { name: 'Selected messages' })).not.toBeInTheDocument()
  })
})

describe('select mode', () => {
  const box = (list: HTMLElement, subject: string): HTMLElement => within(list).getByRole('checkbox', { name: `Select ${subject}` })
  const mark = (list: HTMLElement, subject: string): Element | null => row(list, subject).querySelector('[data-select-mark]')

  it('starts from the Select button; a click on a row then selects it instead of opening it', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    expect(mark(list, 'Message 9')).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Select all' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Select' }))
    expect(await selection()).toHaveTextContent('0 selected')
    expect(screen.getByRole('checkbox', { name: 'Select all' })).toBeInTheDocument()
    expect(mark(list, 'Message 9')).toHaveClass('border-muted-foreground')

    await userEvent.click(rowLink(list, 'Message 9'))
    expect(box(list, 'Message 9')).toBeChecked()
    expect(rowLink(list, 'Message 9')).not.toHaveAttribute('aria-current')
    expect(row(list, 'Message 9')).toHaveClass('bg-accent', 'before:bg-primary')
    expect(mark(list, 'Message 9')).toHaveClass('bg-primary')
    expect(await selection()).toHaveTextContent('1 selected')
    // A second click deselects it, and with nothing left selected select mode ends.
    await userEvent.click(rowLink(list, 'Message 9'))
    expect(box(list, 'Message 9')).not.toBeChecked()
    expect(screen.queryByRole('group', { name: 'Selected messages' })).not.toBeInTheDocument()
    expect(mark(list, 'Message 9')).toBeNull()
    expect(screen.getByRole('button', { name: 'Select' })).toBeInTheDocument()
  })

  it('stays on while other messages are still selected', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(screen.getByRole('button', { name: 'Select' }))
    await userEvent.click(rowLink(list, 'Message 9'))
    await userEvent.click(rowLink(list, 'Message 8'))
    await userEvent.click(rowLink(list, 'Message 9'))
    expect(await selection()).toHaveTextContent('1 selected')
    expect(mark(list, 'Message 9')).toHaveClass('border-muted-foreground')
  })

  it('starts with *, and Escape leaves it, clearing the selection', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.keyboard('*')
    expect(await selection()).toHaveTextContent('0 selected')
    await userEvent.click(rowLink(list, 'Message 8'))
    expect(box(list, 'Message 8')).toBeChecked()
    await userEvent.keyboard('{Escape}')
    expect(box(list, 'Message 8')).not.toBeChecked()
    expect(screen.queryByRole('group', { name: 'Selected messages' })).not.toBeInTheDocument()
    expect(mark(list, 'Message 8')).toBeNull()
  })

  it('is left with its ✕, the selection cleared', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(box(list, 'Message 9'))
    const group = await selection()
    await userEvent.click(within(group).getByRole('button', { name: 'Stop selecting' }))
    expect(box(list, 'Message 9')).not.toBeChecked()
    expect(screen.queryByRole('group', { name: 'Selected messages' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Select' })).toBeInTheDocument()
  })

  it('moves the focus along as it starts and ends from the keyboard, and says whether each row is selected', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    const select = screen.getByRole('button', { name: 'Select' })
    select.focus()
    await userEvent.keyboard('{Enter}')
    // The Select button gone, the focus is on Select all, not left on nothing.
    expect(screen.getByRole('checkbox', { name: 'Select all' })).toHaveFocus()
    expect(rowLink(list, 'Message 9')).toHaveAccessibleDescription('Not selected')
    await userEvent.click(box(list, 'Message 9'))
    expect(rowLink(list, 'Message 9')).toHaveAccessibleDescription('Selected')

    within(await selection()).getByRole('button', { name: 'Stop selecting' }).focus()
    await userEvent.keyboard('{Enter}')
    expect(screen.getByRole('button', { name: 'Select' })).toHaveFocus()
    expect(rowLink(list, 'Message 9')).not.toHaveAttribute('aria-describedby')
  })

  it('goes back from a message open in place of the list before leaving select mode on Escape', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: !query.includes('min-width'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    stubMailApi(state())
    const history = renderMailApp('/mail')

    let list = await messagesList()
    await userEvent.keyboard('*')
    await userEvent.click(rowLink(list, 'Message 8'))
    // Enter still opens a row: on a phone, in place of the list.
    rowLink(list, 'Message 9').focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => {
      expect(history.location.search).toContain(`message=${String(second?.ref)}`)
    })
    await userEvent.keyboard('{Escape}')
    await waitFor(() => {
      expect(history.location.search).not.toContain('message=')
    })
    list = await messagesList()
    expect(box(list, 'Message 8')).toBeChecked()
    expect(await selection()).toHaveTextContent('1 selected')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: 'Selected messages' })).not.toBeInTheDocument()
  })

  it('does not start with * on an empty list, where no Select button shows either', async () => {
    stubMailApi(state({ messages: { '1/INBOX': [] } }))
    renderMailApp('/mail')

    expect(await screen.findByText('No messages in this folder.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Select' })).not.toBeInTheDocument()
    await userEvent.keyboard('*')
    expect(screen.queryByRole('group', { name: 'Selected messages' })).not.toBeInTheDocument()
  })

  it('ends on a new source', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    await messagesList()
    await userEvent.click(screen.getByRole('button', { name: 'Select' }))
    expect(await selection()).toHaveTextContent('0 selected')
    await userEvent.click(within(screen.getByRole('tree', { name: 'Folders of work' })).getByRole('treeitem', { name: 'Archive' }))
    await waitFor(() => {
      expect(screen.queryByRole('group', { name: 'Selected messages' })).not.toBeInTheDocument()
    })
  })

  it('stays on, nothing selected, after the open message is moved away', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?message=${String(second?.ref)}`)

    const list = await messagesList()
    await userEvent.click(screen.getByRole('button', { name: 'Select' }))
    await userEvent.keyboard('e')
    await reported('polite', 'Archived 1 message.')
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/archive')).toEqual([{ refs: [second?.ref], source_folder: 'INBOX' }])
    expect(within(list).queryByRole('link', { name: /Message 9Preview/ })).not.toBeInTheDocument()
    expect(await selection()).toHaveTextContent('0 selected')
  })

  it.each(['Control', 'Meta'])('starts with a %s+click on a row, selecting it, not opening it', async (key) => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    const user = userEvent.setup()
    await user.keyboard(`{${key}>}`)
    await user.click(rowLink(list, 'Message 8'))
    await user.keyboard(`{/${key}}`)
    expect(box(list, 'Message 8')).toBeChecked()
    expect(rowLink(list, 'Message 8')).not.toHaveAttribute('aria-current')
    expect(await selection()).toHaveTextContent('1 selected')
  })

  it('selects every row between two with Shift+click on the rows', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Select' }))
    await user.click(rowLink(list, 'Message 9'))
    await user.keyboard('{Shift>}')
    await user.click(rowLink(list, 'Message 7'))
    await user.keyboard('{/Shift}')
    expect(await selection()).toHaveTextContent('3 selected')
    expect(box(list, 'Message 8')).toBeChecked()
    expect(box(list, 'Message 10')).not.toBeChecked()
  })

  it('opens the focused row with Enter, and selects it with Space', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Select' }))
    rowLink(list, 'Message 9').focus()
    await user.keyboard(' ')
    expect(box(list, 'Message 9')).toBeChecked()
    await user.keyboard('{Enter}')
    await waitFor(() => {
      expect(rowLink(list, 'Message 9')).toHaveAttribute('aria-current')
    })
    expect(box(list, 'Message 9')).toBeChecked()
  })

  it('keeps the unread cues on a selected row', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    const list = await messagesList()
    await userEvent.click(screen.getByRole('button', { name: 'Select' }))
    await userEvent.click(rowLink(list, 'Message 10'))
    const link = rowLink(list, 'Message 10')
    expect(row(list, 'Message 10')).toHaveClass('bg-accent')
    expect(link.querySelector('[data-unread-dot]')).toHaveClass('bg-primary')
    const [top] = link.children
    expect(top?.firstElementChild).toHaveClass('font-bold')
    expect(top?.lastElementChild).toHaveClass('text-primary')
  })
})
