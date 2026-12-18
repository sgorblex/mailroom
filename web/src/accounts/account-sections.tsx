import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'

import { accountSignatures, changeAccount, removeAccount, testAccount } from '@/api/accounts.ts'
import { setRunFilters } from '@/api/filters.ts'
import { AccountForm } from '@/accounts/account-form.tsx'
import { accountErrorMessage, loginTestMessage, noPasswordMessage } from '@/accounts/messages.ts'
import { signInOutcomeMessage, useSignInOutcome } from '@/accounts/sign-in.ts'
import { useMailLayer } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { READ_ON_MOUNT, signaturesKey } from '@/mail/queries.ts'
import { SETTING_DEFAULTS } from '@/settings/defaults.ts'
import type { AccountSectionProps } from '@/settings/registry.ts'
import { DefaultHint } from '@/settings/setting-parts.tsx'
import { EditorRow, ROW_BUTTON, SettingRow } from '@/settings/setting-row.tsx'

/**
 * One account's name, colour and addresses (with its sending, where agents send), edited below the
 * row; the row says how many addresses it has and, where the app sends, how many are signed.
 */
export function AccountIdentity({ account, onChange }: AccountSectionProps): ReactElement {
  const { t } = useTranslation()
  const sends = useMailLayer()
  const signatures = useQuery({
    queryKey: signaturesKey(account.id),
    queryFn: ({ signal }) => accountSignatures(account.id, signal),
    enabled: sends,
    ...READ_ON_MOUNT,
  })
  const signed = signatures.data?.filter((each) => each.signatures.length > 0).length
  const addresses = t('accounts.addressesCount', { count: account.identities.length })
  return (
    <EditorRow
      titleId={`account-identity-${String(account.id)}-title`}
      title={t('settings.sections.account-identity.title')}
      description={<p>{signed === undefined ? addresses : t('accounts.addressesSigned', { addresses, count: signed })}</p>}
      open={t('settings.edit')}
      openName={t('accounts.editIdentity', { account: account.display_name })}
    >
      {(close) => (
        <AccountForm
          account={account}
          part="identity"
          save={async (fields) => {
            await changeAccount(account.id, fields)
            close()
            onChange()
          }}
          onCancel={close}
        />
      )}
    </EditorRow>
  )
}

type Mode = 'idle' | 'editing' | 'confirming-removal'

/**
 * One account's server and password: test the login, edit them (below the row), or remove the
 * account (back to the list).
 */
