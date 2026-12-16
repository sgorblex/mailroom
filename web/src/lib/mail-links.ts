/** Where a `mailto:` link opens: a new message, as `compose-session.ts` reads the `compose` param. */
export const MAILTO_HANDLER = '/mail?compose=%s'

/** Whether this browser lets a page ask to handle `mailto:` links (desktop browsers and Firefox on Android do; Chrome and Safari on a phone do not). */
export function canHandleMailLinks(): boolean {
  return typeof navigator !== 'undefined' && 'registerProtocolHandler' in navigator
}
