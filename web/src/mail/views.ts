import type { Account, AccountId } from '@/api/accounts.ts'
import type { TFunction } from 'i18next'

import {
  ALL_INBOXES,
  isBuiltInView,
  isRoleView,
  ROLE_VIEWS,
  type BuiltInView,
  type MailFolder,
  type RoleView,
  type SavedView,
  type SearchQuery,
  type ViewKey,
  type ViewSource,
} from '@/api/mail.ts'

import { findNode, folderTree, listedSubfolders } from './folder-tree.ts'
import type { IndexScope } from './index-progress.ts'
import { asksText, groupsOf, lineOf, namedAccount, parseSearch } from './search-syntax.ts'
import { isSameFolder } from './triage-context.ts'

/** A view as the screen reads it: a built-in view (*All inboxes*, a view by role), or one of the user's saved views. */
export type ShownView = BuiltInView | SavedView

/** The view `key` names: a built-in view, or the saved view of that id among `saved` (`undefined` while unknown). */
export function viewOf(key: ViewKey, saved: readonly SavedView[] | undefined): ShownView | undefined {
  return isBuiltInView(key) ? key : saved?.find((each) => each.id === key)
}

/** A built-in view's name, in the reader's language. */
export function builtInViewName(t: TFunction, view: BuiltInView): string {
  return view === ALL_INBOXES ? t('views.allInboxes') : t(`views.roles.${view}`)
}

/**
 * The folder a view by role reads of an account whose folders are `listed`: the one with the
 * role; for *All archive*, All Mail first where the account has one, as the server reads Gmail's
 * (All Mail without INBOX, Sent and Drafts), a label named Archive being no archive there. The
 * web cannot tell Gmail from a server with an `\All` folder of its own: there it watches All Mail.
 */
function roleViewFolder(view: RoleView, listed: readonly MailFolder[]): MailFolder | undefined {
  const role = ROLE_VIEWS[view]
  return (role === 'archive' ? listed.find((each) => each.role === 'all') : undefined) ?? listed.find((each) => each.role === role)
}

/**
 * Names a view's list (`inboxSubfolders`: *All inboxes* with INBOX's subfolders; `only`, the quick
 * filters on), for its pages' query keys and the triage scope.
 */
export function viewSource(view: ViewKey, inboxSubfolders: boolean, only: readonly string[] = []): string {
  const filtered = only.length > 0 ? `:only=${[...only].sort().join(',')}` : ''
  return `view:${String(view)}${view === ALL_INBOXES && inboxSubfolders ? ':subfolders' : ''}${filtered}`
}

/** The account's folders as already listed, if they are. */
type Listed = (account: AccountId) => readonly MailFolder[] | undefined

/** INBOX's subfolders among an account's `folders`, as the server picks them for *All inboxes*: at any depth, none special. */
function inboxSubfolders(folders: readonly MailFolder[] | undefined): string[] {
  const inbox = findNode(folderTree(folders ?? []), 'INBOX')
  return inbox === undefined ? [] : listedSubfolders(inbox).flatMap(({ folder }) => (folder === null || folder.role === 'flagged' ? [] : [folder.path]))
}

/**
 * `query` as a line a view can keep; `null` when it cannot be one: words to search or Gmail's own
 * syntax (the index searches neither), a view it is searched in, or a double quote the syntax cannot write.
 * Of a search in folders picked (`sources`), the line of its other terms, which say no folder or account.
 */
export function savableLine(query: SearchQuery): string | null {
  const { gmail_query: gmailQuery, view, sources, query: groups, ...parsed } = query
  if (view !== undefined || parsed.text !== undefined || gmailQuery !== undefined) {
    return null
  }
  if (sources !== undefined) {
    delete parsed.account
    delete parsed.folder
  }
  if (Object.values(parsed).some((value) => typeof value === 'string' && value.includes('"'))) {
    return null
  }
  const where = groupsOf(groups)
  if (where === null || asksText(where)) {
    return null
  }
  const line = lineOf({ ...parsed, where })
  return line === '' ? null : line
}

/**
 * What a view keeps of `query`: its line (`savableLine`), the folders it was searched in
 * (`sources`), or both, that search in those folders; `null` when it cannot be one, its terms
 * not a line a view can keep.
 */
export function savableSearch(query: SearchQuery): { line: string | null; sources: ViewSource[] | null } | null {
  const { sources, ...rest } = query
  const line = savableLine(query)
  if (sources === undefined) {
    return line === null ? null : { line, sources: null }
  }
  return Object.keys(rest).length > 0 && line === null ? null : { line, sources }
}

