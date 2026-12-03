import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LG_QUERY } from '@/lib/media-query.ts'
import { expectNoAxeViolations } from '@/test/axe.ts'
import { HOME, messageItem, stubMailApi, WORK, type FakeMailState } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

function state(): FakeMailState {
  return {
    accounts: [WORK, HOME],
    folders: {
      [WORK]: [
        { path: 'INBOX', role: 'inbox', unread: 0, total: 1 },
        { path: 'Archive', role: 'archive', unread: 0, total: 0 },
        { path: 'Projects', role: null, unread: 0, total: 0, selectable: false },
        { path: 'Projects/Alpha', role: null, unread: 0, total: 0 },
      ],
      [HOME]: [
        { path: 'INBOX', role: 'inbox', unread: 0, total: 1 },
        { path: 'Receipts', role: null, unread: 0, total: 0 },
      ],
    },
    messages: {
      '1/INBOX': [messageItem(WORK, 'INBOX', 1, { subject: 'From work' })],
      '2/INBOX': [messageItem(HOME, 'INBOX', 1, { subject: 'From home' })],
    },
    views: {},
    searchResult: { messages: [], next_cursor: null, failures: [] },
  }
}

const box = (): HTMLElement => screen.getByRole('combobox', { name: 'Search terms' })
const options = (): string[] =>
  within(screen.getByRole('listbox', { name: 'Suggestions', hidden: true }))
    .queryAllByRole('option', { hidden: true })
    .map((option) => option.querySelector('code')?.textContent ?? '')

async function opened(): Promise<void> {
  stubMailApi(state())
  renderMailApp('/mail')
  await screen.findByText('From work')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the search guide', () => {
  it('lists the keys and operators, and an example clicked joins the line', async () => {
    await opened()
    await userEvent.type(box(), 'invoice')
    await userEvent.click(screen.getByRole('button', { name: 'Search help' }))

    const guide = screen.getByRole('dialog', { name: 'Searching mail' })
    for (const example of ['from:ada', 'is:unread', 'has:attachment', 'after:2026-01-31', 'in:INBOX', 'account:work', 'from:ada OR from:bob', '-is:read']) {
      expect(within(guide).getByRole('button', { name: `Add ${example} to the search` })).toBeInTheDocument()
    }
    expect(within(guide).getByText(/With words, the whole search asks the mail server/)).toBeInTheDocument()
    expect(within(guide).getByText('At most 50 terms and operators in groups, 8 levels deep.')).toBeInTheDocument()
    await expectNoAxeViolations(guide)

    await userEvent.click(within(guide).getByRole('button', { name: 'Add is:unread to the search' }))
    expect(screen.queryByRole('dialog', { name: 'Searching mail' })).not.toBeInTheDocument()
    expect(box()).toHaveValue('invoice is:unread')
    expect(box()).toHaveFocus()
  })

  it('gives the box the focus back on a phone, once the sheet is gone', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query !== LG_QUERY && !query.includes('min-width'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    await opened()
    await userEvent.type(box(), 'a OR b')
    await userEvent.click(screen.getByRole('button', { name: 'Search help' }))
    const guide = await screen.findByRole('dialog', { name: 'Searching mail' })
    await userEvent.click(within(guide).getByRole('button', { name: 'Add in:INBOX to the search' }))

    await waitFor(() => {
      expect(box()).toHaveValue('a OR b in:INBOX')
    })
    await waitFor(() => {
      expect(box()).toHaveFocus()
    })
  })
})

