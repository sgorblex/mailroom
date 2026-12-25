/**
 * What the service worker keeps of the app's reads for *Offline mail*, and what it drops first
 * (`docs/requirements/offline.md`, *What is kept*, *Reading offline*). Pure: the worker's
 * `sw/offline.ts` keeps and answers, the pages' sync asks for what is to be kept.
 */

/** Marks an answer the worker gave from what it kept, the network having failed. */
export const OFFLINE_HEADER = 'X-Mailroom-Offline'

/** Asks the worker for what it kept at once, before the server answers: what a page asks until the
 * server first answered it, so that the app opens without waiting on the network. */
export const KEPT_FIRST_HEADER = 'X-Mailroom-Kept-First'

/** Marks an answer the worker gave from what it kept while it asks the network (`KEPT_FIRST_HEADER`):
 * whether the server can be reached is not known yet. */
export const KEPT_HEADER = 'X-Mailroom-Kept'

/** The code of the refusal the worker answers a read nothing kept answers with. */
export const NOT_KEPT = 'not_kept'

/** Where the app searches (`POST`): offline, the worker searches the kept mail (`device-search.ts`). */
export const SEARCH_PATH = '/api/v1/mail/search'

/** The code of the worker's refusal of a search the kept mail cannot answer: it needs the server. */
export const SEARCH_OFFLINE_CODE = 'search_needs_connection'

/** Where the worker's index of what it kept is, in `OFFLINE_META`. */
export const INDEX_PATH = '/offline/index'

/** About how much is kept at most: past it the oldest messages go first. */
export const MAX_KEPT_BYTES = 200_000_000

/** The largest attachment kept. */
export const MAX_PART_BYTES = 1_000_000

/** The largest HTML document kept (its `cid:` images come inlined). */
const MAX_DOCUMENT_BYTES = 5_000_000

/** The largest of any other read. */
const MAX_READ_BYTES = 2_000_000

/** The reads kept, and no other (`docs/requirements/offline.md`, *What is kept*): the user and
 * their accounts, folders, lists, views, quick views and tags, and each message's read, whole text,
 * document, attachments and conversation. Never a stream, a remote image, a source, the sessions,
 * tokens or any other setting the server keeps private. */
const KEPT = [
  /^\/api\/v1\/auth\/me$/,
  /^\/api\/v1\/accounts(\/keywords)?$/,
  /^\/api\/v1\/mail\/accounts\/[^/]+\/(folders|messages)$/,
  /^\/api\/v1\/mail\/messages\/[^/]+(\/(html|text|thread|parts\/[^/]+))?$/,
  /^\/api\/v1\/mail\/views(\/[^/]+\/messages)?$/,
  /^\/api\/v1\/mail\/(quick-views|tags|sender-views)$/,
]

/** Whether a GET of `path` is one the worker keeps for reading offline. */
export function keptRead(path: string): boolean {
  return KEPT.some((pattern) => pattern.test(path))
}

const MESSAGE = /^\/api\/v1\/mail\/messages\/([^/]+)(?:\/(.*))?$/

/** The ref of the message a read of `path` belongs to (its read, text, document, part, conversation). */
export function messageRefOf(path: string): string | null {
  const found = MESSAGE.exec(path)
  if (found?.[1] === undefined) {
    return null
  }
  try {
    return decodeURIComponent(found[1])
  } catch {
    return null
  }
}

/** The most kept of one read of `path`. */
export function byteLimit(path: string): number {
  const rest = MESSAGE.exec(path)?.[2]
  if (rest?.startsWith('parts/') === true) {
    return MAX_PART_BYTES
  }
  return rest === 'html' ? MAX_DOCUMENT_BYTES : MAX_READ_BYTES
}

/** A list's path: kept by conversation or not, with its subfolders or not, any answering offline
 * when the one asked was not kept. */
export function isListPath(path: string): boolean {
  return /^\/api\/v1\/mail\/(accounts\/[^/]+|views\/[^/]+)\/messages$/.test(path) || /^\/api\/v1\/mail\/messages\/[^/]+\/thread$/.test(path)
}

