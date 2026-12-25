import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { OFFLINE_CACHE, REACHED, readConfig, UNSEEN_MS, writeConfig } from '@/offline/config.ts'
import { INDEX_PATH, KEPT_FIRST_HEADER, KEPT_HEADER, OFFLINE_HEADER, SEARCH_OFFLINE_CODE } from '@/offline/policy.ts'
import { dropFakeCaches, fakeCaches, type FakeCacheStorage } from '@/test/fake-caches.ts'

import { answerRead, answerSearch, answerWithin, forgetState, keep, READ_WAIT_MS, takesRead, takesSearch } from './offline.ts'

const ORIGIN = 'https://mailroom.example'
const VIEWS = `${ORIGIN}/api/v1/mail/views`
const LIST = `${ORIGIN}/api/v1/mail/accounts/3/messages?folder=INBOX`

let storage: FakeCacheStorage
const network = vi.fn<(request: Request) => Promise<Response>>()

const json = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

/** Answers a read and waits for what it keeps. */
async function read(url: string): Promise<Response> {
  const kept: Promise<unknown>[] = []
  const answer = await answerRead(new Request(url), (work) => kept.push(work))
  await Promise.all(kept)
  return answer
}

async function turnOn(seenAt = Date.now()): Promise<void> {
  await writeConfig({ user: 'ada', folders: {}, since: seenAt, seenAt, syncedAt: null })
  await forgetState()
}

beforeEach(async () => {
  storage = fakeCaches()
  await forgetState()
  vi.stubGlobal('fetch', network)
  network.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  dropFakeCaches()
})

