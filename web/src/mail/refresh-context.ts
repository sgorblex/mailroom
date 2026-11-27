import { createContext, useContext } from 'react'

export interface Refresh {
  /** The list shown is being refreshed. */
  busy: boolean
  /** How many refreshes have read the list again: one more as each, its sync done, reads it. */
  refreshes: number
  /** Syncs what the list shows, then reads it again; nothing while one is under way. */
  refresh: () => void
}

export const RefreshContext = createContext<Refresh>({ busy: false, refreshes: 0, refresh: () => undefined })

export function useRefresh(): Refresh {
  return useContext(RefreshContext)
}
