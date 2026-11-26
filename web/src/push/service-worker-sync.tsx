import { useEffect, useState } from 'react'

import { fetchVersion } from '@/api/health.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { bannerEnv } from '@/lib/deploy-env.ts'

import { dropSubscriptionHere, refreshSubscription, resubscribeIfWanted } from './push.ts'
import { listenToServiceWorker, registerServiceWorker } from './service-worker.ts'

/**
 * Registers the service worker once the API has said which environment this is (staging's
 * notifications carry staging's icon), and answers it while the app is open; with a user signed
 * in, keeps this browser's push subscription on the instance's key for the user who turned push
 * on here (dropping another's), and subscribes it again, without a prompt, for a user who had
 * turned push on here and signs in again after this browser dropped it (`resubscribeIfWanted`);
 * signed out, drops it (`dropSubscriptionHere`). Any failure leaves the app as it is: the pages
 * notify by themselves.
 */
export function ServiceWorkerSync({ navigate }: { navigate: (url: string) => void }): null {
  const auth = useAuth()
  const user = auth.status === 'signed-in' ? auth.user.username : null

  // Settles once the registration was tried (or could not be), so a sign-in subscribes after it.
  const [registered] = useState(settler)

  useEffect(() => listenToServiceWorker(navigate), [navigate])

  useEffect(() => {
    const abort = new AbortController()
    fetchVersion(abort.signal)
      .then((version) => registerServiceWorker(bannerEnv(version.deploy_env) !== null))
      .catch(() => undefined)
      .finally(() => {
        if (!abort.signal.aborted) {
          registered.settle()
        }
      })
    return () => {
      abort.abort()
    }
  }, [registered])

  const signedOut = auth.status === 'signed-out'
  useEffect(() => {
    if (signedOut) {
      // The session ended (expired, signed out elsewhere): its device went with it, and so does
      // this browser's subscription, which the user's next sign-in brings back.
      void registered.promise.then(() => dropSubscriptionHere())
    }
  }, [signedOut, registered])

  useEffect(() => {
    if (user === null) {
      return
    }
    void registered.promise
      .then(() => refreshSubscription(user))
      .then(() => resubscribeIfWanted(user))
      .catch(() => undefined)
  }, [user, registered])

  return null
}

function settler(): { promise: Promise<void>; settle: () => void } {
  let settle = (): void => undefined
  const promise = new Promise<void>((resolve) => {
    settle = resolve
  })
  return { promise, settle }
}
