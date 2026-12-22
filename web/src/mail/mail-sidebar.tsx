import { useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderPlus } from 'lucide-react'

import type { AccountId, Account } from '@/api/accounts.ts'
import type { ViewKey } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { cn } from '@/lib/utils.ts'

import { AccountSwitcher } from './account-switcher.tsx'
import { useFolderActions, type Notice } from './folder-actions.tsx'
import { FolderTree } from './folder-tree-view.tsx'
import { MAIL_NS } from './i18n.ts'
import { ACCOUNT_NOT_FOUND, mailErrorMessage } from './messages.ts'
import { ViewsSection } from './saved-views.tsx'
import { OutboxButton } from './outbox-list.tsx'
import { ScheduledEntry } from './scheduled-sends.tsx'
import { SnoozedEntry } from './snoozed-list.tsx'
import { useAccountFolders } from './triage-context.ts'

/**
 * The account switcher, the user's views, then the folders of the account shown (`accountId`)
 * alone, with their unread counts, where it creates, renames, deletes and marks them read.
 * `folder` is the folder shown, `null` while a search or a view (`view`) is; `subfolders`, whether
 * it is listed with its subfolders. `header` goes above it all (the button folding it to its rail).
 */
export function MailSidebar({
  accounts,
  accountId,
  folder,
  view,
  subfolders,
  header,
  hidden,
  id,
  className,
}: {
  accounts: Account[]
  accountId: AccountId
  folder: string | null
  view: ViewKey | null
  subfolders: boolean
  header?: ReactNode
  hidden?: boolean
  id?: string
  className?: string
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const shown = accounts.find((account) => account.id === accountId)
  return (
    <nav
      id={id}
      aria-label={t('folders.label')}
      hidden={hidden}
      className={cn('flex flex-col gap-4 p-3 desktop:w-60 desktop:shrink-0 desktop:overflow-y-auto desktop:border-r', className)}
    >
      {header}
      <AccountSwitcher accounts={accounts} accountId={accountId} view={view} />
      <ViewsSection accounts={accounts} accountId={accountId} current={view} />
      <OutboxButton />
      <ScheduledEntry />
      <SnoozedEntry />
      {shown !== undefined && (
        <section key={shown.id} aria-labelledby={`mail-account-${String(shown.id)}`} className="flex flex-col gap-1">
          <FolderList account={shown} folder={folder} subfolders={subfolders} />
        </section>
      )}
    </nav>
  )
}

function FolderList({
  account,
  folder,
  subfolders,
}: {
  account: Account
  folder: string | null
  subfolders: boolean
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const accountId = account.id
  // Shared with the toolbar, whose actions change the counts in place; read again on mount.
  const { state, retry } = useAccountFolders(accountId, true)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [reveal, setReveal] = useState<string | null>(null)
  const { act, dialog } = useFolderActions({
    accountId,
    folders: state.kind === 'loaded' ? state.value : undefined,
    folder,
    subfolders,
    retry,
    onNotice: setNotice,
    onReveal: setReveal,
  })

  const header = (
    <div className="flex items-center gap-1">
      <h2 id={`mail-account-${String(accountId)}`} className="flex min-w-0 flex-1 px-2 text-sm font-medium">
        {t('folders.title')}
      </h2>
      {state.kind === 'loaded' && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('folderActions.newTop', { account: account.display_name })}
          title={t('folderActions.newTop', { account: account.display_name })}
          onClick={() => {
            act({ kind: 'create', parent: null })
          }}
        >
          <FolderPlus aria-hidden="true" />
        </Button>
      )}
    </div>
  )

  if (state.kind === 'loading') {
    return (
      <>
        {header}
        <p role="status" className="px-2 text-sm text-muted-foreground">
          {t('folders.loading')}
        </p>
      </>
    )
  }
  if (state.kind === 'failed') {
    return (
      <>
        {header}
        <div className="flex flex-col items-start gap-2 px-2">
          <p role="alert" className="text-sm">
            {mailErrorMessage(t, state.error, t('folders.loadFailed'), ACCOUNT_NOT_FOUND)}
          </p>
          <Button variant="outline" size="sm" onClick={retry}>
            {t('auth.retry')}
          </Button>
        </div>
      </>
    )
  }
  return (
    <>
      {header}
      <FolderTree
        key={accountId}
        accountId={accountId}
        folders={state.value}
        current={folder}
        subfolders={subfolders}
        reveal={reveal}
        label={t('folders.of', { account: account.display_name })}
        onAction={act}
      />
      <div role="status" className="px-2 text-xs text-muted-foreground empty:hidden">
        {notice !== null && !notice.alert ? notice.text : null}
      </div>
      {notice?.alert === true && (
        <div role="alert" className="flex flex-col items-start gap-1 px-2 text-xs">
          <p>{notice.text}</p>
          <Button
            variant="link"
            size="xs"
            className="h-auto px-0"
            onClick={() => {
              setNotice(null)
            }}
          >
            {t('folderActions.dismiss')}
          </Button>
        </div>
      )}
      {dialog}
    </>
  )
}
