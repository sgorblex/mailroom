import { createContext, useCallback, useContext } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import type { Account, AccountId } from '@/api/accounts.ts'

import { cannotKeepHandled, readHandled, type HandledMark } from './handled.ts'
import { accountKeywords, keywordsQuery } from './keywords.ts'

/** The user's accounts as the screen loaded them, to name an account by its id; `null` until they are. */
export const AccountsContext = createContext<readonly Account[] | null>(null)

/** How the web names an account: its display name and colour. */
export type AccountLabel = Pick<Account, 'display_name' | 'colour'>

/**
 * Names an account by its id, from the accounts the screen loaded. An id none of them has (a rule
 * set or an audit record of an account that is gone) is a removed account, never shown as the id;
 * before the accounts are loaded, it has no name yet.
 */
export function useAccountLabel(): (id: AccountId) => AccountLabel {
  const accounts = useContext(AccountsContext)
  const { t } = useTranslation()
  return useCallback(
    (id: AccountId) => {
      if (accounts === null) {
        return { display_name: '', colour: null }
      }
      const account = accounts.find((each) => each.id === id)
      return account ?? { display_name: t('accounts.unknown'), colour: null }
    },
    [accounts, t],
  )
}

/** How many accounts the user has: with one, its name tells nothing. None until they are loaded. */
export function useAccountsCount(): number {
  return useContext(AccountsContext)?.length ?? 0
}

/** An account's name by its id, for text: a string, an option, an aria label. */
export function useAccountName(): (id: AccountId) => string {
  const label = useAccountLabel()
  return useCallback((id: AccountId) => label(id).display_name, [label])
}

/** What an account keeps the Handled mark as, by its id; the star for one not loaded. */
export function useAccountHandled(): (id: AccountId) => HandledMark {
  const accounts = useContext(AccountsContext)
  return useCallback((id: AccountId) => readHandled(accounts?.find((each) => each.id === id)?.handled), [accounts])
}

/** Whether an account's server is known not to keep its Handled mark (`cannotKeepHandled`). */
export function useCannotKeepHandled(): (id: AccountId) => boolean {
  const accounts = useContext(AccountsContext)
  const keywordsOf = useAccountKeywords()
  return useCallback(
    (id: AccountId) => cannotKeepHandled(accounts?.find((each) => each.id === id), keywordsOf(id)),
    [accounts, keywordsOf],
  )
}

/**
 * Whether an account's server keeps keywords; `null` when not known, as until the servers have
 * answered: asked apart from the accounts, which never wait on it.
 */
export function useAccountKeywords(): (id: AccountId) => boolean | null {
  const known = useQuery(keywordsQuery()).data
  return useCallback((id: AccountId) => accountKeywords(known, id), [known])
}
