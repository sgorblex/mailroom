/**
 * This browser's Web Push subscription as a device of the user's (`/api/v1/me/push`,
 * `docs/requirements/mail-client.md` — *Push notifications*): subscribing with the instance's
 * key, forgetting it, and whether pushes reach this browser now, in which case the pages leave
 * new mail's notifications to the service worker (`DesktopNotifications`).
 */
import { ApiRequestError } from '@/api/http.ts'
import { addPushDevice, getPushStatus, listPushDevices, removePushDevice, type NewPushDevice, type PushDevice } from '@/api/push.ts'

import { CHOICES_CACHE, CHOICES_PATH } from '@/sw/renewal.ts'

import { serviceWorkerRegistration, serviceWorkerSupported } from './service-worker.ts'

/** Why subscribing failed: no Push API or service worker here, the user's refusal, the instance
 * not pushing (`secrets_key_missing`), or no service worker registered. */
export type PushFailure = 'unsupported' | 'denied' | 'unavailable' | 'no_service_worker'

export class PushError extends Error {
  readonly reason: PushFailure

  constructor(reason: PushFailure) {
    super(`Push notifications: ${reason}`)
    this.name = 'PushError'
    this.reason = reason
  }
}

/** Whether this browser can be subscribed: a service worker, the Push API and notifications. */
export function pushSupported(): boolean {
  return serviceWorkerSupported() && typeof PushManager !== 'undefined' && typeof Notification !== 'undefined'
}

/** The VAPID public key (base64url) as `applicationServerKey` takes it. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

/** Whether `subscription` was made with the key `base64url`. */
export function madeWithKey(subscription: PushSubscription, base64url: string): boolean {
  const key = subscription.options.applicationServerKey
  if (key === null) {
    return false
  }
  const made = new Uint8Array(key)
  const wanted = keyBytes(base64url)
  return made.length === wanted.length && made.every((byte, index) => byte === wanted[index])
}

/** This browser's push subscription, whoever made it; null without one or a service worker. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) {
    return null
  }
  const registration = await serviceWorkerRegistration()
  return (await registration?.pushManager.getSubscription()) ?? null
}

/** Whether pushes reach this browser now, and whether its device hides content. */
export interface PushHere {
  active: boolean
  hideContent: boolean
}

const listeners = new Set<() => void>()
let here: { at: number; value: Promise<PushHere> } | null = null
/** The last answer's `hideContent`: kept when a check fails. */
let lastHideContent = false
/** How long `pushHere` keeps its answer. */
const ACTIVE_FOR_MS = 60_000

/** Calls `listener` whenever this browser subscribes or unsubscribes here; returns what stops it. */
export function onPushChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function changed(): void {
  here = null
  for (const listener of listeners) {
    listener()
  }
}

/**
 * Subscribes this browser and keeps it as a device of the user's, with `choices` (its `label`;
 * omitted: the browser and system it signed in from; and `hide_content`). Asks the notification permission first when the user has
 * not answered, so call it from a click. A subscription made with another key (the instance's
 * changed) is replaced.
 */
export async function subscribe(choices: DeviceChoices = {}): Promise<PushDevice> {
  if (!pushSupported()) {
    throw new PushError('unsupported')
  }
  const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
  if (permission !== 'granted') {
    throw new PushError('denied')
  }
  const status = await getPushStatus()
  if (!status.available || status.public_key === null) {
    throw new PushError('unavailable')
  }
  const registration = await serviceWorkerRegistration()
  if (registration === null) {
    throw new PushError('no_service_worker')
  }
  const device = await subscribed(registration, status.public_key, choices)
  changed()
  return device
}

/** Turns push on in this browser for `username`: subscribes it, asking the permission as `subscribe`
 * does, and remembers that they want it here, so that it comes back after a sign-out. */
export async function turnPushOn(username: string): Promise<void> {
  const { hide_content, label } = await subscribe()
  setPushWanted(username, true, { hide_content, label })
}

/** What a device of this browser is to be, beside its subscription: its name and choices. */
export type DeviceChoices = Pick<NewPushDevice, 'label' | 'hide_content'>

async function subscribed(registration: ServiceWorkerRegistration, publicKey: string, choices: DeviceChoices = {}, again = false): Promise<PushDevice> {
  let subscription = await registration.pushManager.getSubscription()
  if (subscription !== null && !madeWithKey(subscription, publicKey)) {
    await subscription.unsubscribe()
    subscription = null
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) })
  const { endpoint, keys } = subscription.toJSON()
  const p256dh = keys?.['p256dh']
  const auth = keys?.['auth']
  if (endpoint === undefined || p256dh === undefined || auth === undefined) {
    throw new PushError('unsupported')
  }
  try {
    return await addPushDevice({ endpoint, keys: { p256dh, auth }, application_server_key: publicKey, ...choices })
  } catch (error) {
    // The instance replaced its key since it was read: subscribe again with the new one, once.
    if (again || !(error instanceof ApiRequestError) || error.code !== 'push_key_changed') {
      throw error
    }
    await subscription.unsubscribe()
    const status = await getPushStatus()
    if (!status.available || status.public_key === null) {
      throw new PushError('unavailable')
    }
    return subscribed(registration, status.public_key, choices, true)
  }
}

