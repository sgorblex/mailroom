import { describe, expect, it } from 'vitest'

import {
  byteLimit,
  datesIn,
  dropMessages,
  emptyIndex,
  isListPath,
  keptBytes,
  keptRead,
  keptRefs,
  MAX_PART_BYTES,
  messageRefOf,
  noteCut,
  noteKept,
  otherListings,
  overLimit,
  parseIndex,
  refsWithoutText,
} from './policy.ts'

const REF = '3:INBOX:7:42'
const MESSAGE = `/api/v1/mail/messages/${encodeURIComponent(REF)}`

describe('keptRead', () => {
  it('keeps the app’s reads', () => {
    for (const path of ['/api/v1/auth/me', '/api/v1/accounts', '/api/v1/mail/accounts/3/messages', MESSAGE, `${MESSAGE}/text`, `${MESSAGE}/html`, `${MESSAGE}/parts/2`]) {
      expect(keptRead(path)).toBe(true)
    }
  })

  it('keeps no read it does not list: streams, remote images, sources, private settings', () => {
    for (const path of ['/api/v1/auth/sessions', '/api/v1/me/api-tokens', '/api/v1/oauth/grants', '/api/v1/mail/scheduled', '/api/v1/mail/events', '/api/v1/mail/images/1.abc', `${MESSAGE}/source`, `${MESSAGE}/print`, '/api/v1/health', '/api/v1/version', '/api/v1/mail/refresh/9', '/api/v1/admin/users', '/api/v1/me/export', '/assets/x.js']) {
      expect(keptRead(path)).toBe(false)
    }
  })
})

describe('a message’s reads', () => {
  it('are known by its ref', () => {
    expect(messageRefOf(MESSAGE)).toBe(REF)
    expect(messageRefOf(`${MESSAGE}/thread`)).toBe(REF)
    expect(messageRefOf('/api/v1/mail/views')).toBeNull()
  })

  it('are kept up to their size', () => {
    expect(byteLimit(`${MESSAGE}/parts/2`)).toBe(MAX_PART_BYTES)
    expect(byteLimit(`${MESSAGE}/html`)).toBeGreaterThan(MAX_PART_BYTES)
  })
})

describe('lists', () => {
  it('answer for one another, by conversation or not', () => {
    expect(isListPath('/api/v1/mail/accounts/3/messages')).toBe(true)
    expect(isListPath('/api/v1/mail/views/all_inboxes/messages')).toBe(true)
    expect(isListPath(`${MESSAGE}/thread`)).toBe(true)
    expect(isListPath(MESSAGE)).toBe(false)
    const grouped = new URL('https://m.example/api/v1/mail/accounts/3/messages?folder=INBOX&group=thread')
    expect(otherListings(grouped).map((each) => each.search)).toEqual(['?folder=INBOX'])
    const merged = new URL('https://m.example/api/v1/mail/accounts/3/messages?folder=INBOX&subfolders=true')
    expect(otherListings(merged).map((each) => each.search)).toEqual([
      '?folder=INBOX&subfolders=true&group=thread',
      '?folder=INBOX',
      '?folder=INBOX&group=thread',
    ])
  })

  it('date their messages', () => {
    expect(datesIn({ messages: [{ ref: 'a', date: '2026-12-01T10:00:00Z' }, { ref: 'b', date: null }] })).toEqual({ a: Date.parse('2026-12-01T10:00:00Z'), b: null })
    expect(datesIn({ ref: 'a', date: '2026-12-01T10:00:00Z' })).toEqual({ a: Date.parse('2026-12-01T10:00:00Z') })
    expect(datesIn(null)).toEqual({})
  })
})

describe('the index', () => {
  it('counts what is kept and drops the oldest messages first', () => {
    const index = emptyIndex()
    noteKept(index, 'https://m.example/api/v1/mail/views', '/api/v1/mail/views', 10)
    noteKept(index, 'https://m.example/api/v1/mail/messages/old', '/api/v1/mail/messages/old', 100, { old: 1 })
    noteKept(index, 'https://m.example/api/v1/mail/messages/new', '/api/v1/mail/messages/new', 100, { new: 2 })
    noteKept(index, 'https://m.example/api/v1/mail/messages/undated', '/api/v1/mail/messages/undated', 100)
    expect(keptBytes(index)).toBe(310)
    expect(overLimit(index, 400)).toEqual([])
    expect(overLimit(index, 120)).toEqual(['https://m.example/api/v1/mail/messages/undated', 'https://m.example/api/v1/mail/messages/old'])
    expect(keptRefs(index)).toEqual(['new'])
    expect(keptBytes(index)).toBe(110)
  })

  it('drops the reads of no message no sync asked for in 30 days first, and the others last', () => {
    const now = Date.parse('2026-12-18T12:00:00Z')
    const index = emptyIndex()
    noteKept(index, 'stale', '/api/v1/mail/accounts/3/messages', 50, {}, now - 31 * 24 * 60 * 60_000)
    noteKept(index, 'list', '/api/v1/mail/accounts/3/messages', 50, {}, now)
    noteKept(index, 'message', '/api/v1/mail/messages/m', 100, { m: 1 }, now)
    expect(overLimit(index, 160, now)).toEqual(['stale'])
    expect(overLimit(index, 40, now)).toEqual(['message', 'list'])
  })

  it('makes no entry of a message a list names but nothing kept', () => {
    const index = emptyIndex()
    noteKept(index, 'list', '/api/v1/mail/views/all_inboxes/messages', 10, { a: 1, b: 2 })
    expect(index.messages).toEqual({})
  })

  it('drops a message whole', () => {
    const index = emptyIndex()
    noteKept(index, 'u1', MESSAGE, 1)
    noteKept(index, 'u2', `${MESSAGE}/html`, 1)
    expect(dropMessages(index, [REF]).sort()).toEqual(['u1', 'u2'])
    expect(index.messages).toEqual({})
  })

  it('knows the messages whose whole text is still to be kept', () => {
    const index = emptyIndex()
    const url = (ref: string, rest = ''): string => `https://m.example/api/v1/mail/messages/${ref}${rest}`
    const keep = (address: string, body: unknown): void => {
      noteKept(index, address, new URL(address).pathname, 1)
      noteCut(index, address, body)
    }
    const whole = { text: { next_offset: null, quoted_omitted: false } }
    keep(url('whole'), whole)
    keep(url('quoted'), { text: { next_offset: null, quoted_omitted: true } })
    // The same read with its quotes, or a later window, does not say the first one was whole.
    keep(url('quoted', '?include_quoted=true'), whole)
    keep(url('long'), { text: { next_offset: 6000, quoted_omitted: false } })
    keep(url('done'), { text: { next_offset: 6000, quoted_omitted: false } })
    keep(url('done', '/text'), { content: 'All of it' })
    noteKept(index, url('before'), '/api/v1/mail/messages/before', 1)
    // Its text alone, kept once the limit had dropped its read: read again whole.
    keep(url('dropped', '/text'), { content: 'All of it' })
    expect(keptRefs(index)).toEqual(['whole', 'quoted', 'long', 'done', 'before'])
    expect(refsWithoutText(index)).toEqual(['quoted', 'long', 'before'])
  })

  it('reads back, or empty', () => {
    expect(parseIndex({ messages: {}, other: { a: { bytes: 1, at: 2 }, b: 1 } })).toEqual({ messages: {}, other: { a: { bytes: 1, at: 2 } } })
    expect(parseIndex('x')).toEqual(emptyIndex())
  })
})