/** The same list read the other ways (by conversation or not, without its subfolders), in the order
 * they are tried offline. */
export function otherListings(url: URL): URL[] {
  const regrouped = new URL(url.href)
  if (regrouped.searchParams.get('group') === 'thread') {
    regrouped.searchParams.delete('group')
  } else {
    regrouped.searchParams.set('group', 'thread')
  }
  const others = [regrouped]
  for (const each of [url, regrouped]) {
    if (each.searchParams.has('subfolders')) {
      const without = new URL(each.href)
      without.searchParams.delete('subfolders')
      others.push(without)
    }
  }
  return others
}

/** When each message a read's JSON names is dated (ms; null without a date): a list's rows, a read. */
export function datesIn(body: unknown): Record<string, number | null> {
  const dates: Record<string, number | null> = {}
  const note = (item: unknown): void => {
    if (typeof item !== 'object' || item === null) {
      return
    }
    const { ref, date } = item as { ref?: unknown; date?: unknown }
    if (typeof ref !== 'string') {
      return
    }
    const parsed = typeof date === 'string' ? Date.parse(date) : Number.NaN
    dates[ref] = Number.isNaN(parsed) ? (dates[ref] ?? null) : parsed
  }
  if (typeof body === 'object' && body !== null) {
    const messages = (body as { messages?: unknown }).messages
    if (Array.isArray(messages)) {
      messages.forEach(note)
    } else {
      note(body)
    }
  }
  return dates
}

/** What the worker kept, by message (each a set of reads dropped together) and otherwise. */
export interface KeptIndex {
  messages: Record<string, KeptMessage>
  /** Reads of no one message (the user, accounts, folders, lists), by URL. */
  other: Record<string, KeptRead>
}

export interface KeptRead {
  bytes: number
  /** When it was kept (ms). */
  at: number
}

/** A read of no one message unread for this long goes first once over the limit: a list's page
 * no sync asks for any more. */
const STALE_MS = 30 * 24 * 60 * 60_000

export interface KeptMessage {
  /** Its date (ms), once a list or its read said it; null before. */
  date: number | null
  /** Its reads kept, by URL: their sizes. */
  reads: Record<string, number>
  /** Whether its read left out some of its text (`leavesTextOut`); unset where that is not known. */
  cut?: boolean
}

export function emptyIndex(): KeptIndex {
  return { messages: {}, other: {} }
}

/** A kept index, if `value` reads as one; else an empty one. */
export function parseIndex(value: unknown): KeptIndex {
  if (typeof value !== 'object' || value === null) {
    return emptyIndex()
  }
  const { messages, other } = value as { messages?: unknown; other?: unknown }
  if (typeof messages !== 'object' || messages === null || typeof other !== 'object' || other === null) {
    return emptyIndex()
  }
  const reads = Object.entries(other as Record<string, unknown>).filter(
    (entry): entry is [string, KeptRead] => typeof entry[1] === 'object' && entry[1] !== null && typeof (entry[1] as KeptRead).bytes === 'number',
  )
  return { messages: messages as Record<string, KeptMessage>, other: Object.fromEntries(reads) }
}

/** Notes a read of `url` (`path`) kept, `bytes` long, at `now`, with the dates its JSON gave: of
 * them, a message's own read dates it (a list's rows make no entry of a message not kept). */
export function noteKept(index: KeptIndex, url: string, path: string, bytes: number, dates: Record<string, number | null> = {}, now = Date.now()): void {
  const ref = messageRefOf(path)
  for (const [named, date] of Object.entries(dates)) {
    const message = index.messages[named]
    if (message !== undefined && date !== null) {
      message.date = date
    } else if (message === undefined && named === ref) {
      index.messages[named] = { date, reads: {} }
    }
  }
  if (ref === null) {
    index.other[url] = { bytes, at: now }
    return
  }
  const message = index.messages[ref] ?? { date: null, reads: {} }
  message.reads[url] = bytes
  index.messages[ref] = message
}

