import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { expectNoAxeViolations } from '@/test/axe.ts'
import { bodiesTo, type FakeMailState, HOME, messageItem, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { renderMailApp, selectAllBox } from '@/test/mail-app.tsx'

const UNREAD = { seen: false, flagged: false, answered: false, forwarded: false, draft: false, handled: false }
const inbox = Array.from({ length: 3 }, (_, index) => messageItem(WORK, 'INBOX', 10 - index, { flags: UNREAD }))
const [, , third] = inbox
const MOVE_TO_ACCOUNT = '/api/v1/mail/messages/move-to-account'

function state(overrides: Partial<FakeMailState> = {}): FakeMailState {
  return {
    accounts: [WORK, HOME],
    // Named: the web shows names, never ids.
    names: { [WORK]: { name: 'Work', colour: 'blue' }, [HOME]: { name: 'Home', colour: 'pink' } },
    folders: {
      [WORK]: [
        { path: 'INBOX', role: 'inbox', unread: 3, total: 3 },
        { path: 'Trash', role: 'trash', unread: 0, total: 0 },
      ],
      [HOME]: [
        { path: 'INBOX', role: 'inbox', unread: 0, total: 1 },
        { path: 'Drafts', role: 'drafts', unread: 0, total: 0 },
        { path: 'Sent', role: 'sent', unread: 0, total: 0 },
        { path: 'Trash', role: 'trash', unread: 0, total: 0 },
      ],
    },
    messages: {
      '1/INBOX': inbox,
      '2/INBOX': [messageItem(HOME, 'INBOX', 1, { subject: 'From home' })],
    },
    views: {},
    ...overrides,
  }
}

const messagesList = (): Promise<HTMLElement> => screen.findByRole('list', { name: 'Messages' })
const selection = (): Promise<HTMLElement> => screen.findByRole('group', { name: 'Selected messages' })

async function reported(live: 'polite' | 'assertive', text: string): Promise<void> {
  await waitFor(() => {
    expect(document.getElementById(live === 'polite' ? 'toast-status' : 'triage-outcome-alert')).toHaveTextContent(text)
  })
}

const FOR_GOOD = 'If moved to another account, delete the originals for good (otherwise they go to Trash)'
const optionTexts = (picker: HTMLElement): (string | null)[] => within(picker).getAllByRole('option').map((option) => option.textContent)
const homeInbox = (picker: HTMLElement): Promise<HTMLElement> => within(picker).findByRole('option', { name: /^Inbox.*Home$/ })

/** Opens Home's row, over the folders of the messages' own account. */
async function openHome(picker: HTMLElement): Promise<void> {
  await userEvent.click(within(picker).getByRole('option', { name: /^Home.*shows its folders$/ }))
  await homeInbox(picker)
}

/** Selects Message 8 and opens the move picker, with Home's folders. */
async function pickHome(): Promise<HTMLElement> {
  const list = await messagesList()
  await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 8' }))
  const button = within(await selection()).getByRole('button', { name: 'Move to…' })
  await userEvent.click(button)
  expect(button).toHaveAttribute('aria-expanded', 'true')
  const picker = screen.getByRole('dialog', { name: 'Move to' })
  await openHome(picker)
  expect(within(picker).getByRole('checkbox', { name: FOR_GOOD })).not.toBeChecked()
  return picker
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('moving to another account', () => {
  it('moves the selection to a folder of another account, without Drafts or Sent, its originals to Trash', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')

    const picker = await pickHome()
    expect(optionTexts(picker)).toEqual(['Homehides its folders', 'InboxHome', 'TrashHome', 'Trash'])
    await userEvent.click(await homeInbox(picker))

    await reported('polite', 'Moved 1 message to Inbox in Home.')
    expect(bodiesTo(fetchMock, MOVE_TO_ACCOUNT)).toEqual([
      { refs: [third?.ref], account: HOME, folder: 'INBOX', removal: 'trash' },
    ])
    expect(within(await messagesList()).queryByRole('link', { name: /Message 8Preview/ })).not.toBeInTheDocument()
  })

  it('counts the originals into Trash, and closes on Escape with focus back on its button', async () => {
    stubMailApi(state())
    renderMailApp('/mail')

    let picker = await pickHome()
    await userEvent.keyboard('{Escape}')
    expect(picker).not.toBeInTheDocument()
    const button = within(await selection()).getByRole('button', { name: 'Move to…' })
    expect(button).toHaveFocus()
    // Escape closed the picker only: the selection is still there.
    expect(await selection()).toHaveTextContent('1 selected')

    await userEvent.click(button)
    picker = screen.getByRole('dialog', { name: 'Move to' })
    await openHome(picker)
    await userEvent.click(await homeInbox(picker))
    await reported('polite', 'Moved 1 message to Inbox in Home.')
    const folders = screen.getByRole('tree', { name: 'Folders of Work' })
    expect(within(folders).getByRole('treeitem', { name: 'Inbox, 2 unread' })).toBeInTheDocument()
    expect(within(folders).getByRole('treeitem', { name: 'Trash, 1 unread' })).toBeInTheDocument()
  })

  it('asks before deleting the originals for good, and does nothing on Cancel', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')

    let picker = await pickHome()
    await userEvent.click(within(picker).getByRole('checkbox', { name: FOR_GOOD }))
    await userEvent.click(await homeInbox(picker))
    let question = screen.getByRole('dialog', { name: 'Delete the originals for good?' })
    expect(question).toHaveTextContent(
      '1 message will be copied to Inbox in Home, then deleted for good from Work. This cannot be undone.',
    )
    await userEvent.click(within(question).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog', { name: 'Delete the originals for good?' })).not.toBeInTheDocument()
    expect(bodiesTo(fetchMock, MOVE_TO_ACCOUNT)).toEqual([])

    await userEvent.click(within(await selection()).getByRole('button', { name: 'Move to…' }))
    picker = screen.getByRole('dialog', { name: 'Move to' })
    await openHome(picker)
    await userEvent.click(within(picker).getByRole('checkbox', { name: FOR_GOOD }))
    await userEvent.click(await homeInbox(picker))
    question = screen.getByRole('dialog', { name: 'Delete the originals for good?' })
    await userEvent.click(within(question).getByRole('button', { name: 'Move and delete the original' }))

    await reported('polite', 'Moved 1 message to Inbox in Home, and deleted the original for good.')
    expect(bodiesTo(fetchMock, MOVE_TO_ACCOUNT)).toEqual([
      { refs: [third?.ref], account: HOME, folder: 'INBOX', removal: 'delete' },
    ])
  })

  it("asks about the message of a row's own menu, nothing selected once the picker has closed", async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const list = await messagesList()
    fireEvent.contextMenu(within(list).getByRole('link', { name: /Message 8Preview/ }))
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Move to…' }))
    const picker = await screen.findByRole('dialog', { name: 'Move to' })
    await openHome(picker)
    await userEvent.click(within(picker).getByRole('checkbox', { name: FOR_GOOD }))
    await userEvent.click(await homeInbox(picker))
    const question = await screen.findByRole('dialog', { name: 'Delete the originals for good?' })
    expect(question).toHaveTextContent('1 message will be copied to Inbox in Home')
    await userEvent.click(within(question).getByRole('button', { name: 'Move and delete the original' }))
    await reported('polite', 'Moved 1 message to Inbox in Home, and deleted the original for good.')
    expect(bodiesTo(fetchMock, MOVE_TO_ACCOUNT)).toEqual([
      { refs: [third?.ref], account: HOME, folder: 'INBOX', removal: 'delete' },
    ])
  })

  it('says when messages were copied but not removed, so they are in both', async () => {
    stubMailApi(state({ copiedNotRemoved: { '1/INBOX': 'server_error' } }))
    renderMailApp('/mail')

    const picker = await pickHome()
    await userEvent.click(await homeInbox(picker))

    await reported(
      'assertive',
      'Work, Inbox: copied to Home but not removed here, so it is in both: do not move it again',
    )
    expect(within(await messagesList()).getByRole('link', { name: /Message 8Preview/ })).toBeInTheDocument()
  })

  it('opens on their own account, the others closed over it, and a search looks through all, their own first', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 8' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Move to…' }))
    const picker = screen.getByRole('dialog', { name: 'Move to' })
    expect(optionTexts(picker)).toEqual(['Homeshows its folders', 'Trash'])
    // Enter goes where it did with one account: their own first folder.
    expect(within(picker).getByRole('option', { name: 'Trash' })).toHaveAttribute('aria-selected', 'true')
    expect(within(picker).queryByRole('checkbox', { name: FOR_GOOD })).not.toBeInTheDocument()
    await expectNoAxeViolations()

    const box = within(picker).getByRole('combobox')
    await userEvent.type(box, 'trash')
    await waitFor(() => {
      expect(optionTexts(picker)).toEqual(['Trash', 'TrashHome'])
    })
    await userEvent.clear(box)
    await userEvent.type(box, 'home inb')
    expect(optionTexts(picker)).toEqual(['InboxHome'])
    await userEvent.keyboard('{Enter}')
    await reported('polite', 'Moved 1 message to Inbox in Home.')
    expect(bodiesTo(fetchMock, MOVE_TO_ACCOUNT)).toHaveLength(1)
  })

  it('opens and closes an account from the keyboard, the highlight staying on its row', async () => {
    stubMailApi(state())
    renderMailApp('/mail')
    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 8' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Move to…' }))
    const picker = screen.getByRole('dialog', { name: 'Move to' })
    await userEvent.keyboard('{ArrowUp}{Enter}')
    await homeInbox(picker)
    expect(within(picker).getByRole('option', { name: /^Home.*hides its folders$/ })).toHaveAttribute('aria-selected', 'true')
    expect(within(picker).getByRole('combobox')).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    expect(optionTexts(picker)).toEqual(['Homeshows its folders', 'Trash'])
  })

  it('lists no other account with a single one, and is not offered when the selection spans every account', async () => {
    stubMailApi(state({ accounts: [WORK] }))
    renderMailApp('/mail')
    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 8' }))
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Move to…' }))
    expect(optionTexts(screen.getByRole('dialog', { name: 'Move to' }))).toEqual(['Trash'])
    cleanup()

    const results = {
      messages: [messageItem(HOME, 'INBOX', 1, { subject: 'From home' }), messageItem(WORK, 'INBOX', 9)],
      next_cursor: null,
      failures: [],
    }
    stubMailApi(state({ searchResult: results }))
    renderMailApp('/mail?q=%7B%7D')
    await screen.findByRole('list', { name: 'Search results' })
    await userEvent.click(await selectAllBox())
    expect(within(await selection()).queryByRole('button', { name: 'Move to…' })).not.toBeInTheDocument()
  })

  it('opens over the whole screen on a phone, which Back closes, the question after it staying centred', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: !query.includes('min-width'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    const fetchMock = stubMailApi(state())
    const history = renderMailApp('/mail')

    let picker = await pickHome()
    expect(picker.querySelector('[data-sheet]')).not.toBeNull()
    // The whole screen, as the move picker.
    expect(picker).toHaveClass('max-w-none')
    act(() => {
      history.back()
    })
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Move to' })).not.toBeInTheDocument()
    })

    // Still selected: the picker's button opens it again.
    await userEvent.click(within(await selection()).getByRole('button', { name: 'Move to…' }))
    picker = screen.getByRole('dialog', { name: 'Move to' })
    await openHome(picker)
    await userEvent.click(within(picker).getByRole('checkbox', { name: FOR_GOOD }))
    await userEvent.click(await homeInbox(picker))
    const question = await screen.findByRole('dialog', { name: 'Delete the originals for good?' })
    expect(question.querySelector('[data-sheet]')).toBeNull()
    expect(question).toHaveClass('m-auto')
    await userEvent.click(within(question).getByRole('button', { name: 'Cancel' }))
    expect(bodiesTo(fetchMock, MOVE_TO_ACCOUNT)).toEqual([])
  })

  it('gives its button a finger-sized target on a touch screen', async () => {
    stubMailApi(state())
    renderMailApp('/mail')
    const list = await messagesList()
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Select Message 8' }))
    for (const button of within(await selection()).getAllByRole('button')) {
      expect(button).toHaveClass('pointer-coarse:size-11')
    }
  })
})
