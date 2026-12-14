import type { AccountId } from '@/api/accounts.ts'
import { isBuiltInView, MAX_VIEW_FOLDERS, SEARCH_FLAG_FIELDS, SEARCH_TEXT_FIELDS, type SearchQuery, type ViewKey, type ViewSource } from '@/api/mail.ts'

/** The quick filters above the list, each a search criterion set to true. */
export const QUICK_FILTERS = ['unread', 'flagged', 'has_attachment'] as const
export type QuickFilter = (typeof QUICK_FILTERS)[number]

/** A quick view chosen above the list, by its id; `all`, none of them where the list has a default. */
export type QuickChoice = number | 'all'

/**
 * Where the mail screen is, kept in the URL so a reload or a shared link lands in the same place:
 * the account and folder shown, whether with its subfolders (`sub`; absent, as this browser last
 * listed it), the open message (its ref) and, when it was opened as a conversation's row, that
 * row's ref (`thread`), a search or a view (`view`) in place of the folder, or a search over the view it was
 * started from, the
 * quick filters narrowing a folder or a search (`only`), the quick view chosen for
 * this visit (`quick`; absent, the list's default), the Snoozed or Scheduled list open over
 * it (`list`), and the composer: `compose-session.ts` says what `compose` holds.
 * Kept out of the screen's own chunk: the router validates it before the screen loads.
 */
export interface MailSearch {
  account?: AccountId
  folder?: string
  sub?: boolean
  message?: string
  thread?: string
  q?: SearchQuery
  view?: ViewKey
  only?: QuickFilter[]
  quick?: QuickChoice
  list?: MailList
  compose?: string
}

/** The lists the sidebar opens in a dialog, rather than in the message list. */
export const MAIL_LISTS = ['snoozed', 'scheduled'] as const
export type MailList = (typeof MAIL_LISTS)[number]

export function text(value: unknown): string | undefined {
  // The router parses `?folder=2026` as a number: a folder name it is all the same.
  if (typeof value === 'number') {
    return String(value)
  }
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** A positive safe integer, given as one or as its digits: an account's, a saved view's or a suggestion's id. */
export function positiveId(value: unknown): number | undefined {
  const number = typeof value === 'string' && /^[1-9][0-9]*$/.test(value) ? Number(value) : value
  return typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? number : undefined
}

export function accountId(value: unknown): AccountId | undefined {
  return positiveId(value)
}

export function searchQuery(value: unknown): SearchQuery | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const fields = value as Record<string, unknown>
  const query: SearchQuery = {}
  for (const key of SEARCH_TEXT_FIELDS) {
    const field = text(fields[key])
    if (field !== undefined) {
      query[key] = field
    }
  }
  // A search saved before ids were numbers names its account by a slug: searched by default instead.
  if (query.account !== undefined && query.account !== '*' && !/^[1-9][0-9]*$/.test(query.account)) {
    delete query.account
  }
  const view = viewKey(fields['view'])
  if (view !== undefined) {
    query.view = view
    delete query.account
    delete query.folder
  }
  const sources = folderSources(fields['sources'])
  if (sources !== undefined) {
    query.sources = sources
    delete query.view
    delete query.account
    delete query.folder
  }
  for (const key of SEARCH_FLAG_FIELDS) {
    // `false` only where the syntax can write it: `is:read`.
    const flag = fields[key]
    if (flag === true || (key === 'unread' && flag === false)) {
      query[key] = flag
    }
  }
  // Handled under its former name, in a URL kept from then.
  if (fields['to_sort'] === true) {
    query.handled = true
  }
  return query
}

/** The longest folder path a search takes, as the server's `MAX_FOLDER`. */
const MAX_FOLDER = 1000

/**
 * A search's folders as the URL carries them, each once: one to `MAX_VIEW_FOLDERS`, any without
 * an account id and a folder path (up to `MAX_FOLDER` characters) dropped; `undefined` for none.
 * Whether an account is the user's is not checked here: the server refuses another's.
 */
export function folderSources(value: unknown): ViewSource[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const sources: ViewSource[] = []
  for (const each of value as unknown[]) {
    if (typeof each !== 'object' || each === null) {
      continue
    }
    const fields = each as Record<string, unknown>
    const account = accountId(fields['account_id'])
    const folder = text(fields['folder'])
    if (account !== undefined && folder !== undefined && folder.length <= MAX_FOLDER && !sources.some((s) => s.account_id === account && s.folder === folder)) {
      sources.push({ account_id: account, folder })
    }
  }
  return sources.length > 0 ? sources.slice(0, MAX_VIEW_FOLDERS) : undefined
}

/** A saved view's id, or a built-in view's key (`all_inboxes`, `all_sent`...). */
export function viewKey(value: unknown): ViewKey | undefined {
  return isBuiltInView(value) ? value : positiveId(value)
}

/** The view the list shows: the one open, unless a search is shown over it. */
export function shownView({ view, q }: Pick<MailSearch, 'view' | 'q'>): ViewKey | undefined {
  return q === undefined ? view : undefined
}

/** The quick filters named, once each and in their own order; `undefined` for none. */
export function quickFilters(value: unknown): QuickFilter[] | undefined {
  const named = Array.isArray(value) ? value : [value]
  const only = QUICK_FILTERS.filter((filter) => named.includes(filter))
  return only.length > 0 ? only : undefined
}

/**
 * The search the list runs: the URL's, or the folder shown as one, narrowed by the quick filters;
 * `undefined` for the folder itself.
 */
export function listQuery(
  account: AccountId,
  folder: string,
  q: SearchQuery | undefined,
  only: readonly QuickFilter[] | undefined,
): SearchQuery | undefined {
  if (only === undefined || only.length === 0) {
    return q
  }
  const query: SearchQuery = q === undefined ? { account: String(account), folder } : { ...q }
  for (const filter of only) {
    query[filter] = true
  }
  return query
}

export function validateMailSearch(raw: Record<string, unknown>): MailSearch {
  const search: MailSearch = {}
  const account = accountId(raw['account'])
  const folder = text(raw['folder'])
  const message = text(raw['message'])
  const thread = text(raw['thread'])
  const q = searchQuery(raw['q'])
  const view = viewKey(raw['view'])
  const only = quickFilters(raw['only'])
  const compose = text(raw['compose'])
  const list = MAIL_LISTS.find((each) => each === raw['list'])
  if (account !== undefined) {
    search.account = account
  }
  if (folder !== undefined) {
    search.folder = folder
  }
  if (typeof raw['sub'] === 'boolean') {
    search.sub = raw['sub']
  }
  if (message !== undefined) {
    search.message = message
  }
  if (thread !== undefined && message !== undefined) {
    search.thread = thread
  }
  if (q !== undefined) {
    // Searched in the view it was started from only: without it, by default.
    if (q.view !== view) {
      delete q.view
    }
    search.q = q
  }
  if (view !== undefined) {
    search.view = view
  }
  if (only !== undefined) {
    search.only = only
  }
  // `unfiltered`: a URL kept from when a list had a default filter, set aside.
  const quick = raw['quick'] === 'all' || raw['unfiltered'] === true ? 'all' : positiveId(raw['quick'])
  if (quick !== undefined) {
    search.quick = quick
  }
  if (list !== undefined) {
    search.list = list
  }
  if (compose !== undefined) {
    search.compose = compose
  }
  return search
}
