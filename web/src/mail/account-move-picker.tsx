import { use, useEffect, useId, useRef, useState, type ReactElement, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'

import type { AccountId } from '@/api/accounts.ts'
import { AccountName } from '@/accounts/account-name.tsx'
import { AccountsContext, useAccountLabel, useAccountName } from '@/accounts/accounts-context.ts'
import { isHandledLabel } from '@/accounts/handled.ts'
import type { MailFolder, MoveRemoval } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'

import { Buttons } from './dialog-buttons.tsx'
import { folderOption } from './folder-options.ts'
import { FolderSearch } from './folder-search.tsx'
import { systemContainers } from './folder-tree.ts'
import { MAIL_NS } from './i18n.ts'
import { folderName, mailErrorMessage } from './messages.ts'
import { movableInto } from './triage-actions.ts'
import { isSameFolder, useAccountFolders, type Destination } from './triage-context.ts'

/**
 * Moving to another of the user's accounts (their ids): the account (skipped when there is one),
 * then what becomes of the originals and the folder, which `onChoose` takes: the content of a
 * `PickerFrame`, as the folder picker. `into`, where a drop chose to move to, opens it on that
 * account's folders with focus on that folder, the originals going to Trash.
 */
export function AccountMovePicker({
  accounts,
  into = null,
  onChoose,
}: {
  accounts: AccountId[]
  into?: Destination | null
  onChoose: (account: AccountId, folder: MailFolder, removal: MoveRemoval) => void
}): ReactElement {
  const [only] = accounts
  const [account, setAccount] = useState<AccountId | null>(
    into !== null && accounts.includes(into.account) ? into.account : accounts.length === 1 && only !== undefined ? only : null,
  )
  return account === null ? (
    <AccountStep accounts={accounts} onChoose={setAccount} />
  ) : (
    <FolderStep
      account={account}
      preset={into?.account === account ? into.folder : null}
      onBack={
        accounts.length > 1
          ? () => {
              setAccount(null)
            }
          : null
      }
      onChoose={(folder, removal) => {
        onChoose(account, folder, removal)
      }}
    />
  )
}

function AccountStep({ accounts, onChoose }: { accounts: AccountId[]; onChoose: (account: AccountId) => void }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const accountLabel = useAccountLabel()
  const first = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    first.current?.focus()
  }, [])
  return (
    <>
      <p className="px-2 text-xs text-muted-foreground">{t('triage.moveToAccountTitle')}</p>
      <ul className="flex flex-col">
        {accounts.map((account, index) => (
          <li key={account}>
            <Button
              ref={index === 0 ? first : undefined}
              variant="ghost"
              size="sm"
              className="w-full justify-start focus-visible:ring-inset pointer-coarse:min-h-11"
              onClick={() => {
                onChoose(account)
              }}
            >
              <AccountName account={accountLabel(account)} />
            </Button>
          </li>
        ))}
      </ul>
    </>
  )
}

function FolderStep({
  account,
  preset,
  onBack,
  onChoose,
}: {
  account: AccountId
  /** The folder highlighted first, once listed. */
  preset: MailFolder | null
  onBack: (() => void) | null
  onChoose: (folder: MailFolder, removal: MoveRemoval) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const accountName = useAccountName()
  const { state, retry } = useAccountFolders(account)
  const known = use(AccountsContext)?.find((each) => each.id === account)
  const [removal, setRemoval] = useState<MoveRemoval>('trash')
  const name = useId()
  const heading = useRef<HTMLParagraphElement>(null)
  const presetPath = preset?.path ?? null
  const movable = state.kind === 'loaded' ? state.value.filter((folder) => movableInto(folder) && !isHandledLabel(known, folder.path)) : null
  // The heading has focus until the folders are listed, their search box then taking it (with the
  // preset folder highlighted where it is listed).
  const presetListed = presetPath !== null && movable?.some((folder) => isSameFolder(folder.path, presetPath)) === true
  const listed = movable !== null && movable.length > 0
  useEffect(() => {
    if (!listed) {
      heading.current?.focus()
    }
  }, [listed])
  return (
    <>
      <div className="flex items-center gap-2 px-2">
        <p ref={heading} tabIndex={-1} className="mr-auto text-xs text-muted-foreground outline-none">
          {t('triage.moveToAccountFolder', { account: accountName(account) })}
        </p>
        {onBack !== null && (
          <Button variant="ghost" size="xs" onClick={onBack}>
            {t('triage.otherAccount')}
          </Button>
        )}
      </div>
      <fieldset className="flex flex-col gap-1 px-2 py-1 text-sm">
        <legend className="text-xs text-muted-foreground">{t('triage.originals')}</legend>
        {(['trash', 'delete'] as const).map((choice) => (
          <label key={choice} className="flex items-center gap-2 pointer-coarse:min-h-11">
            <input
              type="radio"
              name={name}
              value={choice}
              checked={removal === choice}
              onChange={() => {
                setRemoval(choice)
              }}
            />
            {choice === 'trash' ? t('triage.originalsToTrash') : t('triage.originalsForGood')}
          </label>
        ))}
      </fieldset>
      {state.kind === 'loading' && (
        <p role="status" className="px-2 text-sm text-muted-foreground">
          {t('triage.loadingFolders')}
        </p>
      )}
      {state.kind === 'failed' && (
        <div className="flex items-center gap-2 px-2">
          <p role="alert" className="text-sm text-destructive">
            {mailErrorMessage(t, state.error, t('triage.foldersFailed'))}
          </p>
          <Button variant="outline" size="xs" onClick={retry}>
            {t('auth.retry')}
          </Button>
        </div>
      )}
      {movable !== null && (
        <FolderList
          folders={movable}
          preset={presetListed ? presetPath : null}
          onChoose={(folder) => {
            onChoose(folder, removal)
          }}
        />
      )}
    </>
  )
}

function FolderList({
  folders,
  preset,
  onChoose,
}: {
  folders: MailFolder[]
  preset: string | null
  onChoose: (folder: MailFolder) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  if (folders.length === 0) {
    return <p className="px-2 text-sm text-muted-foreground">{t('triage.noFolders')}</p>
  }
  const containers = systemContainers(folders)
  return (
    <FolderSearch
      label={t('triage.moveTo')}
      options={folders.map((folder) => folderOption(folder.path, folder.delimiter, folder.role === null ? null : folderName(t, folder), containers))}
      initial={preset === null ? undefined : folders.find((folder) => isSameFolder(folder.path, preset))?.path}
      className="max-h-80 in-data-sheet:max-h-none in-data-sheet:flex-1"
      onChoose={(option) => {
        const folder = folders.find((each) => each.path === option.id)
        if (folder !== undefined) {
          onChoose(folder)
        }
      }}
    />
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
