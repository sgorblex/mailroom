import { useEffect, useState } from 'react'

import { fetchVersion, type BuildVersion } from '@/api/health.ts'

/** The server's build as the API says it, or null until (or unless) it answers. */
export function useServerVersion(): BuildVersion | null {
  const [version, setVersion] = useState<BuildVersion | null>(null)
  useEffect(() => {
    const abort = new AbortController()
    fetchVersion(abort.signal).then(setVersion, () => undefined)
    return () => {
      abort.abort()
    }
  }, [])
  return version
}
