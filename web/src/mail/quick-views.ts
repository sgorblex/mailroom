import type { QueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'

import type { AccountId } from '@/api/accounts.ts'
import { ApiRequestError } from '@/api/http.ts'
import type { SavedView, SearchQuery, ViewKey } from '@/api/mail.ts'
import { MAX_QUICK_VIEW_PLACES, type Place, type QuickView } from '@/api/quick-views.ts'

import { mailErrorMessage } from './messages.ts'
import { QUICK_VIEWS_KEY } from './queries.ts'
import type { QuickChoice } from './route-search.ts'
import { asksText, flagValues, parseSearch, type SearchNode } from './search-syntax.ts'
import { isSameFolder } from './triage-context.ts'
import { builtInViewName, viewOf } from './views.ts'

export function isSamePlace(a: Place, b: Place): boolean {
  if ('view' in a || 'view' in b) {
    return 'view' in a && 'view' in b && a.view === b.view
  }
  return a.account === b.account && isSameFolder(a.folder, b.folder)
}

/**
 * The list whose quick views and default are offered: the view shown (`view`), else the folder, or
 * the folder or view a search is in; `null` for folders picked, every account or every folder.
 */
export function quickPlace(accountId: AccountId, folder: string, q: SearchQuery | undefined, view: ViewKey | undefined): Place | null {
  if (view !== undefined) {
    return { view }
  }
  if (q === undefined) {
    return { account: accountId, folder }
  }
  if (q.sources !== undefined) {
    return null
  }
  if (q.view !== undefined) {
    return { view: q.view }
  }
  const searched = q.folder ?? 'INBOX'
  if (q.account === undefined || q.account === '*' || searched === '*') {
    return null
  }
  return { account: Number(q.account), folder: searched }
}

/** The quick views offered above `place` (`null`: a search with no one list), in their order. */
export function offeredIn(quickViews: readonly QuickView[] | undefined, place: Place | null): QuickView[] {
  return (quickViews ?? []).filter(({ places }) => places === null || (place !== null && places.some((each) => isSamePlace(each, place))))
}

/** The quick view `place` opens with; `undefined` when it opens whole. */
export function defaultOf(quickViews: readonly QuickView[] | undefined, place: Place | null): QuickView | undefined {
  return place === null ? undefined : quickViews?.find(({ default_in: lists }) => lists.some((each) => isSamePlace(each, place)))
}

/**
 * The quick view `place`'s list reads with: the one chosen (`choice`, the URL's) if it is offered
 * there, else the list's default; `null` shows it whole, *All* chosen or no default.
 */
export function shownQuickView(quickViews: readonly QuickView[] | undefined, place: Place | null, choice: QuickChoice | undefined): QuickView | null {
  if (choice === 'all') {
    return null
  }
  const chosen = choice === undefined ? undefined : offeredIn(quickViews, place).find((each) => each.id === choice)
  return chosen ?? defaultOf(quickViews, place) ?? null
}

/** A list's source (`source`) read with `quickView`, another once its filter or order is changed. */
export function quickSource(source: string, quickView: QuickView | null): string {
  return quickView === null ? source : `${source}:quick=${String(quickView.id)}:${quickView.order}:${quickView.query ?? ''}`
}

/** `place` in words: its view's name, or its folder and account ("INBOX (Work)"). */
export function placeName(t: TFunction, place: Place, saved: readonly SavedView[] | undefined, accountName: (id: AccountId) => string): string {
  if ('view' in place) {
    const view = viewOf(place.view, saved)
    return view === undefined ? t('quickViews.goneView') : typeof view === 'string' ? builtInViewName(t, view) : view.name
  }
  const folder = isSameFolder(place.folder, 'INBOX') ? t('roles.inbox') : place.folder
  return t('quickViews.folderPlace', { folder, account: accountName(place.account) })
}

/** The criteria `filterLabel` names in words, each `[key, negated]`; `null` past what it can say. */
function flagTerms(node: SearchNode, negated = false): [string, boolean][] | null {
  if ('and' in node) {
    if (negated) {
      return null
    }
    const inner = node.and.map((each) => flagTerms(each))
    return inner.some((each) => each === null) ? null : inner.flatMap((each) => each ?? [])
  }
  if ('not' in node) {
    return flagTerms(node.not, !negated)
  }
  if ('or' in node) {
    return null
  }
  const entries = Object.entries(node)
  const [entry] = entries
  if (entries.length !== 1 || entry === undefined || typeof entry[1] !== 'boolean') {
    return null
  }
  const [field, value] = entry
  return [[field === 'unread' && !value ? 'read' : field, field === 'unread' ? negated : negated !== !value]]
}

/** The filter `line` in words where it only asks flags ("Not handled", "Unread, starred"); the line itself otherwise. */
export function filterLabel(t: TFunction, line: string): string {
  const read = parseSearch(line)
  if (!read.ok) {
    return line
  }
  const { where, ...fields } = read.parsed
  const nodes: SearchNode[] = Object.entries(fields).map(([field, value]) => ({ [field]: value }))
  if (where !== undefined) {
    nodes.push(where)
  }
  const said = flagTerms({ and: nodes })
  const known = ['unread', 'read', 'flagged', 'handled', 'has_attachment']
  if (said === null || said.length === 0 || said.some(([key]) => !known.includes(key))) {
    return line
  }
  return said.map(([key, negated]) => t(`quickViews.terms.${negated ? 'not' : 'is'}.${key}`)).join(', ')
}

/** What is wrong with `line` as a quick view's filter, in the reader's language; `null` when it can be one, or is empty (no filter). */
export function filterProblem(t: TFunction, line: string): string | null {
  return line.trim() === '' ? null : criteriaProblem(t, line, { scope: t('quickViews.errors.scope'), text: t('quickViews.errors.text') })
}

/**
 * What is wrong with `line` as the criteria of a list whose folders are given (a quick view's filter, the
 * search a view of folders keeps), in the reader's language: its syntax, else `words.scope` for an
 * `in:` or `account:`, `words.text` for words the index cannot search; `null` when it can be.
 */
export function criteriaProblem(t: TFunction, line: string, words: { scope: string; text: string }): string | null {
  const read = parseSearch(line)
  if (!read.ok) {
    return t(`search.errors.${read.code}`, { key: read.key, options: flagValues(read.key ?? '').join(', ') })
  }
  const { parsed } = read
  if (parsed.folder !== undefined || parsed.account !== undefined) {
    return words.scope
  }
  if (parsed.text !== undefined || asksText(parsed.where)) {
    return words.text
  }
  return null
}

/**
 * Reads the quick views again when `error` says the one a list was read with is gone or has another
 * filter (deleted or edited on another device): the list then shows its default, or reads anew.
 * Whether it says so.
 */
export function noteQuickViewError(queryClient: QueryClient, error: unknown): boolean {
  const stale = error instanceof ApiRequestError && (error.code === 'quick_view_not_found' || error.code === 'quick_view_changed')
  if (stale) {
    void queryClient.invalidateQueries({ queryKey: QUICK_VIEWS_KEY })
  }
  return stale
}

/** A refused change to a quick view, in the reader's language. */
export function quickViewError(t: TFunction, error: unknown): string {
  if (error instanceof ApiRequestError) {
    switch (error.code) {
      case 'quick_view_name_taken':
        return t('quickViews.errors.nameTaken')
      case 'too_many_places':
        return t('quickViews.errors.tooManyPlaces', { count: MAX_QUICK_VIEW_PLACES })
      case 'too_many_quick_views':
        return t('quickViews.errors.tooMany')
      case 'quick_view_not_found':
        return t('quickViews.errors.gone')
      case 'invalid_argument':
        return t('quickViews.errors.refused')
      case 'view_not_found':
        return t('views.notFound')
    }
  }
  return mailErrorMessage(t, error, t('quickViews.errors.failed'))
}
