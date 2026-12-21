/**
 * Mailroom's service worker, served as `/sw.js` for the whole origin
 * (`docs/requirements/mail-client.md`, *Notifications*): it shows pushed new mail and opens a
 * notification's page on a click, or does what its button says (the user's choice), closes those
 * whose messages were read, moved or Handled since (a `clear` push), and keeps
 * a subscription its push service renewed (`renewal.ts`), and keeps the app's own files so that it
 * opens offline (`shell.ts`): a navigation asks the network first, a kept file is answered from the
 * cache; with *Offline mail* on, the app's reads are kept and answered offline (`offline.ts`), and
 * the mail actions done offline wait in a queue sent once back online (`queue.ts`), and a search
 * offline searches the kept mail (`search.ts`). No
 * other request passes through it.
 *
 * Its texts are the locales' `push.json`, in the browser's language as the pages pick it
 * (`resolveLanguage` on `navigator.languages`); its icon is staging's when it was registered as
 * `/sw.js?env=staging`.
 */
import { resolveLanguage } from '@/i18n/language.ts'
import { isConfigChanged, isKeepOnly } from '@/offline/config.ts'

import { accountIcon } from './account-icon.ts'
import { failureNotification, mailAction, messageOf, runAction, type ActedMessage, type MailAction } from './actions.ts'
import {
  afterClear,
  appPath,
  ASK_SHOWN,
  clearedTags,
  isPlace,
  notificationFor,
  OPEN_PAGE,
  OPENED,
  parsePayload,
  payloadAccount,
  payloadPlace,
  pickWindow,
  PUSH_STRINGS,
  strictUserVisibleOnly,
  suppression,
  type AskShown,
  type OpenPage,
  type Place,
  type PushStrings,
} from './notifications.ts'
import { answerChangeRequest, answerRead, answerSearch, forgetState, keepOnly, offlineOn, takesChange, takesRead, takesSearch } from './offline.ts'
import { SEND_QUEUE_TAG, sendQueue } from './queue.ts'
import { CHOICES_CACHE, CHOICES_PATH, choicesFor, DEVICES_PATH, renewalBody } from './renewal.ts'
import { APP_PAGE, isTakeOver, REPLACED, replacedShells, shellAnswer, shellCache, type Replaced, type Shell } from './shell.ts'

declare const self: ServiceWorkerGlobalScope

/** The build's files, written in by `vite.config.ts`; none where nothing wrote them (tests). */
declare const __MAILROOM_SHELL__: Shell | undefined
const shell: Shell = typeof __MAILROOM_SHELL__ === 'undefined' ? { version: 'none', files: [] } : __MAILROOM_SHELL__

/** How long a window has to say which folder it shows before the notification shows anyway. */
const ANSWER_MS = 300

const staging = new URL(self.location.href).searchParams.get('env') === 'staging'
const icon = staging ? '/icon-staging-192.png' : '/icon-192.png'

const strings = (): PushStrings => PUSH_STRINGS[resolveLanguage(self.navigator.languages)]

self.addEventListener('install', (event) => {
  event.waitUntil(install())
})

/** Keeps the build's files. A worker that replaces another version's kept files waits for the
 * page's *Reload* (`TAKE_OVER`), so that an open page never runs on files of two builds; any other
 * takes over at once. Should a file not come, a worker that replaces another fails, which stays;
 * a first one goes on keeping nothing, so that notifications still work. */
async function install(): Promise<void> {
  const before = await caches.keys()
  if (shell.files.length > 0) {
    const name = shellCache(shell)
    try {
      const cache = await caches.open(name)
      await cache.addAll(shell.files.map((file) => new Request(file, { cache: 'reload' })))
    } catch (error) {
      // Not left half kept: the next worker would count it as files it replaces.
      await caches.delete(name)
      if (self.registration.active !== null) {
        throw error
      }
    }
  }
  if (self.registration.active === null || replacedShells(before, shell).length === 0) {
    await self.skipWaiting()
  }
}

self.addEventListener('message', (event) => {
  if (isTakeOver(event.data)) {
    void self.skipWaiting()
  } else if (isConfigChanged(event.data)) {
    event.waitUntil(forgetState())
  } else if (isKeepOnly(event.data)) {
    event.waitUntil(keepOnly(new Set(event.data.refs)))
  }
})

self.addEventListener('activate', (event) => {
  event.waitUntil(activate())
})

/** Drops the versions it replaces and takes the open pages; those that ran a replaced version's
 * files load again (`REPLACED`). A first worker, or one after a worker that kept nothing, replaces
 * no files, so no page reloads. */
