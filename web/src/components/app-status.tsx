import { useEffect, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { useTimeZone } from '@/auth/auth-context.ts'
import { useConnection } from '@/lib/connection.ts'
import { formatDateTime } from '@/lib/format.ts'
import { heightVariable } from '@/lib/height-variable.ts'
import { useOfflineConfig } from '@/offline/offline-mail.ts'
import { reloadWhenReplaced, useWaitingUpdate } from '@/push/app-update.ts'

// Measured, as the deploy banner is: under it, over the app's header.
const measure = heightVariable('--app-status')

/**
 * The lines under the deploy banner (`docs/requirements/offline.md`): *Offline* while Mailroom
 * cannot be reached, with when the mail kept on this device was last synced, and *A new version
 * of Mailroom is ready* with *Reload* once one is installed and waiting for this page. Its height
 * is `--app-status` (0 without it), which the app's header sticks under. Also loads the page
 * again when another page let a new version take over.
 */
export function AppStatus(): ReactElement | null {
  const { t, i18n } = useTranslation()
  const connection = useConnection()
  const config = useOfflineConfig()
  const timeZone = useTimeZone()
  const syncedAt = config?.syncedAt ?? null
  const update = useWaitingUpdate()

  useEffect(() => reloadWhenReplaced(), [])

  if (connection === 'online' && update === null) {
    return null
  }
  return (
    <div ref={measure} className="sticky top-(--deploy-banner) z-40 flex flex-col text-sm">
      {connection === 'offline' && (
        <p role="status" className="bg-muted px-3 py-1 text-center text-muted-foreground">
          {syncedAt === null
            ? t('appStatus.offline')
            : t('appStatus.offlineSynced', { time: formatDateTime(i18n.language, new Date(syncedAt).toISOString(), timeZone) })}
        </p>
      )}
      {update !== null && (
        <p role="status" className="bg-primary px-3 py-1 text-center text-primary-foreground">
          {t('appStatus.updateReady')}{' '}
          <button
            type="button"
            className="rounded-sm font-medium underline outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={update.reload}
          >
            {t('build.reload')}
          </button>
        </p>
      )}
    </div>
  )
}
