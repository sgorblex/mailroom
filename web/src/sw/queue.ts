/**
 * The service worker's queue of actions done offline (`docs/requirements/offline.md`, *Offline
 * actions*; `offline/queue.ts`): a change of a mail action that cannot reach the server waits
 * in `OFFLINE_META` and is answered as done; queued ones are sent in order once the server answers
 * a read, or the browser's background sync says the connection is back. Kept with the mail, so
 * wiped with it (signed out, *Offline mail* turned off).
 */
import { CONFIG_PATH, OFFLINE_META, parseConfig } from '@/offline/config.ts'
import {
  parseQueue,
  QUEUE_CHANGED,
  QUEUE_PATH,
  QUEUED_HEADER,
  queuedAction,
  queuedAnswer,
  queueEffect,
  refPlace,
  type DroppedAction,
  type QueueChanged,
  type QueuedAction,
  type QueueEffect,
} from '@/offline/queue.ts'

/** The proxy's answers while the API is down or slow to answer: the server was not reached, or
 * may not have acted, so the action waits rather than being taken as refused. */
const NOT_REACHED: ReadonlySet<number> = new Set([502, 503, 504])

/** Background sync's tag for sending the queue (where the browser has it: not WebKit). */
export const SEND_QUEUE_TAG = 'mailroom-send-queue'

/** The queue in memory once read; every change of it is written, one after the other. */
let queue: QueuedAction[] | null = null
let writes: Promise<unknown> = Promise.resolve()

function serially<T>(task: () => Promise<T>): Promise<T> {
  const run = writes.then(task, task)
  writes = run.catch(() => undefined)
  return run
}

async function currentQueue(): Promise<QueuedAction[]> {
  if (queue === null) {
    try {
      const kept = await caches.match(QUEUE_PATH, { cacheName: OFFLINE_META })
      queue = kept === undefined ? [] : parseQueue(await kept.json())
    } catch {
      queue = []
    }
  }
  return queue
}

async function stillOn(): Promise<boolean> {
  try {
    const kept = await caches.match(CONFIG_PATH, { cacheName: OFFLINE_META })
    return kept !== undefined && parseConfig(await kept.json()) !== null
  } catch {
    return false
  }
}

async function save(next: QueuedAction[]): Promise<void> {
  queue = next
  // Wiped meanwhile (signed out, Offline mail turned off): nothing is written back.
  if (!(await stillOn())) {
    queue = []
    return
  }
  const meta = await caches.open(OFFLINE_META)
  await meta.put(QUEUE_PATH, new Response(JSON.stringify(next), { headers: { 'Content-Type': 'application/json' } }))
}

/** The kept mail was wiped, or the config changed: the queue is read again when next needed. */
export function forgetQueue(): Promise<void> {
  return serially(() => {
    queue = null
    return Promise.resolve()
  })
}

/** What the queue does to the kept mail now, to lay over the kept reads answered. */
export async function currentEffect(): Promise<QueueEffect> {
  return queueEffect(await currentQueue())
}

