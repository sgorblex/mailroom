/**
 * *Offline mail* on this device (`docs/requirements/offline.md`, *Offline reading*): whether it is
 * on, for whom, and for which folders beside each account's INBOX. Kept in the browser's Cache
 * Storage, which the pages and the service worker both read (`OFFLINE_META`); the mail kept
 * itself is in `OFFLINE_CACHE`, which only the worker writes. Shared by the pages and the worker:
 * nothing here touches the DOM.
 */

/** The reads kept for reading offline, by their URLs. */
export const OFFLINE_CACHE = 'mailroom-offline'

/** This file's records: the config, and the worker's index of what it kept. */
export const OFFLINE_META = 'mailroom-offline-meta'

/** Where the config is kept in `OFFLINE_META`. */
export const CONFIG_PATH = '/offline/config'

/** The page's message to the worker: the config changed (turned on or off, folders picked), or
 * what was kept was wiped. */
export const CONFIG_CHANGED = 'mailroom:offline-config'

export interface ConfigChanged {
  type: typeof CONFIG_CHANGED
}

export function isConfigChanged(data: unknown): data is ConfigChanged {
  return typeof data === 'object' && data !== null && (data as { type?: unknown }).type === CONFIG_CHANGED
}

/** The worker's message to the pages once it asked the network behind a kept answer
 * (`KEPT_FIRST_HEADER`): `ok`, the server answered; else it was not reached. */
export const REACHED = 'mailroom:offline-reached'

export interface Reached {
  type: typeof REACHED
  ok: boolean
}

export function isReached(data: unknown): data is Reached {
  return typeof data === 'object' && data !== null && (data as { type?: unknown }).type === REACHED && typeof (data as { ok?: unknown }).ok === 'boolean'
}

/** The page's message to the worker once a sync has read the kept folders: every message kept but
 * those of `refs` is dropped. */
export const KEEP_ONLY = 'mailroom:offline-keep-only'

export interface KeepOnly {
  type: typeof KEEP_ONLY
  refs: string[]
}

export function isKeepOnly(data: unknown): data is KeepOnly {
  if (typeof data !== 'object' || data === null) {
    return false
  }
  const { type, refs } = data as { type?: unknown; refs?: unknown }
  return type === KEEP_ONLY && Array.isArray(refs) && refs.every((each) => typeof each === 'string')
}

/** How long kept mail lasts on a device the server has not answered as signed in. */
export const UNSEEN_MS = 30 * 24 * 60 * 60_000

export interface OfflineConfig {
  /** The user it was turned on for: another's sign-in wipes it. */
  user: string
  /** The folders kept beside each account's INBOX, by account id. */
  folders: Record<string, string[]>
  /** When it was turned on (ms). */
  since: number
  /** When the server last answered this device as the user signed in (ms). */
  seenAt: number
  /** When the last sync of the kept mail ended (ms); null before the first. */
  syncedAt: number | null
  /** What that sync kept (`syncKey`): other folders or list choices since make the next one due now. */
  syncedWith?: string
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((each) => typeof each === 'string')
}

/** A kept config, if `value` reads as one. */
export function parseConfig(value: unknown): OfflineConfig | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const config = value as Record<string, unknown>
  const folders = config['folders']
  if (
    typeof config['user'] !== 'string' ||
    typeof config['since'] !== 'number' ||
    typeof config['seenAt'] !== 'number' ||
    !(config['syncedAt'] === null || typeof config['syncedAt'] === 'number') ||
    typeof folders !== 'object' ||
    folders === null ||
    !Object.values(folders).every(isStrings)
  ) {
    return null
  }
  const syncedWith = config['syncedWith']
  return {
    user: config['user'],
    folders: folders as Record<string, string[]>,
    since: config['since'],
    seenAt: config['seenAt'],
    syncedAt: config['syncedAt'],
    ...(typeof syncedWith === 'string' ? { syncedWith } : {}),
  }
}

/** Whether the server has not answered this device as signed in for `UNSEEN_MS`. */
export function unseenTooLong(config: OfflineConfig, now: number): boolean {
  return now - config.seenAt > UNSEEN_MS
}

/** Whether this browser keeps anything at all (no Cache Storage outside a secure context). */
export function canKeep(): boolean {
  return typeof caches !== 'undefined'
}

/** The config kept on this device, or null: *Offline mail* is off. */
export async function readConfig(): Promise<OfflineConfig | null> {
  if (!canKeep()) {
    return null
  }
  try {
    // Matched across the storage, which opens (and so makes) no cache.
    const kept = await caches.match(CONFIG_PATH, { cacheName: OFFLINE_META })
    return kept === undefined ? null : parseConfig(await kept.json())
  } catch {
    return null
  }
}

/** Keeps `config`: *Offline mail* is on, as it says. */
export async function writeConfig(config: OfflineConfig): Promise<void> {
  const meta = await caches.open(OFFLINE_META)
  await meta.put(CONFIG_PATH, new Response(JSON.stringify(config), { headers: { 'Content-Type': 'application/json' } }))
}

/** Deletes everything kept for reading offline, and the config with it: *Offline mail* is off. */
export async function wipeOffline(): Promise<void> {
  if (!canKeep()) {
    return
  }
  await Promise.all([caches.delete(OFFLINE_CACHE), caches.delete(OFFLINE_META)])
}
