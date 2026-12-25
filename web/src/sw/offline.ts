/**
 * The service worker's side of *Offline mail* (`docs/requirements/offline.md`, *Reading
 * offline*): while it is on, each read of the app's goes to the network as before, and what the
 * server answers is kept (`keep`); when the network fails, the read is answered from what was
 * kept, marked `X-Mailroom-Offline: 1`, or refused as `not_kept`. The worker alone writes what is
 * kept and its index; the pages write the config and may wipe it all (`config.ts`), after which
 * they say so (`CONFIG_CHANGED`) and the worker reads both again.
 */
import {
  CONFIG_CHANGED,
  CONFIG_PATH,
  OFFLINE_CACHE,
  OFFLINE_META,
  parseConfig,
  REACHED,
  unseenTooLong,
  type ConfigChanged,
  type OfflineConfig,
  type Reached,
} from '@/offline/config.ts'
import {
  byteLimit,
  datesIn,
  dropMessages,
  emptyIndex,
  INDEX_PATH,
  isListPath,
  KEPT_FIRST_HEADER,
  KEPT_HEADER,
  keptRead,
  NOT_KEPT,
  noteCut,
  noteKept,
  OFFLINE_HEADER,
  otherListings,
  overLimit,
  parseIndex,
  SEARCH_OFFLINE_CODE,
  SEARCH_PATH,
  type KeptIndex,
} from '@/offline/policy.ts'
import { deviceCursor } from '@/offline/device-search.ts'
import { noEffect, overlaid, queuedChange } from '@/offline/queue.ts'

import { answerChange, currentEffect, forgetQueue, sendQueue } from './queue.ts'
import { searchKept } from './search.ts'


/** The proxy's answer while the API is down, as the pages take it (`BAD_GATEWAY` of
 * `lib/connection.ts`, which the worker does not bundle: it brings React). */
const BAD_GATEWAY = 502

/** How long a kept read waits on the network before the kept answer comes instead: the network's
 * answer, when it comes, is kept still for the next read. */
export const READ_WAIT_MS = 5000

/** How long a search waits on the network before the kept mail answers it: searching the
 * server's way takes longer than a read, and the device's answer is the lesser one. */
export const SEARCH_WAIT_MS = 20_000

/**
 * `answer` when it comes within `ms`, else null (the caller answers what it kept): at once where
 * the device says it has no connection. Rejects as `answer` does within the wait; past it, a
 * rejection is the caller's to take, if it still waits on `answer`.
 */
export function answerWithin<T>(answer: Promise<T>, ms: number, online: boolean): Promise<T | null> {
  if (!online) {
    answer.catch(() => undefined)
    return Promise.resolve(null)
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      answer.catch(() => undefined)
      resolve(null)
    }, ms)
    answer.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}

/** Whether a read waited out `READ_WAIT_MS` with no answer of the network's since: the reads after
 * it answer what is kept at once, rather than each waiting in turn, until the network answers one. */
let stalled = false

/** Whether to wait on the network at all: not where the device says it has no connection, nor
 * while it is `stalled`. */
function worthWaiting(): boolean {
  return !stalled && (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine !== false
}

/** The worker's open pages, as far as telling them goes (the module is typed for pages too). */
interface Pages {
  matchAll: (options: { type: 'window' }) => Promise<readonly { postMessage: (message: unknown) => void }[]>
}

/** What the worker knows of the config: `unknown` until read, which every read waits for. */
let config: OfflineConfig | null | 'unknown' = 'unknown'
let index: KeptIndex | null = null
/** Every write of the index and the cache, one after the other. */
let queue: Promise<unknown> = Promise.resolve()

function serially<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task)
  queue = run.catch(() => undefined)
  return run
}

async function readMeta(path: string): Promise<unknown> {
  const kept = await caches.match(path, { cacheName: OFFLINE_META })
  return kept === undefined ? null : ((await kept.json()) as unknown)
}

async function currentConfig(): Promise<OfflineConfig | null> {
  if (config === 'unknown') {
    try {
      config = parseConfig(await readMeta(CONFIG_PATH))
    } catch {
      config = null
    }
  }
  return config
}