describe('the worker’s reads', () => {
  it('keeps nothing while Offline mail is off', async () => {
    network.mockResolvedValue(json([]))
    await read(VIEWS)
    expect(await storage.has(OFFLINE_CACHE)).toBe(false)
    expect(takesRead(new Request(VIEWS), ORIGIN)).toBe(false)
  })

  it('takes the app’s reads on while it is on, never streams nor other origins', async () => {
    await turnOn()
    expect(takesRead(new Request(VIEWS), ORIGIN)).toBe(true)
    expect(takesRead(new Request(`${ORIGIN}/api/v1/mail/events`), ORIGIN)).toBe(false)
    expect(takesRead(new Request('https://elsewhere.example/api/v1/mail/views'), ORIGIN)).toBe(false)
    for (const path of ['/api/v1/auth/sessions', '/api/v1/me/api-tokens', '/api/v1/mail/sends', '/api/v1/mail/messages/r/source']) {
      expect(takesRead(new Request(`${ORIGIN}${path}`), ORIGIN)).toBe(false)
    }
    expect(takesRead(new Request(`${ORIGIN}/api/v1/mail/messages/r/parts/2`, { headers: { Range: 'bytes=0-9' } }), ORIGIN)).toBe(false)
  })

  it('keeps what the server answers, and answers it offline marked so', async () => {
    await turnOn()
    network.mockResolvedValueOnce(json([{ id: 1 }]))
    expect(await (await read(VIEWS)).json()).toEqual([{ id: 1 }])
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const offline = await read(VIEWS)
    expect(offline.headers.get(OFFLINE_HEADER)).toBe('1')
    expect(await offline.json()).toEqual([{ id: 1 }])
  })

  it('answers what it kept once the network is slow to, and keeps the network’s when it comes', async () => {
    await turnOn()
    network.mockResolvedValueOnce(json([{ id: 1 }]))
    await read(VIEWS)
    vi.useFakeTimers()
    let late: (response: Response) => void = () => undefined
    network.mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
    const kept: Promise<unknown>[] = []
    const answering = answerRead(new Request(VIEWS), (work) => kept.push(work))
    await vi.advanceTimersByTimeAsync(READ_WAIT_MS)
    const answer = await answering
    vi.useRealTimers()
    expect(answer.headers.get(OFFLINE_HEADER)).toBe('1')
    expect(await answer.json()).toEqual([{ id: 1 }])
    late(json([{ id: 2 }]))
    await Promise.all(kept)
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await (await read(VIEWS)).json()).toEqual([{ id: 2 }])
  })

  it('answers what it kept at once after a read the network left waiting, until it answers one', async () => {
    await turnOn()
    network.mockResolvedValueOnce(json([{ id: 1 }]))
    await read(VIEWS)
    vi.useFakeTimers()
    let late: (response: Response) => void = () => undefined
    network.mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
    const first = answerRead(new Request(VIEWS), () => undefined)
    await vi.advanceTimersByTimeAsync(READ_WAIT_MS)
    await first
    vi.useRealTimers()
    network.mockReturnValueOnce(new Promise(() => undefined))
    expect((await answerRead(new Request(VIEWS), () => undefined)).headers.get(OFFLINE_HEADER)).toBe('1')
    late(json([{ id: 2 }]))
    await Promise.resolve()
    network.mockResolvedValueOnce(json([{ id: 3 }]))
    expect(await (await read(VIEWS)).json()).toEqual([{ id: 3 }])
  })

  it('answers what it kept at once where the device says it is offline', async () => {
    await turnOn()
    network.mockResolvedValueOnce(json([{ id: 1 }]))
    await read(VIEWS)
    vi.stubGlobal('navigator', { onLine: false })
    network.mockReturnValueOnce(new Promise(() => undefined))
    // Not `read`: what it would wait to keep never comes.
    expect((await answerRead(new Request(VIEWS), () => undefined)).headers.get(OFFLINE_HEADER)).toBe('1')
  })

  it('waits on a slow network for a read nothing kept', async () => {
    await turnOn()
    vi.useFakeTimers()
    let late: (response: Response) => void = () => undefined
    network.mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
    const answering = read(VIEWS)
    await vi.advanceTimersByTimeAsync(READ_WAIT_MS)
    vi.useRealTimers()
    late(json([{ id: 3 }]))
    expect(await (await answering).json()).toEqual([{ id: 3 }])
  })

  it('answers what it kept while the proxy says the API is down', async () => {
    await turnOn()
    network.mockResolvedValueOnce(json([{ id: 1 }]))
    await read(VIEWS)
    network.mockResolvedValueOnce(new Response('<html>Bad gateway</html>', { status: 502 }))
    const answer = await read(VIEWS)
    expect(answer.headers.get(OFFLINE_HEADER)).toBe('1')
    network.mockResolvedValueOnce(new Response('<html>Bad gateway</html>', { status: 502 }))
    expect((await read(LIST)).status).toBe(502)
  })

  it('answers a list kept only by conversation', async () => {
    await turnOn()
    network.mockResolvedValueOnce(json({ messages: [], next_cursor: null, failures: [] }))
    await read(`${LIST}&group=thread`)
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect((await read(LIST)).status).toBe(200)
  })

  it('refuses a read nothing kept, as not kept', async () => {
    await turnOn()
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const answer = await read(VIEWS)
    expect(answer.status).toBe(503)
    expect(await answer.json()).toEqual({ detail: { code: 'not_kept', message: 'Not kept on this device.' } })
  })

  it('keeps no refusal of the server’s, nor what it answered offline', async () => {
    await turnOn()
    network.mockResolvedValueOnce(new Response('{}', { status: 404 }))
    await read(VIEWS)
    network.mockResolvedValueOnce(new Response('[]', { headers: { [OFFLINE_HEADER]: '1' } }))
    await read(VIEWS)
    expect(await (await storage.open(OFFLINE_CACHE)).keys()).toEqual([])
  })

  it('keeps no partial answer', async () => {
    await turnOn()
    network.mockResolvedValueOnce(new Response('[]', { status: 206 }))
    await read(VIEWS)
    expect(await (await storage.open(OFFLINE_CACHE)).keys()).toEqual([])
  })

  it('wipes it all on a device unseen for 30 days', async () => {
    await turnOn(Date.now() - UNSEEN_MS - 1)
    network.mockResolvedValueOnce(json([]))
    await read(VIEWS)
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect((await read(VIEWS)).status).toBe(503)
    expect(await readConfig()).toBeNull()
    expect(await storage.has(OFFLINE_CACHE)).toBe(false)
  })

  it('keeps no attachment over 1 MB, and indexes what it keeps by message', async () => {
    await turnOn()
    const part = `${ORIGIN}/api/v1/mail/messages/3%3AINBOX%3A7%3A42/parts/2`
    await keep(part, new Response(new Uint8Array(1_000_001)))
    // Nor one streamed without a length, read no further than the limit.
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(400_000))
      },
    })
    await keep(`${part}0`, new Response(stream))
    await keep(`${ORIGIN}/api/v1/mail/messages/3%3AINBOX%3A7%3A42`, json({ ref: '3:INBOX:7:42', date: '2026-12-01T10:00:00Z' }))
    const cache = await storage.open(OFFLINE_CACHE)
    expect((await cache.keys()).map((each) => each.url)).toEqual([`${ORIGIN}/api/v1/mail/messages/3%3AINBOX%3A7%3A42`])
    const index = (await (await storage.match(INDEX_PATH))?.json()) as { messages: Record<string, { date: number }> }
    expect(index.messages['3:INBOX:7:42']?.date).toBe(Date.parse('2026-12-01T10:00:00Z'))
  })
})

