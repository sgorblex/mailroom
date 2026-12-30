/**
 * What the service worker (`sw.ts`) decides, as pure functions so that they are tested without
 * one: a push message's payload as a notification, whether a window already shows its folder, and
 * where a click goes. The payload is the server's (`backend/mailroom/push/payload.py`):
 * `{kind, title, body, tag, url, hidden, data}`.
 */
import enStrings from '@/locales/en/push.json'
import itStrings from '@/locales/it/push.json'
import type { Language } from '@/i18n/language.ts'

import { actedMessage, chosenActions, notificationButtons, type ActedMessage, type NotificationButton } from './actions.ts'

export type PushStrings = typeof enStrings
export const PUSH_STRINGS: Record<Language, PushStrings> = { en: enStrings, it: itStrings }

export type PushKind = 'test' | 'new_mail' | 'new_mail_summary' | 'clear'

/** A payload as far as it could be read: anything missing or of the wrong type is left out. */
export interface PushPayload {
  kind: PushKind | null
  title: string
  body: string
  tag: string | null
  url: string | null
  hidden: boolean
  data: Record<string, unknown>
}

/** The folder a window shows, or a notification is about. */
export interface Place {
  account: number
  folder: string
}

export interface ShownNotification {
  title: string
  /** `data.message`: what the buttons (`actions`, a `new_mail`'s) act on. */
  options: Omit<NotificationOptions, 'data'> & { actions?: NotificationButton[]; data: { url: string; message?: ActedMessage } }
}

const KINDS: readonly PushKind[] = ['test', 'new_mail', 'new_mail_summary', 'clear']

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The payload `raw` (the push message's text) stands for; every field optional, so that an
 * unexpected one still shows something. */
export function parsePayload(raw: string | null): PushPayload {
  let body: unknown
  try {
    body = raw === null ? null : JSON.parse(raw)
  } catch {
    body = null
  }
  const fields = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const kind = KINDS.find((each) => each === fields['kind']) ?? null
  const data = fields['data']
  return {
    kind,
    title: text(fields['title']),
    body: text(fields['body']),
    tag: typeof fields['tag'] === 'string' && fields['tag'] !== '' ? fields['tag'] : null,
    url: appPath(fields['url']),
    hidden: fields['hidden'] === true,
    data: typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : {},
  }
}

/** The account a payload's new mail came to, as the server names it to a user of several; null for
 * a single account's, a hidden one, or an older server's. */
export function payloadAccount(payload: PushPayload): { name: string; colour: string | null } | null {
  const { account_name: name, account_colour: colour } = payload.data
  if ((payload.kind !== 'new_mail' && payload.kind !== 'new_mail_summary') || payload.hidden || typeof name !== 'string' || name === '') {
    return null
  }
  return { name, colour: typeof colour === 'string' ? colour : null }
}

/** How much of an account's name a title shows: about half of the 35 characters or so a phone gives
 * a title on one line, the rest being the sender's. */
const ACCOUNT_LIMIT = 16

/** An account's name cut to `ACCOUNT_LIMIT`, its ellipsis included. */
function shortAccount(name: string): string {
  const characters = Array.from(name)
  return characters.length <= ACCOUNT_LIMIT ? name : `${characters.slice(0, ACCOUNT_LIMIT - 1).join('').trimEnd()}…`
}

/** A title with the account's name, where there is one to tell, before it: a phone cuts a long
 * title at its end. */
export function withAccount(title: string, account: string | null): string {
  return account === null ? title : `${shortAccount(account)} · ${title}`
}

const APP_ORIGIN = 'https://mailroom.invalid'

/** `url` when it is a page of the app's own (a path, never `//another.site`), as the URL parser
 * reads it (which drops tabs and line breaks, so `/\t/another.site` is another site), else null. */
export function appPath(url: unknown): string | null {
  if (typeof url !== 'string' || !url.startsWith('/')) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(url, APP_ORIGIN)
  } catch {
    return null
  }
  return parsed.origin === APP_ORIGIN ? parsed.pathname + parsed.search + parsed.hash : null
}

