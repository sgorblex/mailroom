import { describe, expect, it } from 'vitest'

import type { Account } from '@/api/accounts.ts'
import type { MailFolder, SavedView } from '@/api/mail.ts'

import { overlappingFolders, savableLine, savableSearch, viewFolder, viewInterest, viewOf, viewScopes, viewSource, viewUnread } from './views.ts'

const folder = (path: string, unread: number): MailFolder => ({
  path,
  role: null,
  unread,
  total: unread,
  delimiter: '/',
  selectable: true,
  uid_validity: 1,
  uid_next: 1,
})

const view = (fields: Partial<SavedView>): SavedView => ({ id: 1, name: 'V', sources: null, query: null, subfolders: false, position: 0, ...fields })

const accounts = [
  { id: 1, name: 'work', login: 'me@work.example' },
  { id: 2, name: 'home', login: 'me@home.example' },
] as Account[]

describe("a view's list key", () => {
  it('is the same whichever order the quick filters were turned on in', () => {
    expect(viewSource(1, false, ['unread', 'flagged'])).toBe(viewSource(1, false, ['flagged', 'unread']))
  })
})

describe('a search kept as a view', () => {
  it('is its line, the account by id', () => {
    expect(savableLine({ account: '1', folder: 'INBOX', from: 'ada', unread: true })).toBe('from:ada is:unread in:INBOX account:1')
    expect(savableLine({ account: '*', folder: 'Old mail', unread: false })).toBe('is:read in:"Old mail" account:*')
  })

  it('cannot search words, use Gmail search or hold a double quote', () => {
    expect(savableLine({ account: '1', text: 'invoice' })).toBeNull()
    expect(savableLine({ account: '1', gmail_query: 'label:x' })).toBeNull()
    expect(savableLine({ account: '1', subject: 'say "hi"' })).toBeNull()
  })

  const picked = [
    { account_id: 1, folder: 'INBOX' },
    { account_id: 2, folder: 'Archive' },
  ]

  it('in folders picked keeps them and its other terms, which name no folder or account', () => {
    expect(savableLine({ sources: picked, account: '1', folder: 'INBOX', from: 'ada' })).toBe('from:ada')
    expect(savableSearch({ sources: picked, from: 'ada', unread: true })).toEqual({ line: 'from:ada is:unread', sources: picked })
    expect(savableSearch({ sources: picked })).toEqual({ line: null, sources: picked })
    expect(savableSearch({ account: '1', folder: 'INBOX', from: 'ada' })).toEqual({ line: 'from:ada in:INBOX account:1', sources: null })
  })

  it('in folders picked still cannot search words, nor be one searched in a view', () => {
    expect(savableSearch({ sources: picked, text: 'invoice' })).toBeNull()
    expect(savableSearch({ sources: picked, gmail_query: 'label:x' })).toBeNull()
    expect(savableSearch({ account: '1', text: 'invoice' })).toBeNull()
    expect(savableSearch({ view: 4, from: 'ada' })).toBeNull()
  })
})

