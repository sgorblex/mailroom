import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { listAccounts, type Account } from '@/api/accounts.ts'
import { apiErrorMessage } from '@/api/http.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { useConnection } from '@/lib/connection.ts'
import { formatDateTime } from '@/lib/format.ts'
import { useTimeZone } from '@/lib/time-zone.ts'
import { folderOption } from '@/mail/folder-options.ts'
import { FolderSearch } from '@/mail/folder-search.tsx'
import { ACCOUNTS_KEY, foldersQuery, READ_ON_MOUNT } from '@/mail/queries.ts'
import { useOutbox } from '@/mail/outbox.ts'
import { isSameFolder } from '@/mail/triage-context.ts'
import { canKeep, type OfflineConfig } from '@/offline/config.ts'
import { changeConfig, turnOn, useOfflineConfig, wipeKeptMail } from '@/offline/offline-mail.ts'
import { runSync, useSyncState } from '@/offline/sync-runner.ts'
import { needsHomeScreen } from '@/push/push.ts'
import { serviceWorkerSupported } from '@/push/service-worker.ts'
import { EachAccount } from '@/settings/setting-parts.tsx'
import { EditorRow, ROW_BUTTON, SettingRow, SettingRows } from '@/settings/setting-row.tsx'
import { useDark } from '@/theme/use-dark.ts'

/**
 * *Offline mail* (`docs/requirements/offline.md`, *Offline reading*): this device keeps 30 days of
 * each account's INBOX and the folders picked here, for reading without a connection. Off until
 * turned on here, for this device alone; turned off, everything kept is deleted. Says how much the
 * browser holds for Mailroom, when it last synced, and whether the browser may clear it.
 */
export function OfflineMailSettings(): ReactElement {
  const { t } = useTranslation()
  const auth = useAuth()
  const config = useOfflineConfig()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const user = auth.status === 'signed-in' ? auth.user.username : null
  const usable = canKeep() && serviceWorkerSupported()
  const waiting = useOutbox().length

  async function toggle(on: boolean): Promise<void> {
    setBusy(true)
    setFailure(null)
    try {
      if (on && user !== null) {
        await turnOn(user)
      } else {
        await wipeKeptMail()
      }
    } catch {
      setFailure(t('offlineMail.saveFailed'))
    } finally {
      setBusy(false)
    }
  }

  const on = config !== null && config !== undefined
  return (
    <section aria-labelledby="offline-mail-title">
      <SettingRows>
        <SettingRow
          titleId="offline-mail-title"
          title={t('offlineMail.title')}
          description={
            <>
              <p id="offline-mail-intro">{t('offlineMail.intro')}</p>
              {!usable && <p>{t('offlineMail.unsupported')}</p>}
              {usable && needsHomeScreen() && <p>{t('offlineMail.homeScreen')}</p>}
              {waiting > 0 && <p>{t('offlineMail.outboxWaiting', { count: waiting })}</p>}
            </>
          }
          control={
            usable && (
              <label className="flex min-h-9 items-center gap-2 text-sm pointer-coarse:min-h-11">
                <Switch
                  aria-describedby="offline-mail-intro"
                  checked={on}
                  disabled={busy || config === undefined || user === null}
                  onCheckedChange={(checked) => void toggle(checked)}
                />
                {t('offlineMail.keep')}
              </label>
            )
          }
        >
          {failure !== null && (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          )}
        </SettingRow>
        {on && <KeptFolders config={config} />}
        {on && <KeptState config={config} />}
      </SettingRows>
    </section>
  )
}

/** The folders kept beside each account's INBOX, picked per account. */
function KeptFolders({ config }: { config: OfflineConfig }): ReactElement {
  const { t } = useTranslation()
  const accounts = useQuery({ queryKey: ACCOUNTS_KEY, queryFn: ({ signal }) => listAccounts(signal), ...READ_ON_MOUNT })
  const count = Object.values(config.folders).reduce((sum, folders) => sum + folders.length, 0)
  return (
    <EditorRow
      level={4}
      titleId="offline-mail-folders"
      title={t('offlineMail.foldersTitle')}
      description={
        <>
          <p>{t('offlineMail.foldersIntro')}</p>
          {accounts.isError && (
            <p role="alert" className="text-destructive">
              {apiErrorMessage(accounts.error, t('offlineMail.loadFailed'))}
            </p>
          )}
        </>
      }
      open={t('offlineMail.foldersButton', { count })}
      dialog={{ label: t('offlineMail.foldersTitle'), closeLabel: t('settings.done') }}
    >
      {() =>
        accounts.data !== undefined && (
          <EachAccount accounts={accounts.data} label={t('settings.accountFor.offlineMail')}>
            {(account) => <AccountFolders account={account} config={config} />}
          </EachAccount>
        )
      }
    </EditorRow>
  )
}