/** Paths of the origin that are no page of the app's (the API, MCP, OAuth, built files): a window
 * showing one cannot open a notification's page. */
const NOT_PAGES = /^\/(api|mcp|oauth|assets)(\/|$)/

/** The folder a page of the mail screen opens (`/mail?account=…&folder=…`), else null. */
export function placeOf(url: string | null): Place | null {
  if (url === null) {
    return null
  }
  const parsed = new URL(url, 'https://mailroom.invalid')
  const account = Number(parsed.searchParams.get('account'))
  const folder = parsed.searchParams.get('folder')
  if (parsed.pathname !== '/mail' || !Number.isSafeInteger(account) || account <= 0 || folder === null || folder === '') {
    return null
  }
  return { account, folder }
}

const isInbox = (folder: string): boolean => folder.toUpperCase() === 'INBOX'

export function samePlace(a: Place, b: Place): boolean {
  return a.account === b.account && (a.folder === b.folder || (isInbox(a.folder) && isInbox(b.folder)))
}

/** A folder as a notification names it: INBOX in the user's language, any other by its path. */
function folderName(folder: string, strings: PushStrings): string {
  return isInbox(folder) ? strings.inbox : folder
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (whole, key: string) => values[key] ?? whole)
}

/** A new mail notification's body: the subject, then the start of the message's text on a line of
 * its own when there is one (the index's snippet). */
export function withPreview(subject: string, preview: string): string {
  const shown = preview.trim()
  return shown === '' ? subject : `${subject}\n${shown}`
}

/**
 * The small monochrome mark Android shows in the status bar (only its alpha counts); without it
 * Chrome shows a bell. One for production and staging alike.
 */
export const BADGE = '/badge-96.png'

export interface Look {
  strings: PushStrings
  /** The icon: the account's own (`account-icon.ts`), else the app's, production's or staging's. */
  icon: string
  staging: boolean
}

/**
 * The notification `payload` shows. A hidden one (a device that hides content) says only that
 * mail came; an unexpected one says something came, as every push must show something. A
 * `new_mail` that is not hidden shows the sender (after the account, for a user of several), and
 * the subject above the message's preview,
 * and gets the buttons the user chose (`actions.ts`), shown where the browser supports
 * notification actions (Chromium-based: Chrome and Edge on the desktop and Android); Firefox,
 * Safari and iOS show none.
 */
export function notificationFor(payload: PushPayload, { strings, icon, staging }: Look): ShownNotification {
  const account = payloadAccount(payload)?.name ?? null
  const app = staging ? strings.appStaging : strings.app
  const shown = (title: string, body: string): ShownNotification => ({
    title,
    options: {
      body,
      icon,
      badge: BADGE,
      ...(payload.tag === null ? {} : { tag: payload.tag }),
      data: { url: payload.url ?? '/' },
    },
  })
  switch (payload.kind) {
    case 'test':
      return shown(app, strings.testBody)
    case 'new_mail': {
      if (payload.hidden) {
        return shown(strings.newMessage, '')
      }
      const preview = payload.data['preview']
      const { title, options } = shown(
        withAccount(payload.title === '' ? strings.unknownSender : payload.title, account),
        withPreview(payload.body === '' ? strings.noSubject : payload.body, typeof preview === 'string' ? preview : ''),
      )
      const message = actedMessage(payload)
      if (message === null) {
        return { title, options }
      }
      const actions = notificationButtons(strings, chosenActions(payload.data))
      return { title, options: { ...options, ...(actions.length === 0 ? {} : { actions }), data: { ...options.data, message } } }
    }
    case 'new_mail_summary': {
      const count = payload.data['count']
      const folder = payload.data['folder']
      if (payload.hidden || typeof count !== 'number' || typeof folder !== 'string') {
        return shown(payload.hidden || payload.title === '' ? strings.newMessages : payload.title, '')
      }
      if (account !== null) {
        return shown(withAccount(fill(strings.summary, { count: String(count) }), account), folderName(folder, strings))
      }
      return shown(fill(strings.summaryIn, { count: String(count), folder: folderName(folder, strings) }), '')
    }
    case 'clear':
    case null:
      return shown(app, strings.generic)
  }
}

