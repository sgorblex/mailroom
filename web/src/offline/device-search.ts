import { parseSearch, type SearchNode } from '@/mail/search-syntax.ts'

/**
 * Search on the device (`docs/requirements/offline.md`, *Search on the device*): a search the
 * server cannot answer, answered from the mail this device kept, bodies included. Pure: the
 * service worker gathers what was kept (`sw/search.ts`) and answers with this.
 */

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
const CURSOR = /^device:(\d+)$/

interface Address {
  name: string
  address: string
}

/** What the search reads of a listed message kept on the device: a list's row. */
export interface KeptItem {
  ref: string
  account_id: number
  folder: string
  listed_folder?: string | null
  date: string | null
  from: Address
  subject: string
  flags: { seen: boolean; flagged: boolean; handled: boolean }
  has_attachments: boolean
  tags: number[]
}

/** A message kept on the device: its row, and what its read adds, when that was kept too. */
export interface KeptMail {
  item: KeptItem
  /** Every folder a kept list showed it in: its own, and the one each listing names. */
  folders: string[]
  /** To and Cc. */
  to: Address[]
  body: string
}

export interface KeptFolder {
  account_id: number
  path: string
  role: string | null
  delimiter: string | null
}

export interface KeptView {
  id: number
  sources: { account_id: number; folder: string }[] | null
  query: string | null
  subfolders: boolean
}

/** What was kept that a search reads beside the mail: tags, views, quick views and folders. */
export interface KeptSurroundings {
  tags: { id: number; name: string }[]
  views: KeptView[]
  quickViews: { id: number; query: string | null }[]
  folders: KeptFolder[]
}

export interface DevicePage {
  messages: KeptItem[]
  next_cursor: string | null
  failures: never[]
  conversations: object[] | null
}

/** The page found, or `null`: the search asks for what only the server can answer. */
export type DeviceAnswer = DevicePage | null

type Body = Record<string, unknown>

const ROLE_VIEWS: Record<string, string> = {
  all_inboxes: 'inbox',
  all_sent: 'sent',
  all_drafts: 'drafts',
  all_archive: 'archive',
  all_junk: 'junk',
  all_trash: 'trash',
}

/** A folder `scope` takes: a path, every one (`*`), and with `subfolders` the folders under it. */
interface Place {
  account: number | '*'
  folder: string
  subfolders: boolean
}