async function activate(): Promise<void> {
  const replaced = replacedShells(await caches.keys(), shell)
  await Promise.all(replaced.map((name) => caches.delete(name)))
  await self.clients.claim()
  if (replaced.length > 0) {
    for (const client of await self.clients.matchAll({ type: 'window' })) {
      client.postMessage({ type: REPLACED } satisfies Replaced)
    }
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') {
    if (takesChange(request, self.location.origin)) {
      event.respondWith(answerChangeRequest(request, (work) => { event.waitUntil(work); }))
    } else if (takesSearch(request, self.location.origin)) {
      event.respondWith(answerSearch(request, (work) => { event.waitUntil(work); }))
    }
    return
  }
  const url = new URL(request.url)
  if (takesRead(request, self.location.origin)) {
    event.respondWith(answerRead(request, (work) => { event.waitUntil(work); }))
    return
  }
  const answer = shellAnswer(shell, url, self.location.origin, request.mode === 'navigate')
  if (answer === 'page') {
    event.respondWith(page(request))
  } else if (answer === 'file') {
    event.respondWith(file(request))
  }
})

/** A page of the app's: the kept `index.html` at once, so that the app opens without waiting on
 * the network (it finds out afterwards whether the server answers); the network's before the
 * build's files are kept. A new build comes as a new worker, which the page offers to reload into. */
async function page(request: Request): Promise<Response> {
  return (await caches.match(APP_PAGE, { cacheName: shellCache(shell), ignoreVary: true })) ?? fetch(request)
}

/** A file of the build's: the kept one, else the network's. Matched whatever its `Vary` says:
 * a module script's request carries an `Origin` the kept one was not asked with, and a hashed
 * file is the same for every request. */
async function file(request: Request): Promise<Response> {
  return (await caches.match(request, { cacheName: shellCache(shell), ignoreVary: true })) ?? fetch(request)
}

/** Background sync's `sync`, which TypeScript's library does not declare. */
interface SyncEvent extends ExtendableEvent {
  readonly tag: string
}

// The connection is back (where the browser has background sync): the actions done offline go.
;(self as EventTarget).addEventListener('sync', (event) => {
  const sync = event as SyncEvent
  if (sync.tag === SEND_QUEUE_TAG) {
    sync.waitUntil(sendQueue())
  }
})

self.addEventListener('push', (event) => {
  event.waitUntil(showPush(event.data?.text() ?? null))
})

/** `pushsubscriptionchange`, which TypeScript's library does not declare. */
interface SubscriptionChange extends ExtendableEvent {
  readonly oldSubscription?: PushSubscription | null
  readonly newSubscription?: PushSubscription | null
}

self.addEventListener('pushsubscriptionchange', (event) => {
  const change = event as SubscriptionChange
  change.waitUntil(renew(change.oldSubscription ?? null, change.newSubscription ?? null))
})

self.addEventListener('notificationclick', (event) => {
  const { notification } = event
  notification.close()
  const data: unknown = notification.data
  const url = appPath(typeof data === 'object' && data !== null ? (data as { url?: unknown }).url : undefined) ?? '/'
  const action = mailAction(event.action)
  const message = messageOf(data)
  if (action !== null && message !== null) {
    event.waitUntil(act(action, message, notification.tag, url))
    return
  }
  event.waitUntil(openPage(url))
})

async function showPush(raw: string | null): Promise<void> {
  const payload = parsePayload(raw)
  if (payload.kind === 'clear') {
    await clear(clearedTags(payload))
    return
  }
  const account = payloadAccount(payload)
  const drawn = account === null ? null : await accountIcon(account.name, account.colour)
  const { title, options } = notificationFor(payload, { strings: strings(), icon: drawn ?? icon, staging })
  const place = payloadPlace(payload)
  const decision = suppression(place, place === null ? [] : await shownPlaces(), strictUserVisibleOnly(self.navigator.userAgent))
  if (decision === 'skip') {
    return
  }
  if (decision !== 'flash') {
    await self.registration.showNotification(title, options)
    return
  }
  await flash(title, options)
}

/** Shows a notification silently and closes it at once: a push that must show something. */
async function flash(title: string, options: NotificationOptions): Promise<void> {
  // Closed by its own tag alone: without one, every notification of the app's would be.
  const tag = options.tag ?? `mailroom:flash:${crypto.randomUUID()}`
  await self.registration.showNotification(title, { ...options, tag, silent: true })
  for (const notification of await self.registration.getNotifications({ tag })) {
    notification.close()
  }
}

/** Closes the notifications of `tags` (their messages read, moved or Handled since); then
 * flashes one when nothing else shows, as a push must (`afterClear`). */
async function clear(tags: readonly string[]): Promise<void> {
  // Counted from the one list: close() may not have taken effect when it returns.
  const closing = new Set(tags)
  let remaining = 0
  for (const notification of await self.registration.getNotifications()) {
    if (closing.has(notification.tag)) {
      notification.close()
    } else {
      remaining += 1
    }
  }
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  const visible = windows.some((each) => each.visibilityState === 'visible')
  if (afterClear(remaining, visible, strictUserVisibleOnly(self.navigator.userAgent)) === 'flash') {
    const { title, options } = notificationFor(parsePayload(null), { strings: strings(), icon, staging })
    await flash(title, options)
  }
}

/** Does a button's `action` to `message` with the session's cookie, as the pages would; its
 * notification is closed already, and a failure shows one saying why, opening `url` on a click.
 * While *Offline mail* is on, one pressed offline (or while others wait) joins the queue of actions
 * done offline, as the pages' do. */