async function currentIndex(): Promise<KeptIndex> {
  if (index === null) {
    try {
      index = parseIndex(await readMeta(INDEX_PATH))
    } catch {
      index = emptyIndex()
    }
  }
  return index
}

/** How long the index waits to be written after a read was kept: a sync keeps hundreds in a row,
 * which one write then covers. */
const SAVE_AFTER_MS = 250

let saving: Promise<void> | null = null

/** Writes the index in memory soon, once for all the reads kept until then, unless wiped by then;
 * the worker is held up until it is written (each `keep` waits for it). */
function saveSoon(): Promise<void> {
  saving ??= new Promise((resolve) => setTimeout(resolve, SAVE_AFTER_MS)).then(() =>
    serially(async () => {
      saving = null
      if (index !== null && (await stillOn())) {
        const meta = await caches.open(OFFLINE_META)
        await meta.put(INDEX_PATH, new Response(JSON.stringify(index), { headers: { 'Content-Type': 'application/json' } }))
      }
    }),
  )
  return saving
}

/** The config changed or was wiped: read both again at the next read, once every write asked
 * before is done. */
export function forgetState(): Promise<void> {
  return serially(() => {
    config = 'unknown'
    index = null
    stalled = false
    return forgetQueue()
  })
}

/** Whether the worker takes a GET of `request` on: a read it keeps, unless Offline mail is known
 * off; never a range of one, which the cache cannot keep. */
export function takesRead(request: Request, origin: string): boolean {
  const url = new URL(request.url)
  return url.origin === origin && config !== null && !request.headers.has('Range') && keptRead(url.pathname)
}

/** Answers a read of the app's: the network's answer, kept while Offline mail is on; else, offline,
 * the kept one. A page that has not heard from the server yet asks for the kept one first
 * (`KEPT_FIRST_HEADER`): it answers at once, and the network's answer is kept behind it.
 * `later` holds the worker up while an answer is kept. */
export async function answerRead(request: Request, later: (work: Promise<unknown>) => void): Promise<Response> {
  const on = await currentConfig()
  if (on === null) {
    return fetch(request)
  }
  if (request.headers.has(KEPT_FIRST_HEADER)) {
    // The page has not heard from the server yet: what was kept answers at once, the network after.
    const kept = await keptAnswer(request, on, KEPT_HEADER)
    if (kept !== null) {
      later(askBehind(request))
      return kept
    }
  }
  const answer = fetch(request)
  // The server answering sends what waits in the queue of actions done offline.
  later(answer.then((reached) => (reached.status === BAD_GATEWAY ? undefined : answered()), () => undefined))
  let response: Response | null
  try {
    response = await answerWithin(answer, READ_WAIT_MS, worthWaiting())
    if (response === null) {
      stalled = true
      // No answer yet, or none to come: what was kept answers, the network's is kept when it comes.
      const kept = await keptAnswer(request, on)
      if (kept !== null) {
        later(answer.then((late) => (keepable(late) ? keep(request.url, late) : undefined)).catch(() => undefined))
        return kept
      }
      response = await answer
    }
  } catch (error) {
    if (request.signal.aborted) {
      throw error
    }
    return (await keptAnswer(request, on)) ?? notKept()
  }
  if (response.status === BAD_GATEWAY) {
    // The proxy answered for an API that is down: Mailroom was not reached, as offline.
    return (await keptAnswer(request, on)) ?? response
  }
  if (keepable(response)) {
    later(keep(request.url, response.clone()))
  }
  return response
}

/** Whether the server's answer is one to keep: whole (200), its own, not one answered offline. */
function keepable(response: Response): boolean {
  return response.status === 200 && !response.type.startsWith('opaque') && !response.headers.has(OFFLINE_HEADER)
}

/** What was kept for `request`, marked so: a list kept only the other way (by conversation or
 * not) answers too. Null where nothing was, or where the device went unseen too long, which wipes
 * it all. */