describe("a view's unread count", () => {
  const lists: Record<number, MailFolder[]> = { 1: [folder('INBOX', 3), folder('Lists', 4)], 2: [folder('INBOX', 2)] }

  it('is none for a view keeping a search in its folders, which their counts cannot say', () => {
    const sources = [{ account_id: 1, folder: 'Lists' }]
    expect(viewUnread(view({ sources, query: 'is:flagged' }), [1, 2], (account) => lists[account])).toBeNull()
    expect(overlappingFolders(view({ sources, query: 'is:flagged' }), [1, 2], (account) => lists[account])).toEqual([])
  })

  it('adds up its folders as listed, INBOX in any case', () => {
    expect(viewUnread('all_inboxes', [1, 2], (account) => lists[account])).toBe(5)
    const sources = [
      { account_id: 1, folder: 'Lists' },
      { account_id: 2, folder: 'inbox' },
      { account_id: 2, folder: 'Gone' },
    ]
    expect(viewUnread(view({ sources }), [1, 2], (account) => lists[account])).toBe(6)
  })

  it("adds INBOX's subfolders to All inboxes when taken in, none special or under a special one", () => {
    const special = (path: string, role: MailFolder['role']): MailFolder => ({ ...folder(path, 100), role })
    const deep: Record<number, MailFolder[]> = {
      1: [
        folder('INBOX', 3),
        folder('INBOX/Lists', 4),
        folder('INBOX/Lists/Deep', 5),
        special('INBOX/Trash', 'trash'),
        folder('INBOX/Trash/Old', 100),
        special('INBOX/Starred', 'flagged'),
        folder('Lists', 100),
      ],
      2: [folder('INBOX', 2)],
    }
    expect(viewUnread('all_inboxes', [1, 2], (account) => deep[account], true)).toBe(14)
    expect(viewUnread('all_inboxes', [1, 2], (account) => deep[account])).toBe(5)
    expect(viewScopes('all_inboxes', accounts, (account) => deep[account]).map((scope) => scope.folder)).toEqual([
      'INBOX',
      'INBOX/Lists',
      'INBOX/Lists/Deep',
      'INBOX',
    ])
    expect(viewUnread('all_inboxes', [1, 2, 3], (account) => deep[account], true)).toBe(14)
  })

  it('is not known for a search, or while no account is listed; the accounts listed count meanwhile', () => {
    expect(viewUnread(view({ query: 'is:unread' }), [1, 2], (account) => lists[account])).toBeNull()
    expect(viewUnread('all_inboxes', [1, 2, 3], (account) => lists[account])).toBe(5)
    expect(viewUnread('all_inboxes', [3], (account) => lists[account])).toBeNull()
    const sources = [
      { account_id: 1, folder: 'Lists' },
      { account_id: 3, folder: 'INBOX' },
    ]
    expect(viewUnread(view({ sources }), [1, 3], (account) => lists[account])).toBe(4)
  })

  it('counts a Gmail message in two of its folders once', () => {
    const role = (path: string, unread: number, as: MailFolder['role']): MailFolder => ({ ...folder(path, unread), role: as })
    const gmail: MailFolder[] = [
      role('INBOX', 3, 'inbox'),
      role('[Gmail]/All Mail', 10, 'all'),
      role('[Gmail]/Spam', 7, 'junk'),
      folder('Work', 4),
    ]
    const listed = (account: number): MailFolder[] | undefined => (account === 1 ? gmail : lists[account])
    const of = (...folders: string[]): SavedView => view({ sources: folders.map((each) => ({ account_id: 1, folder: each })) })
    // All Mail holds the labels: it alone counts them, Spam beside it.
    expect(viewUnread(of('INBOX', '[Gmail]/All Mail', '[Gmail]/Spam'), [1], listed)).toBe(17)
    // Two labels: as counted once, their sum until that is known.
    const labels = of('INBOX', 'Work', '[Gmail]/Spam')
    expect(overlappingFolders(labels, [1, 2], listed)).toEqual([{ account: 1, folders: ['INBOX', 'Work'] }])
    expect(viewUnread(labels, [1], listed)).toBe(14)
    expect(viewUnread(labels, [1], listed, false, (account, folders) => (account === 1 && folders.length === 2 ? 5 : undefined))).toBe(12)
    expect(viewUnread(labels, [1], listed, false, () => null)).toBe(14)
    // Elsewhere each message is in one folder: nothing to ask.
    expect(overlappingFolders(of('INBOX', 'Lists'), [1, 2], (account) => lists[account])).toEqual([])
  })
})

describe('what a view reads, for live updates', () => {
  it('is each of its folders, or every INBOX', () => {
    expect(viewScopes('all_inboxes', accounts)).toEqual([
      { accounts: [1], folder: 'INBOX', subfolders: false, delimiter: null },
      { accounts: [2], folder: 'INBOX', subfolders: false, delimiter: null },
    ])
    expect(viewScopes(view({ sources: [{ account_id: 2, folder: 'Lists' }] }), accounts)).toEqual([
      { accounts: [2], folder: 'Lists', subfolders: false, delimiter: null },
    ])
  })

  it("is a search's folder of its account, by default INBOX of every account", () => {
    expect(viewScopes(view({ query: 'from:ada in:Archive account:HOME' }), accounts)).toEqual([
      { accounts: [2], folder: 'Archive', subfolders: false, delimiter: null },
    ])
    expect(viewScopes(view({ query: 'is:unread' }), accounts)).toEqual([
      { accounts: [1, 2], folder: 'INBOX', subfolders: false, delimiter: null },
    ])
    expect(viewScopes(view({ query: 'account:nobody' }), accounts)).toEqual([])
  })

  it('is the folders of a view keeping a search in them, with their subfolders when it keeps those', () => {
    const sources = [
      { account_id: 1, folder: 'Lists' },
      { account_id: 2, folder: '*' },
    ]
    expect(viewScopes(view({ sources, query: 'is:unread' }), accounts)).toEqual([
      { accounts: [1], folder: 'Lists', subfolders: false, delimiter: null },
      { accounts: [2], folder: '*', subfolders: false, delimiter: null },
    ])
    const lists = (): MailFolder[] => [folder('Lists', 0)]
    expect(viewScopes(view({ sources, query: 'is:unread', subfolders: true }), accounts, null, lists)).toEqual([
      { accounts: [1], folder: 'Lists', subfolders: true, delimiter: '/' },
      { accounts: [2], folder: '*', subfolders: false, delimiter: null },
    ])
    expect(viewFolder(view({ sources: sources.slice(0, 1), query: 'is:unread' }))).toBe('Lists')
  })
})

