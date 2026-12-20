/**
 * The actions done offline (`docs/requirements/offline.md`, *Offline actions*): the changes of the
 * organize, tag, snooze and mute routes the service worker could not send, kept in order in
 * `OFFLINE_META` and sent again once the server answers. Shown at once as done: the worker answers each as the server would have,
 * and lays what waits over the kept reads it answers. Pure: the worker's `sw/queue.ts` keeps and
 * sends them, the pages read which messages wait.
 */

/** Where the queue is kept in `OFFLINE_META`. */
export const QUEUE_PATH = '/offline/queue'

/** Marks the worker's answer to a change it queued: done on this device, not yet on the server. */
export const QUEUED_HEADER = 'X-Mailroom-Queued'

/** The worker's message to the pages once the queue changed: what it queued, sent or dropped.
 * `dropped`, the actions the server refused as it sent them (the message changed elsewhere). */
export const QUEUE_CHANGED = 'mailroom:offline-queue'

export interface QueueChanged {
  type: typeof QUEUE_CHANGED
  /** How many actions were sent since the last word. */
  sent: number
  dropped: DroppedAction[]
}

export function isQueueChanged(data: unknown): data is QueueChanged {
  if (typeof data !== 'object' || data === null) {
    return false
  }
  const { type, sent, dropped } = data as { type?: unknown; sent?: unknown; dropped?: unknown }
  return type === QUEUE_CHANGED && typeof sent === 'number' && Array.isArray(dropped)
}

/** The organize routes queued offline: `POST /api/v1/mail/messages/<route>`, its refs in its body. */
const ORGANIZE_ROUTES = ['flag', 'move', 'archive', 'junk', 'trash', 'tag'] as const
/** The routes of one message queued offline: `POST /api/v1/mail/messages/<ref>/<route>`. */
const MESSAGE_ROUTES = ['snooze', 'mute'] as const
export type QueuedRoute = (typeof ORGANIZE_ROUTES)[number] | (typeof MESSAGE_ROUTES)[number]

const ORGANIZE = /^\/api\/v1\/mail\/messages\/([a-z]+)$/
const OF_MESSAGE = /^\/api\/v1\/mail\/messages\/([^/]+)\/([a-z]+)$/

/** A change that waits in the queue offline: its route, and the message its path names (snooze,
 * mute), if any. */
export interface QueuedChange {
  route: QueuedRoute
  ref: string | null
}

/** The change a `POST` of `path` is, where the queue holds it offline; else null. */
export function queuedChange(path: string): QueuedChange | null {
  const organize = ORGANIZE.exec(path)?.[1]
  const route = ORGANIZE_ROUTES.find((each) => each === organize)
  if (route !== undefined) {
    return { route, ref: null }
  }
  const [, encoded, named] = OF_MESSAGE.exec(path) ?? []
  const own = MESSAGE_ROUTES.find((each) => each === named)
  if (own === undefined || encoded === undefined) {
    return null
  }
  try {
    return { route: own, ref: decodeURIComponent(encoded) }
  } catch {
    return null
  }
}

/** A change's body as the pages sent it: an organize route's refs, and what else the routes take. */
export interface ActionBody {
  refs?: string[]
  folder?: string
  seen?: boolean
  flagged?: boolean
  handled?: boolean
  add?: number[]
  remove?: number[]
  until?: string
  source_folder?: string
  source_folders?: Record<string, string>
}

export interface QueuedAction {
  /** Unique on this device: what a page names it by. */
  id: string
  /** When it was done (ms). */
  at: number
  route: QueuedRoute
  /** Where it is sent: the request's path. */
  path: string
  /** Its body as sent; `null` for none (a mute). */
  body: ActionBody | null
  /** The messages it acts on. */
  refs: string[]
}

export interface DroppedAction {
  route: QueuedRoute
  /** How many of its messages the server refused it on. */
  count: number
  /** The refusal's code: `not_found` where a message was moved or deleted elsewhere. */
  code: string
}

const FLAGS = ['seen', 'flagged', 'handled'] as const

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((each) => typeof each === 'string')
}

/** The action a `POST` of `path` with `text` as its body is, done `at` as `id`; null when it is
 * not one the queue holds, or does not read as one (an organize route's names no ref). */
export function queuedAction(path: string, text: string, id: string, at: number): QueuedAction | null {
  const change = queuedChange(path)
  if (change === null) {
    return null
  }
  let body: unknown = null
  if (text !== '') {
    try {
      body = JSON.parse(text)
    } catch {
      return null
    }
  }
  if (body !== null && (typeof body !== 'object' || Array.isArray(body))) {
    return null
  }
  const refs = change.ref === null ? (body as { refs?: unknown } | null)?.refs : [change.ref]
  if (!isStrings(refs) || refs.length === 0) {
    return null
  }
  return { id, at, route: change.route, path, body: body as ActionBody | null, refs }
}

