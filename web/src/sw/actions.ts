/**
 * A `new_mail` notification's buttons (`docs/requirements/mail-client.md`, *Service worker*):
 * *Archive* and *Mark read*, done by the service worker through the API's own organize routes
 * with the session's cookie, as the pages do them; a failure shown as a notification of its own.
 * Pure functions but `runAction`, whose `fetch` is passed in.
 */
import { BADGE, type PushPayload, type PushStrings } from './notifications.ts'

export type MailAction = 'archive' | 'read'

const ACTIONS: readonly MailAction[] = ['archive', 'read']

/** The message a notification's buttons act on: the ref, and the folder it is shown in (where a
 * Gmail All Mail ref is archived from, as the pages' `source_folder`). */
export interface ActedMessage {
  account: number
  folder: string
  ref: string
}

/** A button as `showNotification` takes it (`actions`, which TypeScript's libs leave out). */
export interface NotificationButton {
  action: MailAction
  title: string
}

/** The message a payload's buttons act on: a `new_mail` that is not hidden (a hidden one carries
 * no data) and names its account, folder and ref; else null, and no buttons. */
export function actedMessage(payload: PushPayload): ActedMessage | null {
  if (payload.kind !== 'new_mail' || payload.hidden) {
    return null
  }
  const { account, folder, ref } = payload.data
  if (typeof account !== 'number' || typeof folder !== 'string' || folder === '' || typeof ref !== 'string' || ref === '') {
    return null
  }
  return { account, folder, ref }
}

export function notificationButtons(strings: PushStrings): NotificationButton[] {
  return [
    { action: 'archive', title: strings.archive },
    { action: 'read', title: strings.markRead },
  ]
}

/** The button a click hit (`NotificationEvent.action`), null for the notification itself. */
export function mailAction(action: string): MailAction | null {
  return ACTIONS.find((each) => each === action) ?? null
}

/** `data.message` of a notification shown with buttons, else null. */
export function messageOf(data: unknown): ActedMessage | null {
  if (typeof data !== 'object' || data === null) {
    return null
  }
  const message = (data as { message?: unknown }).message
  if (typeof message !== 'object' || message === null) {
    return null
  }
  const { account, folder, ref } = message as Record<string, unknown>
  return typeof account === 'number' && typeof folder === 'string' && typeof ref === 'string' ? { account, folder, ref } : null
}

/** The organize route's request for `action`: the session's cookie, from the app's origin (which
 * the API's cross-site check takes from `Sec-Fetch-Site: same-origin`). */
export function actionRequest(action: MailAction, message: ActedMessage): { path: string; init: RequestInit } {
  const body =
    action === 'archive' ? { refs: [message.ref], source_folder: message.folder } : { refs: [message.ref], seen: true }
  return {
    path: `/api/v1/mail/messages/${action === 'archive' ? 'archive' : 'flag'}`,
    init: {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  }
}

/** Why an action failed: signed out; the message is no longer where its ref says; the account
 * needs its password or login fixed; it has no Archive folder; the app could not be reached;
 * anything else, the server's. */
export type FailureReason = 'signedOut' | 'gone' | 'account' | 'noArchive' | 'offline' | 'server'

const GONE = new Set(['not_found', 'stale_reference', 'mailbox_missing'])
const ACCOUNT = new Set(['password_missing', 'auth_failed'])

/** The reason an answer of the API's `status` and `code` (its refusal's) stands for. */
export function failureReason(action: MailAction, status: number, code: string | null): FailureReason {
  if (status === 401) {
    return 'signedOut'
  }
  if (status === 404 || (code !== null && GONE.has(code))) {
    return 'gone'
  }
  if (code !== null && ACCOUNT.has(code)) {
    return 'account'
  }
  if (action === 'archive' && code === 'unsupported') {
    return 'noArchive'
  }
  return 'server'
}

async function refusalCode(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json()
    const detail = typeof body === 'object' && body !== null ? (body as { detail?: unknown }).detail : null
    const code = typeof detail === 'object' && detail !== null ? (detail as { code?: unknown }).code : null
    return typeof code === 'string' ? code : null
  } catch {
    return null
  }
}

/** Does `action` to `message`; null once done, else why it failed. */
export async function runAction(
  action: MailAction,
  message: ActedMessage,
  fetcher: (path: string, init: RequestInit) => Promise<Response>,
): Promise<FailureReason | null> {
  const { path, init } = actionRequest(action, message)
  let response: Response
  try {
    response = await fetcher(path, init)
  } catch {
    return 'offline'
  }
  if (response.ok) {
    return null
  }
  return failureReason(action, response.status, await refusalCode(response))
}

const REASON_KEYS = {
  signedOut: 'failedSignedOut',
  gone: 'failedGone',
  account: 'failedAccount',
  noArchive: 'failedNoArchive',
  offline: 'failedOffline',
  server: 'failedServer',
} as const satisfies Record<FailureReason, keyof PushStrings>

/** The failure's notification: what could not be done and why, opening the message (`url`) on a
 * click; no buttons, and the notification it replaces's tag. */
export function failureNotification(
  action: MailAction,
  reason: FailureReason,
  { strings, icon, tag, url }: { strings: PushStrings; icon: string; tag: string; url: string },
): { title: string; options: Omit<NotificationOptions, 'data'> & { data: { url: string } } } {
  return {
    title: action === 'archive' ? strings.archiveFailed : strings.markReadFailed,
    options: { body: strings[REASON_KEYS[reason]], icon, badge: BADGE, ...(tag === '' ? {} : { tag }), data: { url } },
  }
}