/** Stops pushes to this browser: the server forgets its device, and the browser its subscription. */
export async function unsubscribe(): Promise<void> {
  try {
    const current = (await listPushDevices()).find((device) => device.current)
    if (current !== undefined) {
      await removePushDevice(current.id)
    }
  } finally {
    await (await currentSubscription())?.unsubscribe()
    changed()
  }
}

/**
 * Keeps a subscription this browser holds in step with the instance's key, for `username` who
 * turned push on here (`pushWanted`): one made with an older key (the server replaced its key,
 * and forgot every device) is made again and kept as this session's device. One that `username`
 * did not turn on here (another user's, left behind) is dropped: push is opt-in per user and
 * browser. Nothing without a subscription, or without the permission (no prompt).
 */
export async function refreshSubscription(username: string): Promise<void> {
  if (!pushSupported()) {
    return
  }
  const registration = await serviceWorkerRegistration()
  const subscription = await registration?.pushManager.getSubscription()
  if (registration == null || subscription == null) {
    return
  }
  if (!pushWanted(username)) {
    await subscription.unsubscribe()
    // Another user's, whose session ended unseen: theirs comes back when they sign in again.
    setDroppedHere(Object.keys(wantedBy()).length > 0)
    changed()
    return
  }
  if (Notification.permission !== 'granted') {
    return
  }
  const status = await getPushStatus()
  if (!status.available || status.public_key === null || madeWithKey(subscription, status.public_key)) {
    return
  }
  const choices = rememberedChoices(username)
  await subscribed(
    registration,
    status.public_key,
    choices === null ? {} : { hide_content: choices.hide_content, ...(choices.label === null ? {} : { label: choices.label }) },
  )
  changed()
}

/**
 * Whether new mail reaches this browser by push now (it holds a subscription made with the
 * instance's key, and the server keeps it as this session's device), and whether this browser's
 * device hides content, which the pages' own notifications then honour. Kept a minute (and until
 * this browser subscribes or unsubscribes); a failed check is not kept, and says not active, so
 * that the page notifies itself, hiding content as the device last said.
 */
export function pushHere(): Promise<PushHere> {
  const now = Date.now()
  if (here === null || now - here.at > ACTIVE_FOR_MS) {
    const entry: { at: number; value: Promise<PushHere> } = { at: now, value: Promise.resolve({ active: false, hideContent: false }) }
    entry.value = readPushHere().then(
      (found) => {
        lastHideContent = found.hideContent
        return found
      },
      () => {
        if (here === entry) {
          here = null
        }
        return { active: false, hideContent: lastHideContent }
      },
    )
    here = entry
  }
  return here.value
}

async function readPushHere(): Promise<PushHere> {
  const subscription = await currentSubscription()
  if (subscription === null) {
    return { active: false, hideContent: false }
  }
  const current = (await listPushDevices()).find((device) => device.current)
  const hideContent = current?.hide_content ?? false
  if (!current?.signed_in) {
    return { active: false, hideContent }
  }
  const status = await getPushStatus()
  const active = status.available && status.public_key !== null && madeWithKey(subscription, status.public_key)
  return { active, hideContent }
}

/** What a user who turned push on in this browser chose for its device: kept beside the wish, so
 * that a device made again after a sign-out is what it was. */
export interface RememberedChoices {
  hide_content: boolean
  label: string | null
}

/** Where this browser keeps who turned push on here: `{username: RememberedChoices}`, as JSON. */
const WANTED_KEY = 'mailroom.push.wanted'
/** Set while this browser dropped its subscription at a sign-out (`dropSubscriptionHere`) and has
 * not subscribed again since: the one case `resubscribeIfWanted` subscribes again. */
const DROPPED_KEY = 'mailroom.push.dropped'

function wantedBy(): Record<string, RememberedChoices> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(WANTED_KEY) ?? '{}')
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return {}
    }
    const found: Record<string, RememberedChoices> = {}
    for (const [username, choices] of Object.entries(value as Record<string, unknown>)) {
      const { hide_content, label } = (typeof choices === 'object' && choices !== null ? choices : {}) as Record<string, unknown>
      found[username] = { hide_content: hide_content === true, label: typeof label === 'string' ? label : null }
    }
    return found
  } catch {
    return {}
  }
}

