import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { OFFLINE_META, writeConfig } from '@/offline/config.ts'
import { OFFLINE_HEADER } from '@/offline/policy.ts'
import { QUEUE_CHANGED, QUEUE_PATH, QUEUED_HEADER } from '@/offline/queue.ts'
import { dropFakeCaches, fakeCaches, type FakeCacheStorage } from '@/test/fake-caches.ts'
import { messageRef } from '@/test/message-ref.ts'

import { answerChangeRequest, answerRead, forgetState, takesChange } from './offline.ts'
import { sendQueue } from './queue.ts'

const ORIGIN = 'https://mailroom.example'
const LIST = `${ORIGIN}/api/v1/mail/accounts/3/messages?folder=INBOX`
const a = messageRef(3, 'INBOX', 1)
const b = messageRef(3, 'INBOX', 2)

let storage: FakeCacheStorage
const network = vi.fn<(request: Request | string, init?: RequestInit) => Promise<Response>>()
const told = vi.fn<(message: unknown) => void>()

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const flags = { seen: false, flagged: false, handled: false, answered: false, forwarded: false, draft: false }

const change = (route: string, body?: object): Request =>
  new Request(`${ORIGIN}/api/v1/mail/messages/${route}`, {
    method: 'POST',
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  })

/** Answers a change, and waits for what it holds the worker up with. */
async function act(route: string, body?: object): Promise<Response> {
  const request = change(route, body)
  expect(takesChange(request, ORIGIN)).toBe(true)
  const later: Promise<unknown>[] = []
  const answer = await answerChangeRequest(request, (work) => later.push(work))
  await Promise.all(later)
  return answer
}

async function read(url: string): Promise<Response> {
  const later: Promise<unknown>[] = []
  const answer = await answerRead(new Request(url), (work) => later.push(work))
  await Promise.all(later)
  return answer
}

async function kept(): Promise<unknown> {
  const answer = await (await storage.open(OFFLINE_META)).match(QUEUE_PATH)
  return answer === undefined ? null : answer.json()
}

beforeEach(async () => {
  storage = fakeCaches()
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('clients', { matchAll: () => Promise.resolve([{ postMessage: told }]) })
  network.mockReset()
  told.mockReset()
  await writeConfig({ user: 'ada', folders: {}, since: Date.now(), seenAt: Date.now(), syncedAt: null })
  await forgetState()
})

afterEach(() => {
  vi.unstubAllGlobals()
  dropFakeCaches()
})

