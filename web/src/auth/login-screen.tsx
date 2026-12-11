import { useState, type ReactElement, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiRequestError, apiErrorMessage } from '@/api/http.ts'
import { ssoStartUrl } from '@/api/sso.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { currentReturnTo, ssoErrorMessage, useSignInWays, useSsoError } from '@/auth/sso.ts'
import { Button } from '@/components/ui/button.tsx'
import { buttonVariants } from '@/components/ui/button-variants.ts'
import { Input } from '@/components/ui/input.tsx'
import { usePageTitle } from '@/lib/page-title.ts'

/**
 * Shown in place of any page while signed out, so the URL survives signing in. The password form
 * waits to know that passwords work, rather than show and go.
 */
export function LoginScreen(): ReactElement {
  const { t } = useTranslation()
  const auth = useAuth()
  const ended = auth.status === 'signed-out' && auth.ended === true
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const { sso, passwords } = useSignInWays(reloadKey)
  const ssoError = useSsoError()

  function failureMessage(failure: unknown): string {
    if (failure instanceof ApiRequestError && failure.status === 401) {
      return t('login.wrongCredentials')
    }
    if (failure instanceof ApiRequestError && failure.status === 429) {
      return t('login.tooManyAttempts')
    }
    if (failure instanceof ApiRequestError && failure.code === 'password_sign_in_off') {
      return t('login.passwordsOff')
    }
    return apiErrorMessage(failure, t('login.unknownError'))
  }

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      await auth.signIn(username, password)
    } catch (failure) {
      setError(failureMessage(failure))
      setSubmitting(false)
      if (failure instanceof ApiRequestError && failure.code === 'password_sign_in_off') {
        // Turned off since this screen opened: show it as it is now.
        setReloadKey((value) => value + 1)
      }
    }
  }

  usePageTitle(t('login.signIn'))

  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 p-6">
      <h1 className="text-2xl font-semibold tracking-tight">{t('appName')}</h1>
      {ended && <p role="status">{t('login.sessionEnded')}</p>}
      {ssoError !== null && (
        <p role="alert" className="text-sm text-destructive">
          {ssoErrorMessage(t, ssoError, passwords !== false)}
        </p>
      )}
      {passwords === false && error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {passwords === true && (
        <form className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
          <label htmlFor="login-username" className="text-sm font-medium">
            {t('login.username')}
          </label>
          <Input
            id="login-username"
            autoComplete="username"
            maxLength={64}
            autoCapitalize="none"
            spellCheck={false}
            required
            value={username}
            aria-invalid={error !== null}
            aria-describedby={error === null ? undefined : 'login-error'}
            onChange={(event) => {
              setUsername(event.target.value)
            }}
          />
          <label htmlFor="login-password" className="text-sm font-medium">
            {t('login.password')}
          </label>
          <Input
            id="login-password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            aria-invalid={error !== null}
            aria-describedby={error === null ? undefined : 'login-error'}
            onChange={(event) => {
              setPassword(event.target.value)
            }}
          />
          {error !== null && (
            <p id="login-error" role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" disabled={submitting || username.trim() === '' || password === ''}>
            {t('login.signIn')}
          </Button>
        </form>
      )}
      {sso?.enabled === true && sso.name !== null && (
        <>
          {passwords === true && (
            <p className="text-center text-sm text-muted-foreground">{t('sso.or')}</p>
          )}
          <a
            className={buttonVariants({ variant: passwords === true ? 'outline' : 'default' })}
            href={ssoStartUrl('login', currentReturnTo())}
          >
            {t('sso.signInWith', { name: sso.name })}
          </a>
        </>
      )}
    </main>
  )
}