/** Kept in localStorage, and where the service worker, which has none, reads it too
 * (`sw/renewal.ts`). */
function keepWanted(wanted: Record<string, RememberedChoices>): void {
  try {
    window.localStorage.setItem(WANTED_KEY, JSON.stringify(wanted))
  } catch {
    // Not kept: see `setPushWanted`.
  }
  if (typeof caches === 'undefined') {
    return
  }
  const body = JSON.stringify(wanted)
  caches
    .open(CHOICES_CACHE)
    .then((cache) => cache.put(CHOICES_PATH, new Response(body, { headers: { 'Content-Type': 'application/json' } })))
    .catch(() => undefined)
}

/** Whether `username` turned push on in this browser (and has not turned it off since). */
export function pushWanted(username: string): boolean {
  return username in wantedBy()
}

/** What `username` chose for this browser's device, while they want push here. */
export function rememberedChoices(username: string): RememberedChoices | null {
  return wantedBy()[username] ?? null
}

/**
 * Remembers in this browser that `username` turned push on here (with the device's `choices`), or
 * off: only then does a page keep this browser's subscription for them (`refreshSubscription`), or
 * subscribe it again after a sign-out (`resubscribeIfWanted`). Storage may refuse (a private
 * window): push then stays off after a sign-out.
 */
export function setPushWanted(username: string, wanted: boolean, choices?: Partial<RememberedChoices>): void {
  const all = wantedBy()
  const kept = all[username] ?? { hide_content: false, label: null }
  const others = Object.fromEntries(Object.entries(all).filter(([each]) => each !== username))
  keepWanted(wanted ? { ...others, [username]: { ...kept, ...choices } } : others)
}

/** Keeps `choices`, changed for this browser's device, while `username` wants push here. */
export function rememberChoices(username: string, choices: Partial<RememberedChoices>): void {
  const all = wantedBy()
  const kept = all[username]
  if (kept !== undefined) {
    keepWanted({ ...all, [username]: { ...kept, ...choices } })
  }
}

function droppedHere(): boolean {
  try {
    return window.localStorage.getItem(DROPPED_KEY) !== null
  } catch {
    return false
  }
}

function setDroppedHere(dropped: boolean): void {
  try {
    if (dropped) {
      window.localStorage.setItem(DROPPED_KEY, '1')
    } else {
      window.localStorage.removeItem(DROPPED_KEY)
    }
  } catch {
    // Not kept: push then stays off after a sign-out.
  }
}

/**
 * Subscribes this browser again for `username`, without a prompt, in the one case it is for:
 * they had turned push on here, the permission is still granted, this browser dropped its
 * subscription at a sign-out (`dropSubscriptionHere`) and the server keeps no device for this new
 * session. Their device comes back with the name and choices it had. When the server keeps none
 * though nothing was dropped here, the device was removed elsewhere (or its push service ended
 * it): push is off here for them, and the browser's subscription goes. Returns whether it
 * subscribed.
 */
export async function resubscribeIfWanted(username: string): Promise<boolean> {
  const choices = rememberedChoices(username)
  if (choices === null || !pushSupported() || Notification.permission !== 'granted') {
    return false
  }
  if ((await listPushDevices()).some((device) => device.current)) {
    return false
  }
  const held = await currentSubscription()
  if (held === null && droppedHere()) {
    await subscribe({ hide_content: choices.hide_content, ...(choices.label === null ? {} : { label: choices.label }) })
    setDroppedHere(false)
    return true
  }
  setPushWanted(username, false)
  if (held !== null) {
    await held.unsubscribe()
    changed()
  }
  return false
}

/**
 * At sign-out, or when the session ended: drops this browser's subscription, so that nothing
 * pushed for the session ending reaches it (the server forgets the device with the session).
 * Who wanted push here is kept, and that it was dropped here, so signing in again subscribes
 * again, once. Never throws.
 */
export async function dropSubscriptionHere(): Promise<void> {
  try {
    const subscription = await currentSubscription()
    if (subscription !== null) {
      await subscription.unsubscribe()
      setDroppedHere(true)
      // Not `changed()`: a listener reading the devices now would race the sign-out into a 401.
      here = null
    }
  } catch {
    // The push service forgets an endpoint whose device the server no longer keeps.
  }
}

/**
 * An Android device, where a browser whose battery use is optimised or restricted is not woken for
 * a push while it is closed, so new mail shows only once it is opened again.
 */
export function onAndroid(): boolean {
  return typeof navigator !== 'undefined' && navigator.userAgent.includes('Android')
}

/**
 * An iPhone or iPad browsing in Safari rather than from the Home Screen: Web Push reaches only a
 * web app added to the Home Screen and opened from there.
 */
export function needsHomeScreen(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') {
    return false
  }
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  if (!ios) {
    return false
  }
  const standalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches)
  return !standalone
}
