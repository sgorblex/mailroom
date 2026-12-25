import { z } from 'zod'
import { apiDelete, apiGetJson, apiPostJson, apiPutJson } from './http.ts'

export const THEMES = ['system', 'light', 'dark'] as const
export const ACCENTS = ['default', 'blue', 'violet', 'green', 'terracotta', 'rose'] as const
export const DENSITIES = ['comfortable', 'compact', 'one_line'] as const
export const TEXT_SIZES = ['small', 'default', 'large'] as const
export const READING_PANES = ['right', 'below', 'off'] as const
export const HOMES = ['all_inboxes', 'mail', 'filters', 'accounts', 'activity'] as const
export const SWIPE_ACTIONS = ['none', 'archive', 'trash', 'read', 'star', 'handled', 'move', 'snooze', 'menu'] as const
export const ROW_ACTIONS = [
  'star',
  'handled',
  'read',
  'reply',
  'forward',
  'archive',
  'report_spam',
  'trash',
  'move',
  'snooze',
  'mute',
] as const
export type RowAction = (typeof ROW_ACTIONS)[number]
/** How many actions a message row shows at most. */
export const MAX_ROW_ACTIONS = 3
/** How many of them a row always shows on a touch screen at most. */
export const MAX_TOUCH_ROW_ACTIONS = 2
/**
 * The quick actions, in the order they come unless the user chose another: the open message's bar,
 * the selection's bar and a row's buttons show them in that order, each those it can do.
 */
export const QUICK_ACTIONS = [
  'unsubscribe',
  'archive',
  'trash',
  'star',
  'read',
  'move',
  'report_spam',
  'handled',
  'snooze',
  'mute',
  'tag',
] as const
export type QuickAction = (typeof QUICK_ACTIONS)[number]

function isQuickActionName(name: string): name is QuickAction {
  return (QUICK_ACTIONS as readonly string[]).includes(name)
}

/** `order` with each quick action it lacks (one newer than it) where `QUICK_ACTIONS` has it: after the one before it there. */
export function withEveryQuickAction(order: readonly QuickAction[]): QuickAction[] {
  const full = [...new Set(order)]
  let previous: QuickAction | null = null
  for (const action of QUICK_ACTIONS) {
    if (!full.includes(action)) {
      full.splice(previous === null ? 0 : full.indexOf(previous) + 1, 0, action)
    }
    previous = action
  }
  return full
}

/**
 * How the app looks to the user, kept on the server so every device shows the same; choices of one
 * device alone (pane widths) stay in its browser (`lib/device-prefs.ts`). An option this app does
 * not know (a newer or older server) reads as that choice's default, so sign-in never fails on it.
 * `home`: the page the app opens on; `swipe_left`, `swipe_right`: what swiping a message row does;
 * `row_actions`: the actions a message row shows, at most `MAX_ROW_ACTIONS` (shown in `rowActionOrder`);
 * `touch_row_actions`: those always on show at its end on a touch screen, at most `MAX_TOUCH_ROW_ACTIONS`;
 * `quick_actions`: the order of the quick actions, every one of them (one the server leaves out where `withEveryQuickAction` puts it).
 * `single_key_shortcuts`: whether the shortcuts of one character alone work.
 */
export const appearanceSchema = z.object({
  theme: z.enum(THEMES).catch('system'),
  accent: z.enum(ACCENTS).catch('default'),
  density: z.enum(DENSITIES).catch('comfortable'),
  text_size: z.enum(TEXT_SIZES).catch('default'),
  reading_pane: z.enum(READING_PANES).catch('right'),
  home: z.enum(HOMES).catch('all_inboxes'),
  swipe_left: z.enum(SWIPE_ACTIONS).catch('trash'),
  swipe_right: z.enum(SWIPE_ACTIONS).catch('archive'),
  row_actions: z
    .array(z.enum(ROW_ACTIONS))
    .max(MAX_ROW_ACTIONS)
    .catch(['star', 'handled'])
    .transform((chosen) => ROW_ACTIONS.filter((action) => chosen.includes(action))),
  touch_row_actions: z
    .array(z.enum(ROW_ACTIONS))
    .max(MAX_TOUCH_ROW_ACTIONS)
    .catch(['handled'])
    .transform((chosen) => ROW_ACTIONS.filter((action) => chosen.includes(action))),
  quick_actions: z
    .array(z.string())
    .catch([])
    // One this app does not know (an older server's, a newer one's) is left out alone.
    .transform((order) => withEveryQuickAction(order.filter(isQuickActionName))),
  single_key_shortcuts: z.boolean().catch(true),
})
export type Appearance = z.infer<typeof appearanceSchema>

export const DEFAULT_APPEARANCE: Readonly<Appearance> = Object.freeze(appearanceSchema.parse({}))

