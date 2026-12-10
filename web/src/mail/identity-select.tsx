import { useId, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import type { Account, AccountId, Identity } from '@/api/accounts.ts'

import { addressFull } from './format.ts'
import { MAIL_NS } from './i18n.ts'
import { defaultIdentity } from './signature.ts'

function label(identity: Identity): string {
  return addressFull({ name: identity.name ?? '', address: identity.address })
}

/** The composer's `From`: a choice among the identities of every account that can send. */
export function IdentitySelect({
  accounts,
  account,
  value,
  onChange,
}: {
  accounts: Account[]
  /** The account the message goes from. */
  account: Account | undefined
  value: string | null
  onChange: (account: AccountId, address: string) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const id = useId()
  const fallback = defaultIdentity(account?.identities ?? [])
  const offered = accounts.filter((each) => each.identities.length > 0 && (each.send_mode !== 'off' || each.id === account?.id))
  // An address is one account's only (the server refuses a second), so it tells the account too.
  const choices = offered.flatMap((each) => each.identities.map((identity) => ({ account: each.id, identity })))
  if (fallback === undefined || choices.length < 2) {
    return (
      <p className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">{t('message.from')}</span>
        <span className="break-words">{fallback === undefined ? account?.login : label(fallback)}</span>
      </p>
    )
  }
  const options = (identities: Identity[]): ReactElement[] =>
    identities.map((identity) => (
      <option key={identity.address} value={identity.address}>
        {label(identity)}
      </option>
    ))
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm text-muted-foreground">
        {t('message.from')}
      </label>
      <select
        id={id}
        className="h-9 min-w-0 rounded-md border bg-background px-2 text-sm text-foreground"
        value={value ?? fallback.address}
        onChange={(event) => {
          const chosen = choices.find((each) => each.identity.address === event.target.value)
          if (chosen !== undefined) {
            onChange(chosen.account, chosen.identity.address)
          }
        }}
      >
        {offered.length === 1
          ? options(offered[0]?.identities ?? [])
          : offered.map((each) => (
              <optgroup key={each.id} label={each.display_name}>
                {options(each.identities)}
              </optgroup>
            ))}
      </select>
    </div>
  )
}
