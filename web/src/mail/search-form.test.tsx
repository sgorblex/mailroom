import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { bodiesTo, HOME, messageItem, stubMailApi, WORK, type FakeMailState } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

function state(): FakeMailState {
  return {
    accounts: [WORK, HOME],
    folders: {
      [WORK]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 1 }],
      [HOME]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 1 }],
    },
    messages: {
      '1/INBOX': [messageItem(WORK, 'INBOX', 1, { subject: 'From work' })],
      '2/INBOX': [messageItem(HOME, 'INBOX', 1, { subject: 'From home' })],
    },
    views: {},
    searchResult: { messages: [messageItem(WORK, 'INBOX', 1, { subject: 'Found' })], next_cursor: null, failures: [] },
  }
}

const box = (): HTMLElement => screen.getByRole('combobox', { name: 'Search terms' })
const chips = (): string[] =>
  within(screen.getByRole('list', { name: 'Terms of this search' }))
    .getAllByRole('listitem')
    .map((item) => item.textContent)

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the search box', () => {
  it('shows the terms as they are typed, as chips that remove them, and the form keeps to the line', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    await screen.findByText('From work')

    await userEvent.type(box(), 'from:ada is:unread "Q1 report"')
    expect(chips()).toEqual(['From: ada', 'Unread', 'Q1 report'])
    await userEvent.click(screen.getByRole('button', { name: 'Remove Unread' }))
    expect(box()).toHaveValue('from:ada "Q1 report"')

    await userEvent.click(screen.getByRole('button', { name: 'More options' }))
    expect(screen.getByLabelText('From')).toHaveValue('ada')
    expect(screen.getByLabelText('Unread')).not.toBeChecked()
    // Unticking drops the term; it never turns into is:read.
    await userEvent.click(screen.getByRole('checkbox', { name: 'Unread' }))
    expect(box()).toHaveValue('from:ada "Q1 report" is:unread')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Unread' }))
    expect(box()).toHaveValue('from:ada "Q1 report"')
    await userEvent.type(screen.getByLabelText('Subject'), 'board meeting')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Handled' }))
    await userEvent.selectOptions(screen.getByLabelText('Account'), 'home')
    expect(box()).toHaveValue('from:ada "Q1 report" subject:"board meeting" is:handled account:home')
    expect(chips()).toEqual(['From: ada', 'Q1 report', 'Subject: board meeting', 'Handled', 'Account: home'])

    await userEvent.clear(screen.getByLabelText('From'))
    expect(box()).toHaveValue('"Q1 report" subject:"board meeting" is:handled account:home')
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/search')).toEqual([
        { account: HOME, folder: 'INBOX', text: 'Q1 report', subject: 'board meeting', handled: true },
      ])
    })
  })

  it('writes the search shown as a line, its account and folder only when not the ones shown', async () => {
    stubMailApi(state())
    const q = { account: String(HOME), folder: '*', from: 'Ada Lovelace', unread: false, text: 'invoice' }
    renderMailApp(`/mail?q=${encodeURIComponent(JSON.stringify(q))}`)

    expect(await screen.findByRole('combobox', { name: 'Search terms' })).toHaveValue('invoice from:"Ada Lovelace" is:read in:* account:home')
    expect(chips()).toEqual(['invoice', 'From: Ada Lovelace', 'Read', 'Folder: All folders (not Junk or Trash)', 'Account: home'])
  })

  it('shows a group as one chip, a negation as "not", and searches the groups as a line', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    await screen.findByText('From work')

    await userEvent.type(box(), 'from:ada (subject:invoice OR has:attachment) -is:read')
    expect(chips()).toEqual(['From: ada', '(Subject: invoice or With attachments)', 'not Read'])
    await userEvent.click(screen.getByRole('button', { name: 'More options' }))
    expect(screen.getByText('This search has groups (OR, -, parentheses): change its terms in the box.')).toBeInTheDocument()
    expect(screen.getByLabelText('From')).toBeDisabled()
    expect(screen.getByLabelText('Account')).toBeEnabled()
    await userEvent.click(screen.getByRole('button', { name: 'Remove (Subject: invoice or With attachments)' }))
    expect(box()).toHaveValue('from:ada -is:read')
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/search')).toEqual([{ account: WORK, folder: 'INBOX', from: 'ada', query: '-is:read' }])
    })
  })

  it('names a tag in a chip, before and after the search', async () => {
    stubMailApi(state())
    renderMailApp('/mail')
    await screen.findByText('From work')

    await userEvent.type(box(), 'from:ada tag:"Next trip" -tag:work')
    expect(chips()).toEqual(['From: ada', 'Tag: Next trip', 'not Tag: work'])
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByText('Found')
    expect(box()).toHaveValue('from:ada tag:"Next trip" -tag:work')
    expect(chips()).toEqual(['From: ada', 'Tag: Next trip', 'not Tag: work'])
  })

  it('writes the groups of a search in the URL back into its line', async () => {
    stubMailApi(state())
    const q = { account: String(WORK), folder: 'INBOX', from: 'ada', query: '(subject:x OR to:y)' }
    renderMailApp(`/mail?q=${encodeURIComponent(JSON.stringify(q))}`)

    expect(await screen.findByRole('combobox', { name: 'Search terms' })).toHaveValue('from:ada (subject:x OR to:y)')
    expect(chips()).toEqual(['From: ada', '(Subject: x or To: y)'])
  })

  it('says what is wrong with the operators of a line', async () => {
    stubMailApi(state())
    renderMailApp('/mail')
    await screen.findByText('From work')

    for (const [line, problem] of [
      ['ada OR', 'OR needs a term on each side.'],
      ['(ada', 'A parenthesis is not closed.'],
      ['ada OR in:INBOX', "in: and account: can't go in a group, beside OR or after a minus sign."],
      ['()', 'A group or a minus sign holds no term.'],
    ] as const) {
      await userEvent.clear(box())
      await userEvent.type(box(), line)
      expect(screen.getByText(problem)).toBeInTheDocument()
    }
  })

  it('says what is wrong with a line, never searching it', async () => {
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    await screen.findByText('From work')

    await userEvent.type(box(), 'is:starred')
    expect(screen.getByText('is: takes unread, read, flagged, handled.')).toBeInTheDocument()
    expect(box()).toHaveAttribute('aria-invalid', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    await userEvent.clear(box())
    await userEvent.type(box(), 'account:nobody')
    expect(screen.getByText('No account of yours has that name.')).toBeInTheDocument()
    await userEvent.type(box(), ' "open')
    expect(screen.getByText('A quote is not closed.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'More options' }))
    expect(screen.getByLabelText('From')).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    expect(bodiesTo(fetchMock, '/api/v1/mail/search')).toEqual([])
  })
})

describe('Search in', () => {
  function inFolders(): FakeMailState {
    const listed = state()
    listed.folders[HOME]?.push({ path: 'Archive', role: null, unread: 0, total: 0 })
    return listed
  }
  const picked = [
    { account_id: WORK, folder: 'INBOX' },
    { account_id: HOME, folder: 'Archive' },
  ]

  it('searches the folders picked across accounts, named by a chip and kept in the URL', async () => {
    const fetchMock = stubMailApi(inFolders())
    const history = renderMailApp('/mail')
    await screen.findByText('From work')

    await userEvent.type(box(), 'from:ada in:INBOX')
    await userEvent.click(screen.getByRole('button', { name: 'More options' }))
    await userEvent.click(screen.getByRole('button', { name: 'Choose folders…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Search in' })
    // Done and Cancel stay in sight below the long list of folders.
    expect(within(dialog).getByRole('button', { name: 'Done' }).closest('.sticky')).not.toBeNull()
    await userEvent.click(await within(within(dialog).getByRole('group', { name: 'work' })).findByRole('checkbox', { name: 'Inbox' }))
    await userEvent.click(await within(within(dialog).getByRole('group', { name: 'home' })).findByRole('checkbox', { name: 'Archive' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }))

    // The folders picked say where, searched at once: the line's own folder goes.
    expect(box()).toHaveValue('from:ada')
    expect(chips()).toEqual(['In: Inbox (work), Archive (home)', 'From: ada'])
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/search')).toEqual([{ sources: picked, from: 'ada' }])
    })
    // The chip says where: no line under the box says it again.
    expect(screen.queryByText(/^Searching in:/)).not.toBeInTheDocument()
    expect(screen.getByLabelText('Account')).toBeDisabled()
    await userEvent.type(box(), ' in:Sent')
    expect(screen.getByText('Folders are chosen under Search in: remove in: and account: from the box, or the folders.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    expect(bodiesTo(fetchMock, '/api/v1/mail/search')).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Remove Folder: Sent' }))
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    expect(JSON.parse(new URLSearchParams(history.location.search).get('q') ?? '{}')).toEqual({ sources: picked, from: 'ada' })
    await userEvent.click(screen.getByRole('button', { name: 'Remove In: Inbox (work), Archive (home)' }))
    expect(chips()).toEqual(['From: ada'])
  })

  it("takes an account's every folder in place of its folders ticked, which stay off while it is on", async () => {
    const fetchMock = stubMailApi(inFolders())
    renderMailApp('/mail')
    await screen.findByText('From work')

    await userEvent.type(box(), 'from:ada')
    await userEvent.click(screen.getByRole('button', { name: 'More options' }))
    await userEvent.click(screen.getByRole('button', { name: 'Choose folders…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Search in' })
    const work = within(dialog).getByRole('group', { name: 'work' })
    const inbox = await within(work).findByRole('checkbox', { name: 'Inbox' })
    await userEvent.click(inbox)
    expect(inbox).toBeChecked()
    await userEvent.click(within(work).getByRole('checkbox', { name: 'All folders (not Junk or Trash)' }))
    expect(inbox).not.toBeChecked()
    expect(inbox).toBeDisabled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }))

    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/search')).toEqual([{ sources: [{ account_id: WORK, folder: '*' }], from: 'ada' }])
    })
  })

  it('reads the folders back from the URL, counting those past the first few', async () => {
    const fetchMock = stubMailApi(inFolders())
    const sources = [...picked, { account_id: HOME, folder: 'INBOX' }, { account_id: WORK, folder: '*' }]
    renderMailApp(`/mail?q=${encodeURIComponent(JSON.stringify({ sources, unread: true, account: '1' }))}`)

    expect(await screen.findByRole('combobox', { name: 'Search terms' })).toHaveValue('is:unread')
    expect(chips()).toEqual(['In: Inbox (work), Archive (home), Inbox (home) and 1 more', 'Unread'])
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/search')).toEqual([{ sources, unread: true }])
    })
  })

  it('saves a search of the folders picked as a view keeping both, that search in those folders', async () => {
    const fetchMock = stubMailApi(inFolders())
    renderMailApp(`/mail?q=${encodeURIComponent(JSON.stringify({ sources: picked, from: 'ada' }))}`)

    await userEvent.click(await screen.findByRole('button', { name: 'Save as view' }))
    const dialog = screen.getByRole('dialog', { name: 'Save this search as a view' })
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Ada here')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/views').filter(Boolean)).toEqual([{ name: 'Ada here', query: 'from:ada', sources: picked }])
    })
  })

  it('saves a search of the folders picked for words as no view, the index searching no text', async () => {
    stubMailApi(inFolders())
    renderMailApp(`/mail?q=${encodeURIComponent(JSON.stringify({ sources: picked, text: 'invoice' }))}`)

    const save = await screen.findByRole('button', { name: 'Save as view' })
    expect(save).toHaveAttribute('aria-disabled', 'true')
    expect(save).toHaveAttribute('title', expect.stringContaining('cannot be a view'))
  })

  it('saves a search of the folders picked without terms as a view of them', async () => {
    const fetchMock = stubMailApi(inFolders())
    renderMailApp(`/mail?q=${encodeURIComponent(JSON.stringify({ sources: picked, from: 'ada' }))}`)

    await screen.findByRole('button', { name: 'Save as view' })
    await userEvent.click(screen.getByRole('button', { name: 'Remove From: ada' }))
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/search').at(-1)).toEqual({ sources: picked })
    })
    await userEvent.click(screen.getByRole('button', { name: 'Save as view' }))
    const dialog = screen.getByRole('dialog', { name: 'Save this search as a view' })
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Picked')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(bodiesTo(fetchMock, '/api/v1/mail/views').filter(Boolean)).toEqual([{ name: 'Picked', sources: picked }])
    })
  })
})