/** The kept queue, if `value` reads as one; else empty. */
export function parseQueue(value: unknown): QueuedAction[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.filter((each): each is QueuedAction => {
    if (typeof each !== 'object' || each === null) {
      return false
    }
    const { id, at, path, body, refs } = each as Record<string, unknown>
    return (
      typeof id === 'string' &&
      typeof at === 'number' &&
      typeof path === 'string' &&
      queuedChange(path) !== null &&
      (body === null || (typeof body === 'object' && !Array.isArray(body))) &&
      isStrings(refs)
    )
  })
}

/** Where a ref says its message is: its account and folder (`backend/core/.../mail/ref.py`); null
 * when it is not a ref. */
export function refPlace(ref: string): { account: number; folder: string } | null {
  try {
    const base64 = ref.replace(/-/g, '+').replace(/_/g, '/')
    const bytes = Uint8Array.from(atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4)), (char) => char.charCodeAt(0))
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes))
    if (!Array.isArray(value) || value.length !== 5) {
      return null
    }
    const [version, account, folder] = value as unknown[]
    return version === 2 && typeof account === 'number' && typeof folder === 'string' ? { account, folder } : null
  } catch {
    return null
  }
}

/** An organize answer's groups for `refs`: one per account and folder they name. */
function groupsOf(refs: readonly string[]): { account: number; folder: string; refs: string[] }[] {
  const groups = new Map<string, { account: number; folder: string; refs: string[] }>()
  for (const ref of refs) {
    const place = refPlace(ref)
    if (place === null) {
      continue
    }
    const key = JSON.stringify([place.account, place.folder])
    const group = groups.get(key) ?? { ...place, refs: [] }
    group.refs.push(ref)
    groups.set(key, group)
  }
  return [...groups.values()]
}

/**
 * The answer the server would give a queued action, as far as this device can tell. An organize
 * route's: done on every message, one group per account and folder its refs name, with the flags
 * it sets (tags not read back); no new refs (where a move put them is not known until it is sent).
 * A snooze's and a mute's: for the message, with no id of the server's (its undo waits for it).
 */
export function queuedAnswer(action: Pick<QueuedAction, 'route' | 'body' | 'refs' | 'id' | 'at'>): unknown {
  const [first = ''] = action.refs
  const place = refPlace(first)
  if (action.route === 'snooze') {
    return {
      snooze_id: `queued-${action.id}`,
      account: place?.account ?? 0,
      subject: '',
      sender: null,
      folder: action.body?.source_folder ?? place?.folder ?? '',
      until: action.body?.until ?? new Date(action.at).toISOString(),
      code: null,
    }
  }
  if (action.route === 'mute') {
    return { id: 0, account_id: place?.account ?? 0, ids: 0, gmail: false, run_filters: true, created_at: new Date(action.at).toISOString() }
  }
  const flagging = action.route === 'flag' || action.route === 'tag'
  return {
    results: groupsOf(action.refs).map((group) => ({
      account: group.account,
      folder: group.folder,
      ok: true,
      count: group.refs.length,
      new_refs: null,
      destination_account: null,
      junk: null,
      flags: flagging
        ? group.refs.map((ref) => ({
            ref,
            seen: action.body?.seen ?? null,
            flagged: action.body?.flagged ?? null,
            handled: action.body?.handled ?? null,
            tags: null,
          }))
        : [],
      error: null,
    })),
  }
}

type FlagSet = Partial<Record<(typeof FLAGS)[number], boolean>>

/** What the queue does to the kept mail: the refs it moves away (a snooze too), the flags it sets
 * on others, and the tags it adds and removes. */
export interface QueueEffect {
  moved: Set<string>
  flags: Map<string, FlagSet>
  tags: Map<string, { add: Set<number>; remove: Set<number> }>
}

const MOVES: readonly QueuedRoute[] = ['move', 'archive', 'junk', 'trash', 'snooze']

export function queueEffect(queue: readonly QueuedAction[]): QueueEffect {
  const effect: QueueEffect = { moved: new Set(), flags: new Map(), tags: new Map() }
  for (const action of queue) {
    for (const ref of action.refs) {
      if (MOVES.includes(action.route)) {
        effect.moved.add(ref)
      } else if (action.route === 'flag') {
        const set = effect.flags.get(ref) ?? {}
        for (const flag of FLAGS) {
          const value = action.body?.[flag]
          if (value !== undefined) {
            set[flag] = value
          }
        }
        effect.flags.set(ref, set)
      } else if (action.route === 'tag') {
        const change = effect.tags.get(ref) ?? { add: new Set<number>(), remove: new Set<number>() }
        for (const id of action.body?.add ?? []) {
          change.add.add(id)
          change.remove.delete(id)
        }
        for (const id of action.body?.remove ?? []) {
          change.remove.add(id)
          change.add.delete(id)
        }
        effect.tags.set(ref, change)
      }
    }
  }
  return effect
}

