import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { TFunction } from 'i18next'

import type { Account, AccountId } from '@/api/accounts.ts'
import { ALL_INBOXES, isBuiltInView, isRoleView, type SearchQuery, type ViewKey, type ViewSource } from '@/api/mail.ts'
import { useInboxSubfolders } from '@/auth/auth-context.ts'

import { viewsQuery } from './queries.ts'
import { lineOf, namedAccount, parseSearch } from './search-syntax.ts'
import { viewOf, type ShownView } from './views.ts'

/** Where a line that names no account and no folder searches: the folder or the view open. */
export interface SearchScope {
  /** An account's id, or `*`. */
  account: string
  folder: string
  /** The folder is listed, so searched, with its subfolders. */
  subfolders: boolean
  /** A view of several folders, which are then searched in place of `account` and `folder`; a built-in view has no name of its own (*All inboxes*: only with subfolders). */
  view: { id: ViewKey; name: string | null } | null
  /** The terms the box starts with: the criteria of a view that is a search, or keeps one in its folders. */
  line: string
}

const EVERY_INBOX: SearchScope = { account: '*', folder: 'INBOX', subfolders: false, view: null, line: '' }
export const ALL_MAIL: SearchScope = { ...EVERY_INBOX, folder: '*' }

/** The scope of `view`, opened over the accounts (`inboxSubfolders`: *All inboxes* with INBOX's subfolders); all mail for one that is gone or no longer reads. */
export function viewScope(view: ShownView | undefined, accounts: Account[], inboxSubfolders = false): SearchScope {
  if (view === ALL_INBOXES) {
    return inboxSubfolders ? { ...EVERY_INBOX, subfolders: true, view: { id: ALL_INBOXES, name: null } } : EVERY_INBOX
  }
  if (isRoleView(view)) {
    return { ...EVERY_INBOX, view: { id: view, name: null } }
  }
  if (view === undefined) {
    return ALL_MAIL
  }
  if (view.sources !== null) {
    // Its folders are searched; the search it keeps in them is the box's to start with.
    return { ...EVERY_INBOX, view: { id: view.id, name: view.name }, line: view.query ?? '' }
  }
  const parsed = parseSearch(view.query ?? '')
  if (!parsed.ok) {
    return ALL_MAIL
  }
  const { account, folder, ...criteria } = parsed.parsed
  const named = namedAccount(accounts, account ?? '*')
  const searched = folder ?? 'INBOX'
  // A search saved with its folder's subfolders reads them: its scope says so.
  return named.ok
    ? { ...EVERY_INBOX, account: named.account, folder: searched, subfolders: view.subfolders && searched !== '*', line: lineOf(criteria) }
    : ALL_MAIL
}

/** The scope of the folder or the view open; `null` while the saved views load. */
export function useSearchScope(
  accounts: Account[],
  accountId: AccountId,
  folder: string,
  subfolders: boolean,
  view: ViewKey | undefined,
): SearchScope | null {
  const { data, isPending } = useQuery(viewsQuery())
  const { included } = useInboxSubfolders()
  return useMemo(() => {
    if (view === undefined) {
      return { account: String(accountId), folder, subfolders, view: null, line: '' }
    }
    if (!isBuiltInView(view) && isPending) {
      return null
    }
    return viewScope(viewOf(view, data), accounts, included)
  }, [accounts, accountId, folder, subfolders, view, data, isPending, included])
}

/** What `query` searches as the line's `account:` and `in:`, the default account and folder included; none for a view's folders or its own. */
export function searchedIn(query: SearchQuery): { account: string; folder: string } | null {
  return query.view === undefined && query.sources === undefined ? { account: query.account ?? '*', folder: query.folder ?? 'INBOX' } : null
}

/** The folders a chip names before it counts the rest. */
const NAMED = 3

/** A folder of a search's `sources`, named: its account's beside it when there are several. */
export function sourceName(t: TFunction, accounts: readonly Account[], source: ViewSource): string {
  const folder =
    source.folder === '*' ? t('search.folderAll') : source.folder.toUpperCase() === 'INBOX' ? t('search.folderInbox') : source.folder
  const account = accounts.find((each) => each.id === source.account_id)?.display_name
  return account === undefined || accounts.length < 2 ? folder : t('search.in.place', { folder, account })
}

/** What the chip of a search's folders says: the first few named, then how many more. */
export function sourcesLabel(t: TFunction, accounts: readonly Account[], sources: readonly ViewSource[]): string {
  const named = sources.slice(0, NAMED).map((source) => sourceName(t, accounts, source))
  const rest = sources.length - named.length
  const folders = rest > 0 ? t('search.in.more', { folders: named.join(', '), count: rest }) : named.join(', ')
  return t('search.in.chip', { folders })
}
