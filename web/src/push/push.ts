/**
 * This browser's Web Push subscription as a device of the user's (`/api/v1/me/push`,
 * `docs/requirements/mail-client.md` — *Push notifications*): subscribing with the instance's
 * key, forgetting it, and whether pushes reach this browser now, in which case the pages leave
 * new mail's notifications to the service worker (`DesktopNotifications`).
 */
import { ApiRequestError } from '@/api/http.ts'
import { addPushDevice, getPushStatus, listPushDevices, removePushDevice, type NewPushDevice, type PushDevice } from '@/api/push.ts'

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
 * Subscribes this browser and keeps it as a device of the user's (`label`, its name; omitted: the
 * browser and system it signed in from). Asks the notification permission first when the user has
 * not answered, so call it from a click. A subscription made with another key (the instance's
 * changed) is replaced.
 */
export async function subscribe(label?: string): Promise<PushDevice> {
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
  const device = await subscribed(registration, status.public_key, label === undefined ? {} : { label })
  changed()
  return device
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
  await subscribed(registration, status.public_key)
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

/** Where this browser keeps who turned push on here: usernames, as JSON. */
const WANTED_KEY = 'mailroom.push.wanted'

function wantedBy(): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(WANTED_KEY) ?? '[]')
    return Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : []
  } catch {
    return []
  }
}

/** Whether `username` turned push on in this browser (and has not turned it off since). */
export function pushWanted(username: string): boolean {
  return wantedBy().includes(username)
}

/**
 * Remembers in this browser that `username` turned push on here, or off: only then does a page
 * keep this browser's subscription for them (`refreshSubscription`). Storage may refuse (a private
 * window): push then stays off after a sign-out.
 */
export function setPushWanted(username: string, wanted: boolean): void {
  const others = wantedBy().filter((each) => each !== username)
  try {
    window.localStorage.setItem(WANTED_KEY, JSON.stringify(wanted ? [...others, username] : others))
  } catch {
    // Not kept: see above.
  }
}
