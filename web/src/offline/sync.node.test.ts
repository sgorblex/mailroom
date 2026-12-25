import { describe, expect, it, vi } from 'vitest'

import type { MessageItem, MessagePage, MessageView, ViewPage } from '@/api/mail.ts'

import { ApiRequestError } from '@/api/http.ts'

import { syncKept, type SyncReads } from './sync.ts'

const NOW = Date.parse('2026-12-18T12:00:00Z')
const day = (days: number): string => new Date(NOW - days * 24 * 60 * 60_000).toISOString()

const row = (ref: string, date: string | null, conversation?: { count: number; refs: string[] }): MessageItem =>
  ({ ref, date, conversation: conversation === undefined ? undefined : { ...conversation, unread: 0, participants: [], has_attachments: false, flagged: false, listed_folders: {}, latest_from_new_sender: false } }) as unknown as MessageItem

const page = (messages: MessageItem[], next: string | null = null): MessagePage => ({ messages, next_cursor: next, failures: [] })

const view = (ref: string, html: boolean, attachments: { part: string; size: number }[] = []): MessageView =>
  ({ ref, text: { next_offset: null, quoted_omitted: false }, has_html: html, attachments: attachments.map((each) => ({ ...each, name: 'a', type: 'x/y' })) }) as unknown as MessageView

function reads(overrides: Partial<SyncReads> = {}): SyncReads & { log: string[] } {
  const log: string[] = []
  return {
    log,
    around: () => Promise.resolve(),
    accounts: () => Promise.resolve([{ id: 3 }] as never),
    folders: () => Promise.resolve([]),
    folderPage: (account, folder, cursor) => {
      log.push(`list ${String(account)} ${folder} ${cursor ?? '-'}`)
      return Promise.resolve(page([]))
    },
    viewPage: () => Promise.resolve({ ...page([]), not_indexed: [] } as unknown as ViewPage),
    message: (ref) => {
      log.push(`read ${ref}`)
      return Promise.resolve(view(ref, false))
    },
    thread: (ref) => {
      log.push(`thread ${ref}`)
      return Promise.resolve(page([]))
    },
    text: (ref) => {
      log.push(`text ${ref}`)
      return Promise.resolve()
    },
    refsWithoutText: () => Promise.resolve(new Set()),
    document: (ref) => {
      log.push(`html ${ref}`)
      return Promise.resolve()
    },
    part: (ref, part) => {
      log.push(`part ${ref} ${part}`)
      return Promise.resolve()
    },
    keptThread: () => Promise.resolve(null),
    keptRefs: () => Promise.resolve(new Set()),
    pause: () => Promise.resolve(),
    ...overrides,
  }
}

const CONFIG = { user: 'ada', folders: { 3: ['Work'] }, since: 0, seenAt: 0, syncedAt: null }

