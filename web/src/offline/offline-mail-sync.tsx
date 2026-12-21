import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { useAuth } from '@/auth/auth-context.ts'
import { keptRefreshed, useConnection, useServerReached, useStaleKept } from '@/lib/connection.ts'
import { useDark } from '@/theme/use-dark.ts'

import { followSignedIn, followWorker, SEEN_EVERY_MS, useOfflineConfig } from './offline-mail.ts'
import { runSync, stopSync, SYNC_CHECK_MS } from './sync-runner.ts'

/**
 * Keeps the mail kept on this device in step with who is signed in (`followSignedIn`), and syncs
 * it while the app is open, whenever a sync is due (`syncDue`): looked at once the server first
 * answers, when the connection comes back, when Offline mail is turned on or its folders change,
 * and every `SYNC_CHECK_MS`. So an app opened again soon after a sync opens without one. Offline, signed out
 * or turned off, the sync running stops. The app opens on what was kept (`KEPT_FIRST_HEADER`):
 * once the server answers, what it showed of that is read again.
 */
export function OfflineMailSync(): null {
  const auth = useAuth()
  const connection = useConnection()
  const reached = useServerReached()
  const staleKept = useStaleKept()
  const queryClient = useQueryClient()
  const config = useOfflineConfig()
  const dark = useDark()
  const user = auth.status === 'signed-in' ? auth.user : null
  const username = user?.username ?? null
  const signedOut = auth.status === 'signed-out'

  useEffect(
    () =>
      followWorker((changed) => {
        // Actions done offline reached the server: what the screens show is read again from it.
        if (changed.sent > 0) {
          void queryClient.invalidateQueries()
        }
      }),
    [queryClient],
  )

  useEffect(() => {
    if (staleKept) {
      keptRefreshed()
      void queryClient.invalidateQueries()
    }
  }, [staleKept, queryClient])

  useEffect(() => {
    if (!signedOut && username === null) {
      return
    }
    const follow = (): void => {
      void followSignedIn(username, connection === 'online').catch(() => undefined)
    }
    follow()
    // A page left open notes it too: `followSignedIn` writes at most every `SEEN_EVERY_MS`.
    const every = setInterval(follow, SEEN_EVERY_MS)
    return () => {
      clearInterval(every)
    }
  }, [signedOut, username, connection])

  const kept = username !== null && config?.user === username ? config : null
  const on = kept !== null
  const folders = kept === null ? null : JSON.stringify(kept.folders)
  const grouped = user?.conversations ?? false
  const included = user?.inbox_subfolders ?? false
  useEffect(() => {
    // Not before the server first answers: the sync must read the server's mail, not what was kept.
    if (!on || !reached || connection !== 'online') {
      stopSync()
      return
    }
    const sync = (): void => {
      void runSync({ grouped, included, dark }, { whenDue: true })
    }
    sync()
    const timer = setInterval(sync, SYNC_CHECK_MS)
    return () => {
      clearInterval(timer)
      // A sync of other folders or choices starts over with them.
      stopSync()
    }
  }, [on, reached, connection, folders, grouped, included, dark])

  return null
}