/** `chosen` with `action` in or out of it, in `ROW_ACTIONS`' order. */
export function withRowAction(chosen: readonly RowAction[], action: RowAction, included: boolean): RowAction[] {
  return ROW_ACTIONS.filter((each) => (each === action ? included : chosen.includes(each)))
}

/**
 * The row actions `chosen` in the order a row shows them: Reply and Forward first, as on the open
 * message's bar, then the others in the quick actions' `order`.
 */
export function rowActionOrder(chosen: readonly RowAction[], order: readonly QuickAction[]): RowAction[] {
  const rank = (action: RowAction): number => {
    const at = (order as readonly string[]).indexOf(action)
    return action === 'reply' ? -2 : action === 'forward' ? -1 : at === -1 ? order.length : at
  }
  return [...chosen].sort((one, other) => rank(one) - rank(other))
}

/** Whose remote images are fetched as mail arrives: nobody's, the senders' the user always shows, or everyone's but spam. */
export const IMAGES_ON_ARRIVAL = ['off', 'trusted', 'everyone'] as const
export type ImagesOnArrival = (typeof IMAGES_ON_ARRIVAL)[number]

/**
 * `time_zone`: the home zone, that of what runs without the user, an IANA name; `null` until the user (or their first sign-in) sets one.
 * `mark_read_subfolders`: what "Mark all as read" on a folder with subfolders does first: `true`, them too.
 * `index_max_age_days`: the user's own age limit of the mail index, in days; `null` for none (the instance's cap still holds).
 * `conversations`: whether the message lists are grouped by conversation.
 * `inbox_subfolders`: whether *All inboxes* takes in INBOX's subfolders; absent from an older API, which does not.
 * `image_proxy`: whether the remote images the user shows load through Mailroom rather than straight from their servers; absent from an older API, which always proxies.
 * `images_on_arrival`: whose remote images Mailroom fetches as mail arrives, while `image_proxy` is on (`IMAGES_ON_ARRIVAL`); absent from an older API, which fetches none.
 * `shown_views`: the built-in views the sidebar shows (`BUILT_IN_VIEWS`); absent from an older API, which has *All inboxes* alone.
 * `undo_send_seconds`: how long Send holds a message for an Undo; 0 sends at once.
 * `notification_actions`: the buttons a new-mail notification offers, in order (`NOTIFICATION_ACTIONS`); absent from an older API, which offers Archive and Mark read.
 * `appearance`: how the app looks, the same on every device; absent from an older API, so its defaults.
 */
export const userSchema = z.object({
  username: z.string(),
  is_admin: z.boolean(),
  time_zone: z.string().nullable(),
  mark_read_subfolders: z.boolean(),
  index_max_age_days: z.number().nullable(),
  conversations: z.boolean(),
  inbox_subfolders: z.boolean().default(false),
  image_proxy: z.boolean().default(true),
  images_on_arrival: z.enum(IMAGES_ON_ARRIVAL).default('off'),
  shown_views: z.array(z.string()).default(() => ['all_inboxes']),
  undo_send_seconds: z.number(),
  notification_actions: z.array(z.string()).default(() => ['archive', 'read']),
  /** False for one who signed up through the identity provider, until an admin sets one. */
  has_password: z.boolean().default(true),
  /** Whether the user's own triage is noted for filter suggestions; absent from an older API. */
  learn_from_triage: z.boolean().default(true),
  /** Whether their agents' actions are noted too. */
  learn_from_agents: z.boolean().default(false),
  appearance: appearanceSchema.catch(() => ({ ...DEFAULT_APPEARANCE })).default(() => ({ ...DEFAULT_APPEARANCE })),
})
export type User = z.infer<typeof userSchema>
/** A user as the API may send one: `appearance`, `inbox_subfolders`, `image_proxy`, `images_on_arrival` and `shown_views` may be missing, the former or partly unknown. */
export type UserJson = z.input<typeof userSchema>

/** The optional parts of an instance, on top of the base that is always there. */
export const FEATURES = ['mail', 'mcp', 'filters'] as const
export type Feature = (typeof FEATURES)[number]
export const ALL_FEATURES: ReadonlySet<Feature> = new Set(FEATURES)

const isFeature = (name: string): name is Feature => (FEATURES as readonly string[]).includes(name)

/** `features` is absent from an API older than editions, which runs them all. */
export const meSchema = z.object({
  user: userSchema.nullable(),
  features: z.array(z.string()).optional(),
})

export interface Session {
  /** Who this browser is signed in as, or `null`. */
  user: User | null
  /** The instance's features; names this app does not know are dropped. */
  features: ReadonlySet<Feature>
}

export async function fetchSession(signal?: AbortSignal): Promise<Session> {
  const me = await apiGetJson('/api/v1/auth/me', { init: { signal }, schema: meSchema })
  return {
    user: me.user,
    features: me.features === undefined ? ALL_FEATURES : new Set(me.features.filter(isFeature)),
  }
}

export function login(username: string, password: string): Promise<User> {
  return apiPostJson('/api/v1/auth/login', { username, password }, { schema: userSchema })
}

