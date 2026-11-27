import type { AccountId } from '@/api/accounts.ts'
import type { AccountNotifications } from '@/api/mail.ts'
import { serviceWorkerRegistration, serviceWorkerSupported } from '@/push/service-worker.ts'

import { isSameFolder } from './triage-context.ts'

export type NotificationAccess = NotificationPermission | 'unsupported'

/**
 * Whether each `Notification` class met lets a page construct one: Chrome for Android has the
 * API but throws, leaving notifications to a service worker (`showNotification`).
 */
const constructs = new WeakMap<object, boolean>()

/**
 * Whether this browser shows Mailroom's notifications: `default` until the user is asked. Where
 * service workers run they show them; elsewhere the constructor is tried, only before the
 * permission is granted, when nothing can show.
 */
export function notificationAccess(): NotificationAccess {
  if (typeof Notification === 'undefined') {
    return 'unsupported'
  }
  if (serviceWorkerSupported()) {
    return Notification.permission
  }
  if (!constructs.has(Notification) && Notification.permission !== 'granted') {
    try {
      new Notification('').close()
      constructs.set(Notification, true)
    } catch {
      constructs.set(Notification, false)
    }
  }
  return constructs.get(Notification) === false ? 'unsupported' : Notification.permission
}

/** Whether a notification can show now, without trying the constructor. */
export function mayNotify(): boolean {
  return (
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted' &&
    (serviceWorkerSupported() || constructs.get(Notification) !== false)
  )
}

/**
 * Shows a notification: through the service worker's registration where there is one (`worker`:
 * its click opens `options.data.url`, the worker's way), else as the page's own `Notification`;
 * null when neither can (from then on `unsupported`, where the page alone could have).
 */
export async function showNotification(
  title: string,
  options: NotificationOptions & { data: { url: string } },
): Promise<Notification | 'worker' | null> {
  const registration = await serviceWorkerRegistration()
  if (registration !== null) {
    try {
      await registration.showNotification(title, options)
      return 'worker'
    } catch {
      // A worker not active yet, say: the page's own may still show.
    }
  }
  try {
    return new Notification(title, options)
  } catch {
    constructs.set(Notification, false)
    return null
  }
}

/** The folders that notify of an account the user chose none for (the API's default too). */
export const DEFAULT_NOTIFYING: readonly string[] = ['INBOX']

/** The folders whose new mail `account` notifies. */
export function notifyingFolders(chosen: readonly AccountNotifications[], account: AccountId): readonly string[] {
  return chosen.find((each) => each.account_id === account)?.folders ?? DEFAULT_NOTIFYING
}

/** Whether `folder`'s new mail is notified. */
export function notifies(chosen: readonly AccountNotifications[], account: AccountId, folder: string): boolean {
  return notifyingFolders(chosen, account).some((each) => isSameFolder(each, folder))
}
