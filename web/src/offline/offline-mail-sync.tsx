import { useEffect } from 'react'

import { useAuth } from '@/auth/auth-context.ts'
import { useConnection } from '@/lib/connection.ts'

import { followSignedIn, followWorker, SEEN_EVERY_MS } from './offline-mail.ts'

/** Keeps the mail kept on this device in step with who is signed in (`followSignedIn`). */
export function OfflineMailSync(): null {
  const auth = useAuth()
  const connection = useConnection()
  const user = auth.status === 'signed-in' ? auth.user.username : null
  const signedOut = auth.status === 'signed-out'

  useEffect(() => followWorker(), [])

  useEffect(() => {
    if (!signedOut && user === null) {
      return
    }
    const follow = (): void => {
      void followSignedIn(user, connection === 'online').catch(() => undefined)
    }
    follow()
    // A page left open notes it too: `followSignedIn` writes at most every `SEEN_EVERY_MS`.
    const every = setInterval(follow, SEEN_EVERY_MS)
    return () => {
      clearInterval(every)
    }
  }, [signedOut, user, connection])

  return null
}
