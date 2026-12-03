import { useEffect } from 'react'

import { fetchVersion } from '@/api/health.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { bannerEnv } from '@/lib/deploy-env.ts'

import { refreshSubscription } from './push.ts'
import { listenToServiceWorker, registerServiceWorker } from './service-worker.ts'

/**
 * Registers the service worker once the API has said which environment this is (staging's
 * notifications carry staging's icon), and answers it while the app is open; with a user signed
 * in, keeps this browser's push subscription on the instance's key for the user who turned push
 * on here, and drops one they did not. Any failure leaves the app as
 * it is: the pages notify by themselves.
 */
export function ServiceWorkerSync({ navigate }: { navigate: (url: string) => void }): null {
  const auth = useAuth()
  const user = auth.status === 'signed-in' ? auth.user.username : null

  useEffect(() => listenToServiceWorker(navigate), [navigate])

  useEffect(() => {
    const abort = new AbortController()
    fetchVersion(abort.signal).then(
      (version) => {
        void registerServiceWorker(bannerEnv(version.deploy_env) !== null)
      },
      () => undefined,
    )
    return () => {
      abort.abort()
    }
  }, [])

  useEffect(() => {
    if (user !== null) {
      refreshSubscription(user).catch(() => undefined)
    }
  }, [user])

  return null
}
