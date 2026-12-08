import { X } from 'lucide-react'
import { useId, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { AccountName } from '@/accounts/account-name.tsx'
import { useAccounts } from '@/accounts/accounts-query.ts'
import type { Account, AccountId } from '@/api/accounts.ts'
import { MAX_SOURCES, type Source } from '@/api/filters.ts'
import { Button } from '@/components/ui/button.tsx'

import { folderLabel } from './describe.ts'
import { FolderPicker, selectClass } from './folder-picker.tsx'
import { useFolders } from './folders.ts'
import { FILTERS_NS } from './i18n.ts'

/** A folder as chosen folders keep it: INBOX in capitals. */
function withInboxCapitals(folder: readonly string[]): string[] {
  return folder[0]?.toUpperCase() === 'INBOX' ? ['INBOX', ...folder.slice(1)] : [...folder]
}

function sameSource(a: Source, b: Source): boolean {
  return a.account_id === b.account_id && withInboxCapitals(a.folder).join('\u0000') === withInboxCapitals(b.folder).join('\u0000')
}

/**
 * The folders a rule set on chosen folders runs on, of any of the user's accounts: each listed with
 * its account, removable, and more added by picking an account and one of its folders. A folder is
 * listed once; an account no longer the user's still shows, as removed.
 */
export function ChosenFoldersField({
  value,
  invalid = false,
  onChange,
}: {
  value: Source[]
  invalid?: boolean
  onChange: (sources: Source[]) => void
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const prefix = useId()
  const accounts = useAccounts().data ?? []
  // The first account until one is picked: the accounts may load after the form opens.
  const [pickedAccount, setAccount] = useState<AccountId | null>(null)
  const account = pickedAccount ?? accounts[0]?.id ?? null
  const [folder, setFolder] = useState<string[] | null>(null)
  const folders = useFolders(account)
  const accountOf = (id: AccountId): Pick<Account, 'display_name' | 'colour'> =>
    accounts.find((candidate) => candidate.id === id) ?? {
      display_name: t('accounts.unknown', { ns: 'common' }),
      colour: null,
    }
  const picked: Source | null = account === null || folder === null ? null : { account_id: account, folder }
  const listed = picked !== null && value.some((source) => sameSource(source, picked))
  const full = value.length >= MAX_SOURCES

  function add(): void {
    if (picked === null || listed || full) {
      return
    }
    onChange([...value, { account_id: picked.account_id, folder: withInboxCapitals(picked.folder) }])
    setFolder(null)
    // Add is disabled until another folder is picked: focus goes back to the folder picker.
    requestAnimationFrame(() => document.getElementById(`${prefix}-folder`)?.focus())
  }

  return (
    <fieldset className="flex flex-col gap-2 sm:col-span-2">
      <legend className="mb-1 text-sm font-medium">{t('filters.chosen.title')}</legend>
      {value.length === 0 ? (
        <p className={invalid ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>{t('filters.chosen.none')}</p>
      ) : (
        <ul aria-label={t('filters.chosen.title')} className="flex flex-col divide-y rounded-md border text-sm">
          {value.map((source) => {
            const label = folderLabel(source.folder)
            const owner = accountOf(source.account_id)
            return (
              <li
                key={`${String(source.account_id)}\u0000${source.folder.join('\u0000')}`}
                className="flex items-center justify-between gap-2 py-1 pr-1 pl-3"
              >
                <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                  <span className="break-all">{label}</span>
                  <AccountName account={owner} className="text-muted-foreground" />
                </span>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t('filters.chosen.remove', { folder: label, account: owner.display_name })}
                  onClick={() => {
                    onChange(value.filter((other) => !sameSource(other, source)))
                    // Its row goes: focus moves to the account picker below the list.
                    requestAnimationFrame(() => document.getElementById(`${prefix}-account`)?.focus())
                  }}
                >
                  <X aria-hidden />
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] sm:items-end">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${prefix}-account`} className="text-sm">
            {t('filters.chosen.account')}
          </label>
          <select
            id={`${prefix}-account`}
            className={selectClass}
            value={account === null ? '' : String(account)}
            onChange={(event) => {
              setAccount(event.target.value === '' ? null : Number(event.target.value))
              setFolder(null)
            }}
          >
            {accounts.map((candidate) => (
              <option key={candidate.id} value={String(candidate.id)}>
                {candidate.display_name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${prefix}-folder`} className="text-sm">
            {t('filters.chosen.folder')}
          </label>
          <FolderPicker
            id={`${prefix}-folder`}
            label={t('filters.chosen.folder')}
            folders={folders}
            value={folder}
            onChange={setFolder}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={picked === null || listed || full}
          aria-describedby={listed || full ? `${prefix}-why` : undefined}
          onClick={add}
        >
          {t('filters.chosen.add')}
        </Button>
      </div>
      {folders.kind === 'failed' && (
        <p className="text-sm text-muted-foreground">{t('filters.foldersUnavailable', { message: folders.message })}</p>
      )}
      <p id={`${prefix}-why`} role="status" className="text-sm text-muted-foreground empty:hidden">
        {full ? t('filters.chosen.full', { max: MAX_SOURCES }) : listed ? t('filters.chosen.already') : null}
      </p>
      <p className="text-sm text-muted-foreground">{t('filters.chosen.hint')}</p>
    </fieldset>
  )
}
