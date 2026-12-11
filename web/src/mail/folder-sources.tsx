import { useId, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import type { Account, AccountId } from '@/api/accounts.ts'
import { MAX_VIEW_FOLDERS, type ViewSource } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'

import { folderTree, type FolderNode } from './folder-tree.ts'
import { MAIL_NS } from './i18n.ts'
import { mailErrorMessage } from './messages.ts'
import { isSameFolder, useAccountFolders } from './triage-context.ts'
import { namesFolder } from './views.ts'

/**
 * Folders of any of the accounts, picked from each one's folder tree of checkboxes: one to
 * `MAX_VIEW_FOLDERS`, the count said under them. `everyFolder` offers an account's every folder
 * (`*`) as one choice, and every account's at once.
 */
export function FolderSourcesField({
  accounts,
  legend,
  chosen,
  onChange,
  everyFolder = false,
  fullNote,
  noneNote,
}: {
  accounts: readonly Account[]
  legend: string
  chosen: readonly ViewSource[]
  onChange: (sources: ViewSource[]) => void
  everyFolder?: boolean
  /** What the count says once no more can be checked: a view's own words by default. */
  fullNote?: string
  /** What the count says while none is checked: a view's own words by default. */
  noneNote?: string
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const id = useId()
  const full = chosen.length >= MAX_VIEW_FOLDERS
  const everyAccount = accounts.length > 0 && accounts.every((account) => namesFolder(chosen, account.id, ALL_FOLDERS))

  function toggle(account: AccountId, folder: string, on: boolean): void {
    if (on && folder === ALL_FOLDERS) {
      // Every folder reads the account's named ones already: they go, and free their places.
      onChange([...chosen.filter((source) => source.account_id !== account), { account_id: account, folder }])
      return
    }
    onChange(
      on
        ? namesFolder(chosen, account, folder) || full
          ? [...chosen]
          : [...chosen, { account_id: account, folder }]
        : chosen.filter((source) => !(source.account_id === account && isSameFolder(source.folder, folder))),
    )
  }

  return (
    <fieldset aria-describedby={`${id}-count`} className="flex min-h-0 min-w-0 flex-col gap-1">
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <div className="flex max-h-[50dvh] flex-col gap-3 overflow-y-auto rounded-md border p-2 in-data-sheet:max-h-none">
        {everyFolder && accounts.length > 1 && (
          <label className="flex min-w-0 items-center gap-2 py-1 text-sm font-medium pointer-coarse:py-2">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={everyAccount}
              onChange={(event) => {
                onChange(
                  event.target.checked
                    ? [
                        ...accounts.map((account) => ({ account_id: account.id, folder: ALL_FOLDERS })),
                        ...chosen.filter((source) => !accounts.some((account) => account.id === source.account_id)),
                      ].slice(0, MAX_VIEW_FOLDERS)
                    : chosen.filter((source) => source.folder !== ALL_FOLDERS),
                )
              }}
            />
            <span className="truncate">{t('search.in.everyAccount')}</span>
          </label>
        )}
        {accounts.map((account) => (
          <AccountFolderChecks
            key={account.id}
            account={account}
            chosen={chosen}
            full={full}
            everyFolder={everyFolder}
            onToggle={(folder, on) => {
              toggle(account.id, folder, on)
            }}
          />
        ))}
      </div>
      <p id={`${id}-count`} aria-live="polite" className="text-xs text-muted-foreground">
        {chosen.length === 0
          ? (noneNote ?? t('views.noFolderChosen'))
          : full
            ? (fullNote ?? t('views.foldersFull', { count: MAX_VIEW_FOLDERS }))
            : t('views.foldersChosen', { count: chosen.length })}
      </p>
    </fieldset>
  )
}

/** An account's every folder, as a search's `in:*`. */
const ALL_FOLDERS = '*'

/**
 * An account's folders as a tree of checkboxes, those that hold mail checkable; `full`, no more can
 * be checked; `everyFolder`, its every folder offered first: checking it clears the others, which
 * stay disabled while it is on (it reads them already).
 */
function AccountFolderChecks({
  account,
  chosen,
  full,
  everyFolder,
  onToggle,
}: {
  account: Account
  chosen: readonly ViewSource[]
  full: boolean
  everyFolder: boolean
  onToggle: (folder: string, on: boolean) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const { state, retry } = useAccountFolders(account.id)
  const mine = chosen.filter((source) => source.account_id === account.id && source.folder !== ALL_FOLDERS)
  const all = namesFolder(chosen, account.id, ALL_FOLDERS)
  // Chosen folders the account's tree does not show (deleted or renamed elsewhere, or the tree
  // failed to load): listed checked, so that they can be unchecked.
  const unmatched =
    state.kind === 'loading'
      ? []
      : mine.filter(({ folder }) => state.kind === 'failed' || !state.value.some((each) => each.selectable && isSameFolder(each.path, folder)))
  return (
    <fieldset className="flex min-w-0 flex-col gap-1">
      <legend className="text-xs font-medium text-muted-foreground">{account.display_name}</legend>
      {(everyFolder || all) && (
        <label className="flex min-w-0 items-center gap-2 py-1 text-sm pointer-coarse:py-2">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={all}
            disabled={full && !all}
            onChange={(event) => {
              onToggle(ALL_FOLDERS, event.target.checked)
            }}
          />
          <span className="truncate">{t('search.in.everyFolder')}</span>
        </label>
      )}
      {state.kind === 'loading' && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('triage.loadingFolders')}
        </p>
      )}
      {state.kind === 'failed' && (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-sm text-destructive">
            {mailErrorMessage(t, state.error, t('triage.foldersFailed'))}
          </p>
          <Button variant="outline" size="xs" onClick={retry}>
            {t('auth.retry')}
          </Button>
        </div>
      )}
      {state.kind === 'loaded' && (
        <FolderChecks
          nodes={folderTree(state.value)}
          isChosen={(folder) => namesFolder(chosen, account.id, folder)}
          full={full}
          locked={all}
          onToggle={onToggle}
        />
      )}
      {unmatched.length > 0 && (
        <ul className="flex flex-col">
          {unmatched.map(({ folder }) => (
            <li key={folder} className="flex min-w-0">
              <label title={folder} className="flex min-w-0 items-center gap-2 py-1 text-sm text-muted-foreground pointer-coarse:py-2">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked
                  onChange={() => {
                    onToggle(folder, false)
                  }}
                />
                <span className="truncate">{t('views.folderMissing', { folder })}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  )
}

function FolderChecks({
  nodes,
  isChosen,
  full,
  locked = false,
  onToggle,
}: {
  nodes: readonly FolderNode[]
  isChosen: (folder: string) => boolean
  full: boolean
  /** Every one disabled: the account's every folder is chosen. */
  locked?: boolean
  onToggle: (folder: string, on: boolean) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  return (
    <ul className="flex flex-col">
      {nodes.map((node) => {
        const folder = node.folder?.selectable === true ? node.folder : null
        const checked = folder !== null && isChosen(folder.path)
        return (
          <li key={node.path} className="flex min-w-0 flex-col">
            {folder === null ? (
              <span title={node.path} className="truncate py-1 text-sm text-muted-foreground">
                {node.name}
              </span>
            ) : (
              <label title={node.path} className="flex min-w-0 items-center gap-2 py-1 text-sm pointer-coarse:py-2">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={checked}
                  disabled={locked || (full && !checked)}
                  onChange={(event) => {
                    onToggle(folder.path, event.target.checked)
                  }}
                />
                <span className="truncate">{folder.role === null ? node.name : t(`roles.${folder.role}`)}</span>
              </label>
            )}
            {node.children.length > 0 && (
              <div className="pl-5">
                <FolderChecks nodes={node.children} isChosen={isChosen} full={full} locked={locked} onToggle={onToggle} />
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}
