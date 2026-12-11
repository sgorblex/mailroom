import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { bodiesTo, type FakeMailState, HOME, messageItem, messageView, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

const inbox = Array.from({ length: 3 }, (_, index) => messageItem(WORK, 'INBOX', 10 - index))
const [first] = inbox

function state(): FakeMailState {
  return {
    accounts: [WORK, HOME],
    folders: {
      [WORK]: [
        { path: 'INBOX', role: 'inbox', unread: 0, total: 3 },
        { path: 'Archive', role: 'archive', unread: 0, total: 0 },
        { path: 'Trash', role: 'trash', unread: 0, total: 0 },
        { path: 'Projects/2025', role: null, unread: 0, total: 0 },
        { path: 'Lists', role: null, unread: 0, total: 0, selectable: false },
      ],
      [HOME]: [
        { path: 'INBOX', role: 'inbox', unread: 0, total: 1 },
        { path: 'Projects/2026', role: null, unread: 0, total: 0 },
      ],
    },
    messages: {
      '1/INBOX': inbox,
      '1/Projects/2025': [messageItem(WORK, 'Projects/2025', 1, { subject: 'Plans' })],
      '2/INBOX': [messageItem(HOME, 'INBOX', 1, { subject: 'From home' })],
    },
    views: Object.fromEntries(inbox.map((item) => [item.ref, messageView(item)])),
  }
}

const palette = (): HTMLElement => screen.getByRole('dialog', { name: 'Command palette' })
const options = (): string[] =>
  within(palette())
    .queryAllByRole('option')
    .map((option) => option.textContent)

afterEach(() => {
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe('the row actions in the command palette', () => {
  const alice = {
    username: 'alice',
    is_admin: false,
    time_zone: null,
    mark_read_subfolders: true,
    index_max_age_days: null,
    conversations: true,
    undo_send_seconds: 10,
  }
  const APPEARANCE = '/api/v1/auth/me/appearance'

  /** The mail API, with the appearance saved as `answer` says. */
  function stub(answer: (change: object) => Response): ReturnType<typeof vi.fn> {
    const mail = stubMailApi(state())
    const saves = vi.fn()
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
      if (path !== APPEARANCE) {
        return mail(path, init) as Promise<Response>
      }
      const change = JSON.parse(init?.body as string) as object
      saves(change)
      return Promise.resolve(answer(change))
    })
    return saves
  }

  async function search(query: string): Promise<ReturnType<typeof userEvent.setup>> {
    const user = userEvent.setup()
    await screen.findByRole('list', { name: 'Messages' })
    await user.keyboard('{Control>}k{/Control}')
    await user.type(within(palette()).getByRole('combobox'), query)
    return user
  }

  it('shows and hides one, saying so, with nothing more to show once there are three', async () => {
    const saves = stub((change) => new Response(JSON.stringify({ ...alice, appearance: change }), { status: 200 }))
    renderMailApp('/mail', { user: alice })
    let user = await search('message rows trash')
    expect(options()).toEqual(['Show on message rows: Move to Trash'])
    await user.keyboard('{Enter}')
    expect(saves).toHaveBeenLastCalledWith({ row_actions: ['star', 'handled', 'trash'] })
    await waitFor(() => {
      expect(document.getElementById('toast-status')).toHaveTextContent('Message rows now show: Move to Trash.')
    })

    user = await search('message rows')
    expect(options().filter((name) => name.startsWith('Show on'))).toEqual([])
    await user.clear(within(palette()).getByRole('combobox'))
    await user.type(within(palette()).getByRole('combobox'), 'hide message rows star')
    await user.keyboard('{Enter}')
    expect(saves).toHaveBeenLastCalledWith({ row_actions: ['handled', 'trash'] })
    await waitFor(() => {
      expect(document.getElementById('toast-status')).toHaveTextContent('Message rows no longer show: Star.')
    })
  })

  it('says when it could not be saved', async () => {
    stub(() => new Response('{"detail":"Server error"}', { status: 500 }))
    renderMailApp('/mail', { user: alice })
    const user = await search('message rows trash')
    await user.keyboard('{Enter}')
    await waitFor(() => {
      expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toContain('Server error')
    })
  })

  it('are not offered signed out', async () => {
    stubMailApi(state())
    renderMailApp('/mail')
    await search('message rows')
    expect(options()).toEqual([])
  })
})

describe('the command palette', () => {
  it('opens on Ctrl+K and goes to a folder of any account, by the keyboard', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    const history = renderMailApp('/mail')
    await screen.findByRole('list', { name: 'Messages' })

    await user.keyboard('{Control>}k{/Control}')
    const input = within(palette()).getByRole('combobox', { name: 'Go to or run' })
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('aria-expanded', 'true')
    // Not offered for autofill by password managers.
    expect(input).toHaveAttribute('type', 'search')
    expect(input).toHaveAttribute('autocomplete', 'off')
    for (const optOut of ['data-1p-ignore', 'data-bwignore']) {
      expect(input).toHaveAttribute(optOut)
    }
    expect(input).toHaveAttribute('data-lpignore', 'true')
    expect(input).toHaveAttribute('data-form-type', 'other')
    // Every account's folders, \Noselect ones left out, and the pages.
    await waitFor(() => {
      expect(options()).toContain('Inboxhome')
    })
    expect(options()).toContain('Projects/2025work')
    expect(options()).not.toContain('Listswork')
    expect(options()).toContain('Accounts')

    await user.type(input, 'proj 25')
    expect(options()).toEqual(['Projects/2025work'])
    const [only] = within(palette()).getAllByRole('option')
    expect(only).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveAttribute('aria-activedescendant', only?.id)
    await user.keyboard('{Enter}')

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(await screen.findByText('Plans')).toBeInTheDocument()
    expect(history.location.search).toContain('Projects')
  })

  it('moves through the options with the arrows, and says when nothing matches', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    await screen.findByRole('list', { name: 'Messages' })

    await user.keyboard('{Meta>}k{/Meta}')
    const input = within(palette()).getByRole('combobox')
    await user.type(input, 'proj')
    await waitFor(() => {
      expect(options()).toEqual(['Projects/2025work', 'Projects/2026home'])
    })
    await user.keyboard('{ArrowDown}')
    expect(within(palette()).getByRole('option', { selected: true })).toHaveTextContent('Projects/2026home')
    await user.keyboard('{ArrowDown}')
    expect(within(palette()).getByRole('option', { selected: true })).toHaveTextContent('Projects/2025work')
    await user.keyboard('{ArrowUp}')
    expect(within(palette()).getByRole('option', { selected: true })).toHaveTextContent('Projects/2026home')

    await user.type(input, 'zzz')
    expect(within(palette()).getByRole('status')).toHaveTextContent('Nothing matches.')
    expect(input).toHaveAttribute('aria-expanded', 'false')
    // Ctrl+K again closes it.
    await user.keyboard('{Control>}k{/Control}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('jumps to the first and the last option by page, and closes on Escape', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    await screen.findByRole('list', { name: 'Messages' })

    await user.keyboard('{Control>}k{/Control}')
    const input = within(palette()).getByRole('combobox')
    await user.type(input, 'proj')
    await waitFor(() => {
      expect(options()).toEqual(['Projects/2025work', 'Projects/2026home'])
    })
    await user.keyboard('{PageDown}')
    expect(within(palette()).getByRole('option', { selected: true })).toHaveTextContent('Projects/2026home')
    await user.keyboard('{PageUp}')
    expect(within(palette()).getByRole('option', { selected: true })).toHaveTextContent('Projects/2025work')

    // Home and End move the caret in the query, not the highlighted option.
    await user.keyboard('{End}')
    expect(within(palette()).getByRole('option', { selected: true })).toHaveTextContent('Projects/2025work')
    await user.keyboard('{PageDown}{Home}')
    expect(within(palette()).getByRole('option', { selected: true })).toHaveTextContent('Projects/2026home')
    expect(input).toHaveProperty('selectionStart', 0)

    // With a query typed, Escape closes the palette rather than clearing it.
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('takes the wide dialog, its content setting no width of its own', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    await screen.findByRole('list', { name: 'Messages' })

    await user.keyboard('{Control>}k{/Control}')
    expect(palette()).toHaveAttribute('data-size', 'lg')
    const content = palette().firstElementChild
    expect(content).toHaveClass('w-full')
    expect(content?.className).not.toMatch(/\bw-\[/)
  })

  it('fills the screen on a phone, with a Close button, and closes on Back', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: !query.includes('min-width'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    const user = userEvent.setup()
    stubMailApi(state())
    const history = renderMailApp('/mail')
    await screen.findByRole('list', { name: 'Messages' })

    await user.keyboard('{Control>}k{/Control}')
    expect(palette()).toHaveClass('max-w-none', 'rounded-none')
    // Down to the on-screen keyboard: none here.
    expect(palette()).toHaveStyle({ height: 'calc(100dvh - 0px)' })
    expect(palette().querySelector('[data-palette-full]')).not.toBeNull()
    act(() => {
      history.back()
    })
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
    })

    await user.keyboard('{Control>}k{/Control}')
    await user.click(within(palette()).getByRole('button', { name: 'Close the command palette' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
    })
  })

  it('stays a centred dialog on a desktop', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    await screen.findByRole('list', { name: 'Messages' })

    await user.keyboard('{Control>}k{/Control}')
    expect(palette()).toHaveClass('m-auto')
    expect(palette()).not.toHaveClass('h-dvh')
    expect(within(palette()).queryByRole('button', { name: 'Close the command palette' })).not.toBeInTheDocument()
  })

  it("runs the registry's actions on the open message, and lists the recent choices first", async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?message=${first?.ref ?? ''}`)
    await screen.findByRole('heading', { name: 'Message 10' })

    await user.keyboard('{Control>}k{/Control}')
    const input = within(palette()).getByRole('combobox')
    await user.type(input, 'archive')
    // The action, with its key, the view of every archive and the folder of that name.
    expect(options()).toEqual(['Archivee', 'All archive', 'Archivework'])
    await user.keyboard('{Enter}')

    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/messages/archive')).toEqual([{ refs: [first?.ref], source_folder: 'INBOX' }])
    })

    await user.keyboard('{Control>}k{/Control}')
    await user.type(within(palette()).getByRole('combobox'), 'home')
    await user.click(within(palette()).getByRole('option', { name: 'home' }))
    await screen.findByText('From home')

    await user.keyboard('{Control>}k{/Control}')
    expect(within(within(palette()).getByRole('group', { name: 'Recent' })).getAllByRole('option')[0]).toHaveTextContent('home')
  })

  it('is listed in the shortcut sheet, and does not open while typing in the composer, where Ctrl+K is a link', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    await screen.findByRole('list', { name: 'Messages' })

    await user.keyboard('?')
    const sheet = screen.getByRole('dialog', { name: 'Keyboard shortcuts' })
    expect(within(sheet).getByText('Open the command palette').previousSibling).toHaveTextContent('Ctrl/⌘ K')
    // Not over another dialog.
    await user.keyboard('{Control>}k{/Control}')
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
    await user.click(within(sheet).getByRole('button', { name: 'Close' }))

    await user.click(screen.getByRole('button', { name: 'Compose' }))
    const form = await screen.findByRole('form', { name: 'New message' })
    // The rich-text editor loads on its own, the first time at some length.
    await user.click(await within(form).findByRole('textbox', { name: 'Message' }, { timeout: 10_000 }))
    await user.keyboard('{Control>}k{/Control}')
    // There it is the editor's own: a link.
    expect(await screen.findByRole('dialog', { name: 'Link' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
  })
})

describe('the mail entries of the command palette', () => {
  const LISTS = { id: 4, name: 'Lists', sources: [{ account_id: WORK, folder: 'INBOX' }], query: null, subfolders: false, position: 0 }
  const group = (name: string): string[] =>
    within(within(palette()).getByRole('group', { name }))
      .getAllByRole('option')
      .map((option) => option.textContent)

  async function openOnMail(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
    await screen.findByRole('list', { name: 'Messages' })
    await user.keyboard('{Control>}k{/Control}')
    return within(palette()).getByRole('combobox')
  }

  it("adds the folder's menu, select mode, the quick filters and the views; a greyed-out one says why and does not run", async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const input = await openOnMail(user)

    await waitFor(() => {
      expect(group('This folder')).toEqual([
        'Mark all as readInboxNo unread messages.',
        'Default quick view…Inbox',
        'New subfolder…Inbox',
        "Rename or move…InboxThe inbox and folders with a role can't be renamed or deleted.",
        "Delete…InboxThe inbox and folders with a role can't be renamed or deleted.",
      ])
    })
    expect(group('Selection')).toEqual(['Start selecting messages*', 'Select all loaded messages'])
    expect(group('Quick filters')).toEqual(['Show only: Unread', 'Show only: Starred', 'Show only: With attachments'])
    expect(group('Views')).toEqual(expect.arrayContaining(['All inboxes', 'All archive', 'Snoozed', 'Scheduled']))

    await user.type(input, 'delete folder')
    const remove = within(palette()).getByRole('option', { name: /^Delete…/ })
    expect(remove).toHaveAttribute('aria-disabled', 'true')
    expect(remove).toHaveAccessibleDescription("The inbox and folders with a role can't be renamed or deleted.")
    await user.keyboard('{Enter}')
    await user.click(remove)
    expect(palette()).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: /Delete/ })).not.toBeInTheDocument()
  })

  it('lists a recent choice that cannot run now greyed out, and choosing it does nothing', async () => {
    window.localStorage.setItem('mailroom.mail.palette.recent', JSON.stringify(['folder-action:delete']))
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    await openOnMail(user)

    const recent = await within(palette()).findByRole('group', { name: 'Recent' })
    const remove = within(recent).getByRole('option', { name: /^Delete…/ })
    expect(remove).toHaveAttribute('aria-disabled', 'true')
    expect(remove).toHaveAccessibleDescription("The inbox and folders with a role can't be renamed or deleted.")
    await user.click(remove)
    expect(palette()).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: /Delete/ })).not.toBeInTheDocument()
  })

  it('starts select mode on the loaded messages, then acts on the selection and stops', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    await user.type(await openOnMail(user), 'select all loaded')
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('group', { name: 'Selected messages' })).toHaveTextContent('3 selected')

    await user.keyboard('{Control>}k{/Control}')
    // Just chosen, it is listed under Recent.
    expect(group('Recent')).toEqual(['Select all loaded messagesThey are all selected already.'])
    expect(group('Selection')).toEqual(expect.arrayContaining(['Stop selecting messages*', 'Archivee']))
    await user.type(within(palette()).getByRole('combobox'), 'stop selecting')
    await user.keyboard('{Enter}')
    await waitFor(() => {
      expect(screen.queryByRole('group', { name: 'Selected messages' })).not.toBeInTheDocument()
    })
  })

  it('opens a view and narrows the list by a quick filter', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    const history = renderMailApp('/mail')
    await user.type(await openOnMail(user), 'all inboxes')
    await user.keyboard('{Enter}')
    await waitFor(() => {
      expect(history.location.search).toContain('view=all_inboxes')
    })

    await user.keyboard('{Control>}k{/Control}')
    await user.type(within(palette()).getByRole('combobox'), 'only unread')
    await user.keyboard('{Enter}')
    await waitFor(() => {
      expect(history.location.search).toContain('unread')
    })
    await user.keyboard('{Control>}k{/Control}')
    expect(group('Recent')[0]).toBe('Stop showing only: Unread')
  })

  it("offers the saved view's menu, whose dialogs open from it", async () => {
    const user = userEvent.setup()
    stubMailApi({ ...state(), savedViews: [LISTS] })
    renderMailApp('/mail?view=4')
    await user.keyboard('{Control>}k{/Control}')
    await waitFor(() => {
      expect(group('This view')).toEqual(['Edit…Lists', 'Default quick view…Lists', 'Delete…Lists'])
    })
    await user.type(within(palette()).getByRole('combobox'), 'view delete')
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('dialog', { name: 'Delete the view “Lists”' })).toBeInTheDocument()
  })

  it("on a phone, has the Mail header's button, and opens a folder's dialog once the palette is gone", async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: !query.includes('min-width'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail?account=1&folder=Projects%2F2025')
    await screen.findByText('Plans')
    await user.click(screen.getByRole('button', { name: 'Open the command palette' }))
    await user.type(within(palette()).getByRole('combobox'), 'rename folder')
    await user.keyboard('{Enter}')

    const dialog = await screen.findByRole('dialog', { name: /^Rename or move/ })
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
    // The palette's Back has been and gone: it does not close the dialog that came after it.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(dialog).toBeInTheDocument()
  })
})
