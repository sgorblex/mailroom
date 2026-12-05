import type { Action } from '@/mail/triage-context.ts'

/**
 * Closes this browser's notifications of messages the user just read, moved or marked Handled
 * here (`docs/requirements/mail-client.md`, *Push notifications*): those shown through the
 * service worker's registration, by the tag a desktop notification or a push gives a message
 * (`mailroom:<ref>`). Other devices, and a push's tag hashed for a long ref, are told by the
 * server's `clear` push. Best-effort: never throws.
 */
export async function closeNotifications(refs: readonly string[]): Promise<void> {
  if (refs.length === 0 || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return
  }
  try {
    const registration = await navigator.serviceWorker.getRegistration()
    if (registration === undefined) {
      return
    }
    for (const ref of refs) {
      for (const notification of await registration.getNotifications({ tag: `mailroom:${ref}` })) {
        notification.close()
      }
    }
  } catch {
    // No service worker here, or it went: nothing to close.
  }
}

/**
 * Whether `action` leaves its messages read, elsewhere or Handled, so that their notifications in
 * this browser close once it succeeded for all of them (`closeNotifications`; after a partial
 * failure, the server's `clear` push closes those done). A star alone may be the account's Handled
 * mark: the server tells.
 */
export function closesNotifications(action: Action): boolean {
  return action.kind !== 'flag' || action.change.seen === true || action.change.handled === true
}