/**
 * The folders a view of folders, *All inboxes* (with INBOX's subfolders among those `listed`) or a
 * view by role (of the accounts `listed`) reads; `null` for a search, and for a view by role without `listed`.
 */
function viewFolders(view: ShownView, accounts: readonly AccountId[], listed: Listed | null): { account: AccountId; folder: string }[] | null {
  if (isRoleView(view)) {
    if (listed === null) {
      return null
    }
    return accounts.flatMap((account) => {
      const found = roleViewFolder(view, listed(account) ?? [])
      return found === undefined ? [] : [{ account, folder: found.path }]
    })
  }
  if (view === ALL_INBOXES) {
    return accounts.flatMap((account) =>
      ['INBOX', ...(listed === null ? [] : inboxSubfolders(listed(account)))].map((folder) => ({ account, folder })),
    )
  }
  return view.sources?.map((source) => ({ account: source.account_id, folder: source.folder })) ?? null
}

/** Whether `view` is a saved view keeping a search, alone or in its folders. */
function keepsSearch(view: ShownView): boolean {
  return !isBuiltInView(view) && view.query !== null
}

/** The unread messages in an account's folders counted once (`foldersUnread`): `null` or `undefined` while not known. */
export type CountedOnce = (account: AccountId, folders: readonly string[]) => number | null | undefined

/** On Gmail (an All Mail listed), the folders All Mail holds: all but Spam and Trash. */
function inAllMail(listed: readonly MailFolder[], folder: MailFolder): boolean {
  return listed.some((each) => each.role === 'all') && folder.role !== 'junk' && folder.role !== 'trash'
}

/**
 * Of a view's folders on Gmail, those whose unread counts would count a message twice (two labels,
 * or a label and All Mail), per account: what `CountedOnce` is asked for.
 */
export function overlappingFolders(
  view: ShownView,
  accounts: readonly AccountId[],
  folders: Listed,
): { account: AccountId; folders: string[] }[] {
  const read = keepsSearch(view) ? [] : (viewFolders(view, accounts, null) ?? [])
  const out: { account: AccountId; folders: string[] }[] = []
  for (const account of accounts) {
    const listed = folders(account)
    if (listed === undefined) {
      continue
    }
    const shared = read.flatMap(({ account: of, folder }) => {
      const found = of === account ? listed.find((each) => isSameFolder(each.path, folder)) : undefined
      return found !== undefined && inAllMail(listed, found) ? [found] : []
    })
    if (shared.length > 1 && !shared.some((each) => each.role === 'all')) {
      out.push({ account, folders: shared.map((each) => each.path) })
    }
  }
  return out
}

/**
 * The unread count of a view's folders, from the folder lists already read (`folders`): of the
 * accounts listed so far, the others left out until they are; `null` for a search (in its folders
 * too), or while none is. A folder no longer there counts nothing. On Gmail a message in two of them counts once: All
 * Mail alone when the view has it, else as `once` counts its labels (their sum until it knows).
 * `withSubfolders`: *All inboxes* takes in INBOX's subfolders.
 */
export function viewUnread(
  view: ShownView,
  accounts: readonly AccountId[],
  folders: Listed,
  withSubfolders = false,
  once: CountedOnce = () => undefined,
): number | null {
  // Sent, drafts, archive, junk and trash: their unread mail asks nothing of the user. A view
  // keeping a search counts only what it matches, which the folders' counts cannot say.
  if (isRoleView(view) || keepsSearch(view)) {
    return null
  }
  const read = viewFolders(view, accounts, withSubfolders ? folders : null)
  if (read === null) {
    return null
  }
  let unread: number | null = null
  for (const account of new Set(read.map((each) => each.account))) {
    const listed = folders(account)
    if (listed === undefined) {
      continue
    }
    const shown = read.flatMap(({ account: of, folder }) => {
      const found = of === account ? listed.find((each) => isSameFolder(each.path, folder)) : undefined
      return found === undefined ? [] : [found]
    })
    const shared = shown.filter((each) => inAllMail(listed, each))
    const allMail = shared.find((each) => each.role === 'all')
    const counted = shared.length > 1 && allMail === undefined ? once(account, shared.map((each) => each.path)) : undefined
    let own = 0
    for (const folder of shown) {
      const overlapping = shared.length > 1 && shared.includes(folder)
      own += overlapping && (allMail !== undefined || typeof counted === 'number') ? 0 : folder.unread
    }
    own += allMail !== undefined ? allMail.unread : typeof counted === 'number' ? counted : 0
    unread = (unread ?? 0) + own
  }
  return unread
}

