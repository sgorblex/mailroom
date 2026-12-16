import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { appearanceSchema, DEFAULT_APPEARANCE, QUICK_ACTIONS, rowActionOrder, type RowAction, type UserJson, withRowAction } from '@/api/auth.ts'
import { bodiesTo, type FakeMailState, HOME, messageItem, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

const inbox = Array.from({ length: 3 }, (_, index) => messageItem(WORK, 'INBOX', 10 - index))
const second = inbox[1]

function state(extra: Partial<FakeMailState> = {}): FakeMailState {
  return {
    accounts: [WORK, HOME],
    folders: {
      [WORK]: [
        { path: 'INBOX', role: 'inbox', unread: 0, total: 3 },
        { path: 'Archive', role: 'archive', unread: 0, total: 0 },
        { path: 'Trash', role: 'trash', unread: 0, total: 0 },
      ],
      [HOME]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 0 }],
    },
    messages: { '1/INBOX': inbox },
    views: {},
    ...extra,
  }
}

const alice = (row_actions: RowAction[], touch_row_actions: RowAction[] = []): UserJson => ({
  username: 'alice',
  is_admin: false,
  time_zone: null,
  mark_read_subfolders: true,
  index_max_age_days: null,
  conversations: true,
  undo_send_seconds: 10,
  appearance: { ...DEFAULT_APPEARANCE, row_actions, touch_row_actions },
})

async function row(): Promise<HTMLElement> {
  const link = await screen.findByRole('link', { name: /Message 9Preview/ })
  const item = link.closest('li')
  if (item === null) {
    throw new Error('no row')
  }
  return item
}

const names = (item: HTMLElement): (string | null)[] =>
  within(item)
    .queryAllByRole('button')
    .map((button) => button.getAttribute('aria-label'))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('row_actions as read', () => {
  it('are in one order, each once, the default where one is unknown or they are too many', () => {
    const read = (row_actions: unknown): RowAction[] => appearanceSchema.parse({ row_actions }).row_actions
    expect(read(undefined)).toEqual(['star', 'handled'])
    expect(read(['trash', 'read', 'trash'])).toEqual(['read', 'trash'])
    expect(read([])).toEqual([])
    expect(read(['star', 'future'])).toEqual(['star', 'handled'])
    expect(read(['star', 'read', 'trash', 'move'])).toEqual(['star', 'handled'])
    expect(withRowAction(['trash'], 'read', true)).toEqual(['read', 'trash'])
    expect(withRowAction(['read', 'trash'], 'read', false)).toEqual(['trash'])
    // Shown Reply and Forward first, then in the quick actions' order.
    expect(rowActionOrder(['star', 'forward', 'trash', 'reply'], ['trash', ...QUICK_ACTIONS.filter((each) => each !== 'trash')])).toEqual([
      'reply',
      'forward',
      'trash',
      'star',
    ])
  })
})