describe('a change done offline', () => {
  it('goes to the server as it is while it answers and nothing waits', async () => {
    network.mockResolvedValueOnce(json({ results: [] }))
    const answer = await act('trash', { refs: [a] })
    expect(answer.headers.get(QUEUED_HEADER)).toBeNull()
    expect(await kept()).toBeNull()
  })

  it('waits in the queue where the network fails, answered as done', async () => {
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const answer = await act('trash', { refs: [a, b] })
    expect(answer.headers.get(QUEUED_HEADER)).toBe('1')
    expect(await answer.json()).toMatchObject({ results: [{ account: 3, folder: 'INBOX', ok: true, count: 2 }] })
    expect(await kept()).toMatchObject([{ route: 'trash', body: { refs: [a, b] } }])
    expect(told).toHaveBeenCalledWith({ type: QUEUE_CHANGED, sent: 0, dropped: [] })
  })

  it('waits too where the proxy says the API is unavailable or slow, rather than taken as refused', async () => {
    network.mockResolvedValueOnce(json({}, 504))
    expect((await act('trash', { refs: [a] })).headers.get(QUEUED_HEADER)).toBe('1')
    network.mockResolvedValueOnce(json({}, 503))
    await sendQueue()
    expect(await kept()).toMatchObject([{ route: 'trash' }])
  })

  it('keeps one change behind another still on its way, in the order they were done', async () => {
    let fail = (): void => undefined
    network.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      fail = () => {
        reject(new TypeError('Failed to fetch'))
      }
    }))
    const first = act('flag', { refs: [a], seen: false })
    const second = act('flag', { refs: [a], seen: true })
    await vi.waitFor(() => {
      expect(network).toHaveBeenCalledTimes(1)
    })
    fail()
    network.mockRejectedValue(new TypeError('Failed to fetch'))
    await Promise.all([first, second])
    expect(await kept()).toMatchObject([{ body: { seen: false } }, { body: { seen: true } }])
  })

  it('writes nothing back once the kept mail was wiped under it', async () => {
    network.mockResolvedValueOnce(json({ results: [] }))
    await act('flag', { refs: [a], seen: true })
    // Wiped by a page: the worker has not heard yet.
    await storage.delete(OFFLINE_META)
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await act('trash', { refs: [a] })
    expect(await storage.has(OFFLINE_META)).toBe(false)
  })

  it('is not even tried where the device says it is offline', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    const answer = await act('flag', { refs: [a], seen: true })
    expect(answer.headers.get(QUEUED_HEADER)).toBe('1')
    expect(network).not.toHaveBeenCalled()
  })

  it('shows on what was kept: a trashed row gone, a flag set', async () => {
    network.mockResolvedValueOnce(json({ messages: [{ ref: a, flags }, { ref: b, flags }] }))
    await read(LIST)
    vi.stubGlobal('navigator', { onLine: false })
    await act('trash', { refs: [a] })
    await act('flag', { refs: [b], flagged: true })
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const answer = await read(LIST)
    expect(answer.headers.get(OFFLINE_HEADER)).toBe('1')
    expect(await answer.json()).toEqual({ messages: [{ ref: b, flags: { ...flags, flagged: true } }] })
  })

  it('is sent in order once the server answers a read, and the pages told what it refused', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    await act('trash', { refs: [a] })
    await act('flag', { refs: [b], seen: true })
    vi.stubGlobal('navigator', { onLine: true })
    const sent: string[] = []
    network.mockImplementation((request, init) => {
      const url = typeof request === 'string' ? request : request.url
      if (url.endsWith('/trash')) {
        sent.push(`trash ${init?.body as string}`)
        return Promise.resolve(json({ results: [{ account: 3, folder: 'INBOX', ok: false, count: 0, error: { code: 'not_found', message: 'Gone' } }] }))
      }
      if (url.endsWith('/flag')) {
        sent.push(`flag ${init?.body as string}`)
        return Promise.resolve(json({ results: [{ account: 3, folder: 'INBOX', ok: true, count: 1, error: null }] }))
      }
      return Promise.resolve(json({ messages: [] }))
    })
    await read(LIST)
    expect(sent).toEqual([`trash ${JSON.stringify({ refs: [a] })}`, `flag ${JSON.stringify({ refs: [b], seen: true })}`])
    expect(await kept()).toEqual([])
    expect(told).toHaveBeenLastCalledWith({ type: QUEUE_CHANGED, sent: 2, dropped: [{ route: 'trash', count: 1, code: 'not_found' }] })
  })

  it('waits on behind one the server does not answer, and comes after those queued', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    await act('trash', { refs: [a] })
    vi.stubGlobal('navigator', { onLine: true })
    network.mockResolvedValue(new Response('', { status: 502 }))
    // Something waits: a new change waits behind it, rather than going before.
    const answer = await act('flag', { refs: [b], seen: true })
    expect(answer.headers.get(QUEUED_HEADER)).toBe('1')
    await sendQueue()
    expect(await kept()).toMatchObject([{ route: 'trash' }, { route: 'flag' }])
  })

  it('takes a snooze and a mute too, sent as they were asked', async () => {
    network.mockResolvedValueOnce(json({ messages: [{ ref: a, flags }, { ref: b, flags }] }))
    await read(LIST)
    vi.stubGlobal('navigator', { onLine: false })
    const snoozed = await act(`${a}/snooze`, { until: '2027-01-01T08:00:00.000Z' })
    expect(await snoozed.json()).toMatchObject({ snooze_id: expect.stringMatching(/^queued-/) as unknown, account: 3, folder: 'INBOX' })
    await act(`${b}/mute`)
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await (await read(LIST)).json()).toEqual({ messages: [{ ref: b, flags }] })
    vi.stubGlobal('navigator', { onLine: true })
    const sent: [string, unknown][] = []
    network.mockImplementation((request, init) => {
      sent.push([typeof request === 'string' ? request : request.url, init?.body])
      return Promise.resolve(json({}))
    })
    await sendQueue()
    expect(sent).toEqual([
      [`/api/v1/mail/messages/${a}/snooze`, JSON.stringify({ until: '2027-01-01T08:00:00.000Z' })],
      [`/api/v1/mail/messages/${b}/mute`, undefined],
    ])
  })

  it('is not taken while Offline mail is off', async () => {
    await storage.delete(OFFLINE_META)
    await forgetState()
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(answerChangeRequest(change('trash', { refs: [a] }), () => undefined)).rejects.toThrow()
    expect(takesChange(new Request(`${ORIGIN}/api/v1/mail/sends`, { method: 'POST' }), ORIGIN)).toBe(false)
  })
})
