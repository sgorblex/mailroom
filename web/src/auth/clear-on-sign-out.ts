import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { useAuth } from './auth-context.ts'
import { forgetPreloaded } from './preload-screens.ts'

/**
 * What one user read is dropped from the cache once they are no longer signed in, and the preload
 * runs again at the next sign-in.
 */
export function ClearOnSignOut(): null {
  const { status } = useAuth()
  const queryClient = useQueryClient()
  useEffect(() => {
    if (status !== 'signed-in') {
      queryClient.clear()
      forgetPreloaded()
    }
  }, [status, queryClient])
  return null
}
