import { describe, expect, it } from 'vitest'

import { deviceSearch, type KeptItem, type KeptMail, type KeptSurroundings } from './device-search.ts'

function mail(ref: string, overrides: Partial<KeptItem> = {}, to: string[] = [], body = '', listedIn: string[] = []): KeptMail {
  const item: KeptItem = {
    ref,
    account_id: 1,
    folder: 'INBOX',
    date: '2026-12-10T09:00:00+01:00',
    from: { name: 'Ada Lovelace', address: 'ada@example.org' },
    subject: `Subject ${ref}`,
    flags: { seen: true, flagged: false, handled: false },
    has_attachments: false,
    tags: [],
    ...overrides,
  }
  return { item, folders: [item.folder, ...listedIn], to: to.map((address) => ({ name: '', address })), body }
}

const KEPT: KeptSurroundings = {
  tags: [{ id: 7, name: 'Travel' }],
  views: [
    { id: 3, sources: [{ account_id: 2, folder: 'Work' }], query: null, subfolders: false },
    { id: 4, sources: [{ account_id: 1, folder: '*' }], query: 'is:unread', subfolders: false },
  ],
  quickViews: [{ id: 9, query: 'is:flagged' }],
  folders: [
    { account_id: 1, path: 'INBOX', role: 'inbox', delimiter: '/' },
    { account_id: 1, path: 'Sent', role: 'sent', delimiter: '/' },
    { account_id: 2, path: 'Work', role: null, delimiter: '.' },
    { account_id: 2, path: 'Outbound', role: 'sent', delimiter: '.' },
  ],
}

const MAIL = [
  mail('a', { date: '2026-12-01T08:00:00Z' }, ['bob@example.org'], 'The board meeting moved to Friday.'),
  mail('b', { date: '2026-12-15T08:00:00Z', flags: { seen: false, flagged: true, handled: false }, tags: [7] }),
  mail('c', { account_id: 2, folder: 'Work', date: '2026-12-12T08:00:00Z', from: { name: '', address: 'carol@corp.example' } }),
  mail('d', { account_id: 2, folder: 'Work.Old', date: '2026-11-02T08:00:00Z', has_attachments: true }),
  mail('e', { folder: 'Sent', date: '2026-12-11T08:00:00Z', flags: { seen: true, flagged: false, handled: true } }),
  mail('f', { account_id: 2, folder: 'Outbound', date: '2026-12-13T08:00:00Z' }),
  mail('g', { account_id: 3, folder: '[Gmail]/All Mail', date: '2026-10-01T08:00:00Z' }, [], '', ['Label']),
]

const refs = (body: object): string[] | null => deviceSearch(body, MAIL, KEPT)?.messages.map((item) => item.ref) ?? null

describe('search on the device', () => {
  it('finds across every kept folder, newest first, by sender, recipients, subject and text in the body', () => {
    expect(refs({ account: '*', folder: '*' })).toEqual(['b', 'f', 'c', 'e', 'a', 'd', 'g'])
    expect(refs({ account: '*', folder: '*', from: 'CAROL' })).toEqual(['c'])
    expect(refs({ account: '*', folder: '*', to: 'bob@' })).toEqual(['a'])
    expect(refs({ account: '*', folder: '*', subject: 'subject e' })).toEqual(['e'])
    expect(refs({ account: '*', folder: '*', text: 'board meeting' })).toEqual(['a'])
  })

  it('keeps to an account and folder, with its subfolders when asked', () => {
    expect(refs({ account: 2, folder: 'Work' })).toEqual(['c'])
    expect(refs({ account: 2, folder: 'Work', subfolders: true })).toEqual(['c', 'd'])
    expect(refs({ account: 1, folder: 'INBOX' })).toEqual(['b', 'a'])
    expect(refs({ account: 1 })).toEqual(['b', 'a'])
    expect(refs({ account: 3, folder: 'Label' })).toEqual(['g'])
    expect(refs({ sources: [{ account_id: 1, folder: 'Sent' }, { account_id: 2, folder: '*' }] })).toEqual(['f', 'c', 'e', 'd'])
  })

  it('honours flags, dates and tags, and the line’s groups', () => {
    expect(refs({ account: '*', folder: '*', unread: true })).toEqual(['b'])
    expect(refs({ account: '*', folder: '*', handled: true })).toEqual(['e'])
    expect(refs({ account: '*', folder: '*', has_attachment: true })).toEqual(['d'])
    expect(refs({ account: '*', folder: '*', since: '2026-12-11', before: '2026-12-14' })).toEqual(['f', 'c', 'e'])
    expect(refs({ account: '*', folder: '*', query: 'tag:travel' })).toEqual(['b'])
    expect(refs({ account: '*', folder: '*', query: 'from:carol OR is:flagged' })).toEqual(['b', 'c'])
    expect(refs({ account: 1, folder: 'INBOX', query: '-is:flagged' })).toEqual(['a'])
    expect(refs({ account: '*', folder: '*', query: 'from:carol' })).toEqual(['c'])
    expect(refs({ account: '*', folder: '*', query: 'in:Work' })).toBeNull()
  })

  it('reads views and quick views as the device kept them', () => {
    expect(refs({ view: 3 })).toEqual(['c'])
    // A view's own line is for its list: a search of it takes the search's criteria alone.
    expect(refs({ view: 4 })).toEqual(['b', 'e', 'a'])
    expect(refs({ view: 4, unread: true })).toEqual(['b'])
    expect(refs({ view: 'all_sent' })).toEqual(['f', 'e'])
    expect(refs({ view: 'all_inboxes' })).toEqual(['b', 'a'])
    expect(refs({ account: '*', folder: '*', quick_view: 9 })).toEqual(['b'])
    expect(refs({ account: '*', folder: '*', quick_view: 12, quick_view_query: 'is:handled' })).toEqual(['e'])
  })

  it('pages, and groups each message alone', () => {
    const first = deviceSearch({ account: '*', folder: '*', limit: 4, group: 'thread' }, MAIL, KEPT)
    expect(first?.messages.map((item) => item.ref)).toEqual(['b', 'f', 'c', 'e'])
    expect(first?.conversations?.[0]).toMatchObject({ count: 1, unread: 1, flagged: true, refs: ['b'] })
    expect(first?.next_cursor).toBe('device:4')
    const next = deviceSearch({ account: '*', folder: '*', limit: 4, cursor: 'device:4' }, MAIL, KEPT)
    expect(next?.messages.map((item) => item.ref)).toEqual(['a', 'd', 'g'])
    expect(next?.next_cursor).toBeNull()
    expect(next?.conversations).toBeNull()
    expect(refs({ account: 1, folder: 'INBOX', order: 'oldest' })).toEqual(['a', 'b'])
  })

  it('answers nothing it cannot tell: a Gmail search, a view or quick view not kept, a line that does not read', () => {
    expect(refs({ account: 1, folder: 'INBOX', gmail_query: 'has:drive' })).toBeNull()
    expect(refs({ view: 99 })).toBeNull()
    expect(refs({ account: '*', folder: '*', quick_view: 99 })).toBeNull()
    expect(refs({ account: '*', folder: '*', query: '(from:ada' })).toBeNull()
    expect(refs({ view: 'all_junk' })).toBeNull()
    expect(refs({ account: '*', folder: '*', cursor: 'opaque-server-cursor' })).toBeNull()
  })
})
