import type { TFunction } from 'i18next'

import type { AccountId } from '@/api/accounts.ts'
import type { DefaultFilter, SearchQuery, ViewKey } from '@/api/mail.ts'

import { asksText, flagValues, parseSearch, type SearchNode } from './search-syntax.ts'
import { isSameFolder } from './triage-context.ts'

/** A folder of an account, or a saved view, which a default filter is kept for. */
export type FilterTarget = { account: AccountId; folder: string } | { view: number }

/** The default filter kept for `target` among `filters`. */
export function filterOf(filters: readonly DefaultFilter[] | undefined, target: FilterTarget | null): DefaultFilter | undefined {
  if (target === null || filters === undefined) {
    return undefined
  }
  if ('view' in target) {
    return filters.find((each) => each.view_id === target.view)
  }
  return filters.find((each) => each.account_id === target.account && each.folder !== null && isSameFolder(each.folder, target.folder))
}

/**
 * Whose default filter a list reads with: the saved view shown (`view`), else the folder, or the
 * folder or saved view a search is in; `null` for a built-in view, folders picked, every account or every folder.
 */
export function filterTarget(accountId: AccountId, folder: string, q: SearchQuery | undefined, view: ViewKey | undefined): FilterTarget | null {
  if (view !== undefined) {
    return typeof view === 'number' ? { view } : null
  }
  if (q === undefined) {
    return { account: accountId, folder }
  }
  if (q.sources !== undefined) {
    return null
  }
  if (q.view !== undefined) {
    return typeof q.view === 'number' ? { view: q.view } : null
  }
  const searched = q.folder ?? 'INBOX'
  if (q.account === undefined || q.account === '*' || searched === '*') {
    return null
  }
  return { account: Number(q.account), folder: searched }
}

/** The default filter `target`'s list reads with among `filters`: `null` for none, or one set aside for this visit (`unfiltered`). */
export function listFilter(filters: readonly DefaultFilter[] | undefined, target: FilterTarget | null, unfiltered: true | undefined): string | null {
  return unfiltered === true ? null : (filterOf(filters, target)?.query ?? null)
}

/**
 * The default filter `target`'s list reads with among `filters` (`line`, `null` for none or one set
 * aside for this visit) and the one kept for it (`kept`).
 */
export function listFilters(
  filters: readonly DefaultFilter[] | undefined,
  target: FilterTarget | null,
  unfiltered: true | undefined,
): { line: string | null; kept: string | null } {
  return { line: listFilter(filters, target, unfiltered), kept: filterOf(filters, target)?.query ?? null }
}

/** A list's source (`source`) read under the default filter `line`; as it is without one. */
export function filtering(source: string, line: string | null): string {
  return line === null ? source : `${source}:filter=${line}`
}

/** The criteria the chip names in words, each `[key, negated]`; `null` past what it can say. */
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
  return said.map(([key, negated]) => t(`defaultFilter.terms.${negated ? 'not' : 'is'}.${key}`)).join(', ')
}

/** What is wrong with `line` as a default filter, in the reader's language; `null` when it can be one. */
export function filterProblem(t: TFunction, line: string): string | null {
  if (line.trim() === '') {
    return t('defaultFilter.errors.empty')
  }
  return criteriaProblem(t, line, { scope: t('defaultFilter.errors.scope'), text: t('defaultFilter.errors.text') })
}

/**
 * What is wrong with `line` as the criteria of a list whose folders are given (a default filter, the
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
