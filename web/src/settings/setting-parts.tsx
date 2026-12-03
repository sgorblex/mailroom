import { useId, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { Account } from '@/api/accounts.ts'
import { SELECT } from '@/settings/setting-row.tsx'

/** A setting's `Default: …` line; its id goes in the field's `aria-describedby`. */
export function DefaultHint({ id, value }: { id?: string; value: string }): ReactElement {
  const { t } = useTranslation()
  return (
    <p id={id} className="text-xs text-muted-foreground">
      {t('settings.default', { value })}
    </p>
  )
}

/**
 * What a section holds for each of the user's accounts, one account at a time, with a picker of
 * them when there are several (named `label`). The account shown stays so while the list
 * is reordered or grows; the first one is shown at first and when the one shown is removed. An
 * account once shown stays on the page, hidden, so what was typed for it survives looking at
 * another, and leaving the page still asks.
 */
export function EachAccount({
  accounts,
  label,
  children,
}: {
  accounts: readonly Account[]
  /** The picker's name, saying what is picked for (`settings.accountFor.<section>`). */
  label: string
  children: (account: Account) => ReactNode
}): ReactElement | null {
  const pickerId = useId()
  const [chosen, setChosen] = useState<Account['id'] | null>(null)
  const [seen, setSeen] = useState<ReadonlySet<Account['id']>>(new Set())
  const current = accounts.find((account) => account.id === chosen) ?? accounts[0]
  if (current !== undefined && current.id !== chosen) {
    // Pinned: neither a reorder nor an account added changes (and so unmounts) the one shown.
    setChosen(current.id)
  }
  if (current === undefined) {
    return null
  }
  return (
    <div className="flex flex-col gap-3">
      {accounts.length > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={pickerId} className="text-sm font-medium">
            {label}
          </label>
          <select
            id={pickerId}
            className={SELECT}
            value={String(current.id)}
            onChange={(event) => {
              const next = accounts.find((account) => String(account.id) === event.target.value)
              if (next !== undefined) {
                setSeen(new Set([...seen, current.id]))
                setChosen(next.id)
              }
            }}
          >
            {accounts.map((account) => (
              <option key={account.id} value={String(account.id)}>
                {account.display_name}
              </option>
            ))}
          </select>
        </div>
      )}
      {accounts
        .filter((account) => account.id === current.id || seen.has(account.id))
        .map((account) => (
          <div key={account.id} hidden={account.id !== current.id}>
            {children(account)}
          </div>
        ))}
    </div>
  )
}