export function logout(): Promise<null> {
  return apiPostJson('/api/v1/auth/logout')
}

/** Keeps this session and ends the others, the API tokens and connected apps too if `revokeAccess`. */
export function changePassword(
  currentPassword: string,
  newPassword: string,
  revokeAccess: boolean,
): Promise<null> {
  return apiPostJson('/api/v1/auth/password', {
    current_password: currentPassword,
    new_password: newPassword,
    revoke_access: revokeAccess,
  })
}

/** The user's home zone; `null` unsets it. */
export function changeTimeZone(timeZone: string | null): Promise<User> {
  return apiPutJson('/api/v1/auth/me/time-zone', { time_zone: timeZone }, { schema: userSchema })
}

/**
 * Tells the API which zone this browser is in, for its session: the days of its searches and the
 * dates written for it. Whether the session had another or none.
 */
export async function sayDeviceTimeZone(timeZone: string): Promise<boolean> {
  const { changed } = await apiPutJson('/api/v1/auth/me/device-time-zone', { time_zone: timeZone }, { schema: z.object({ changed: z.boolean() }) })
  return changed
}

/** Whether "Mark all as read" on a folder with subfolders marks them too, unless the user picks the other item. */
export function changeMarkReadSubfolders(subfolders: boolean): Promise<User> {
  return apiPutJson('/api/v1/auth/me/mark-read-subfolders', { mark_read_subfolders: subfolders }, { schema: userSchema })
}

/** How far back the mail index keeps the user's mail, in days; `null`: no limit of their own. */
export function changeIndexMaxAge(days: number | null): Promise<User> {
  return apiPutJson('/api/v1/auth/me/index-max-age', { index_max_age_days: days }, { schema: userSchema })
}

/** What filter suggestions learn from: the user's own triage, their agents' actions. */
export interface Learning {
  learn_from_triage: boolean
  learn_from_agents: boolean
}

export function changeLearning(learning: Learning): Promise<User> {
  return apiPutJson('/api/v1/auth/me/learning', learning, { schema: userSchema })
}

/** Deletes what filter suggestions learned (and the open suggestions); dismissals stay. */
export function forgetLearning(): Promise<null> {
  return apiDelete('/api/v1/auth/me/learning')
}

/** Whether the message lists are grouped by conversation. */
export function changeConversations(conversations: boolean): Promise<User> {
  return apiPutJson('/api/v1/auth/me/conversations', { conversations }, { schema: userSchema })
}

/** Whether shown remote images load through Mailroom's image proxy. */
export function changeImageProxy(proxied: boolean): Promise<User> {
  return apiPutJson('/api/v1/auth/me/image-proxy', { image_proxy: proxied }, { schema: userSchema })
}

/** Whose remote images are fetched as mail arrives. */
export function changeImagesOnArrival(whose: ImagesOnArrival): Promise<User> {
  return apiPutJson('/api/v1/auth/me/images-on-arrival', { images_on_arrival: whose }, { schema: userSchema })
}

/** Whether *All inboxes* takes in INBOX's subfolders. */
export function changeInboxSubfolders(included: boolean): Promise<User> {
  return apiPutJson('/api/v1/auth/me/inbox-subfolders', { inbox_subfolders: included }, { schema: userSchema })
}

/** Which built-in views (`BUILT_IN_VIEWS`) the sidebar shows. */
export function changeShownViews(views: readonly string[]): Promise<User> {
  return apiPutJson('/api/v1/auth/me/shown-views', { shown_views: views }, { schema: userSchema })
}

/** The longest Send can wait for an Undo, in seconds (the server's limit too). */
export const UNDO_SEND_SECONDS = 30

/** How long Send holds a message for an Undo, in seconds; 0 sends at once. */
export function changeUndoSend(seconds: number): Promise<User> {
  return apiPutJson('/api/v1/auth/me/undo-send', { undo_send_seconds: seconds }, { schema: userSchema })
}

/** What a new-mail notification's buttons can do, in the settings' order (the service worker's `MailAction`). */
export const NOTIFICATION_ACTIONS = ['archive', 'read', 'handled', 'star', 'trash'] as const
export type NotificationAction = (typeof NOTIFICATION_ACTIONS)[number]
/** The buttons a notification offers at most, as the server takes them. */
export const MAX_NOTIFICATION_ACTIONS = 2

/** The buttons a new-mail notification offers, in order; none for none. */
export function changeNotificationActions(actions: readonly NotificationAction[]): Promise<User> {
  return apiPutJson('/api/v1/auth/me/notification-actions', { notification_actions: actions }, { schema: userSchema })
}

/** Some of the appearance choices, kept over the others; the answer carries them all. */
export function changeAppearance(change: Partial<Appearance>): Promise<User> {
  return apiPutJson('/api/v1/auth/me/appearance', change, { schema: userSchema })
}
