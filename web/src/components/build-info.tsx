import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import type { BuildVersion } from '@/api/health.ts'
import { PAGE_SHA, pageOutdated, shortSha } from '@/lib/build-version.ts'
import { useServerVersion } from '@/lib/use-server-version.ts'
import { reloadToNewest } from '@/push/app-update.ts'

/** Says the page open is an older build than the server's, with a reload; nothing otherwise. */
export function OutdatedPage({ server, className }: { server: BuildVersion; className?: string }): ReactElement | null {
  const { t } = useTranslation()
  const [reloading, setReloading] = useState(false)
  if (!pageOutdated(server.git_sha, PAGE_SHA)) return null
  return (
    <span className={className}>
      {t('build.outdated')}{' '}
      <button
        type="button"
        className="rounded-sm underline outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:opacity-60"
        aria-disabled={reloading}
        onClick={() => {
          if (!reloading) {
            setReloading(true)
            void reloadToNewest()
          }
        }}
      >
        {t('build.reload')}
      </button>
    </span>
  )
}

/** The running version and commit, for the foot of the settings. */
export function BuildInfo(): ReactElement | null {
  const { t } = useTranslation()
  const server = useServerVersion()
  if (server === null) return null
  return (
    <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
      <span>
        {server.git_sha === ''
          ? t('build.version', { version: server.version })
          : t('build.versionAndCommit', { version: server.version, sha: shortSha(server.git_sha) })}
      </span>
      <OutdatedPage server={server} />
    </p>
  )
}