describe('a read asked for what was kept first', () => {
  const told = vi.fn<(message: unknown) => void>()
  const keptFirst = (): Request => new Request(VIEWS, { headers: { [KEPT_FIRST_HEADER]: '1' } })

  beforeEach(async () => {
    told.mockReset()
    vi.stubGlobal('clients', { matchAll: () => Promise.resolve([{ postMessage: told }]) })
    await turnOn()
    network.mockResolvedValueOnce(json([{ id: 1 }]))
    await read(VIEWS)
  })

  it('answers what was kept at once, marked so, then keeps the network’s and says the server answered', async () => {
    let late: (response: Response) => void = () => undefined
    network.mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
    const behind: Promise<unknown>[] = []
    const answer = await answerRead(keptFirst(), (work) => behind.push(work))
    expect(answer.headers.get(KEPT_HEADER)).toBe('1')
    expect(answer.headers.get(OFFLINE_HEADER)).toBeNull()
    expect(await answer.json()).toEqual([{ id: 1 }])
    expect(told).not.toHaveBeenCalled()
    late(json([{ id: 2 }]))
    await Promise.all(behind)
    expect(told).toHaveBeenCalledWith({ type: REACHED, ok: true })
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await (await read(VIEWS)).json()).toEqual([{ id: 2 }])
  })

  it('says the server was not reached when the network fails, or the proxy says the API is down', async () => {
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const behind: Promise<unknown>[] = []
    await answerRead(keptFirst(), (work) => behind.push(work))
    network.mockResolvedValueOnce(new Response('', { status: 502 }))
    await answerRead(keptFirst(), (work) => behind.push(work))
    await Promise.all(behind)
    expect(told).toHaveBeenCalledWith({ type: REACHED, ok: false })
    expect(told).not.toHaveBeenCalledWith({ type: REACHED, ok: true })
  })

  it('says the server was not reached once the network is silent for the wait, then that it was when it answers', async () => {
    vi.useFakeTimers()
    let late: (response: Response) => void = () => undefined
    network.mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
    const behind: Promise<unknown>[] = []
    await answerRead(keptFirst(), (work) => behind.push(work))
    await vi.advanceTimersByTimeAsync(READ_WAIT_MS)
    vi.useRealTimers()
    expect(told).toHaveBeenCalledWith({ type: REACHED, ok: false })
    late(json([{ id: 2 }]))
    await Promise.all(behind)
    expect(told).toHaveBeenLastCalledWith({ type: REACHED, ok: true })
  })

  it('asks the network as any read where nothing was kept', async () => {
    network.mockResolvedValueOnce(json([{ id: 9 }]))
    const behind: Promise<unknown>[] = []
    const answer = await answerRead(new Request(LIST, { headers: { [KEPT_FIRST_HEADER]: '1' } }), (work) => behind.push(work))
    await Promise.all(behind)
    expect(answer.headers.get(KEPT_HEADER)).toBeNull()
    expect(await answer.json()).toEqual([{ id: 9 }])
  })
})

