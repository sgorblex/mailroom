import { use, useEffect, useState, type ReactElement, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight } from 'lucide-react'

import type { AccountId } from '@/api/accounts.ts'
import { AccountDot, AccountName } from '@/accounts/account-name.tsx'
import { AccountsContext, useAccountLabel, useAccountName } from '@/accounts/accounts-context.ts'
import { isHandledLabel } from '@/accounts/handled.ts'
import type { MailFolder, MoveRemoval } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'

import { Buttons } from './dialog-buttons.tsx'
import { folderOption, type FolderOption } from './folder-options.ts'
import { FolderSearch } from './folder-search.tsx'
import { systemContainers } from './folder-tree.ts'
import { MAIL_NS } from './i18n.ts'
import { folderName, mailErrorMessage } from './messages.ts'
import { movableInto } from './triage-actions.ts'
import { isSameFolder, useTriage, type Destination, type FolderState } from './triage-context.ts'

const NO_ACCOUNTS: readonly AccountId[] = []

/** The id of an account's row, and of a folder's under it: never a path of the account at hand, which holds no line break. */
const rowId = (account: AccountId, path = ''): string => `\n${String(account)}\n${path}`

/**
 * Where to move messages: the folders of their account (`own`, `null` when they are of several),
 * and over them a row for each of the `others`, the user's accounts holding none of them, which
 * opens that account's folders under it. A search looks through them all, their own account's
 * first. While folders of another account are listed it also asks what becomes of the originals:
 * their Trash, unless the user ticks to delete them for good. `into`, where a drop chose to move
 * to, opens it on that folder, or on that account's row where messages cannot go to it.
 */