async function keptAnswer(request: Request, on: OfflineConfig, mark = OFFLINE_HEADER): Promise<Response | null> {
  if (unseenTooLong(on, Date.now())) {
    await serially(wipe)
    await tellPages()
    return null
  }
  const url = new URL(request.url)
  let kept = await caches.match(url.href, { cacheName: OFFLINE_CACHE })
  for (const other of isListPath(url.pathname) ? otherListings(url) : []) {
    if (kept !== undefined) {
      break
    }
    kept = await caches.match(other.href, { cacheName: OFFLINE_CACHE })
  }
  if (kept === undefined) {
    return null
  }
  const headers = new Headers(kept.headers)
  headers.set(mark, '1')
  // The queue may have rewritten the body: its length is the new body's own.
  headers.delete('Content-Length')
  return new Response(await withQueue(kept), { status: kept.status, statusText: kept.statusText, headers })
}

/** A kept answer's body with the actions done offline laid over it (`overlaid`): what they moved
 * away is gone, what they flagged is flagged. */
async function withQueue(kept: Response): Promise<BodyInit | null> {
  if (kept.headers.get('Content-Type')?.startsWith('application/json') !== true) {
    return kept.body
  }
  const effect = await currentEffect()
  if (noEffect(effect)) {
    return kept.body
  }
  const text = await kept.text()
  try {
    return JSON.stringify(overlaid(JSON.parse(text), effect))
  } catch {
    return text
  }
}

/** The server answered: reads wait on the network again, and the actions done offline are sent. */
function answered(): Promise<void> {
  stalled = false
  return sendQueue()
}

function notKept(): Response {
  return new Response(JSON.stringify({ detail: { code: NOT_KEPT, message: 'Not kept on this device.' } }), {
    status: 503,
    headers: { 'Content-Type': 'application/json', [OFFLINE_HEADER]: '1' },
  })
}

/** Tells the open pages the config changed under them: the worker wiped it. */
async function tellPages(message: ConfigChanged | Reached = { type: CONFIG_CHANGED }): Promise<void> {
  const pages = (globalThis as { clients?: Pages }).clients
  for (const client of (await pages?.matchAll({ type: 'window' })) ?? []) {
    client.postMessage(message)
  }
}

/** Asks the network behind a kept answer: tells the pages whether the server was reached, and keeps
 * what it answered. A network that has not answered within `READ_WAIT_MS` is told as not reached,
 * until it does answer. */
async function askBehind(request: Request): Promise<void> {
  const answer = fetch(request).then(
    (response) => response,
    () => null,
  )
  const timedOut = answerWithin(answer, READ_WAIT_MS, worthWaiting()).then(async (inTime) => {
    if (inTime === null) {
      stalled = true
      await tellPages({ type: REACHED, ok: false })
    }
  })
  const response = await answer
  const ok = response !== null && response.status !== BAD_GATEWAY
  await timedOut
  await tellPages({ type: REACHED, ok })
  if (response !== null && keepable(response)) {
    await keep(request.url, response)
  }
  if (ok) {
    await answered()
  }
}

/** Keeps the server's answer to a read of `url`, unless past its size; drops the oldest messages
 * once over the limit. */
export async function keep(url: string, response: Response): Promise<void> {
  await serially(async () => {
    const path = new URL(url).pathname
    const body = await bodyWithin(response, byteLimit(path))
    // Read again, not remembered: a page may have turned it off, or wiped it, a moment ago.
    if (body === null || !(await stillOn())) {
      return
    }
    const kept = await currentIndex()
    const cache = await caches.open(OFFLINE_CACHE)
    await cache.put(url, new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers }))
    const read = jsonOf(response.headers.get('Content-Type'), body)
    noteKept(kept, url, path, body.byteLength, datesIn(read))
    noteCut(kept, url, read)
    await Promise.all(overLimit(kept).map((each) => cache.delete(each)))
    if (!(await stillOn())) {
      // Wiped while this was written: nothing of it stays.
      await wipe()
    }
  })
  await saveSoon()
}

/** The body of `response`, or null past `limit` bytes, read no further than that. */
async function bodyWithin(response: Response, limit: number): Promise<ArrayBuffer | null> {
  if (Number(response.headers.get('Content-Length') ?? 0) > limit) {
    await response.body?.cancel()
    return null
  }
  const reader = response.body?.getReader()
  if (reader === undefined) {
    return new ArrayBuffer(0)
  }
  const chunks: Uint8Array[] = []
  let length = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    length += value.byteLength
    if (length > limit) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const body = new Uint8Array(length)
  let at = 0
  for (const chunk of chunks) {
    body.set(chunk, at)
    at += chunk.byteLength
  }
  return body.buffer
}

