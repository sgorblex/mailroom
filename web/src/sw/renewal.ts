/**
 * A push subscription its push service renewed (`pushsubscriptionchange`, which Firefox fires
 * and Chromium may), kept as the same device: the service worker subscribes again with the key
 * the old one was made with and posts the new one, naming the endpoint it replaces, with the
 * session's cookie as the pages do (same origin). The server gives the device's name and choices
 * to the new one (`docs/requirements/mail-client.md`, *Push notifications*); should that device be
 * gone, the choices the signed-in user's pages remembered for this browser are sent
 * (`CHOICES_PATH`, which the pages write, as the worker has no localStorage), and a user who did
 * not turn push on here gets no device.
 */

export const DEVICES_PATH = '/api/v1/me/push/devices'

/** The cache and path the pages keep `{username: {hide_content, label}}` at (`push/push.ts`). */
export const CHOICES_CACHE = 'mailroom-push'
export const CHOICES_PATH = '/push-choices.json'

/** What `username` chose for this browser's device, from the pages' `remembered` choices: null
 * when they did not turn push on here; `{}` when nothing was remembered at all (an older page). */
export function choicesFor(remembered: unknown, username: string): Record<string, unknown> | null {
  if (typeof remembered !== 'object' || remembered === null || Array.isArray(remembered)) {
    return {}
  }
  const mine: unknown = (remembered as Record<string, unknown>)[username]
  if (typeof mine !== 'object' || mine === null) {
    return null
  }
  const { hide_content: hide, label } = mine as Record<string, unknown>
  return { ...(typeof hide === 'boolean' ? { hide_content: hide } : {}), ...(typeof label === 'string' ? { label } : {}) }
}

/** `bytes` as base64url without padding, as the server takes keys. */
export function base64url(bytes: ArrayBuffer | Uint8Array): string {
  const array = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let binary = ''
  for (const byte of array) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** What `POST /api/v1/me/push/devices` takes for `renewed`, which replaces `oldEndpoint`; null
 * when the subscription lacks a part. `choices`: what to keep should the old device be gone. */
export function renewalBody(
  renewed: PushSubscriptionJSON,
  key: ArrayBuffer | null,
  oldEndpoint: string | null,
  choices: Record<string, unknown> = {},
): Record<string, unknown> | null {
  const p256dh = renewed.keys?.['p256dh']
  const auth = renewed.keys?.['auth']
  if (renewed.endpoint === undefined || p256dh === undefined || auth === undefined) {
    return null
  }
  return {
    endpoint: renewed.endpoint,
    keys: { p256dh, auth },
    ...(key === null ? {} : { application_server_key: base64url(key) }),
    ...(oldEndpoint === null || oldEndpoint === renewed.endpoint ? {} : { replaces: oldEndpoint }),
    ...choices,
  }
}
