import { createContext, useContext } from 'react'

import { useAccountLabel, useAccountsCount, type AccountLabel } from '@/accounts/accounts-context.ts'
import type { AccountId } from '@/api/accounts.ts'

/**
 * The account the mail screen already names beside an open message: the folder pane's, the Mail
 * header's or the search scope's above the list. `null` when nothing does (the message has a phone's screen, or
 * the list shows a view or a search, of any account), and the message names its own.
 */
export const AccountOnScreen = createContext<AccountId | null>(null)

/** The account to name on a message of `id`: none to a user of a single one, nor where the screen names it already. */
export function useAccountToName(id: AccountId): AccountLabel | null {
  const label = useAccountLabel()
  const several = useAccountsCount() > 1
  const onScreen = useContext(AccountOnScreen)
  return several && onScreen !== id ? label(id) : null
}
