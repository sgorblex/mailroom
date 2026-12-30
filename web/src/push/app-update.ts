import { useEffect, useState } from 'react'

import { isReplaced, TAKE_OVER, type TakeOver } from '@/sw/shell.ts'

import { serviceWorkerRegistration } from './service-worker.ts'

/** How often, at most, an open page asks the server for a new version as it comes back to the
 * front. The browser checks by itself only on a navigation, and the app rarely makes one. */
const UPDATE_CHECK_MS = 60 * 60_000

/**
 * A new version of the app installed and waiting for this page to let it take over
 * (`docs/requirements/offline.md`, *A new version*): `reload` hands over to it and loads every
 * open page of the app's again. Null while there is none, or no service worker.
 */
export function useWaitingUpdate(): { reload: () => void } | null {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null)

  useEffect(() => {
    let stop = (): void => undefined
    let stopped = false
    void serviceWorkerRegistration().then((registration) => {
      if (registration !== null && !stopped) {
        stop = watchUpdates(registration, setWaiting)
      }
    })
    return () => {
      stopped = true
      stop()
    }
  }, [])

  return waiting === null ? null : { reload: () => { takeOver(waiting); } }
}

/** Calls `found` with the waiting worker now and whenever a new one is installed; asks for an update
 * as the page comes to the front, at most every `UPDATE_CHECK_MS`. Returns what stops it. */
export function watchUpdates(registration: ServiceWorkerRegistration, found: (worker: ServiceWorker) => void): () => void {
  const report = (): void => {
    if (registration.waiting !== null && navigator.serviceWorker.controller !== null) {
      found(registration.waiting)
    }
  }
  const tracked = new Set<ServiceWorker>()
  const onUpdateFound = (): void => {
    const installing = registration.installing
    if (installing === null || tracked.has(installing)) {
      return
    }
    tracked.add(installing)
    installing.addEventListener('statechange', () => {
      if (installing.state === 'installed') {
        report()
      }
    })
  }
  let checked = Date.now()
  const onVisible = (): void => {
    if (document.visibilityState === 'visible' && Date.now() - checked >= UPDATE_CHECK_MS) {
      checked = Date.now()
      registration.update().catch(() => undefined)
    }
  }
  report()
  onUpdateFound()
  registration.addEventListener('updatefound', onUpdateFound)
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    registration.removeEventListener('updatefound', onUpdateFound)
    document.removeEventListener('visibilitychange', onVisible)
  }
}

/** How long the newest version may take to install before the page just loads again. */
const INSTALL_MS = 20_000

/** Loads the page again on the server's version. A plain reload is answered the page the running
 * worker keeps, so the newest worker is asked for, installed and handed over to first; without
 * one (none registered, none new, or the server not answering), the page just loads again. */
export async function reloadToNewest(): Promise<void> {
  const worker = await newestWorker()
  if (worker === null) {
    window.location.reload()
  } else {
    takeOver(worker)
  }
}

/** The worker of a version newer than the running one, installed and waiting; null without one. */
async function newestWorker(): Promise<ServiceWorker | null> {
  const registration = await serviceWorkerRegistration()
  if (registration === null) {
    return null
  }
  const signal = AbortSignal.timeout(INSTALL_MS)
  const late = new Promise<void>((resolve) => {
    signal.addEventListener('abort', () => { resolve(); }, { once: true })
  })
  // Asked even with one waiting: the server may have moved on since.
  await Promise.race([registration.update().catch(() => undefined), late])
  const { installing } = registration
  if (installing !== null) {
    await Promise.race([settled(installing), late])
  }
  return registration.waiting
}

/** Resolves once `worker` is done installing, or failed to. */
function settled(worker: ServiceWorker): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (worker.state !== 'installing') {
        worker.removeEventListener('statechange', check)
        resolve()
      }
    }
    worker.addEventListener('statechange', check)
    check()
  })
}

/** Lets `worker` take over; it then tells every open page of the app's to load again
 * (`reloadWhenReplaced`). This page loads again once it took over in any case: should the files
 * it replaces be gone already, no page is told. */
export function takeOver(worker: ServiceWorker): void {
  navigator.serviceWorker.addEventListener(
    'controllerchange',
    () => {
      window.location.reload()
    },
    { once: true },
  )
  worker.postMessage({ type: TAKE_OVER } satisfies TakeOver)
}

/** Loads the page again when a new version's worker took over from one that kept other files:
 * the files this page runs are the old version's. Returns what stops it. */
export function reloadWhenReplaced(): () => void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return () => undefined
  }
  const container = navigator.serviceWorker
  let reloading = false
  const onMessage = (event: MessageEvent<unknown>): void => {
    if (isReplaced(event.data) && !reloading) {
      reloading = true
      window.location.reload()
    }
  }
  container.addEventListener('message', onMessage)
  return () => {
    container.removeEventListener('message', onMessage)
  }
}