describe('syncKept', () => {
  it('reads each kept folder down to 30 days back, then each message newest first', async () => {
    const pages: Record<string, MessagePage> = {
      'INBOX -': page([row('a', day(1)), row('b', day(3))], 'c1'),
      'INBOX c1': page([row('c', day(29)), row('old', day(31))], 'c2'),
      'Work -': page([row('w', day(2))]),
    }
    const sync = reads({ folderPage: (_account, folder, cursor) => Promise.resolve(pages[`${folder} ${cursor ?? '-'}`] ?? page([])) })
    const result = await syncKept(CONFIG, sync, new AbortController().signal, NOW)
    expect(sync.log).toEqual(['read a', 'read w', 'read b', 'read c'])
    expect([...result.refs].sort()).toEqual(['a', 'b', 'c', 'w'])
    expect(result.read).toBe(4)
  })

  it('reads no message already kept, but keeps it', async () => {
    const sync = reads({
      folderPage: (_account, folder) => Promise.resolve(page(folder === 'INBOX' ? [row('a', day(1)), row('b', day(2))] : [])),
      keptRefs: () => Promise.resolve(new Set(['a'])),
    })
    const result = await syncKept(CONFIG, sync, new AbortController().signal, NOW)
    expect(sync.log).toEqual(['read b'])
    expect(result.refs).toEqual(new Set(['a', 'b']))
  })

  it('reads the whole text of a message whose read leaves some out, kept already or not', async () => {
    const cut = { next_offset: 6000, quoted_omitted: false }
    const quoted = { next_offset: null, quoted_omitted: true }
    const sync = reads({
      folderPage: (_account, folder) => Promise.resolve(page(folder === 'INBOX' ? ['kept', 'opened', 'long', 'quoted', 'short'].map((ref, at) => row(ref, day(at))) : [])),
      message: (ref) => Promise.resolve({ ...view(ref, false), ...(ref === 'short' ? {} : { text: ref === 'long' ? cut : quoted }) } as MessageView),
      keptRefs: () => Promise.resolve(new Set(['kept', 'opened'])),
      refsWithoutText: () => Promise.resolve(new Set(['opened'])),
    })
    const result = await syncKept(CONFIG, sync, new AbortController().signal, NOW)
    expect(sync.log).toEqual(['text opened', 'text long', 'text quoted'])
    expect(result.read).toBe(3)
  })

  it('reads a conversation whole, its HTML and its small attachments', async () => {
    const sync = reads({
      folderPage: (_account, folder) => Promise.resolve(page(folder === 'INBOX' ? [row('t2', day(1), { count: 2, refs: ['t2', 't1'] })] : [])),
      thread: () => Promise.resolve(page([row('t2', day(1)), row('sent', day(1)), row('t1', day(40))])),
      message: (ref) => Promise.resolve(view(ref, ref === 't2', ref === 't2' ? [{ part: '2', size: 10 }, { part: '3', size: 2_000_000 }] : [])),
    })
    sync.log.length = 0
    const result = await syncKept(CONFIG, sync, new AbortController().signal, NOW)
    expect(sync.log).toEqual(['html t2', 'part t2 2'])
    expect(result.refs).toEqual(new Set(['t2', 't1', 'sent']))
  })

  it('reads All inboxes too, and stops where the signal aborts', async () => {
    const abort = new AbortController()
    const viewPage = vi.fn(() => Promise.resolve({ ...page([row('v', day(1)), row('x', day(2))]), not_indexed: [] } as unknown as ViewPage))
    const sync = reads({
      viewPage,
      message: (ref) => {
        abort.abort()
        return Promise.reject(new DOMException(ref, 'AbortError'))
      },
    })
    await expect(syncKept(CONFIG, sync, abort.signal, NOW)).rejects.toThrow()
    expect(viewPage).toHaveBeenCalledWith('all_inboxes', null, abort.signal)
  })

  it('reads on past a message the server refuses, and keeps it for the next sync', async () => {
    const sync = reads({
      folderPage: (_account, folder) => Promise.resolve(page(folder === 'INBOX' ? [row('gone', day(1)), row('b', day(2))] : [])),
      message: (ref) => {
        sync.log.push(`read ${ref}`)
        return ref === 'gone' ? Promise.reject(new ApiRequestError(404, null, 'Not found')) : Promise.resolve(view(ref, false))
      },
    })
    const result = await syncKept(CONFIG, sync, new AbortController().signal, NOW)
    expect(sync.log).toEqual(['read gone', 'read b'])
    expect(result).toMatchObject({ read: 1, refused: 1 })
    expect(result.refs).toEqual(new Set(['gone', 'b']))
  })

  it('passes over an account whose login the server refuses, and a kept folder gone', async () => {
    const sync = reads({
      accounts: () => Promise.resolve([{ id: 2, display_name: 'Work mail' }, { id: 3, display_name: 'Home' }] as never),
      folders: (account) => (account === 2 ? Promise.reject(new ApiRequestError(409, 'auth_failed', 'Login refused')) : Promise.resolve([])),
      folderPage: (account, folder) => {
        sync.log.push(`list ${String(account)} ${folder}`)
        return folder === 'Work' ? Promise.reject(new ApiRequestError(404, null, 'No folder')) : Promise.resolve(page([row('a', day(1))]))
      },
    })
    const result = await syncKept(CONFIG, sync, new AbortController().signal, NOW)
    expect(sync.log).toEqual(['list 3 INBOX', 'list 3 Work', 'read a'])
    expect(result).toMatchObject({ read: 1, skipped: ['Work mail'], partial: true })
  })

  it('says a sync whose lists were all read is whole', async () => {
    const result = await syncKept({ ...CONFIG, folders: {} }, reads(), new AbortController().signal, NOW)
    expect(result).toMatchObject({ skipped: [], partial: false })
  })

  it('stops on the network gone', async () => {
    const sync = reads({
      folderPage: (_account, folder) => Promise.resolve(page(folder === 'INBOX' ? [row('a', day(1)), row('b', day(2))] : [])),
      message: () => Promise.reject(new TypeError('Failed to fetch')),
    })
    await expect(syncKept(CONFIG, sync, new AbortController().signal, NOW)).rejects.toThrow(TypeError)
  })

  it('reads a conversation kept whole no more, but keeps all of it', async () => {
    const thread = vi.fn(() => Promise.resolve(page([])))
    const sync = reads({
      folderPage: (_account, folder) => Promise.resolve(page(folder === 'INBOX' ? [row('t2', day(1), { count: 2, refs: ['t2', 't1'] })] : [])),
      keptRefs: () => Promise.resolve(new Set(['t2', 't1', 'sent'])),
      keptThread: () => Promise.resolve(['t2', 'sent', 't1']),
      thread,
    })
    const result = await syncKept(CONFIG, sync, new AbortController().signal, NOW)
    expect(thread).not.toHaveBeenCalled()
    expect(result.refs).toEqual(new Set(['t2', 't1', 'sent']))
  })
})
