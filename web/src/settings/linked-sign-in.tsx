import { useCallback, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiRequestError, apiErrorMessage } from '@/api/http.ts'
import { listIdentities, ssoStartUrl, unlinkIdentity, type Identity } from '@/api/sso.ts'
import { currentReturnTo, ssoErrorMessage, useSsoConfig, useSsoError } from '@/auth/sso.ts'
import { ConfirmRemoval } from '@/components/confirm-removal.tsx'
import { Button } from '@/components/ui/button.tsx'
import { buttonVariants } from '@/components/ui/button-variants.ts'
import { useLoad } from '@/lib/use-load.ts'
import { ROW_BUTTON, SettingRow } from '@/settings/setting-row.tsx'

/**
 * The user's linked sign-ins: each lets them sign in through the identity provider, and unlinks
 * after a confirm. Hidden while SSO is off and nothing is linked.
 */
export function LinkedSignIn(): ReactElement | null {
  const { t } = useTranslation()
  const sso = useSsoConfig()
  const ssoError = useSsoError()
  const [reloadKey, setReloadKey] = useState(0)
  const [failure, setFailure] = useState<string | null>(null)
  const [pending, setPending] = useState<number | null>(null)
  const [confirming, setConfirming] = useState<number | null>(null)
  // Each row's Unlink button, to give focus back to when its confirm is cancelled.
  const unlinkTriggers = useRef(new Map<number, HTMLButtonElement>())
  const load = useCallback((signal: AbortSignal) => listIdentities(signal), [])
  const { state } = useLoad(
    load,
    (error) => apiErrorMessage(error, t('sso.loadFailed')),
    reloadKey,
  )

  async function unlink(identity: Identity): Promise<void> {
    setPending(identity.id)
    setFailure(null)
    try {
      await unlinkIdentity(identity.id)
      setReloadKey((value) => value + 1)
    } catch (error) {
      setFailure(
        error instanceof ApiRequestError && error.code === 'only_sign_in'
          ? t('sso.onlySignIn')
          : apiErrorMessage(error, t('sso.unlinkFailed')),
      )
    } finally {
      setPending(null)
      setConfirming(null)
    }
  }

  const name = sso?.enabled === true ? sso.name : null
  const identities = state.kind === 'loaded' ? state.value : []
  if (name === null && identities.length === 0 && ssoError === null) {
    return null
  }
  const linkedHere = identities.some((identity) => identity.name !== null)
  return (
    <SettingRow
      titleId="linked-sign-in-title"
      title={t('sso.linkedTitle')}
      description={state.kind === 'loaded' && identities.length === 0 ? <p>{t('sso.noneLinked')}</p> : undefined}
      control={
        name !== null &&
        !linkedHere && (
          <a className={buttonVariants({ variant: 'outline', size: 'sm', className: ROW_BUTTON })} href={ssoStartUrl('link', currentReturnTo())}>
            {t('sso.link', { name })}
          </a>
        )
      }
    >
      {ssoError !== null && (
        <p role="alert" className="text-sm text-destructive">
          {ssoErrorMessage(t, ssoError)}
        </p>
      )}
      {state.kind === 'failed' && (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      )}
      {identities.length > 0 && (
        <ul aria-label={t('sso.linkedTitle')} className="flex flex-col divide-y rounded-lg border">
          {identities.map((identity) => {
            const label = identity.name ?? identity.issuer
            return (
              <li key={identity.id} className="flex flex-col gap-2 p-3">
                <div className="flex items-center gap-3">
                  <div className="mr-auto min-w-0">
                    <p className="truncate text-sm font-medium">{label}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {t('sso.subject', { subject: identity.subject })}
                    </p>
                  </div>
                  {confirming !== identity.id && (
                    <Button
                      ref={(button) => {
                        if (button === null) {
                          unlinkTriggers.current.delete(identity.id)
                        } else {
                          unlinkTriggers.current.set(identity.id, button)
                        }
                      }}
                      variant="outline"
                      size="sm"
                      className={ROW_BUTTON}
                      aria-label={t('sso.unlinkFrom', { name: label })}
                      disabled={pending !== null}
                      onClick={() => {
                        setConfirming(identity.id)
                        setFailure(null)
                      }}
                    >
                      {t('sso.unlink')}
                    </Button>
                  )}
                </div>
                {confirming === identity.id && (
                  <ConfirmRemoval
                    question={t('sso.confirmUnlink', { name: label })}
                    confirmLabel={t('sso.confirm')}
                    cancelLabel={t('sso.cancel')}
                    pending={pending !== null}
                    onConfirm={() => void unlink(identity)}
                    onCancel={() => {
                      setConfirming(null)
                      requestAnimationFrame(() => unlinkTriggers.current.get(identity.id)?.focus())
                    }}
                  />
                )}
              </li>
            )
          })}
        </ul>
      )}
      {failure !== null && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
    </SettingRow>
  )
}