/**
 * The folder a view's actions are taken from, which a Gmail row (listed from All Mail's) is acted
 * on in: INBOX for *All inboxes*, none when it takes in subfolders; a search's `in:` (INBOX by default, none over every folder); its
 * folders' path when they all share it; else none, as for a view by role (each account's folder its own; Gmail's
 * archive is All Mail itself). A row naming its own (`listed_folder`) is acted on there whatever this says.
 */
export function viewFolder(view: ShownView | undefined, withSubfolders = false): string | undefined {
  if (view === undefined || isRoleView(view)) {
    return undefined
  }
  if (view === ALL_INBOXES) {
    return withSubfolders ? undefined : 'INBOX'
  }
  if (view.sources !== null) {
    const [first, ...rest] = view.sources
    return first !== undefined && rest.every((source) => isSameFolder(source.folder, first.folder)) ? first.folder : undefined
  }
  const parsed = view.query === null ? null : parseSearch(view.query)
  if (!parsed?.ok) {
    return undefined
  }
  const folder = parsed.parsed.folder ?? 'INBOX'
  return folder === '*' ? undefined : folder
}

/**
 * The folders a view's live interest holds (`VIEWED_FOLDERS` at most, in the view's order): those
 * its `scopes` name, but INBOX, which the worker always watches, and every folder (`*`).
 */
export function viewInterest(scopes: readonly IndexScope[], most: number): { account: AccountId; folder: string }[] {
  const out = new Map<string, { account: AccountId; folder: string }>()
  for (const scope of scopes) {
    if (scope.folder === '*' || scope.folder.toUpperCase() === 'INBOX') {
      continue
    }
    for (const account of scope.accounts) {
      out.set(JSON.stringify([account, scope.folder]), { account, folder: scope.folder })
    }
  }
  return [...out.values()].slice(0, most)
}

/**
 * What a view reads, as scopes live events are matched against: each folder (with its
 * subfolders, of a view keeping them), or the search's
 * folder (INBOX by default) of its account (every account by default); none for a search that no
 * longer reads. `listed`, for *All inboxes* with INBOX's subfolders: those of the folders listed;
 * `lists`, the folders listed, whose delimiter splits a search's subfolders and which name the
 * folder of each role (a view by role: those of the accounts listed so far).
 */
export function viewScopes(
  view: ShownView,
  accounts: readonly Account[],
  listed: Listed | null = null,
  lists: Listed | null = listed,
): IndexScope[] {
  const ids = accounts.map((account) => account.id)
  const scope = (scoped: readonly AccountId[], folder: string): IndexScope => ({
    accounts: scoped,
    folder,
    subfolders: false,
    delimiter: null,
  })
  const read = viewFolders(view, ids, isRoleView(view) ? lists : listed)
  const delimiter = (id: AccountId): string | null => lists?.(id)?.find((each) => each.delimiter !== null)?.delimiter ?? null
  if (read !== null) {
    // A view keeping its folders' subfolders (with a search) reads them too.
    const deep = !isBuiltInView(view) && view.subfolders
    return read.map(({ account, folder }) =>
      deep && folder !== '*' ? { ...scope([account], folder), subfolders: true, delimiter: delimiter(account) } : scope([account], folder),
    )
  }
  if (isBuiltInView(view) || view.query === null) {
    return []
  }
  const parsed = parseSearch(view.query)
  if (!parsed.ok) {
    return []
  }
  const { account, folder } = parsed.parsed
  const named = account === undefined ? { ok: true as const, account: '*' } : namedAccount([...accounts], account)
  if (!named.ok) {
    return []
  }
  const searched = named.account === '*' ? ids : ids.filter((id) => String(id) === named.account)
  if (!view.subfolders) {
    return [scope(searched, folder ?? 'INBOX')]
  }
  // With its subfolders, split on each account's own delimiter.
  return searched.map((id) => ({
    ...scope([id], folder ?? 'INBOX'),
    subfolders: true,
    delimiter: delimiter(id),
  }))
}

/** Whether `sources` names the folder `folder` of `account`. */
export function namesFolder(sources: readonly ViewSource[], account: AccountId, folder: string): boolean {
  return sources.some((source) => source.account_id === account && isSameFolder(source.folder, folder))
}