export function AccountServer({ account, onChange }: AccountSectionProps): ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [mode, setMode] = useState<Mode>('idle')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null)
  const outcome = useSignInOutcome()
  const editTrigger = useRef<HTMLButtonElement>(null)
  const removeTrigger = useRef<HTMLButtonElement>(null)
  const confirmRemoval = useRef<HTMLButtonElement>(null)
  /** The mode being left, so focus goes back to the button that opened it. */
  const returnFocus = useRef<Mode | null>(null)

  useEffect(() => {
    if (mode === 'confirming-removal') {
      confirmRemoval.current?.focus()
    } else if (mode === 'idle' && returnFocus.current !== null) {
      const trigger = returnFocus.current === 'editing' ? editTrigger : removeTrigger
      returnFocus.current = null
      trigger.current?.focus()
    }
  }, [mode])

  function enter(next: Mode): void {
    if (next === 'idle') {
      returnFocus.current = mode
    }
    setMode(next)
    setError(null)
    setTestResult(null)
  }

  async function test(): Promise<void> {
    setPending(true)
    setError(null)
    setTestResult(null)
    try {
      const result = await testAccount(account.id)
      setTestResult({ ok: result.ok, message: loginTestMessage(t, result, account) })
    } catch (failure) {
      setError(accountErrorMessage(t, failure, t('accounts.actionFailed'), account))
    } finally {
      setPending(false)
    }
  }

  async function remove(): Promise<void> {
    setPending(true)
    setError(null)
    try {
      await removeAccount(account.id)
      // The page goes with the account; `pending` stays so nothing is sent twice. Nothing is left
      // unsaved on a page whose account is gone.
      await navigate({ to: '/settings/accounts', replace: true, ignoreBlocker: true })
      onChange()
    } catch (failure) {
      setError(accountErrorMessage(t, failure, t('accounts.actionFailed'), account))
      setPending(false)
    }
  }

  const titleId = `account-server-${String(account.id)}-title`
  return (
    <SettingRow
      titleId={titleId}
      title={t('settings.sections.account-server.title')}
      description={
        <>
          <p className="break-words">
            {account.login} · {account.imap.host}:{String(account.imap.port)}
          </p>
          {outcome !== null && (
            <p role="status" className={outcome.kind === 'failed' ? 'text-destructive' : undefined}>
              {signInOutcomeMessage(t, outcome)}
            </p>
          )}
          {!account.has_password && <p className="text-destructive">{noPasswordMessage(t, account)}</p>}
        </>
      }
      control={
        <>
          <Button
            variant="outline"
            size="sm"
            className={ROW_BUTTON}
            disabled={pending || mode !== 'idle'}
            aria-label={t('accounts.testAccount', { account: account.display_name })}
            onClick={() => void test()}
          >
            {t('accounts.test')}
          </Button>
          <Button
            ref={editTrigger}
            variant="outline"
            size="sm"
            className={ROW_BUTTON}
            aria-label={t('accounts.editServer', { account: account.display_name })}
            aria-expanded={mode === 'editing'}
            onClick={() => {
              enter(mode === 'editing' ? 'idle' : 'editing')
            }}
          >
            {t('accounts.edit')}
          </Button>
          <Button
            ref={removeTrigger}
            variant="outline"
            size="sm"
            className={ROW_BUTTON}
            disabled={mode === 'confirming-removal'}
            aria-label={t('accounts.removeAccount', { account: account.display_name })}
            onClick={() => {
              enter('confirming-removal')
            }}
          >
            {t('accounts.remove')}
          </Button>
        </>
      }
    >
      {mode === 'editing' && (
        <AccountForm
          account={account}
          part="server"
          save={async (fields) => {
            await changeAccount(account.id, fields)
            returnFocus.current = 'editing'
            setMode('idle')
            onChange()
          }}
          onCancel={() => {
            enter('idle')
          }}
        />
      )}
      {mode === 'confirming-removal' && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm">{t('accounts.confirmRemoval', { account: account.display_name })}</p>
          <Button ref={confirmRemoval} variant="destructive" size="sm" className={ROW_BUTTON} disabled={pending} onClick={() => void remove()}>
            {t('accounts.confirmRemove')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className={ROW_BUTTON}
            onClick={() => {
              enter('idle')
            }}
          >
            {t('accounts.cancel')}
          </Button>
        </div>
      )}
      {testResult !== null && (
        <p role={testResult.ok ? 'status' : 'alert'} className={testResult.ok ? 'text-sm' : 'text-sm text-destructive'}>
          {testResult.message}
        </p>
      )}
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </SettingRow>
  )
}

/** Whether the worker runs the account's filters. */
export function AccountRunFilters({ account }: AccountSectionProps): ReactElement {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [runFilters, setRunFiltersState] = useState(account.run_filters === true)
  const hintId = `account-${String(account.id)}-run-filters-hint`
  const defaultId = `account-${String(account.id)}-run-filters-default`

  async function toggle(): Promise<void> {
    setPending(true)
    setError(null)
    try {
      setRunFiltersState(await setRunFilters(account.id, !runFilters))
    } catch (failure) {
      setError(accountErrorMessage(t, failure, t('accounts.actionFailed'), account))
    } finally {
      setPending(false)
    }
  }

  return (
    <SettingRow
      titleId={`account-run-filters-${String(account.id)}-title`}
      title={t('accounts.runFilters')}
      description={
        <>
          <p id={hintId}>{runFilters ? t('accounts.runFiltersOnHint') : t('accounts.runFiltersOffHint')}</p>
          <DefaultHint id={defaultId} value={SETTING_DEFAULTS.run_filters ? t('settings.on') : t('settings.off')} />
        </>
      }
      control={
        <Switch
          checked={runFilters}
          aria-label={t('accounts.runFiltersOn', { account: account.display_name })}
          aria-describedby={`${hintId} ${defaultId}`}
          disabled={pending}
          onCheckedChange={() => void toggle()}
        />
      }
    >
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </SettingRow>
  )
}