function online(): boolean {
  return (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine !== false
}

/**
 * Answers a change the queue holds while *Offline mail* is on: sent as it is while nothing waits
 * and the server can be reached; else queued behind what waits, and answered as done
 * (`QUEUED_HEADER`). A request it cannot read goes to the network as it is.
 */
export async function answerChange(request: Request, later: (work: Promise<unknown>) => void): Promise<Response> {
  const action = queuedAction(new URL(request.url).pathname, await request.clone().text(), crypto.randomUUID(), Date.now())
  if (action === null) {
    return fetch(request)
  }
  // One change decides at a time: one sent while another's first try is on its way could pass it.
  const turn = firstTries.then(() => firstTry(request, action))
  firstTries = turn.catch(() => undefined)
  const { answer, behind } = await turn
  if (answer !== null) {
    return answer
  }
  later(Promise.all([tellPages({ type: QUEUE_CHANGED, sent: 0, dropped: [] }), askBackgroundSync()]))
  if (behind && online()) {
    // Others wait before it: it goes once they have.
    later(sendQueue())
  }
  return new Response(JSON.stringify(queuedAnswer(action)), { headers: { 'Content-Type': 'application/json', [QUEUED_HEADER]: '1' } })
}

let firstTries: Promise<unknown> = Promise.resolve()

/** The server's answer to `request`, sent as it is while nothing waits and the device is online;
 * else `action` queued, and whether others waited before it. */
async function firstTry(request: Request, action: QueuedAction): Promise<{ answer: Response | null; behind: boolean }> {
  const behind = (await currentQueue()).length > 0
  if (!behind && online()) {
    try {
      const answer = await fetch(request)
      if (!NOT_REACHED.has(answer.status)) {
        return { answer, behind }
      }
    } catch {
      // Not reached: it waits in the queue.
    }
  }
  await serially(async () => save([...(await currentQueue()), action]))
  return { answer: null, behind }
}

async function jsonOf(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

interface SyncManager {
  register: (tag: string) => Promise<void>
}

/** Asks the browser to wake the worker once the connection is back, where it can. */
async function askBackgroundSync(): Promise<void> {
  const registration = (globalThis as { registration?: { sync?: SyncManager } }).registration
  try {
    await registration?.sync?.register(SEND_QUEUE_TAG)
  } catch {
    // Not allowed here: the queue goes once a page of the app's reaches the server.
  }
}

let sending: Promise<void> | null = null

/** Sends the queue, in order, unless it is being sent: once the server answers, each action goes,
 * and is dropped from it whatever the server says of it; it stops at the first the server does not
 * answer, which waits for the next try. The open pages are told what went and what the server refused. */
export function sendQueue(): Promise<void> {
  sending ??= send().finally(() => {
    sending = null
  })
  return sending
}

async function send(): Promise<void> {
  let sent = 0
  const dropped: DroppedAction[] = []
  for (;;) {
    const [next] = await currentQueue()
    if (next === undefined) {
      break
    }
    let answer: Response
    try {
      answer = await fetch(next.path, {
        method: 'POST',
        credentials: 'same-origin',
        ...(next.body === null ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next.body) }),
      })
    } catch {
      break
    }
    if (NOT_REACHED.has(answer.status) || answer.status === 401) {
      // Not reached, or signed out (the page wipes it all then): it waits.
      break
    }
    dropped.push(...(await refusals(next, answer)))
    sent += 1
    await serially(async () => save((await currentQueue()).filter((each) => each.id !== next.id)))
  }
  if (sent > 0) {
    await tellPages({ type: QUEUE_CHANGED, sent, dropped })
  }
}

/** What the server refused of `action`, by its answer: the groups it could not do, or all of it. */
async function refusals(action: QueuedAction, answer: Response): Promise<DroppedAction[]> {
  const body = await jsonOf(answer)
  if (!answer.ok) {
    const detail = typeof body === 'object' && body !== null ? (body as { detail?: unknown }).detail : null
    const code = typeof detail === 'object' && detail !== null ? (detail as { code?: unknown }).code : null
    return [{ route: action.route, count: action.refs.length, code: typeof code === 'string' ? code : 'server_error' }]
  }
  const results = typeof body === 'object' && body !== null ? (body as { results?: unknown }).results : null
  if (!Array.isArray(results)) {
    return []
  }
  return results.flatMap((group: unknown) => {
    const { ok, account, folder, error } = (group ?? {}) as { ok?: unknown; account?: unknown; folder?: unknown; error?: unknown }
    if (ok === true) {
      return []
    }
    const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : null
    const count = action.refs.filter((ref) => {
      const place = refPlace(ref)
      return place !== null && place.account === account && place.folder === folder
    }).length
    return [{ route: action.route, count: Math.max(count, 1), code: typeof code === 'string' ? code : 'server_error' }]
  })
}

interface Pages {
  matchAll: (options: { type: 'window' }) => Promise<readonly { postMessage: (message: unknown) => void }[]>
}

async function tellPages(message: QueueChanged): Promise<void> {
  const pages = (globalThis as { clients?: Pages }).clients
  for (const client of (await pages?.matchAll({ type: 'window' })) ?? []) {
    client.postMessage(message)
  }
}
