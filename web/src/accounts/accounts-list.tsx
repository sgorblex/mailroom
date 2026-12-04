import { useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'

import { addAccount } from '@/api/accounts.ts'
import { apiErrorMessage } from '@/api/http.ts'
import { AccountForm } from '@/accounts/account-form.tsx'
import { AccountName } from '@/accounts/account-name.tsx'
import { useAccounts, useAccountsChanged } from '@/accounts/accounts-query.ts'
import { noPasswordMessage } from '@/accounts/messages.ts'
import { signInOutcomeMessage, useSignInOutcome } from '@/accounts/sign-in.ts'
import { Button } from '@/components/ui/button.tsx'

/** The signed-in user's mail accounts, each opening its own settings, and Add an account. */
export function AccountsList(): ReactElement {
  const { t } = useTranslation()
  const accounts = useAccounts('always')
  const changed = useAccountsChanged()
  const [adding, setAdding] = useState(false)
  const outcome = useSignInOutcome()
  const addTrigger = useRef<HTMLButtonElement>(null)

  function closeAdding(): void {
    setAdding(false)
    // The form that held focus is gone.
    requestAnimationFrame(() => addTrigger.current?.focus())
  }

  return (
    <section aria-labelledby="accounts-title" className="flex flex-col">
      {/* Named by its page's own title, Accounts: kept for the section's name, not shown twice. */}
      <h3 id="accounts-title" className="sr-only">
        {t('accounts.title')}
      </h3>
      {outcome !== null && (
        <p role="status" className={`px-4 py-3 text-sm md:px-5 ${outcome.kind === 'failed' ? 'text-destructive' : ''}`}>
          {signInOutcomeMessage(t, outcome)}
        </p>
      )}
      {accounts.isPending && (
        <p role="status" className="px-4 py-3 text-sm text-muted-foreground md:px-5">
          {t('accounts.loading')}
        </p>
      )}
      {accounts.isError && (
        <div className="flex flex-col items-start gap-3 px-4 py-3 md:px-5">
          <p role="alert">{apiErrorMessage(accounts.error, t('accounts.loadFailed'))}</p>
          <Button variant="outline" size="sm" onClick={() => void accounts.refetch()}>
            {t('auth.retry')}
          </Button>
        </div>
      )}
      {accounts.data?.length === 0 && <p className="px-4 py-3 text-sm text-muted-foreground md:px-5">{t('accounts.none')}</p>}
      {accounts.data !== undefined && accounts.data.length > 0 && (
        <ul aria-label={t('accounts.title')} className="flex flex-col divide-y">
          {accounts.data.map((account) => (
            <li key={account.id}>
              <Link
                to="/settings/accounts/$accountId"
                params={{ accountId: String(account.id) }}
                className="flex min-h-11 items-center gap-3 px-4 py-3 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:px-5"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <AccountName account={account} className="font-medium" />
                  <span className="truncate text-sm text-muted-foreground">
                    {account.login} · {account.imap.host}:{String(account.imap.port)}
                  </span>
                  {!account.has_password && <span className="text-sm text-destructive">{noPasswordMessage(t, account)}</span>}
                </span>
                <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <div className="border-t px-4 py-3 md:px-5">
        {adding ? (
          <AccountForm
            save={async (fields) => {
              await addAccount({ ...fields, password: fields.password ?? '' })
              setAdding(false)
              changed()
            }}
            onCancel={closeAdding}
          />
        ) : (
          <Button
            ref={addTrigger}
            className="self-start pointer-coarse:h-11"
            onClick={() => {
              setAdding(true)
            }}
          >
            {t('accounts.add')}
          </Button>
        )}
      </div>
    </section>
  )
}