describe("a row's actions", () => {
  it('are the chosen ones, acting on that message alone, opening nothing', async () => {
    const fetchMock = stubMailApi(state())
    const history = renderMailApp('/mail', { user: alice(['read', 'archive', 'snooze']) })
    const item = await row()
    await waitFor(() => {
      expect(names(item)).toEqual(['Archive', expect.stringMatching(/^Mark as (un)?read$/), 'Snooze'])
    })
    await userEvent.click(within(item).getByRole('button', { name: 'Archive' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/messages/archive')).toEqual([{ refs: [second?.ref], source_folder: 'INBOX' }])
    })
    expect(history.location.search).not.toContain('message=')
  })

  it('are not there in select mode, where they would cover the tick and act on one row only', async () => {
    stubMailApi(state())
    renderMailApp('/mail', { user: alice(['read', 'archive', 'snooze']) })
    const item = await row()
    await waitFor(() => {
      expect(names(item)).toHaveLength(3)
    })
    await userEvent.click(screen.getByRole('button', { name: 'Select' }))
    expect(item.querySelector('[data-row-actions]')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Stop selecting' }))
    await waitFor(() => {
      expect(names(item)).toHaveLength(3)
    })
  })

  it('open the picker of Move to… on the row, and ask when to snooze it', async () => {
    stubMailApi(state())
    renderMailApp('/mail', { user: alice(['move', 'snooze']) })
    const item = await row()
    await userEvent.click(await within(item).findByRole('button', { name: 'Move to…' }))
    expect(screen.getByRole('checkbox', { name: 'Select Message 9' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Select Message 8' })).not.toBeChecked()
    expect(await screen.findByRole('dialog', { name: 'Move to' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    // Closed unused, the picker leaves no selection and no select mode behind.
    expect(screen.getByRole('checkbox', { name: 'Select Message 9' })).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Select' })).toBeInTheDocument()
    await userEvent.click(within(item).getByRole('button', { name: 'Snooze' }))
    expect(await screen.findByRole('dialog', { name: /Snooze/ })).toBeInTheDocument()
  })

  it('leave out what the row cannot do, and grey out, saying why, what it cannot do yet', async () => {
    const noArchive = state({ keywords: { [WORK]: false } })
    noArchive.folders[WORK] = noArchive.folders[WORK]?.filter((folder) => folder.role !== 'archive') ?? []
    const fetchMock = stubMailApi(noArchive)
    renderMailApp('/mail', { user: alice(['handled', 'archive', 'mute']) })
    const item = await row()
    // Muting is a hidden filter's: not where the instance runs none.
    expect(names(item)).toEqual(['Handled'])
    const handled = within(item).getByRole('button', { name: 'Handled' })
    await waitFor(() => {
      expect(handled).toHaveAttribute('aria-disabled', 'true')
    })
    expect(handled.title).toMatch(/^Mark Handled: /)
    await userEvent.click(handled)
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/flag')).toEqual([])
  })

  it('keep Star and Handled apart where the account keeps Handled as the star, the two going together', async () => {
    const fetchMock = stubMailApi(state({ handled: { [WORK]: 'star' } }))
    renderMailApp('/mail', { user: alice(['star', 'handled']) })
    const item = await row()
    const star = within(item).getByRole('button', { name: 'Star' })
    const handled = within(item).getByRole('button', { name: 'Handled' })
    await waitFor(() => {
      expect(handled).toHaveAttribute('title', 'Mark Handled (this account keeps Handled as the star)')
    })
    expect(star).toHaveAttribute('title', "Star (the star is this account's Handled mark)")
    expect(handled.querySelector('.lucide-bookmark')).not.toBeNull()
    await userEvent.click(handled)
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/messages/flag')).toEqual([{ refs: [second?.ref], handled: true }])
    })
    expect(handled).toHaveAttribute('aria-pressed', 'true')
    expect(star).toHaveAttribute('aria-pressed', 'true')
  })

  it('are none, with nothing over the date, when none is chosen; the context menu has them all', async () => {
    stubMailApi(state())
    renderMailApp('/mail', { user: alice([]) })
    const item = await row()
    expect(names(item)).toEqual([])
    expect(item.querySelector('[data-row-actions]')).toBeNull()
    await userEvent.pointer({ keys: '[MouseRight]', target: within(item).getByRole('link') })
    for (const name of ['Star', 'Mark Handled', 'Archive', 'Snooze']) {
      expect(await screen.findByRole('menuitem', { name })).toBeInTheDocument()
    }
  })
})

describe("a row's buttons on a touch screen", () => {
  const touchScreen = (): void => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('coarse'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
  }
  const inReach = (item: HTMLElement): HTMLElement | null => item.querySelector('[data-touch-row-actions]')

  it('act on that message alone, opening nothing; a swipe is not needed', async () => {
    touchScreen()
    const fetchMock = stubMailApi(state())
    const history = renderMailApp('/mail', { user: alice(['star', 'handled'], ['handled', 'archive']) })
    const item = await row()
    await waitFor(() => {
      expect(inReach(item)).not.toBeNull()
    })
    const buttons = within(inReach(item) ?? item)
    expect(buttons.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Archive', 'Handled'])
    // The row's other action stays for screen readers, Handled not twice.
    expect(names(item)).toEqual(['Archive', 'Handled', 'Star'])
    await userEvent.click(buttons.getByRole('button', { name: 'Archive' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/messages/archive')).toEqual([{ refs: [second?.ref], source_folder: 'INBOX' }])
    })
    expect(history.location.search).not.toContain('message=')
  })

  it('are not there without a touch screen', async () => {
    stubMailApi(state())
    renderMailApp('/mail', { user: alice([], ['handled']) })
    const item = await row()
    expect(names(item)).toEqual([])
    expect(inReach(item)).toBeNull()
  })

  it('are not there in select mode', async () => {
    touchScreen()
    stubMailApi(state())
    renderMailApp('/mail', { user: alice([], ['handled']) })
    const item = await row()
    await waitFor(() => {
      expect(inReach(item)).not.toBeNull()
    })
    await userEvent.click(screen.getByRole('button', { name: 'Select' }))
    expect(inReach(item)).toBeNull()
  })

  it('leave out one the account cannot keep, which no tooltip could explain', async () => {
    touchScreen()
    stubMailApi(state({ keywords: { [WORK]: false } }))
    renderMailApp('/mail', { user: alice([], ['star', 'handled']) })
    const item = await row()
    await waitFor(() => {
      expect(names(item)).toEqual(['Star'])
    })
  })
})