/** The tags of the notifications a `clear` payload closes (`backend/mailroom/push/cleared.py`):
 * the app's own (`mailroom:`) only; none for any other payload. */
export function clearedTags(payload: PushPayload): string[] {
  const tags = payload.data['tags']
  if (payload.kind !== 'clear' || !Array.isArray(tags)) {
    return []
  }
  return tags.filter((tag): tag is string => typeof tag === 'string' && tag.startsWith('mailroom:'))
}

/**
 * Whether a `clear` push, its notifications closed, must still show something, as every push
 * must: not while another of the app's notifications stays shown (`remaining`), nor, but on
 * WebKit (`strict`), while a window of the app's is visible; else a silent notification, closed
 * at once (`flash`).
 */
export function afterClear(remaining: number, visibleWindow: boolean, strict: boolean): 'done' | 'flash' {
  return remaining > 0 || (visibleWindow && !strict) ? 'done' : 'flash'
}

/** The folder a payload's notification is about: from its page, which a hidden one keeps too. */
export function payloadPlace(payload: PushPayload): Place | null {
  return payload.kind === 'new_mail' || payload.kind === 'new_mail_summary' ? placeOf(payload.url) : null
}

/**
 * What to do with a notification whose folder a focused, visible window already shows (`shown`:
 * what each such window answered): `show` it, or `skip` it. Where the browser takes a push that
 * shows nothing against the site (`strict`: WebKit, which ends the subscription after a few),
 * `flash` it instead: shown silently and closed at once.
 */
export function suppression(place: Place | null, shown: readonly (Place | null)[], strict: boolean): 'show' | 'skip' | 'flash' {
  if (place === null || !shown.some((each) => each !== null && samePlace(each, place))) {
    return 'show'
  }
  return strict ? 'flash' : 'skip'
}

/**
 * Whether the browser counts a push that shows nothing against the site even while one of its
 * windows is focused: Safari and every iOS browser (WebKit). Chromium does not while a window of
 * the site is visible, nor does Firefox, whose quota a shown notification resets.
 */
export function strictUserVisibleOnly(userAgent: string): boolean {
  return /iPhone|iPad|iPod/.test(userAgent) || (userAgent.includes('Safari/') && !/Chrome\/|Chromium\/|Android/.test(userAgent))
}

export interface WindowLike {
  url: string
  focused: boolean
  visibilityState: DocumentVisibilityState
}

/** The window of the app's a click opens its page in: the focused one, else a visible one, else
 * any, among those showing a page of the app (not an API answer, an attachment opened on its
 * own); null: none is open, a new one is. `origin`: the app's. */
export function pickWindow<T extends WindowLike>(windows: readonly T[], origin: string): T | null {
  const own = windows.filter((each) => {
    try {
      const url = new URL(each.url)
      return url.origin === origin && !NOT_PAGES.test(url.pathname)
    } catch {
      return false
    }
  })
  return own.find((each) => each.focused) ?? own.find((each) => each.visibilityState === 'visible') ?? own[0] ?? null
}

/** What the service worker and the app's pages say to each other (`postMessage`). */
export const ASK_SHOWN = 'mailroom:shown?'
export const OPEN_PAGE = 'mailroom:open'
/** A page's answer to `OPEN_PAGE`, on the port it was asked on: it opens the page itself. */
export const OPENED = 'mailroom:opened'

export interface AskShown {
  type: typeof ASK_SHOWN
}
/** A page's answer, on the port it was asked on: the folder it shows while visible and focused. */
export interface ShownAnswer {
  shown: Place | null
}
export interface OpenPage {
  type: typeof OPEN_PAGE
  url: string
}

export function isPlace(value: unknown): value is Place {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const { account, folder } = value as Record<string, unknown>
  return typeof account === 'number' && typeof folder === 'string'
}