function AccountFolders({ account, config }: { account: Account; config: OfflineConfig }): ReactElement {
  const { t } = useTranslation()
  const folders = useQuery(foldersQuery(account.id))
  const [failure, setFailure] = useState<string | null>(null)
  const key = String(account.id)
  const picked = config.folders[key] ?? []

  async function toggle(path: string): Promise<void> {
    setFailure(null)
    try {
      // From the config as kept when the change runs: a pick made just before is not lost.
      await changeConfig((kept) => {
        const now = kept.folders[key] ?? []
        const next = now.some((each) => isSameFolder(each, path)) ? now.filter((each) => !isSameFolder(each, path)) : [...now, path]
        return { ...kept, folders: { ...kept.folders, [key]: next } }
      })
    } catch {
      setFailure(t('offlineMail.saveFailed'))
    }
  }

  const headingId = `offline-mail-${key}`
  // INBOX is always kept; folders that hold no messages cannot be.
  const options = (folders.data ?? []).filter((folder) => folder.selectable && !isSameFolder(folder.path, 'INBOX'))
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h5 id={headingId} className="text-sm">
        {account.display_name}
      </h5>
      {folders.isPending && <p className="text-sm text-muted-foreground">{t('offlineMail.loading')}</p>}
      {folders.isError && (
        <p role="alert" className="text-sm text-destructive">
          {apiErrorMessage(folders.error, t('offlineMail.loadFailed'))}
        </p>
      )}
      {folders.data !== undefined && (
        <FolderSearch
          label={t('offlineMail.folders', { account: account.display_name })}
          options={options.map((folder) => folderOption(folder.path, folder.delimiter, null))}
          checked={new Set(picked)}
          className="max-h-[60dvh]"
          onChoose={(option) => void toggle(option.id)}
        />
      )}
      {failure !== null && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
    </section>
  )
}

interface KeptStorage {
  usage: number | null
  persisted: boolean | null
}

/** The last sync, with *Sync now*; what the browser holds for Mailroom, and whether it may clear it. */
function KeptState({ config }: { config: OfflineConfig }): ReactElement {
  const { t, i18n } = useTranslation()
  const timeZone = useTimeZone()
  const auth = useAuth()
  const dark = useDark()
  const connection = useConnection()
  const sync = useSyncState()
  const [storage, setStorage] = useState<KeptStorage>({ usage: null, persisted: null })
  useEffect(() => {
    let stopped = false
    void readStorage().then((read) => {
      if (!stopped) {
        setStorage(read)
      }
    })
    return () => {
      stopped = true
    }
  }, [config, sync])

  function syncNow(): void {
    if (auth.status === 'signed-in') {
      void runSync({ grouped: auth.user.conversations, included: auth.user.inbox_subfolders, dark })
    }
  }

  return (
    <SettingRow
      level={4}
      titleId="offline-mail-state"
      title={t('offlineMail.stateTitle')}
      description={
        <>
          <p role="status">
            {sync.kind === 'syncing'
              ? t('offlineMail.syncing')
              : config.syncedAt === null
                ? t('offlineMail.neverSynced')
                : t('offlineMail.syncedAt', { time: formatDateTime(i18n.language, new Date(config.syncedAt).toISOString(), timeZone) })}
          </p>
          {sync.kind === 'failed' && <p className="text-destructive">{t('offlineMail.syncFailed')}</p>}
          {sync.kind === 'idle' && sync.skipped !== undefined && (
            <p className="text-destructive">{t('offlineMail.syncSkipped', { accounts: sync.skipped.join(', ') })}</p>
          )}
          {storage.usage !== null && <p>{t('offlineMail.usage', { megabytes: Math.round(storage.usage / 1_000_000) })}</p>}
          {storage.persisted === false && <p>{t('offlineMail.mayClear')}</p>}
        </>
      }
      control={
        <Button type="button" variant="outline" size="sm" className={ROW_BUTTON} disabled={sync.kind === 'syncing' || connection === 'offline'} onClick={syncNow}>
          {t('offlineMail.syncNow')}
        </Button>
      }
    />
  )
}

async function readStorage(): Promise<KeptStorage> {
  try {
    const [estimate, persisted] = await Promise.all([navigator.storage.estimate(), navigator.storage.persisted()])
    return { usage: estimate.usage ?? null, persisted }
  } catch {
    return { usage: null, persisted: null }
  }
}
