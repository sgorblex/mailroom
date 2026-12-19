import { useSyncExternalStore } from 'react'

import { getApiBaseUrl } from '@/api/api-base-url.ts'

/**
 * Whether Mailroom can be reached from this page (`docs/requirements/offline.md`, *Offline
 * banner*): offline while the browser says so, or since a request of the app's failed to go at all
 * (`requestFailed`), until one is answered (`requestAnswered`). While unreachable it asks the
 * server again every `PROBE_MS`, and as the browser comes back online.
 */
export type Connection = 'online' | 'offline'

/** How often a page that cannot reach the server tries again, to say so once it can. */
const PROBE_MS = 30_000

const PROBE_PATH = '/api/v1/health'

/** nginx's answer while Mailroom's API is down: Mailroom was not reached. */
export const BAD_GATEWAY = 502

let unreachable = false
let browserOffline = typeof navigator !== 'undefined' && !navigator.onLine
const listeners = new Set<() => void>()
let probe: ReturnType<typeof setInterval> | null = null

function current(): Connection {
  return unreachable || browserOffline ? 'offline' : 'online'
}

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

function setUnreachable(value: boolean): void {
  if (unreachable === value) {
    return
  }
  unreachable = value
  if (value && probe === null) {
    probe = setInterval(() => {
      void tryServer()
    }, PROBE_MS)
  } else if (!value && probe !== null) {
    clearInterval(probe)
    probe = null
  }
  emit()
}

async function tryServer(): Promise<void> {
  try {
    const answer = await fetch(`${getApiBaseUrl()}${PROBE_PATH}`, { credentials: 'include', cache: 'no-store' })
    if (answer.status !== BAD_GATEWAY) {
      setUnreachable(false)
    }
  } catch {
    // Still not reached: the next probe asks again.
  }
}

/** A request of the app's went nowhere (no network, the server down): not an abort. */
export function requestFailed(error: unknown): void {
  if (!(error instanceof DOMException && error.name === 'AbortError')) {
    setUnreachable(true)
  }
}

/** The service worker answered a request from the mail kept on this device: the network failed. */
export function requestServedOffline(): void {
  setUnreachable(true)
}

/** The server answered a request, whatever it said. */
export function requestAnswered(): void {
  setUnreachable(false)
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== 'undefined') {
    window.addEventListener('online', onBrowserChange)
    window.addEventListener('offline', onBrowserChange)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && typeof window !== 'undefined') {
      window.removeEventListener('online', onBrowserChange)
      window.removeEventListener('offline', onBrowserChange)
    }
  }
}

function onBrowserChange(): void {
  browserOffline = !navigator.onLine
  emit()
  if (!browserOffline && unreachable) {
    void tryServer()
  }
}

/** Whether this page reaches Mailroom now. */
export function useConnection(): Connection {
  return useSyncExternalStore(subscribe, current, () => 'online')
}

/** For tests: back to reachable, the browser online, no probe. */
export function resetConnection(): void {
  unreachable = false
  browserOffline = false
  if (probe !== null) {
    clearInterval(probe)
    probe = null
  }
  emit()
}