export function MovePicker({
  own,
  folders,
  others,
  into = null,
  onMove,
  onMoveToAccount,
}: {
  own: AccountId | null
  /** `own`'s folders they can go to; `null` while they are not known. */
  folders: MailFolder[] | null
  others: readonly AccountId[] | null
  into?: Destination | null
  onMove: (folder: MailFolder) => void
  onMoveToAccount: (account: AccountId, folder: MailFolder, removal: MoveRemoval) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const triage = useTriage()
  const { loadFolders } = triage
  const accountLabel = useAccountLabel()
  const known = use(AccountsContext)
  const accounts = others ?? NO_ACCOUNTS
  const [opened, setOpened] = useState<ReadonlySet<AccountId>>(
    // Nothing else to choose from: the one account is open.
    () => new Set(into !== null ? [into.account] : own === null && accounts.length === 1 ? accounts : []),
  )
  const [forGood, setForGood] = useState(false)
  useEffect(() => {
    for (const account of accounts) {
      loadFolders(account, false)
    }
  }, [accounts, loadFolders])

  const optionsOf = (listed: MailFolder[], account: AccountId | null): FolderOption[] => {
    const containers = systemContainers(listed)
    return listed.map((folder) => {
      const option = folderOption(folder.path, folder.delimiter, folder.role === null ? null : folderName(t, folder), containers)
      return account === null ? option : { ...option, id: rowId(account, folder.path), account: accountLabel(account).display_name }
    })
  }
  const stateOf = (account: AccountId): FolderState => triage.folders[String(account)] ?? { kind: 'loading' }
  const elsewhere = accounts.map((account) => {
    const state = stateOf(account)
    const handled = known?.find((each) => each.id === account)
    const listed = state.kind === 'loaded' ? state.value.filter((folder) => movableInto(folder) && !isHandledLabel(handled, folder.path)) : []
    return { account, state, folders: listed, options: optionsOf(listed, account) }
  })
  const ownOptions = optionsOf(folders ?? [], null)
  const [firstOwn, ...restOwn] = ownOptions
  const headed =
    firstOwn === undefined || own === null || accounts.length === 0
      ? ownOptions
      : [
          {
            ...firstOwn,
            heading: <AccountName account={accountLabel(own)} className="mt-1 flex border-t px-2 pt-2 pb-1 text-xs text-muted-foreground" />,
          },
          ...restOwn,
        ]
  const options = [
    ...elsewhere.flatMap(({ account, state, options: listed }): FolderOption[] => {
      const open = opened.has(account)
      const { display_name: name, colour } = accountLabel(account)
      const Chevron = open ? ChevronDown : ChevronRight
      const row: FolderOption = {
        id: rowId(account),
        label: name,
        title: name,
        opens: {
          hint: t(open && state.kind === 'failed' ? 'triage.retryAccount' : open ? 'triage.closeAccount' : 'triage.openAccount'),
          mark: (
            <>
              <Chevron aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <AccountDot colour={colour} />
            </>
          ),
        },
        ...(open && state.kind === 'loading' ? { within: t('triage.loadingFolders') } : {}),
        ...(open && state.kind === 'failed' ? { within: t('triage.retryAccount') } : {}),
        ...(open && state.kind === 'loaded' && listed.length === 0 ? { within: t('triage.noFolders') } : {}),
      }
      return open ? [row, ...listed] : [row]
    }),
    ...headed,
  ]
  const preset =
    into === null
      ? undefined
      : elsewhere.find((each) => each.account === into.account)?.folders.find((folder) => isSameFolder(folder.path, into.folder.path))
  const presetId = into === null ? undefined : rowId(into.account, preset?.path)
  // What a search cannot look through yet, or at all.
  const missing = [
    ...(own !== null && folders === null ? [own] : []),
    ...elsewhere.filter(({ state }) => state.kind !== 'loaded').map(({ account }) => account),
  ]
  const failed = elsewhere.flatMap(({ account, state }) => (opened.has(account) && state.kind === 'failed' ? [{ account, error: state.error }] : []))

  function choose({ id }: FolderOption): void {
    for (const { account, folders: listed } of elsewhere) {
      if (id === rowId(account)) {
        toggle(account)
        return
      }
      const folder = listed.find((each) => rowId(account, each.path) === id)
      if (folder !== undefined) {
        onMoveToAccount(account, folder, forGood ? 'delete' : 'trash')
        return
      }
    }
    const folder = folders?.find((each) => each.path === id)
    if (folder !== undefined) {
      onMove(folder)
    }
  }

  function toggle(account: AccountId): void {
    if (stateOf(account).kind === 'failed') {
      // Chosen again after a failure, open or not: asked again.
      loadFolders(account, true)
      setOpened(new Set([...opened, account]))
      return
    }
    setOpened(new Set(opened.has(account) ? [...opened].filter((each) => each !== account) : [...opened, account]))
  }

  return (
    <>
      {own !== null && folders === null && <OwnFoldersState account={own} />}
      {options.length === 0 ? (
        folders !== null && <p className="px-2 text-sm text-muted-foreground">{t('triage.noFolders')}</p>
      ) : (
        <FolderSearch
          label={t('triage.moveTo')}
          options={options}
          searched={[...ownOptions, ...elsewhere.flatMap((each) => each.options)]}
          initial={presetId ?? firstOwn?.id}
          className="max-h-96 in-data-sheet:max-h-none in-data-sheet:flex-1"
          onChoose={choose}
          footer={(searching) => (
            <>
              {failed.map(({ account, error }) => (
                <p key={account} role="alert" className="px-2 text-xs text-destructive">
                  {`${accountLabel(account).display_name}: ${mailErrorMessage(t, error, t('triage.foldersFailed'))}`}
                </p>
              ))}
              {searching && missing.length > 0 && (
                <p className="px-2 text-xs text-muted-foreground">
                  {t('triage.notSearched', { accounts: missing.map((account) => accountLabel(account).display_name).join(', ') })}
                </p>
              )}
              {accounts.length > 0 && (searching || opened.size > 0) && (
                <label className="flex shrink-0 items-center gap-2 px-2 py-1 text-sm pointer-coarse:min-h-11">
                  <input
                    type="checkbox"
                    checked={forGood}
                    onChange={(event) => {
                      setForGood(event.target.checked)
                    }}
                  />
                  {t('triage.originalsForGood')}
                </label>
              )}
            </>
          )}
        />
      )}
    </>
  )
}

/** Their account's folders on their way, or why they are not there, with a retry. */
function OwnFoldersState({ account }: { account: AccountId }): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const { folders, loadFolders } = useTriage()
  const state = folders[String(account)]
  if (state?.kind === 'loaded') {
    return null
  }
  if (state?.kind !== 'failed') {
    return (
      <p role="status" className="px-2 text-sm text-muted-foreground">
        {t('triage.loadingFolders')}
      </p>
    )
  }
  return (
    <div className="flex items-center gap-2 px-2">
      <p role="alert" className="text-sm text-destructive">
        {mailErrorMessage(t, state.error, t('triage.foldersFailed'))}
      </p>
      <Button
        variant="outline"
        size="xs"
        onClick={() => {
          loadFolders(account, true)
        }}
      >
        {t('auth.retry')}
      </Button>
    </div>
  )
}

/** The question before a move to another account deletes the originals for good. */
export function MoveForGoodDialog({
  count,
  from,
  account,
  folder,
  onCancel,
  onConfirm,
}: {
  count: number
  from: AccountId[]
  account: AccountId
  folder: MailFolder
  onCancel: () => void
  onConfirm: () => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const accountName = useAccountName()
  const title = t('triage.forGoodTitle')
  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault()
    onConfirm()
  }
  return (
    <Dialog label={title} onCancel={onCancel}>
      <form noValidate onSubmit={submit} className="flex w-96 max-w-full flex-col gap-3">
        <h2 className="text-base font-medium">{title}</h2>
        <p className="text-sm">
          {t('triage.forGoodQuestion', {
            count,
            from: from.map(accountName).join(', '),
            account: accountName(account),
            folder: folderName(t, folder),
          })}
        </p>
        <Buttons
          cancel={t('triage.cancel')}
          confirm={t('triage.forGoodConfirm', { count })}
          disabled={false}
          destructive
          onCancel={onCancel}
        />
      </form>
    </Dialog>
  )
}
