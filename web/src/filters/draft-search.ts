import type { AccountId } from '@/api/accounts.ts'
import type { SearchQuery } from '@/api/mail.ts'
import { accountId, positiveId, searchQuery, text } from '@/mail/route-search.ts'

/**
 * What `/filters/new` drafts a filter from, kept in the URL as the mail screen keeps its own: a
 * message (its ref and account), a search, or a filter suggestion (its id). Kept out of the screen's chunk: the router validates
 * it before the screen loads.
 */
export interface FilterDraftSearch {
  account?: AccountId
  message?: string
  q?: SearchQuery
  suggestion?: number
}

export function validateFilterDraftSearch(raw: Record<string, unknown>): FilterDraftSearch {
  const search: FilterDraftSearch = {}
  const account = accountId(raw['account'])
  const message = text(raw['message'])
  const q = searchQuery(raw['q'])
  const suggestion = positiveId(raw['suggestion'])
  if (account !== undefined) {
    search.account = account
  }
  if (message !== undefined) {
    search.message = message
  }
  if (q !== undefined) {
    search.q = q
  }
  if (suggestion !== undefined) {
    search.suggestion = suggestion
  }
  return search
}