async function act(action: MailAction, message: ActedMessage, tag: string, url: string): Promise<void> {
  const later: Promise<unknown>[] = []
  const queues = await offlineOn()
  const reason = await runAction(action, message, (path, init) =>
    queues
      ? answerChangeRequest(new Request(new URL(path, self.location.origin), init), (work) => {
          later.push(work)
        })
      : self.fetch(path, init),
  )
  await Promise.all(later)
  if (reason === null) {
    return
  }
  const { title, options } = failureNotification(action, reason, { strings: strings(), icon, tag, url })
  await self.registration.showNotification(title, options)
}

/** The folders the app's visible windows show while focused, as each says within `ANSWER_MS`. */
async function shownPlaces(): Promise<(Place | null)[]> {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  return Promise.all(windows.filter((each) => each.visibilityState === 'visible').map(askShown))
}

function askShown(client: WindowClient): Promise<Place | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    const timer = setTimeout(() => {
      channel.port1.close()
      resolve(null)
    }, ANSWER_MS)
    channel.port1.onmessage = (message: MessageEvent<unknown>): void => {
      clearTimeout(timer)
      channel.port1.close()
      const shown = typeof message.data === 'object' && message.data !== null ? (message.data as { shown?: unknown }).shown : null
      resolve(isPlace(shown) ? shown : null)
    }
    client.postMessage({ type: ASK_SHOWN } satisfies AskShown, [channel.port2])
  })
}

/** Opens `url` in a window of the app's already open (the page navigates itself, keeping its
 * state; one that does not say so within `ANSWER_MS` is navigated, else a new window opens), else
 * in a new one. */
async function openPage(url: string): Promise<void> {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  const target = pickWindow(windows, self.location.origin)
  if (target === null) {
    await self.clients.openWindow(url)
    return
  }
  let focused: WindowClient = target
  try {
    focused = await target.focus()
  } catch {
    // Not allowed to focus it (no click of the user's in reach): it navigates all the same.
  }
  if (await askOpen(focused, url)) {
    return
  }
  try {
    if ((await focused.navigate(url)) !== null) {
      return
    }
  } catch {
    // Not a window this worker controls.
  }
  await self.clients.openWindow(url)
}

/** Tells `client` to open `url`; whether it says it does within `ANSWER_MS`. */
function askOpen(client: WindowClient, url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    const timer = setTimeout(() => {
      channel.port1.close()
      resolve(false)
    }, ANSWER_MS)
    channel.port1.onmessage = (message: MessageEvent<unknown>): void => {
      clearTimeout(timer)
      channel.port1.close()
      resolve(typeof message.data === 'object' && message.data !== null && (message.data as { type?: unknown }).type === OPENED)
    }
    client.postMessage({ type: OPEN_PAGE, url } satisfies OpenPage, [channel.port2])
  })
}

/** Subscribes again with the key the old subscription was made with (the instance's, when the
 * browser gives none) and posts the new one as the device it replaces. A failure leaves it to the
 * page, which subscribes again when the user wants push here. */
async function renew(old: PushSubscription | null, renewed: PushSubscription | null): Promise<void> {
  try {
    const key = old?.options.applicationServerKey ?? (await instanceKey())
    const subscription =
      renewed ?? (key === null ? null : await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }))
    if (subscription === null) {
      return
    }
    const choices = await signedInChoices()
    if (choices === null) {
      // Not the signed-in user's to keep: they did not turn push on here.
      await subscription.unsubscribe()
      return
    }
    const body = renewalBody(subscription.toJSON(), subscription.options.applicationServerKey ?? key, old?.endpoint ?? null, choices)
    if (body === null) {
      return
    }
    await self.fetch(DEVICES_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    // Offline, or signed out: the page takes it up.
  }
}

/** What the signed-in user chose for this browser's device, as the pages remembered it; null when
 * they did not turn push on here. Signed out: thrown, and the page takes it up. */
async function signedInChoices(): Promise<Record<string, unknown> | null> {
  const me = await self.fetch('/api/v1/auth/me', { credentials: 'same-origin' })
  if (!me.ok) {
    throw new Error('signed out')
  }
  const { user } = (await me.json()) as { user?: { username?: unknown } }
  if (typeof user?.username !== 'string') {
    throw new Error('signed out')
  }
  const kept = await (await caches.open(CHOICES_CACHE)).match(CHOICES_PATH)
  return choicesFor(kept === undefined ? null : await kept.json(), user.username)
}

/** The instance's public key, as `GET /api/v1/me/push` gives it; null when it does not push. */
async function instanceKey(): Promise<ArrayBuffer | null> {
  const response = await self.fetch('/api/v1/me/push', { credentials: 'same-origin' })
  if (!response.ok) {
    return null
  }
  const status = (await response.json()) as { public_key?: unknown }
  if (typeof status.public_key !== 'string') {
    return null
  }
  const base64 = status.public_key.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0)).buffer
}