describe('completion in the search box', () => {
  it('is a combobox controlling a list of suggestions, none chosen until an arrow', async () => {
    await opened()
    expect(box()).toHaveAttribute('aria-expanded', 'false')
    expect(box()).toHaveAttribute('aria-autocomplete', 'list')
    const listId = box().getAttribute('aria-controls') ?? ''
    expect(document.getElementById(listId)).toHaveAttribute('role', 'listbox')

    await userEvent.type(box(), 'fr')
    expect(box()).toHaveAttribute('aria-expanded', 'true')
    expect(options()).toEqual(['from:'])
    expect(screen.getByRole('option', { name: 'from: Sender' })).toHaveAttribute('aria-selected', 'false')
    // A finger's target on a touch screen, whatever the width.
    expect(screen.getByRole('option', { name: 'from: Sender' })).toHaveClass('pointer-coarse:min-h-11')
    expect(box()).not.toHaveAttribute('aria-activedescendant')
    await expectNoAxeViolations(screen.getByRole('search'))

    await userEvent.keyboard('{ArrowDown}')
    const active = screen.getByRole('option', { name: 'from: Sender' })
    expect(box()).toHaveAttribute('aria-activedescendant', active.id)
    expect(active).toHaveAttribute('aria-selected', 'true')
    expect(box()).toHaveFocus()
    await expectNoAxeViolations(screen.getByRole('search'))
  })

  it('offers the keys a prefix starts, and OR', async () => {
    await opened()
    await userEvent.type(box(), 'a')
    expect(options()).toEqual(['after:', 'account:'])
    await userEvent.clear(box())
    await userEvent.type(box(), 'o')
    expect(options()).toEqual(['OR'])
    await userEvent.clear(box())
    await userEvent.type(box(), '-s')
    expect(options()).toEqual(['subject:'])
  })

  it('offers the values of is: and has:', async () => {
    await opened()
    await userEvent.type(box(), 'is:')
    expect(options()).toEqual(['is:unread', 'is:read', 'is:flagged', 'is:handled'])
    expect(screen.getByRole('option', { name: 'is:flagged Starred' })).toBeInTheDocument()
    await userEvent.type(box(), 'u')
    expect(options()).toEqual(['is:unread'])
    await userEvent.clear(box())
    await userEvent.type(box(), 'has:')
    expect(options()).toEqual(['has:attachment'])
  })

  it("offers the folders of the account searched after in:, else every account's", async () => {
    await opened()
    await userEvent.type(box(), 'in:')
    expect(await screen.findByRole('option', { name: 'in:Archive Archive' }, { timeout: 2000 })).toBeInTheDocument()
    // The level that holds only folders is left out.
    expect(options()).toEqual(['in:Archive', 'in:INBOX', 'in:Projects/Alpha', 'in:*'])
    await userEvent.type(box(), 'alp')
    expect(options()).toEqual(['in:Projects/Alpha'])

    await userEvent.clear(box())
    await userEvent.type(box(), 'account:* in:')
    expect(await screen.findByRole('option', { name: 'in:Receipts Receipts (home)' })).toBeInTheDocument()
    expect(options()).toEqual(['in:Archive', 'in:INBOX', 'in:Projects/Alpha', 'in:Receipts', 'in:*'])
  })

  it('offers the accounts by name after account:', async () => {
    await opened()
    await userEvent.type(box(), 'account:')
    expect(options()).toEqual(['account:work', 'account:home', 'account:*'])
    await userEvent.type(box(), 'h')
    expect(options()).toEqual(['account:home'])
  })

  it('takes the suggestion chosen with the arrows and Enter or Tab, a key then offering its values', async () => {
    await opened()
    await userEvent.type(box(), 'i')
    expect(options()).toEqual(['is:', 'in:'])
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}{Enter}')
    expect(box()).toHaveValue('is:')
    expect(options()).toEqual(['is:unread', 'is:read', 'is:flagged', 'is:handled'])
    await userEvent.keyboard('{ArrowUp}{Tab}')
    expect(box()).toHaveValue('is:handled ')
    expect(box()).toHaveFocus()
    expect(box()).toHaveAttribute('aria-expanded', 'false')
    await userEvent.type(box(), 'ha')
    await userEvent.click(screen.getByRole('option', { name: 'has: With attachments' }))
    expect(box()).toHaveValue('is:handled has:')
    await userEvent.click(screen.getByRole('option', { name: 'has:attachment With attachments' }))
    expect(box()).toHaveValue('is:handled has:attachment ')
    expect(box()).toHaveFocus()
  })

  it('closes on Escape, the line kept, and Enter then searches', async () => {
    await opened()
    await userEvent.type(box(), 'from')
    expect(box()).toHaveAttribute('aria-expanded', 'true')
    await userEvent.keyboard('{ArrowDown}{Escape}')
    expect(box()).toHaveAttribute('aria-expanded', 'false')
    expect(box()).not.toHaveAttribute('aria-activedescendant')
    expect(box()).toHaveValue('from')
    await userEvent.keyboard('{ArrowDown}')
    expect(box()).toHaveAttribute('aria-expanded', 'true')
  })

  it('leaves the keys an input method composes with to it, and closes the list as Enter searches', async () => {
    await opened()
    await userEvent.type(box(), 'fr')
    await userEvent.keyboard('{ArrowDown}')
    expect(box()).toHaveAttribute('aria-activedescendant')
    // Enter ending a word an input method composed takes no suggestion.
    fireEvent.keyDown(box(), { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true })
    expect(box()).toHaveValue('fr')

    await userEvent.clear(box())
    await userEvent.type(box(), 'from')
    expect(box()).toHaveAttribute('aria-expanded', 'true')
    await userEvent.keyboard('{Enter}')
    expect(box()).toHaveAttribute('aria-expanded', 'false')
  })

  it('offers no in: while the folders are chosen under Search in', async () => {
    await opened()
    await userEvent.click(screen.getByRole('button', { name: 'More options' }))
    await userEvent.click(screen.getByRole('button', { name: 'Choose folders…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Search in' })
    await userEvent.click(await within(within(dialog).getByRole('group', { name: 'work' })).findByRole('checkbox', { name: 'Archive' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }))
    await userEvent.type(box(), 'i')
    expect(options()).toEqual(['is:'])
  })

  it('replaces only the term the caret is in', async () => {
    await opened()
    await userEvent.type(box(), 'invoice  -(from:ada OR to:bob)')
    // The caret between the two spaces, a term typed there.
    await userEvent.type(box(), 'is:fl', { initialSelectionStart: 8, initialSelectionEnd: 8 })
    expect(box()).toHaveValue('invoice is:fl -(from:ada OR to:bob)')
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(box()).toHaveValue('invoice is:flagged -(from:ada OR to:bob)')
    expect((box() as HTMLInputElement).selectionStart).toBe('invoice is:flagged '.length)

    // In a group, its parenthesis and minus are kept.
    await userEvent.clear(box())
    await userEvent.type(box(), '-(su')
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(box()).toHaveValue('-(subject:')
  })
})
