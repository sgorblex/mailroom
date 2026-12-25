import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { useId, useMemo, useState, type ReactElement, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { listAccounts, type Account } from '@/api/accounts.ts'
import { apiErrorMessage } from '@/api/http.ts'
import { INDEX_MAX_AGE_DAYS, readIndexStatus, setIndexFolder, type IndexFolder, type IndexStatus } from '@/api/mail.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { ConfirmRemoval } from '@/components/confirm-removal.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { formatDateTime, formatDay } from '@/lib/format.ts'
import { useTimeZone } from '@/lib/time-zone.ts'
import { ACCOUNTS_KEY, INDEX_KEY, INDEXING_POLL_MS, indexStatusKey, READ_ON_MOUNT } from '@/mail/queries.ts'
import { ACCOUNT_NOT_FOUND, mailCodeMessage, mailErrorMessage } from '@/mail/messages.ts'
import { DefaultHint } from '@/settings/setting-parts.tsx'
import { EditorRow, ROW_BUTTON, SettingRow } from '@/settings/setting-row.tsx'

import { filterTree, indexTree, isSwitchable, matchingSwitchable, switchableUnder, tickState, type IndexNode } from './index-tree.ts'

type Outcome = { kind: 'idle' } | { kind: 'saved' } | { kind: 'failed'; message: string }

/**
 * How far back the mail index keeps mail, the user's own limit for every account: a row of the
 * accounts' page. Which folders it keeps is each account's (`IndexedFolders`). Its cap is the
 * instance's, which an account's index status says.
 */
export function IndexAgeLimit(): ReactElement {
  const accounts = useQuery({ queryKey: ACCOUNTS_KEY, queryFn: ({ signal }) => listAccounts(signal), ...READ_ON_MOUNT })
  const cap = useIndexStatus(accounts.data?.[0]?.id).data?.max_age_cap_days
  return <AgeLimitForm cap={cap} />
}

/**
 * An account's index status, read again while a folder waits to be indexed; nothing without an
 * account. Its cap is the instance's, the same for every account.
 */
function useIndexStatus(accountId: Account['id'] | undefined): UseQueryResult<IndexStatus> {
  return useQuery({
    queryKey: indexStatusKey(accountId ?? 0),
    queryFn: ({ signal }) => readIndexStatus(accountId ?? 0, signal),
    enabled: accountId !== undefined,
    ...READ_ON_MOUNT,
    refetchInterval: (query) =>
      query.state.data?.folders.some((folder) => folder.state === 'pending' || folder.state === 'syncing') === true
        ? INDEXING_POLL_MS
        : false,
  })
}

/**
 * The user's own age limit; empty, the instance's cap (`cap`, `null` for none, unknown while no
 * account's status says it) is the only one.
 */
function AgeLimitForm({ cap }: { cap: number | null | undefined }): ReactElement {
  const { t } = useTranslation()
  const auth = useAuth()
  const queryClient = useQueryClient()
  const saved = auth.status === 'signed-in' ? auth.user.index_max_age_days : null
  const [days, setDays] = useState(saved === null ? '' : String(saved))
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' })

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setSaving(true)
    setOutcome({ kind: 'idle' })
    try {
      await auth.changeIndexMaxAge(days.trim() === '' ? null : Number(days))
      setOutcome({ kind: 'saved' })
      void queryClient.invalidateQueries({ queryKey: INDEX_KEY })
    } catch (failure) {
      setOutcome({ kind: 'failed', message: apiErrorMessage(failure, t('mailIndex.saveFailed')) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      <SettingRow
        titleId="mail-index-days-title"
        title={<label htmlFor="mail-index-days">{t('mailIndex.maxAge')}</label>}
        description={
          <>
            <p id="mail-index-days-hint">{t('mailIndex.maxAgeHint')}</p>
            <DefaultHint
              id="mail-index-days-default"
              value={
                cap === undefined
                  ? t('mailIndex.noOwnLimitDefault')
                  : cap === null
                    ? t('mailIndex.noLimitDefault')
                    : t('mailIndex.capDefault', { count: cap })
              }
            />
          </>
        }
        control={
          <>
            <Input
              id="mail-index-days"
              type="number"
              inputMode="numeric"
              min={1}
              max={INDEX_MAX_AGE_DAYS}
              step={1}
              className="w-56 max-w-full pointer-coarse:h-11"
              value={days}
              placeholder={
                cap === undefined ? t('mailIndex.noOwnLimit') : cap === null ? t('mailIndex.noLimit') : t('mailIndex.capPlaceholder', { count: cap })
              }
              aria-invalid={outcome.kind === 'failed'}
              aria-describedby={
                outcome.kind === 'failed'
                  ? 'mail-index-days-hint mail-index-days-default mail-index-error'
                  : 'mail-index-days-hint mail-index-days-default'
              }
              onChange={(event) => {
                setDays(event.target.value)
                setOutcome({ kind: 'idle' })
              }}
            />
            <Button type="submit" size="sm" className={ROW_BUTTON} disabled={saving}>
              {t('mailIndex.save')}
            </Button>
          </>
        }
      >
        {outcome.kind === 'failed' && (
          <p id="mail-index-error" role="alert" className="text-sm text-destructive">
            {outcome.message}
          </p>
        )}
        {outcome.kind === 'saved' && (
          <p role="status" className="text-sm">
            {t('mailIndex.saved')}
          </p>
        )}
      </SettingRow>
    </form>
  )
}

/** What the index holds of `folder`, or why it holds nothing, in a line. */
function folderState(
  t: TFunction,
  language: string,
  timeZone: string | undefined,
  folder: IndexFolder,
  account: Account,
): string {
  if (folder.indexed_as === 'live') {
    return t('mailIndex.live')
  }
  if (folder.indexed_as === 'label') {
    return folder.enabled ? t('mailIndex.label') : t('mailIndex.off')
  }
  if (!folder.enabled || folder.state === null) {
    return t('mailIndex.off')
  }
  const indexed = folder.indexed ?? 0
  switch (folder.state) {
    case 'pending':
      return t('mailIndex.pending')
    case 'syncing':
      return folder.total === null
        ? t('mailIndex.syncing', { count: indexed })
        : t('mailIndex.syncingOf', { count: indexed, total: folder.total })
    case 'failed':
      return t('mailIndex.failed', { reason: mailCodeMessage(t, folder.error ?? '', undefined, undefined, account) })
    case 'ready': {
      const parts = [t('mailIndex.ready', { count: indexed, unread: folder.unread ?? 0 })]
      if (folder.oldest_indexed !== null) {
        // A plain day, read as UTC midnight: shown in UTC, not shifted by the user's zone.
        parts.push(t('mailIndex.since', { day: formatDay(language, folder.oldest_indexed, 'UTC') }))
      }
      if (folder.last_synced_at !== null) {
        parts.push(t('mailIndex.synced', { when: formatDateTime(language, folder.last_synced_at, timeZone) }))
      }
      return parts.join(' · ')
    }
  }
}

/**
 * One account's indexed folders, a row of its page: how much the index keeps of it and how many
 * folders, the folders themselves folded behind their count: a tree with each folder's sync state
 * and counts, narrowed by a filter. A folder off the index is read live.
 */
export function IndexedFolders({ account }: { account: Account }): ReactElement {
  const { t } = useTranslation()
  const status = useIndexStatus(account.id)
  const data = status.data
  return (
    <EditorRow
      titleId={`mail-index-${String(account.id)}-title`}
      title={t('settings.sections.index.title')}
      description={
        <>
          {status.isPending && <p>{t('mailIndex.loading')}</p>}
          {status.isError && (
            <p role="alert" className="text-destructive">
              {mailErrorMessage(t, status.error, t('mailIndex.loadFailed'), ACCOUNT_NOT_FOUND, account)}
            </p>
          )}
          {data !== undefined && (
            <>
              <p>
                {t('mailIndex.foldedSummary', {
                  count: data.folders.filter((folder) => folder.enabled).length,
                  total: data.folders.length,
                })}
              </p>
              <p>
                {data.max_age_days === null ? t('mailIndex.everyMessage') : t('mailIndex.lastDays', { count: data.max_age_days })}
                {data.max_age_cap_days !== null && ` ${t('mailIndex.cap', { count: data.max_age_cap_days })}`}
                {data.gmail && ` ${t('mailIndex.gmail')}`}
              </p>
            </>
          )}
          {/* Which folders it keeps when the user has chosen none. */}
          <DefaultHint value={t('mailIndex.foldersDefault')} />
        </>
      }
      open={data === undefined ? t('mailIndex.showFolders') : t('mailIndex.foldersButton', { count: data.folders.length })}
      dialog={{ label: t('mailIndex.foldersOf', { account: account.display_name }), closeLabel: t('settings.done') }}
    >
      {() => data !== undefined && <IndexTree account={account} status={data} />}
    </EditorRow>
  )
}

/** The tree of an account's folders, with its filter and All and None for the folders it shows. */
function IndexTree({ account, status }: { account: Account; status: IndexStatus }): ReactElement {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const queryKey = indexStatusKey(account.id)
  const [query, setQuery] = useState('')
  /** How far a batch of switches has come; `null` when none is running. */
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  /** The folders waiting for the user to confirm they stop being indexed. */
  const [confirming, setConfirming] = useState<readonly IndexFolder[] | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const { folders, gmail } = status
  const shown = useMemo(() => filterTree(indexTree(folders, gmail), query), [folders, gmail, query])
  const switching = progress !== null
  const busy = switching || confirming !== null

  /**
   * Switches those of `targets` not yet `enabled` to it; switching more than one folder off, which
   * drops their indexed mail, asks first.
   */
  function requestSwitch(targets: readonly IndexFolder[], enabled: boolean): void {
    const changing = targets.filter((folder) => folder.enabled !== enabled)
    if (changing.length === 0) {
      return
    }
    setFailure(null)
    if (!enabled && changing.length > 1) {
      setConfirming(changing)
      return
    }
    void switchAll(changing, enabled)
  }

  /** Switches each of `changing` to `enabled` in turn, one call each, stopping at the first refused. */
  async function switchAll(changing: readonly IndexFolder[], enabled: boolean): Promise<void> {
    setConfirming(null)
    setProgress({ done: 0, total: changing.length })
    try {
      for (const [done, folder] of changing.entries()) {
        await setIndexFolder(account.id, folder.path, enabled)
        setProgress({ done: done + 1, total: changing.length })
      }
    } catch (error) {
      setFailure(mailErrorMessage(t, error, t('mailIndex.switchFailed'), undefined, account))
    } finally {
      await queryClient.invalidateQueries({ queryKey })
      setProgress(null)
    }
  }

  const prefix = `mail-index-${String(account.id)}`
  const matching = matchingSwitchable(shown, query)
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
          <label htmlFor={`${prefix}-filter`} className="text-sm font-medium">
            {t('mailIndex.filter')}
          </label>
          <Input
            id={`${prefix}-filter`}
            type="search"
            className="pointer-coarse:h-11"
            value={query}
            aria-describedby={`${prefix}-filter-hint`}
            onChange={(event) => {
              setQuery(event.target.value)
            }}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={ROW_BUTTON}
          aria-label={t('mailIndex.allOf', { account: account.display_name })}
          disabled={busy || matching.every((folder) => folder.enabled)}
          onClick={() => {
            requestSwitch(matching, true)
          }}
        >
          {t('mailIndex.all')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={ROW_BUTTON}
          aria-label={t('mailIndex.noneOf', { account: account.display_name })}
          disabled={busy || matching.every((folder) => !folder.enabled)}
          onClick={() => {
            requestSwitch(matching, false)
          }}
        >
          {t('mailIndex.none')}
        </Button>
      </div>
      <p id={`${prefix}-filter-hint`} className="text-sm text-muted-foreground">
        {t('mailIndex.filterHint')}
      </p>
      {confirming !== null && (
        <ConfirmRemoval
          question={t('mailIndex.confirmOff', { count: confirming.length, account: account.display_name })}
          confirmLabel={t('mailIndex.confirmOffYes')}
          cancelLabel={t('mailIndex.cancel')}
          pending={switching}
          onConfirm={() => void switchAll(confirming, false)}
          onCancel={() => {
            setConfirming(null)
          }}
        />
      )}
      {progress !== null && progress.total > 1 && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('mailIndex.switching', { done: progress.done, count: progress.total })}
        </p>
      )}
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('mailIndex.noMatch')}</p>
      ) : (
        <ul aria-label={t('mailIndex.folders', { account: account.display_name })} className="flex flex-col rounded-lg border py-1">
          {shown.map((node) => (
            <IndexTreeItem key={node.path} node={node} idPrefix={prefix} disabled={busy} onSwitch={requestSwitch} account={account} />
          ))}
        </ul>
      )}
      {failure !== null && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
    </div>
  )
}