describe('the folder a view acts from', () => {
  it('is INBOX for All inboxes, a search\'s folder, or the one its folders share', () => {
    expect(viewFolder('all_inboxes')).toBe('INBOX')
    expect(viewFolder('all_inboxes', true)).toBeUndefined()
    expect(viewFolder(view({ query: 'is:unread' }))).toBe('INBOX')
    expect(viewFolder(view({ query: 'in:Archive' }))).toBe('Archive')
    expect(viewFolder(view({ query: 'in:*' }))).toBeUndefined()
    const inboxes = [
      { account_id: 1, folder: 'INBOX' },
      { account_id: 2, folder: 'inbox' },
    ]
    expect(viewFolder(view({ sources: inboxes }))).toBe('INBOX')
    expect(viewFolder(view({ sources: [...inboxes, { account_id: 2, folder: 'Lists' }] }))).toBeUndefined()
    expect(viewFolder(undefined)).toBeUndefined()
  })
})

describe("a view's live interest", () => {
  it('holds its folders but INBOX and every folder, each once, so many at most', () => {
    const sources = [
      { account_id: 1, folder: 'INBOX' },
      { account_id: 1, folder: 'Lists' },
      { account_id: 2, folder: 'Archive' },
      { account_id: 1, folder: 'Lists' },
      { account_id: 2, folder: 'Old' },
    ]
    const scopes = viewScopes(view({ sources }), accounts)
    expect(viewInterest(scopes, 10)).toEqual([
      { account: 1, folder: 'Lists' },
      { account: 2, folder: 'Archive' },
      { account: 2, folder: 'Old' },
    ])
    expect(viewInterest(scopes, 2)).toHaveLength(2)
    expect(viewInterest(viewScopes(view({ query: 'in:*' }), accounts), 10)).toEqual([])
    expect(viewInterest(viewScopes(view({ query: 'in:Lists account:home' }), accounts), 10)).toEqual([{ account: 2, folder: 'Lists' }])
  })

  it("reads a saved search's subfolders on each account's delimiter", () => {
    const lists = (account: number): MailFolder[] => [{ ...folder('Lists', 0), delimiter: account === 1 ? '/' : '.' }]
    const scopes = viewScopes(view({ query: 'in:Lists', subfolders: true }), accounts, null, lists)
    expect(scopes.map(({ accounts: of, subfolders, delimiter }) => [of, subfolders, delimiter])).toEqual([
      [[1], true, '/'],
      [[2], true, '.'],
    ])
  })
})

describe('a view by folder role', () => {
  const role = (path: string, kind: MailFolder['role']): MailFolder => ({ ...folder(path, 5), role: kind })
  const lists: Record<number, MailFolder[]> = {
    1: [role('INBOX', 'inbox'), role('Sent', 'sent'), role('Archive', 'archive')],
    // A Gmail label named Archive gets that role from its name: All Mail is still the archive.
    2: [role('INBOX', 'inbox'), role('[Gmail]/All Mail', 'all'), role('[Gmail]/Sent Mail', 'sent'), role('Archive', 'archive')],
  }
  const listed = (account: number): MailFolder[] | undefined => lists[account]

  it("reads that folder of each account listed, Gmail's archive being All Mail", () => {
    expect(viewScopes('all_sent', accounts, null, listed).map((each) => [each.accounts, each.folder])).toEqual([
      [[1], 'Sent'],
      [[2], '[Gmail]/Sent Mail'],
    ])
    expect(viewScopes('all_archive', accounts, null, listed).map((each) => [each.accounts, each.folder])).toEqual([
      [[1], 'Archive'],
      [[2], '[Gmail]/All Mail'],
    ])
    expect(viewScopes('all_trash', accounts, null, listed)).toEqual([])
    // Before any account's folders are listed, nothing is known to be its.
    expect(viewScopes('all_sent', accounts)).toEqual([])
  })

  it('counts no unread mail and acts from each row\'s own folder', () => {
    expect(viewUnread('all_sent', [1, 2], listed)).toBeNull()
    expect(viewUnread('all_junk', [1, 2], listed)).toBeNull()
    expect(viewFolder('all_archive')).toBeUndefined()
    expect(overlappingFolders('all_sent', [1, 2], listed)).toEqual([])
  })

  it('is a built-in view, whatever the saved views', () => {
    expect(viewOf('all_trash', undefined)).toBe('all_trash')
    expect(viewOf(1, [view({})])).toEqual(view({}))
    expect(viewOf(2, [view({})])).toBeUndefined()
  })
})
