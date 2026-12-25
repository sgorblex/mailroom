import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'

import { sayDeviceTimeZone } from '@/api/auth.ts'
import { useConnection } from '@/lib/connection.ts'
import { useTimeZone } from '@/lib/time-zone.ts'

import { useAuth } from './auth-context.ts'

/** How often a device the user comes back to says its zone again, unchanged. */
export const SAY_EVERY_MS = 5 * 60_000

/**
 * Tells the API the zone this device is in: once signed in, when it changes, and as the user comes
 * back to the app, which makes this device the one whose zone agents get. What was read in another
 * zone (a search's days, an event's floating time) is then read again.
 */
export function DeviceZoneSync(): null {
  const auth = useAuth()
  const username = auth.status === 'signed-in' ? auth.user.username : null
  const online = useConnection() === 'online'
  const timeZone = useTimeZone()
  const queryClient = useQueryClient()
  const said = useRef<{ zone: string; at: number } | null>(null)

  useEffect(() => {
    if (username === null) {
      said.current = null
      return
    }
    if (!online) {
      return
    }
    const say = (): void => {
      const last = said.current
      if (document.visibilityState !== 'visible' || (last?.zone === timeZone && Date.now() - last.at < SAY_EVERY_MS)) {
        return
      }
      const saying = { zone: timeZone, at: Date.now() }
      said.current = saying
      sayDeviceTimeZone(timeZone).then(
        (changed) => {
          if (changed) {
            void queryClient.invalidateQueries()
          }
        },
        () => {
          // Said again once the server is reached, or the user comes back.
          if (said.current === saying) {
            said.current = null
          }
        },
      )
    }
    say()
    window.addEventListener('focus', say)
    document.addEventListener('visibilitychange', say)
    return () => {
      window.removeEventListener('focus', say)
      document.removeEventListener('visibilitychange', say)
    }
  }, [username, online, timeZone, queryClient])
  return null
}
