import { useSyncExternalStore } from 'react'

import { getApiBaseUrl } from '@/api/api-base-url.ts'

/**
 * Whether Mailroom can be reached from this page (`docs/requirements/offline.md`, *Offline
 * banner*): offline while the browser says so, or since a request of the app's failed to go at all
 * (`requestFailed`), until one is answered (`requestAnswered`). While unreachable it asks the
 * server again every `PROBE_MS`, and as the browser comes back online. Until the server first
 * answers, an answer kept on this device says neither (`serverReached`).
 */
export type Connection = 'online' | 'offline'

/** How often a page that cannot reach the server tries again, to say so once it can. */
const PROBE_MS = 30_000

const PROBE_PATH = '/api/v1/health'

/** nginx's answer while Mailroom's API is down: Mailroom was not reached. */
export const BAD_GATEWAY = 502

let unreachable = false
/** Whether the server answered this page yet: until it does, reads ask for what this device kept
 * first (`KEPT_FIRST_HEADER`), and nothing says whether it can be reached. */
let reached = false
/** Whether this page shows an answer kept on this device, asked for first, that the server's has
 * not replaced yet (`staleKept`). */
let servedKept = false
let browserOffline = typeof navigator !== 'undefined' && 'onLine' in navigator && !navigator.onLine
const listeners = new Set<() => void>()
let probe: ReturnType<typeof setInterval> | null = null

/** Whether this page reaches Mailroom now (`useConnection` follows it). */
export function current(): Connection {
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
      requestAnswered()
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
  if (!reached) {
    reached = true
    emit()
  }
  setUnreachable(false)
}

/** The service worker answered a request first from the mail kept on this device, while it asks
 * the server: once the server answers, that answer is stale (`staleKept`). */
export function requestServedKept(): void {
  if (!servedKept) {
    servedKept = true
    emit()
  }
}

/** How many changes the service worker queued for this page, as done offline (`QUEUED_HEADER`). */
let queued = 0

/** The service worker queued a change of the page's until the server answers. */
export function requestQueued(): void {
  queued += 1
}

/** How many changes were queued so far: an action compares it before and after it ran. */
export function queuedCount(): number {
  return queued
}

/** Whether the page shows kept answers the server can now replace: they are read again then. */
function staleKept(): boolean {
  return reached && servedKept
}

/** The kept answers `staleKept` named are being read again. */
export function keptRefreshed(): void {
  if (servedKept) {
    servedKept = false
    emit()
  }
}

/** Whether the server answered this page yet. */
export function serverReached(): boolean {
  return reached
}

/** Whether the device says it has no connection: a change is not even tried then. (A server that
 * did not answer may answer the next request, which a retried change must reach.) */
export function deviceOffline(): boolean {
  return browserOffline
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

/** Whether the server answered this page yet (`serverReached`). */
export function useServerReached(): boolean {
  return useSyncExternalStore(subscribe, serverReached, () => false)
}

/** Whether the page shows kept answers the server can now replace (`staleKept`). */
export function useStaleKept(): boolean {
  return useSyncExternalStore(subscribe, staleKept, () => false)
}

/** For tests: back to reachable, the browser online unless `browserOnline` is false, no probe. */
export function resetConnection(browserOnline = true): void {
  unreachable = false
  reached = false
  servedKept = false
  browserOffline = !browserOnline
  if (probe !== null) {
    clearInterval(probe)
    probe = null
  }
  emit()
}