/** `value` as a criterion given: a string not empty. */
function given(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function isUnder(path: string, folder: string, delimiter: string | null): boolean {
  const delimiters = delimiter === null ? ['/', '.'] : [delimiter]
  return delimiters.some((each) => path.startsWith(folder + each))
}

function placeHolds(place: Place, mail: KeptMail, delimiterOf: (account: number) => string | null): boolean {
  const { item } = mail
  if (place.account !== '*' && place.account !== item.account_id) {
    return false
  }
  if (place.folder === '*') {
    return true
  }
  return mail.folders.some(
    (path) => path === place.folder || (place.subfolders && isUnder(path, place.folder, delimiterOf(item.account_id))),
  )
}

/** A line's criteria as one tree, or `null` when it does not read or names a scope (only the
 * server's answer then means what the line says). */
function lineNode(line: string): SearchNode | undefined | null {
  const read = parseSearch(line)
  if (!read.ok) {
    return null
  }
  const { folder, account, where, ...fields } = read.parsed
  if (folder !== undefined || account !== undefined) {
    return null
  }
  const nodes: SearchNode[] = []
  if (Object.keys(fields).length > 0) {
    nodes.push(fields)
  }
  if (where !== undefined) {
    nodes.push(where)
  }
  return nodes.length === 0 ? undefined : { and: nodes }
}

/** Where the search looks, as `body` names it; `null` when the device cannot tell. */
function placesOf(body: Body, kept: KeptSurroundings): Place[] | null {
  const subfolders = body['subfolders'] === true
  const sources = body['sources']
  if (Array.isArray(sources)) {
    return (sources as { account_id?: unknown; folder?: unknown }[]).flatMap((source) =>
      typeof source.account_id === 'number' && typeof source.folder === 'string'
        ? [{ account: source.account_id, folder: source.folder, subfolders }]
        : [],
    )
  }
  const view = body['view']
  if (typeof view === 'string') {
    const role = ROLE_VIEWS[view]
    if (role === undefined) {
      return null
    }
    const folders = kept.folders.filter((folder) => folder.role === role)
    if (folders.length === 0 && role !== 'inbox') {
      return null
    }
    // Every account's INBOX is called so, whatever else the device kept of its folders.
    const places = folders.map((folder) => ({ account: folder.account_id, folder: folder.path, subfolders }))
    return role === 'inbox' ? [...places, { account: '*', folder: 'INBOX', subfolders }] : places
  }
  if (typeof view === 'number') {
    // Its folders: the criteria are the search's, not the ones the view keeps for its list.
    const saved = kept.views.find((each) => each.id === view)
    if (saved === undefined) {
      return null
    }
    const within = subfolders || saved.subfolders
    return saved.sources === null
      ? [{ account: '*', folder: '*', subfolders: within }]
      : saved.sources.map((source) => ({ account: source.account_id, folder: source.folder, subfolders: within }))
  }
  const account = body['account']
  // The server's default, INBOX; `*` is every folder.
  return [{ account: typeof account === 'number' ? account : '*', folder: given(body['folder']) ?? 'INBOX', subfolders }]
}

/** The criteria `body` sets, as one tree; `null` when the device cannot answer them. */
function criteriaOf(body: Body, kept: KeptSurroundings): SearchNode[] | null {
  if (given(body['gmail_query']) !== undefined) {
    return null
  }
  const nodes: SearchNode[] = []
  const fields: Record<string, string | boolean> = {}
  for (const key of ['from', 'to', 'subject', 'text', 'since', 'before'] as const) {
    const value = given(body[key])
    if (value !== undefined) {
      fields[key] = value
    }
  }
  for (const key of ['unread', 'flagged', 'has_attachment', 'handled'] as const) {
    const value = body[key]
    if (typeof value === 'boolean') {
      fields[key] = value
    }
  }
  if (Object.keys(fields).length > 0) {
    nodes.push(fields)
  }
  // The line, its plain terms as well as its groups; a scope in it the server refuses.
  const line = given(body['query'])
  const node = line === undefined ? undefined : lineNode(line)
  if (node === null) {
    return null
  }
  if (node !== undefined) {
    nodes.push(node)
  }
  const quickView = body['quick_view']
  if (typeof quickView === 'number') {
    // Its filter as the device kept it, else as the page read it with its list.
    const found = kept.quickViews.find((each) => each.id === quickView)
    const asked = body['quick_view_query']
    let query: string | null | undefined = found?.query
    if (found === undefined && (typeof asked === 'string' || asked === null)) {
      query = asked
    }
    const node = query === undefined ? null : query === null ? undefined : lineNode(query)
    if (node === null) {
      return null
    }
    if (node !== undefined) {
      nodes.push(node)
    }
  }
  return nodes
}

const lower = (value: string): string => value.toLocaleLowerCase()

function addressHas(address: Address, wanted: string): boolean {
  return lower(`${address.name} ${address.address}`).includes(wanted)
}

/** The day a message is dated, as it was written (its own offset): what `after:` and `before:` compare. */
function dayOf(date: string | null): string | null {
  return date !== null && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : null
}

function leafHolds(leaf: Partial<Record<string, string | boolean>>, mail: KeptMail, tagIds: (name: string) => number[]): boolean {
  const { item } = mail
  return Object.entries(leaf).every(([key, value]) => {
    if (typeof value === 'boolean') {
      switch (key) {
        case 'unread':
          return !item.flags.seen === value
        case 'flagged':
          return item.flags.flagged === value
        case 'handled':
          return item.flags.handled === value
        case 'has_attachment':
          return item.has_attachments === value
        default:
          return false
      }
    }
    if (typeof value !== 'string') {
      return true
    }
    const wanted = lower(value)
    switch (key) {
      case 'from':
        return addressHas(item.from, wanted)
      case 'to':
        return mail.to.some((address) => addressHas(address, wanted))
      case 'subject':
        return lower(item.subject).includes(wanted)
      case 'text':
        return [item.subject, item.from.name, item.from.address, ...mail.to.flatMap((address) => [address.name, address.address]), mail.body].some(
          (part) => lower(part).includes(wanted),
        )
      case 'since': {
        const day = dayOf(item.date)
        return day !== null && day >= value
      }
      case 'before': {
        const day = dayOf(item.date)
        return day !== null && day < value
      }
      case 'tag':
        return tagIds(wanted).some((id) => item.tags.includes(id))
      default:
        return false
    }
  })
}

function nodeHolds(node: SearchNode, mail: KeptMail, tagIds: (name: string) => number[]): boolean {
  if ('and' in node && Array.isArray(node.and)) {
    return node.and.every((each) => nodeHolds(each, mail, tagIds))
  }
  if ('or' in node && Array.isArray(node.or)) {
    return node.or.some((each) => nodeHolds(each, mail, tagIds))
  }
  if ('not' in node && typeof node.not === 'object') {
    return !nodeHolds(node.not, mail, tagIds)
  }
  return leafHolds(node as Partial<Record<string, string | boolean>>, mail, tagIds)
}

/** A page's conversation for a message alone: what the device can tell of its conversation. */
function aloneConversation(item: KeptItem): object {
  return {
    count: 1,
    unread: item.flags.seen ? 0 : 1,
    participants: [item.from.name === '' ? item.from.address : item.from.name],
    has_attachments: item.has_attachments,
    flagged: item.flags.flagged,
    refs: [item.ref],
    listed_folders: typeof item.listed_folder === 'string' ? { [item.ref]: item.listed_folder } : {},
    latest_from_new_sender: false,
  }
}

/** A search the device can answer: where it looks and what it asks, read from its body. */
export interface DeviceSearch {
  places: Place[]
  nodes: SearchNode[]
  limit: number
  offset: number
  oldest: boolean
  grouped: boolean
}

/**
 * What the device reads of `body` (a `POST /search` body), or `null` when it asks for what the
 * device cannot tell: a Gmail search, a view or quick view it did not keep, a line that does not
 * read, or the next page of one the server answered.
 */
export function deviceSearchOf(body: unknown, kept: KeptSurroundings): DeviceSearch | null {
  if (typeof body !== 'object' || body === null) {
    return null
  }
  const asked = body as Body
  const cursor = asked['cursor']
  const page = typeof cursor === 'string' ? CURSOR.exec(cursor) : null
  if (typeof cursor === 'string' && page === null) {
    return null
  }
  const places = placesOf(asked, kept)
  const nodes = criteriaOf(asked, kept)
  if (places === null || nodes === null) {
    return null
  }
  const limit = typeof asked['limit'] === 'number' ? Math.min(Math.max(1, Math.floor(asked['limit'])), MAX_LIMIT) : DEFAULT_LIMIT
  return {
    places,
    nodes,
    limit,
    offset: page?.[1] === undefined ? 0 : Number(page[1]),
    oldest: asked['order'] === 'oldest',
    grouped: asked['group'] === 'thread',
  }
}

/** Whether `body` asks for a page past the first of a search the device answered: only the
 * device has the rest. */
export function deviceCursor(body: unknown): boolean {
  const cursor = typeof body === 'object' && body !== null ? (body as Body)['cursor'] : undefined
  return typeof cursor === 'string' && CURSOR.test(cursor)
}

/** The page of the kept mail `search` finds, newest first (or oldest), as the server answers one;
 * a page grouped by conversation has each message alone. */
export function devicePage(search: DeviceSearch, mail: KeptMail[], kept: KeptSurroundings): DevicePage {
  const tagIds = (name: string): number[] => kept.tags.filter((tag) => lower(tag.name) === name).map((tag) => tag.id)
  const delimiterOf = (account: number): string | null => kept.folders.find((folder) => folder.account_id === account)?.delimiter ?? null
  const sign = search.oldest ? -1 : 1
  const found = mail
    .filter((each) => search.places.some((place) => placeHolds(place, each, delimiterOf)))
    .filter((each) => search.nodes.every((node) => nodeHolds(node, each, tagIds)))
    .map((each) => each.item)
    .sort((a, b) => sign * ((Date.parse(b.date ?? '') || 0) - (Date.parse(a.date ?? '') || 0)))
  const { offset, limit } = search
  const messages = found.slice(offset, offset + limit)
  return {
    messages,
    next_cursor: offset + limit < found.length ? `device:${String(offset + limit)}` : null,
    failures: [],
    conversations: search.grouped ? messages.map(aloneConversation) : null,
  }
}

/** `devicePage` of `body`, or `null` when the device cannot answer it (`deviceSearchOf`). */
export function deviceSearch(body: unknown, mail: KeptMail[], kept: KeptSurroundings): DeviceAnswer {
  const search = deviceSearchOf(body, kept)
  return search === null ? null : devicePage(search, mail, kept)
}
