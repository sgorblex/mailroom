import { useSyncExternalStore } from 'react'

/** The zone this browser is in, as an IANA name; UTC where it gives a name it cannot write dates in. */
export function browserTimeZone(): string {
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions()
  try {
    new Intl.DateTimeFormat('en', { timeZone })
    return timeZone
  } catch {
    return 'UTC'
  }
}

/** The zones this browser knows, with UTC and `current` even where its list leaves them out. */
export function timeZoneChoices(current: string): string[] {
  return [...new Set([...Intl.supportedValuesOf('timeZone'), 'UTC', current])].sort()
}

/** A zone's name as the app writes it (`America/New York`). */
export function timeZoneLabel(timeZone: string): string {
  return timeZone.replaceAll('_', ' ')
}

let here = browserTimeZone()
const listeners = new Set<() => void>()

/** Looks again: a device that travelled changes its zone while the app stays open. */
function look(): void {
  const now = browserTimeZone()
  if (now !== here) {
    here = now
    for (const listener of listeners) {
      listener()
    }
  }
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener('focus', look)
    document.addEventListener('visibilitychange', look)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      window.removeEventListener('focus', look)
      document.removeEventListener('visibilitychange', look)
    }
  }
}

/** The zone as last looked at; looked at again while nothing follows it. */
function snapshot(): string {
  if (listeners.size === 0) {
    here = browserTimeZone()
  }
  return here
}

/** The zone this device is in, which the app writes dates in and reads times in, drawing again
 * when it changes. */
export function useTimeZone(): string {
  return useSyncExternalStore(subscribe, snapshot)
}