interface TreeItemProps {
  node: IndexNode
  /** Makes the checkbox's id unique on the page, with the node's path. */
  idPrefix: string
  disabled: boolean
  onSwitch: (targets: readonly IndexFolder[], enabled: boolean) => void
  /** Whose folders: a failed one's reason points at the account's own Edit. */
  account: Account
}

/**
 * A level of the tree: its checkbox ticks it and every switchable folder shown under it, and shows
 * mixed when some of them are on; a folder the user cannot switch (a Gmail label, a live folder)
 * shows its own state, disabled, even with switchable folders under it (their own checkboxes switch
 * them). The checkbox is named by the whole path; the line under it says
 * what the index holds of the folder.
 */
function IndexTreeItem({ node, idPrefix, disabled, onSwitch, account }: TreeItemProps): ReactElement {
  const { t, i18n } = useTranslation()
  const timeZone = useTimeZone()
  const inputId = `${idPrefix}-${useId()}`
  const { folder } = node
  // A folder the user cannot switch has no tick of its own to take from the folders under it.
  const tick = folder !== null && !isSwitchable(folder) ? null : tickState(node)
  const described = folder === null ? undefined : `${inputId}-state`
  return (
    <li className="flex flex-col">
      <div className="flex items-start gap-2 px-3 py-1.5 pointer-coarse:min-h-11">
        <input
          id={inputId}
          type="checkbox"
          className="mt-1"
          ref={(input) => {
            if (input !== null) {
              input.indeterminate = tick === 'mixed'
            }
          }}
          checked={tick === null ? (folder?.enabled ?? false) : tick === 'on'}
          disabled={tick === null || disabled}
          aria-label={node.path}
          aria-describedby={described}
          onChange={() => {
            onSwitch(switchableUnder(node), tick !== 'on')
          }}
        />
        <div className="min-w-0">
          <label htmlFor={inputId} className="block truncate text-sm font-medium" title={node.path}>
            {node.name}
          </label>
          {folder !== null && (
            <p id={described} className="text-xs text-muted-foreground">
              {folderState(t, i18n.language, timeZone, folder, account)}
            </p>
          )}
        </div>
      </div>
      {node.children.length > 0 && (
        <ul className="ml-5 flex flex-col border-l">
          {node.children.map((child) => (
            <IndexTreeItem key={child.path} node={child} idPrefix={idPrefix} disabled={disabled} onSwitch={onSwitch} account={account} />
          ))}
        </ul>
      )}
    </li>
  )
}