/** A read's JSON; null where it is none. */
function jsonOf(contentType: string | null, body: ArrayBuffer): unknown {
  return contentType?.startsWith('application/json') === true ? parsedOrNull(new TextDecoder().decode(body)) : null
}

/** Drops every kept message but those of `refs`: what the sync found in the kept folders' 30 days. */
export async function keepOnly(refs: ReadonlySet<string>): Promise<void> {
  await serially(async () => {
    const kept = await currentIndex()
    const cache = await caches.open(OFFLINE_CACHE)
    const gone = dropMessages(
      kept,
      Object.keys(kept.messages).filter((ref) => !refs.has(ref)),
    )
    await Promise.all(gone.map((each) => cache.delete(each)))
  })
  await saveSoon()
}

async function stillOn(): Promise<boolean> {
  try {
    return parseConfig(await readMeta(CONFIG_PATH)) !== null
  } catch {
    return false
  }
}

async function wipe(): Promise<void> {
  await Promise.all([caches.delete(OFFLINE_CACHE), caches.delete(OFFLINE_META)])
  config = null
  index = emptyIndex()
  await forgetQueue()
}

/** Whether the worker takes a change of `request` on: one the queue holds offline
 * (`offline/queue.ts`), of the app's, unless *Offline mail* is known off. */
export function takesChange(request: Request, origin: string): boolean {
  const url = new URL(request.url)
  return url.origin === origin && config !== null && request.method === 'POST' && queuedChange(url.pathname) !== null
}

/** Whether *Offline mail* is on on this device. */
export async function offlineOn(): Promise<boolean> {
  return (await currentConfig()) !== null
}

/** Answers a change `takesChange` took: queued offline while *Offline mail* is on, else sent. */
export async function answerChangeRequest(request: Request, later: (work: Promise<unknown>) => void): Promise<Response> {
  return (await currentConfig()) === null ? fetch(request) : answerChange(request, later)
}

/** Whether the worker takes a search of `request` on, to answer it from the kept mail offline,
 * unless *Offline mail* is known off. */
export function takesSearch(request: Request, origin: string): boolean {
  const url = new URL(request.url)
  return url.origin === origin && config !== null && request.method === 'POST' && url.pathname === SEARCH_PATH
}

/** Answers a search `takesSearch` took: the server's answer, else, offline, the kept mail's
 * (`offline/device-search.ts`), with the actions done offline laid over it. */
export async function answerSearch(request: Request, later: (work: Promise<unknown>) => void): Promise<Response> {
  const on = await currentConfig()
  if (on === null) {
    return fetch(request)
  }
  const asked = await request.clone().text()
  // The next page of one the device answered: only the device has it.
  if (deviceCursor(parsedOrNull(asked))) {
    return searchOnDevice(asked, on, new URL(request.url).origin)
  }
  const answer = fetch(request)
  later(answer.then((reached) => (reached.status === BAD_GATEWAY ? undefined : answered()), () => undefined))
  try {
    // A slow search is not a sign that the network is gone: the reads go on waiting on it.
    const response = await answerWithin(answer, SEARCH_WAIT_MS, worthWaiting())
    if (response !== null && response.status !== BAD_GATEWAY) {
      return response
    }
  } catch (error) {
    if (request.signal.aborted) {
      throw error
    }
  }
  return searchOnDevice(asked, on, new URL(request.url).origin)
}

function parsedOrNull(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

async function searchOnDevice(asked: string, on: OfflineConfig, origin: string): Promise<Response> {
  if (unseenTooLong(on, Date.now())) {
    await serially(wipe)
    await tellPages()
    return notKept()
  }
  const page = await searchKept(asked, await currentIndex(), origin)
  const headers = { 'Content-Type': 'application/json', [OFFLINE_HEADER]: '1' }
  if (page === null) {
    const detail = { code: SEARCH_OFFLINE_CODE, message: 'This search needs a connection.' }
    return new Response(JSON.stringify({ detail }), { status: 503, headers })
  }
  const effect = await currentEffect()
  return new Response(JSON.stringify(noEffect(effect) ? page : overlaid(page, effect)), { status: 200, headers })
}
