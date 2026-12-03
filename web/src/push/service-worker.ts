/**
 * The page's side of the service worker (`src/sw/sw.ts`): registering it for the whole origin,
 * and answering it. It asks a page which folder it shows before it shows a pushed notification
 * (`ASK_SHOWN`), and tells it to open a notification's page on a click (`OPEN_PAGE`).
 */
import { appPath, ASK_SHOWN, OPEN_PAGE, OPENED, type Place, type ShownAnswer } from '@/sw/notifications.ts'

export const SERVICE_WORKER_URL = '/sw.js'

/** Whether this browser runs service workers here (a secure context: https, or localhost). */
export function serviceWorkerSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator && typeof window !== 'undefined' && window.isSecureContext
}

/**
 * Registers the service worker for the whole origin, with staging's icon on an instance that is
 * not production; null where the browser has none or refuses it, which leaves the app as it is.
 */
export async function registerServiceWorker(staging: boolean): Promise<ServiceWorkerRegistration | null> {
  if (!serviceWorkerSupported()) {
    return null
  }
  try {
    return await navigator.serviceWorker.register(staging ? `${SERVICE_WORKER_URL}?env=staging` : SERVICE_WORKER_URL, {
      scope: '/',
    })
  } catch {
    return null
  }
}

/** The service worker's registration, once registered; null without one. */
export async function serviceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!serviceWorkerSupported()) {
    return null
  }
  try {
    return (await navigator.serviceWorker.getRegistration('/')) ?? null
  } catch {
    return null
  }
}

let shownPlace: Place | null = null

/** The folder the mail screen shows now (the live updates' viewing), for the service worker's question. */
export function setShownPlace(place: Place | null): void {
  shownPlace = place
}

/** What this page shows the user now: its folder while it is visible and focused. */
function shownNow(): Place | null {
  return document.visibilityState === 'visible' && document.hasFocus() ? shownPlace : null
}

/**
 * Answers the service worker while the page is open: which folder it shows, and a page to open
 * (`navigate`, the router's, keeps the app's state), saying it does. Returns what stops it.
 */
export function listenToServiceWorker(navigate: (url: string) => void): () => void {
  if (!serviceWorkerSupported()) {
    return () => undefined
  }
  const container = navigator.serviceWorker
  const listener = (message: MessageEvent<unknown>): void => {
    const data = message.data
    if (typeof data !== 'object' || data === null) {
      return
    }
    const { type, url } = data as { type?: unknown; url?: unknown }
    if (type === ASK_SHOWN) {
      message.ports[0]?.postMessage({ shown: shownNow() } satisfies ShownAnswer)
    } else if (type === OPEN_PAGE) {
      const path = appPath(url)
      if (path !== null) {
        navigate(path)
        message.ports[0]?.postMessage({ type: OPENED })
      }
    }
  }
  container.addEventListener('message', listener)
  // Messages a worker sent before the listener was added wait for this.
  container.startMessages()
  return () => {
    container.removeEventListener('message', listener)
  }
}