/** Whether a message's read leaves out some of its text: past its first window, or quoted. */
export function leavesTextOut(text: { next_offset?: number | null; quoted_omitted?: boolean }): boolean {
  return text.quoted_omitted === true || typeof text.next_offset === 'number'
}

/** Notes whether the read of `url` kept, the JSON `body`, left out some of its message's text: the
 * read as a message opens, no later window of it nor one with its quotes. */
export function noteCut(index: KeptIndex, url: string, body: unknown): void {
  const { pathname, search } = new URL(url)
  const ref = MESSAGE.exec(pathname)?.[2] === undefined ? messageRefOf(pathname) : null
  const message = ref === null ? undefined : index.messages[ref]
  const text = (body as { text?: Parameters<typeof leavesTextOut>[0] | null } | null)?.text ?? null
  if (message !== undefined && search === '' && text !== null) {
    message.cut = leavesTextOut(text)
  }
}

/** The URL of the message's whole text, where it was kept. */
export function keptText(message: KeptMessage): string | null {
  return Object.keys(message.reads).find((url) => MESSAGE.exec(new URL(url).pathname)?.[2] === 'text') ?? null
}

/** The refs kept without their whole text, though their read left out some of it, or was kept
 * before that was noted. */
export function refsWithoutText(index: KeptIndex): string[] {
  return keptRefs(index).filter((ref) => {
    const message = index.messages[ref]
    return message !== undefined && message.cut !== false && keptText(message) === null
  })
}

/** How much is kept, as the index counts it. */
export function keptBytes(index: KeptIndex): number {
  let total = 0
  for (const read of Object.values(index.other)) {
    total += read.bytes
  }
  for (const message of Object.values(index.messages)) {
    for (const bytes of Object.values(message.reads)) {
      total += bytes
    }
  }
  return total
}

/** Takes the messages of `refs` off the index; the URLs of their reads, to delete. */
export function dropMessages(index: KeptIndex, refs: Iterable<string>): string[] {
  const urls: string[] = []
  for (const ref of refs) {
    const message = index.messages[ref]
    if (message !== undefined) {
      urls.push(...Object.keys(message.reads))
      Reflect.deleteProperty(index.messages, ref)
    }
  }
  return urls
}

/** Takes reads off the index until it holds at most `max` bytes: first those of no message kept
 * over `STALE_MS` before `now`, then the oldest messages (those with no date first), then the
 * other reads, oldest first. The URLs taken off, to delete. */
export function overLimit(index: KeptIndex, max = MAX_KEPT_BYTES, now = Date.now()): string[] {
  let total = keptBytes(index)
  if (total <= max) {
    return []
  }
  const urls: string[] = []
  const dropOther = (url: string, read: KeptRead): void => {
    total -= read.bytes
    urls.push(url)
    Reflect.deleteProperty(index.other, url)
  }
  const others = Object.entries(index.other).sort(([, a], [, b]) => a.at - b.at)
  for (const [url, read] of others) {
    if (total > max && now - read.at > STALE_MS) {
      dropOther(url, read)
    }
  }
  const oldestFirst = Object.entries(index.messages).sort(([, a], [, b]) => (a.date ?? -1) - (b.date ?? -1))
  const dropped: string[] = []
  for (const [ref, message] of oldestFirst) {
    if (total <= max) {
      break
    }
    for (const bytes of Object.values(message.reads)) {
      total -= bytes
    }
    dropped.push(ref)
  }
  urls.push(...dropMessages(index, dropped))
  for (const [url, read] of others) {
    if (total > max && url in index.other) {
      dropOther(url, read)
    }
  }
  return urls
}

/** The refs whose own read is kept: one with its text or a part alone (kept as the limit dropped
 * the rest) is to be read again. */
export function keptRefs(index: KeptIndex): string[] {
  return Object.entries(index.messages)
    .filter(([, message]) => Object.keys(message.reads).some((url) => /\/messages\/[^/]+$/.test(new URL(url).pathname)))
    .map(([ref]) => ref)
}
