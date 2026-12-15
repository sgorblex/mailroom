import { useCallback } from 'react'
import { useQuery, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query'

import { listRuleSets, type RuleSetAccount, type RuleSetListed } from '@/api/filters.ts'
import { listMutedThreads, type MutedThread } from '@/api/mail.ts'
import { listSuggestions, type Suggestion } from '@/api/suggestions.ts'

/** The keys the Filters screen's lists are cached under, shared with the palette and the preload. */
const RULE_SETS_KEY = ['ruleSets'] as const
const MUTED_KEY = ['mutedThreads'] as const
const SUGGESTIONS_KEY = ['filterSuggestions'] as const

/**
 * Kept for the page's life rather than dropped five minutes after their screen goes, so that what
 * the preload fetched is still there when the screen opens; the screens read them again on mount.
 */
const KEPT = { gcTime: Infinity } as const

export function ruleSetsKey(owner: RuleSetAccount): QueryKey {
  return [...RULE_SETS_KEY, owner]
}

/** `owner`'s rule sets, each with its filters in brief: read from the app's tables alone. */
export function ruleSetsQuery(owner: RuleSetAccount): {
  queryKey: QueryKey
  queryFn: (context: { signal: AbortSignal }) => Promise<RuleSetListed[]>
  gcTime: number
} {
  return { queryKey: ruleSetsKey(owner), queryFn: ({ signal }) => listRuleSets(owner, signal), ...KEPT }
}

/** The user's muted conversations: read from the app's tables alone. */
export const mutedQuery = {
  queryKey: MUTED_KEY,
  queryFn: ({ signal }: { signal: AbortSignal }): Promise<MutedThread[]> => listMutedThreads(signal),
  ...KEPT,
}

/** The user's open filter suggestions: the Filters page's and the navigation's count. */
export const suggestionsQuery = {
  queryKey: SUGGESTIONS_KEY,
  queryFn: ({ signal }: { signal: AbortSignal }): Promise<Suggestion[]> => listSuggestions(signal),
  ...KEPT,
}

/** How many suggestions are open, for the navigation: 0 while not known or where `enabled` is not. */
export function useSuggestionCount(enabled: boolean): number {
  return useQuery({ ...suggestionsQuery, enabled }).data?.length ?? 0
}

/** Marks every cached list of rule sets stale, read again where shown: one changed elsewhere. */
export function useRuleSetsChanged(): () => void {
  const queryClient = useQueryClient()
  return useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: RULE_SETS_KEY })
  }, [queryClient])
}

/** Marks the cached muted conversations stale: a conversation was muted or unmuted elsewhere. */
export function useMutedChanged(): () => void {
  const queryClient = useQueryClient()
  return useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: MUTED_KEY })
  }, [queryClient])
}

/** Marks the cached suggestions stale in `queryClient`: one was accepted, dismissed or made. */
export function suggestionsChangedIn(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: SUGGESTIONS_KEY })
}

/** `suggestionsChangedIn` the app's cache. */
export function useSuggestionsChanged(): () => void {
  const queryClient = useQueryClient()
  return useCallback(() => {
    suggestionsChangedIn(queryClient)
  }, [queryClient])
}
