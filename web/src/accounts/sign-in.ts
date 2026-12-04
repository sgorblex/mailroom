import { useEffect, useState } from 'react'
import type { TFunction } from 'i18next'

import type { Account, SignInProvider } from '@/api/accounts.ts'

/** How each provider is named on its button: its own name, in every language. */
export const PROVIDER_LABELS: Record<SignInProvider, string> = { google: 'Google', microsoft: 'Microsoft' }

/** Sends the browser to `url`, the provider's sign-in page (apart, so tests can watch it). */
export function goTo(url: string): void {
  window.location.assign(url)
}

/** The IMAP hosts of the providers an account signs in through, as their presets set them. */
const PROVIDER_HOSTS: Record<string, SignInProvider> = {
  'imap.gmail.com': 'google',
  'imap.googlemail.com': 'google',
  'outlook.office365.com': 'microsoft',
  'imap-mail.outlook.com': 'microsoft',
}

/** The provider an account on a password could sign in through instead, by its IMAP host. */
export function providerOf(account: Account): SignInProvider | null {
  return account.sign_in ?? PROVIDER_HOSTS[account.imap.host.toLowerCase()] ?? null
}

/** What a sign-in through the provider came back with, from the address the API sent the browser to. */
export type SignInOutcome = { kind: 'signed-in'; provider: string } | { kind: 'failed'; code: string }

const PARAMS = ['signed_in', 'sign_in_error'] as const

/**
 * The outcome of a sign-in the API sent the browser back from, read once and then dropped from
 * the address bar so a reload does not say it again; `null` when this page was not one.
 */
export function useSignInOutcome(): SignInOutcome | null {
  const [outcome] = useState<SignInOutcome | null>(() => {
    const query = new URLSearchParams(window.location.search)
    const provider = query.get('signed_in')
    const code = query.get('sign_in_error')
    if (code !== null) {
      return { kind: 'failed', code }
    }
    return provider === null ? null : { kind: 'signed-in', provider }
  })
  useEffect(() => {
    if (outcome !== null) {
      const url = new URL(window.location.href)
      for (const param of PARAMS) {
        url.searchParams.delete(param)
      }
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    }
  }, [outcome])
  return outcome
}

/** The outcome in the reader's language. */
export function signInOutcomeMessage(t: TFunction, outcome: SignInOutcome): string {
  if (outcome.kind === 'signed-in') {
    const labels: Partial<Record<string, string>> = PROVIDER_LABELS
    const provider = labels[outcome.provider] ?? outcome.provider
    return t('accounts.signIn.done', { provider })
  }
  switch (outcome.code) {
    case 'other_address':
      return t('accounts.signIn.errors.otherAddress')
    case 'denied':
      return t('accounts.signIn.errors.denied')
    case 'state_invalid':
      return t('accounts.signIn.errors.stateInvalid')
    case 'unavailable':
      return t('accounts.signIn.errors.unavailable')
    case 'busy':
      return t('accounts.signIn.errors.busy')
    default:
      return t('accounts.signIn.errors.failed')
  }
}
