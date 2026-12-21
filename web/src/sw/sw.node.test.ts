import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { CONFIG_CHANGED, OFFLINE_META, writeConfig } from '@/offline/config.ts'
import { QUEUE_PATH } from '@/offline/queue.ts'
import { dropFakeCaches, fakeCaches } from '@/test/fake-caches.ts'

/**
 * The service worker's handlers (`sw.ts`) under a fake `self`: a click on a notification's
 * button, on the notification itself, and a push. `sw.ts` is typed under the WebWorker lib alone
 * (`tsconfig.sw.json`), so it is imported by a name this file's project does not follow.
 */
const ENTRY = './sw.ts'

type Listener = (event: unknown) => void

const listeners = new Map<string, Listener>()
const showNotification = vi.fn<(title: string, options: Record<string, unknown>) => Promise<void>>()
const fetchFake = vi.fn<(path: string, init: RequestInit) => Promise<Response>>()
const openWindow = vi.fn<(url: string) => Promise<null>>()
const matchAll = vi.fn<() => Promise<unknown[]>>()

const fakeSelf = {
  location: { href: 'https://mailroom.example/sw.js', origin: 'https://mailroom.example' },
  navigator: { languages: ['en-GB'], userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0 Safari/537.36' },
  addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
  skipWaiting: () => Promise.resolve(),
  registration: { showNotification, getNotifications: () => Promise.resolve([]) },
  clients: { matchAll, openWindow, claim: () => Promise.resolve() },
  fetch: fetchFake,
}

beforeAll(async () => {
  vi.stubGlobal('self', fakeSelf)
  await import(/* @vite-ignore */ ENTRY)
})

afterAll(() => {
  vi.unstubAllGlobals()
})

beforeEach(() => {
  showNotification.mockReset().mockResolvedValue(undefined)
  fetchFake.mockReset()
  openWindow.mockReset().mockResolvedValue(null)
  matchAll.mockReset().mockResolvedValue([])
  fakeSelf.navigator.languages = ['en-GB']
})

const url = '/mail?account=3&folder=INBOX&message=3%3AINBOX%3A7%3A42'
const message = { account: 3, folder: 'INBOX', ref: '3:INBOX:7:42' }

/** Dispatches `type` and waits for what the handler handed `waitUntil`. */
async function dispatch(type: string, fields: Record<string, unknown>): Promise<void> {
  const waited: Promise<unknown>[] = []
  const listener = listeners.get(type)
  if (listener === undefined) {
    throw new Error(`no ${type} listener`)
  }
  listener({ ...fields, waitUntil: (promise: Promise<unknown>) => waited.push(promise) })
  await Promise.all(waited)
}

/** Clicks `action` ('' for the notification itself) on a notification of `data`; its `close`. */
async function click(action: string, data: unknown = { url, message }): Promise<ReturnType<typeof vi.fn>> {
  const notification = { data, tag: 'mailroom:3:INBOX:7:42', close: vi.fn() }
  await dispatch('notificationclick', { action, notification })
  return notification.close
}

const answer = (status: number, detail?: unknown): Response =>
  new Response(JSON.stringify(detail === undefined ? { results: [] } : { detail }), { status })

describe("a click on a notification's button", () => {
  it('archives the message with the session cookie and closes the notification, nothing opened', async () => {
    fetchFake.mockResolvedValue(answer(200))
    const close = await click('archive')
    expect(close).toHaveBeenCalledOnce()
    expect(fetchFake).toHaveBeenCalledOnce()
    const [path, init] = fetchFake.mock.calls[0] ?? []
    expect(path).toBe('/api/v1/mail/messages/archive')
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin' })
    expect(JSON.parse(init?.body as string)).toEqual({ refs: ['3:INBOX:7:42'], source_folder: 'INBOX' })
    expect(showNotification).not.toHaveBeenCalled()
    expect(openWindow).not.toHaveBeenCalled()
  })

  it('marks it read', async () => {
    fetchFake.mockResolvedValue(answer(200))
    await click('read')
    expect(fetchFake.mock.calls[0]?.[0]).toBe('/api/v1/mail/messages/flag')
    expect(JSON.parse(fetchFake.mock.calls[0]?.[1].body as string)).toEqual({ refs: ['3:INBOX:7:42'], seen: true })
    expect(showNotification).not.toHaveBeenCalled()
  })

  it.each([
    ['archive', answer(401, 'Not authenticated'), "Couldn't archive the message", "You're signed out of Mailroom. Sign in again."],
    ['read', answer(404, { code: 'not_found', message: 'No such message or part.' }), "Couldn't mark the message as read", 'The message is no longer there.'],
    ['archive', answer(502, { code: 'server_error', message: 'x' }), "Couldn't archive the message", 'Something went wrong on the server.'],
  ])('on %s answered %o shows why it failed, opening the message on a click', async (action, response, title, body) => {
    fetchFake.mockResolvedValue(response)
    await click(action)
    expect(showNotification).toHaveBeenCalledWith(title, {
      body,
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      tag: 'mailroom:3:INBOX:7:42',
      data: { url },
    })
  })

  it('queues one pressed offline while Offline mail is on, and shows no failure', async () => {
    fakeCaches()
    await writeConfig({ user: 'ada', folders: {}, since: Date.now(), seenAt: Date.now(), syncedAt: null })
    await dispatch('message', { data: { type: CONFIG_CHANGED } })
    const real = globalThis.fetch
    const network = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')))
    vi.stubGlobal('fetch', network)
    try {
      await click('archive')
      expect(network).toHaveBeenCalledOnce()
      expect(showNotification).not.toHaveBeenCalled()
      const queued = await (await caches.open(OFFLINE_META)).match(QUEUE_PATH)
      expect(await queued?.json()).toMatchObject([{ route: 'archive', refs: ['3:INBOX:7:42'], body: { source_folder: 'INBOX' } }])
    } finally {
      vi.stubGlobal('fetch', real)
      dropFakeCaches()
      await dispatch('message', { data: { type: CONFIG_CHANGED } })
    }
  })

  it('shows a network failure, in Italian for an Italian browser', async () => {
    fakeSelf.navigator.languages = ['it-IT', 'en']
    fetchFake.mockRejectedValue(new TypeError('Failed to fetch'))
    await click('read')
    expect(showNotification).toHaveBeenCalledWith(
      'Impossibile segnare il messaggio come letto',
      expect.objectContaining({ body: 'Impossibile raggiungere Mailroom.' }),
    )
  })

  it('opens the message, as before, on a click on the notification itself', async () => {
    await click('')
    expect(fetchFake).not.toHaveBeenCalled()
    expect(openWindow).toHaveBeenCalledWith(url)
  })

  it('opens the page for a button on a notification naming no message', async () => {
    await click('archive', { url })
    expect(fetchFake).not.toHaveBeenCalled()
    expect(openWindow).toHaveBeenCalledWith(url)
  })
})

describe('a push', () => {
  const push = (payload: Record<string, unknown>): Promise<void> =>
    dispatch('push', { data: { text: () => JSON.stringify({ title: '', body: '', tag: 't', url, ...payload }) } })

  it('shows new mail with its buttons, hidden new mail and summaries without', async () => {
    await push({ kind: 'new_mail', title: 'Ann', body: 'Hi', data: message })
    await push({ kind: 'new_mail', hidden: true })
    await push({ kind: 'new_mail_summary', data: { ...message, count: 5 } })
    const actions = showNotification.mock.calls.map(([, options]) => options['actions'])
    expect(actions).toEqual([
      [
        { action: 'archive', title: 'Archive' },
        { action: 'read', title: 'Mark read' },
      ],
      undefined,
      undefined,
    ])
  })
})