/** Whether the queue changes nothing of the kept mail. */
export function noEffect(effect: QueueEffect): boolean {
  return effect.moved.size === 0 && effect.flags.size === 0 && effect.tags.size === 0
}

/** The refs of the messages that wait on the queue. */
export function waitingRefs(queue: readonly QueuedAction[]): Set<string> {
  return new Set(queue.flatMap((action) => action.refs))
}

type Row = Record<string, unknown> & { ref?: unknown; flags?: unknown; tags?: unknown }
type Conversation = Record<string, unknown> & { refs?: unknown }

function withFlags(row: Row, set: FlagSet | undefined): Row {
  if (set === undefined || typeof row.flags !== 'object' || row.flags === null) {
    return row
  }
  return { ...row, flags: { ...row.flags, ...set } }
}

/** The conversation a row stands for, with what the queue sets of its latest message. */
/** `conversation` with the flags the queue sets on its messages (`setOf` each ref's): read once
 * every message is, unread by as many as were marked unread at least, flagged as any is. */
function withConversationFlags(conversation: Conversation, refs: readonly string[], setOf: (ref: string) => FlagSet | undefined): Conversation {
  const sets = refs.map(setOf)
  if (sets.every((set) => set === undefined)) {
    return conversation
  }
  const next = { ...conversation }
  const unread = typeof conversation['unread'] === 'number' ? conversation['unread'] : 0
  const markedUnread = sets.filter((set) => set?.seen === false).length
  if (sets.every((set) => set?.seen === true)) {
    next['unread'] = 0
  } else if (markedUnread > 0) {
    next['unread'] = Math.min(refs.length, Math.max(unread, markedUnread))
  }
  if (sets.some((set) => set?.flagged === true)) {
    next['flagged'] = true
  } else if (sets.every((set) => set?.flagged === false)) {
    next['flagged'] = false
  }
  return next
}

function withTags(row: Row, change: { add: Set<number>; remove: Set<number> } | undefined): Row {
  if (change === undefined || !Array.isArray(row.tags)) {
    return row
  }
  const kept = (row.tags as unknown[]).filter((id) => typeof id !== 'number' || !change.remove.has(id))
  return { ...row, tags: [...kept, ...[...change.add].filter((id) => !kept.includes(id))] }
}

function changed(row: Row, effect: QueueEffect): Row {
  return typeof row.ref === 'string' ? withTags(withFlags(row, effect.flags.get(row.ref)), effect.tags.get(row.ref)) : row
}

/** Whether the queue moves a row away: its message, or, for a row standing for a conversation,
 * every message of it. */
function movedAway(row: Row, conversation: Conversation | undefined, moved: ReadonlySet<string>): boolean {
  const refs = conversation?.refs
  if (Array.isArray(refs) && refs.length > 0) {
    return refs.every((ref) => typeof ref === 'string' && moved.has(ref))
  }
  return typeof row.ref === 'string' && moved.has(row.ref)
}

/**
 * A kept read's JSON with the queue laid over it: a list's rows the queue moves away are not in
 * it, and the flags and tags it sets are set on the rest; a message's read takes its own. Anything
 * else as it is.
 */
export function overlaid(body: unknown, effect: QueueEffect): unknown {
  if (typeof body !== 'object' || body === null || noEffect(effect)) {
    return body
  }
  const read = body as Row & { messages?: unknown; conversations?: unknown }
  if (!Array.isArray(read.messages)) {
    return changed(read, effect)
  }
  // A grouped page pairs each row with its conversation, by position.
  const conversations = Array.isArray(read.conversations) ? (read.conversations as Conversation[]) : null
  const kept = (read.messages as Row[])
    .map((row, index) => ({ row, conversation: conversations?.[index] }))
    .filter(({ row, conversation }) => !movedAway(row, conversation, effect.moved))
  const messages = kept.map(({ row }) => changed(row, effect))
  if (conversations === null) {
    return { ...read, messages }
  }
  const setOf = (ref: string): FlagSet | undefined => effect.flags.get(ref)
  const refsOf = (row: Row, conversation: Conversation): string[] => {
    const refs = Array.isArray(conversation.refs) ? conversation.refs.filter((ref): ref is string => typeof ref === 'string') : []
    return refs.length > 0 ? refs : typeof row.ref === 'string' ? [row.ref] : []
  }
  return {
    ...read,
    messages,
    conversations: kept.map(({ row, conversation }) =>
      conversation === undefined ? conversation : withConversationFlags(conversation, refsOf(row, conversation), setOf),
    ),
  }
}