describe('a search', () => {
  const SEARCH = `${ORIGIN}/api/v1/mail/search`
  const row = (ref: string, subject: string) => ({
    ref,
    account_id: 3,
    folder: 'INBOX',
    date: '2026-12-10T09:00:00Z',
    from: { name: 'Ada', address: 'ada@example.org' },
    subject,
    flags: { seen: true, flagged: false, answered: false, forwarded: false, draft: false, handled: false },
    has_attachments: false,
    preview: '',
    size: 1,
    tags: [],
  })
  const search = async (body: object): Promise<Response> => {
    const later: Promise<unknown>[] = []
    const answer = await answerSearch(new Request(SEARCH, { method: 'POST', body: JSON.stringify(body) }), (work) => later.push(work))
    await Promise.all(later)
    return answer
  }

  beforeEach(async () => {
    await turnOn()
    network.mockResolvedValueOnce(json({ messages: [row('r1', 'Lunch'), row('r2', 'Invoice')], next_cursor: null, failures: [] }))
    await read(LIST)
    network.mockResolvedValueOnce(json({ ...row('r2', 'Invoice'), to: [{ name: 'Bob', address: 'bob@example.org' }], cc: [], text: { content: 'Payment due on Friday' } }))
    await read(`${ORIGIN}/api/v1/mail/messages/r2`)
  })

  it('is taken on while Offline mail is on, and answered by the server while it answers', async () => {
    expect(takesSearch(new Request(SEARCH, { method: 'POST' }), ORIGIN)).toBe(true)
    expect(takesSearch(new Request(SEARCH), ORIGIN)).toBe(false)
    network.mockResolvedValueOnce(json({ messages: [], next_cursor: null, failures: [] }))
    const answer = await search({ account: '*', folder: '*', text: 'payment' })
    expect(answer.headers.get(OFFLINE_HEADER)).toBeNull()
    expect(await answer.json()).toEqual({ messages: [], next_cursor: null, failures: [] })
  })

  it('searches the kept mail, bodies included, when the server is not reached', async () => {
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const answer = await search({ account: '*', folder: '*', text: 'payment' })
    expect(answer.headers.get(OFFLINE_HEADER)).toBe('1')
    const page = (await answer.json()) as { messages: { ref: string }[] }
    expect(page.messages.map((item) => item.ref)).toEqual(['r2'])
  })

  it('searches the whole text of a message whose read leaves some out', async () => {
    network.mockResolvedValueOnce(json({ to: [{ name: 'Bob', address: 'bob@example.org' }], cc: [], content: 'Payment due on Friday\n> by bank transfer' }))
    await read(`${ORIGIN}/api/v1/mail/messages/r2/text`)
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const answer = await search({ account: '*', folder: '*', to: 'bob@', text: 'bank transfer' })
    const page = (await answer.json()) as { messages: { ref: string }[] }
    expect(page.messages.map((item) => item.ref)).toEqual(['r2'])
  })

  it('refuses offline what only the server can answer', async () => {
    network.mockResolvedValueOnce(new Response('Bad gateway', { status: 502 }))
    const answer = await search({ account: 3, folder: 'INBOX', gmail_query: 'has:drive' })
    expect(answer.status).toBe(503)
    expect(await answer.json()).toMatchObject({ detail: { code: SEARCH_OFFLINE_CODE } })
  })

  it('answers the next page of a search the device answered from the device, without asking the server', async () => {
    network.mockClear()
    const answer = await search({ account: '*', folder: '*', limit: 1, cursor: 'device:1' })
    expect(network).not.toHaveBeenCalled()
    expect(answer.headers.get(OFFLINE_HEADER)).toBe('1')
    const page = (await answer.json()) as { messages: { ref: string }[]; next_cursor: string | null }
    expect(page.messages).toHaveLength(1)
    expect(page.next_cursor).toBeNull()
  })
})

describe('answerWithin', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('gives the answer that comes in time', async () => {
    await expect(answerWithin(Promise.resolve('page'), 3000, true)).resolves.toBe('page')
  })

  it('gives null once the wait is over, the answer still coming', async () => {
    vi.useFakeTimers()
    const waited = answerWithin(new Promise<string>(() => undefined), 3000, true)
    await vi.advanceTimersByTimeAsync(3000)
    await expect(waited).resolves.toBeNull()
  })

  it('gives null at once where the device is offline', async () => {
    await expect(answerWithin(new Promise<string>(() => undefined), 3000, false)).resolves.toBeNull()
  })

  it('fails as the answer does within the wait', async () => {
    await expect(answerWithin(Promise.reject(new TypeError('Failed to fetch')), 3000, true)).rejects.toThrow(TypeError)
  })
})
