/**
 * The browser's own offer to install the app: Chromium's `beforeinstallprompt`, which comes once,
 * early in the page's life, and may be asked again only from a tap. Safari and Firefox have none.
 */
import { useSyncExternalStore } from 'react'

/** Not in TypeScript's DOM types: Chromium alone has it. */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let held: InstallPromptEvent | null = null
const listeners = new Set<() => void>()

function hold(event: InstallPromptEvent | null): void {
  held = event
  for (const listener of listeners) {
    listener()
  }
}

/** Keeps the browser's offer for `useInstallPrompt`, instead of the browser's own bar. Called
 * before the app renders, as the event may come first; returns what stops it. */
export function captureInstallPrompt(): () => void {
  const onOffer = (event: Event): void => {
    event.preventDefault()
    hold(event as InstallPromptEvent)
  }
  const onInstalled = (): void => {
    hold(null)
  }
  window.addEventListener('beforeinstallprompt', onOffer)
  window.addEventListener('appinstalled', onInstalled)
  return () => {
    window.removeEventListener('beforeinstallprompt', onOffer)
    window.removeEventListener('appinstalled', onInstalled)
    hold(null)
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Asks the browser to install the app, and answers whether the user accepted; null while the
 * browser offers nothing (installed already, or it has no such offer). Good for one tap: the
 * browser makes a new offer when it wants to be asked again.
 */
export function useInstallPrompt(): (() => Promise<boolean>) | null {
  const event = useSyncExternalStore(subscribe, () => held)
  if (event === null) {
    return null
  }
  return async () => {
    try {
      return (await event.prompt()).outcome === 'accepted'
    } finally {
      hold(null)
    }
  }
}
