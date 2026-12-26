import { useEffect, useState } from 'react'

import { getPushStatus } from '@/api/push.ts'
import { readDevicePref, writeDevicePref } from '@/lib/device-prefs.ts'
import { currentSubscription, needsHomeScreen, onPushChange, pushSupported } from '@/push/push.ts'
import { serviceWorkerRegistration } from '@/push/service-worker.ts'

/** Set once this browser's user answered the push card. */
const PREF = 'pushCardAnswered'

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean'

export function pushCardAnswered(): void {
  writeDevicePref(PREF, true)
}

/** Whether to suggest push here: it can be turned on, and nobody was asked before, by the card or by
 * the browser (a permission granted or blocked is an answer given in the settings). */
async function pushOffered(signal: AbortSignal): Promise<boolean> {
  if (
    readDevicePref(PREF, false, isBoolean) ||
    needsHomeScreen() ||
    !pushSupported() ||
    Notification.permission !== 'default' ||
    (await serviceWorkerRegistration()) === null ||
    (await currentSubscription()) !== null
  ) {
    return false
  }
  return (await getPushStatus(signal)).available
}

/** `pushOffered`, looked up once `ready`; false until then, when it cannot be told, and once push is
 * turned on here (in the settings, say). */
export function usePushOffer(ready: boolean): boolean {
  const [offered, setOffered] = useState(false)
  useEffect(() => {
    if (!ready) {
      return
    }
    const abort = new AbortController()
    const stopListening = onPushChange(() => {
      abort.abort()
      setOffered(false)
    })
    pushOffered(abort.signal).then(
      (found) => {
        if (!abort.signal.aborted) {
          setOffered(found)
        }
      },
      () => undefined,
    )
    return () => {
      stopListening()
      abort.abort()
    }
  }, [ready])
  return offered
}
