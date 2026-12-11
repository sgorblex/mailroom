import { useCallback } from 'react'
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'

import { listAccounts, type Account } from '@/api/accounts.ts'
import { KEYWORDS_KEY } from '@/accounts/keywords.ts'
import { ACCOUNTS_KEY, QUICK_VIEWS_KEY, VIEWS_KEY } from '@/mail/queries.ts'

/** The user's accounts, read again whenever a screen showing them opens (`always`) or as cached. */
export function useAccounts(refetchOnMount: boolean | 'always' = true): UseQueryResult<Account[]> {
  return useQuery({ queryKey: ACCOUNTS_KEY, queryFn: ({ signal }) => listAccounts(signal), refetchOnMount })
}

/** After an account is added, changed or removed: what depends on the accounts is read again. */
export function useAccountsChanged(): () => void {
  const queryClient = useQueryClient()
  return useCallback(() => {
    // An answer of the server an account had before: not known again, rather than shown meanwhile.
    void queryClient.resetQueries({ queryKey: KEYWORDS_KEY })
    // A removed account's folders leave the views and the quick views, and its searches go.
    void queryClient.invalidateQueries({ queryKey: VIEWS_KEY })
    void queryClient.invalidateQueries({ queryKey: QUICK_VIEWS_KEY })
    void queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY })
  }, [queryClient])
}
