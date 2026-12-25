import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiRequestError } from '@/api/http.ts'
import { AuthContext } from '@/auth/auth-context.ts'

import { LoginScreen } from './login-screen.tsx'

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status })
}

function stubConfig(
  config: { enabled: boolean; name: string | null; password_sign_in?: boolean } | 'missing',
): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) => {
      if (path === '/api/v1/auth/oidc/config' && config !== 'missing') {
        return Promise.resolve(json(200, config))
      }
      return Promise.resolve(json(404, { detail: 'Not Found' }))
    }),
  )
}

const reject = (): Promise<void> => Promise.reject(new Error('not in this test'))

function renderSignedOut(signIn: () => Promise<void> = reject): void {
  render(
    <AuthContext
      value={{
        status: 'signed-out',
        features: new Set(),
        signIn,
        signOut: reject,
        changeTimeZone: reject,
        changeMarkReadSubfolders: reject,
        changeIndexMaxAge: reject,
        changeConversations: reject,
        changeImageProxy: reject,
        changeImagesOnArrival: reject,
        changeInboxSubfolders: reject,
        changeShownViews: reject,
        changeUndoSend: reject,
        changeNotificationActions: reject,
        changeLearning: reject,
        changeAppearance: reject,
        recheck: vi.fn(),
      }}
    >
      <LoginScreen />
    </AuthContext>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('LoginScreen and SSO', () => {
  it('offers the identity provider when SSO is on, coming back to this page', async () => {
    window.history.replaceState(null, '', '/filters/3?tab=runs')
    stubConfig({ enabled: true, name: 'Authentik' })
    renderSignedOut()
    const button = await screen.findByRole('link', { name: 'Sign in with Authentik' })
    const target = new URL(button.getAttribute('href') ?? '', 'https://mailroom.test')
    expect(target.pathname).toBe('/api/v1/auth/oidc/start')
    expect(target.searchParams.get('intent')).toBe('login')
    expect(target.searchParams.get('return_to')).toBe('/filters/3?tab=runs')
  })

  it.each([{ enabled: false, name: null }, 'missing' as const])(
    'shows only the password form when SSO is off (%o)',
    async (config) => {
      stubConfig(config)
      renderSignedOut()
      expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(screen.queryByRole('link')).not.toBeInTheDocument()
    },
  )

  it('says why an SSO sign-in came back refused, then drops it from the address', async () => {
    window.history.replaceState(null, '', '/accounts?sso_error=not_linked')
    stubConfig({ enabled: true, name: 'Authentik' })
    renderSignedOut()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That sign-in is not linked to a Mailroom user.',
    )
    expect(window.location.search).toBe('')
    const button = await screen.findByRole('link', { name: 'Sign in with Authentik' })
    const target = new URL(button.getAttribute('href') ?? '', 'https://mailroom.test')
    expect(target.searchParams.get('return_to')).toBe('/accounts')
  })

  it('shows only the provider while passwords are off', async () => {
    window.history.replaceState(null, '', '/?sso_error=not_linked')
    stubConfig({ enabled: true, name: 'Authentik', password_sign_in: false })
    renderSignedOut()
    expect(await screen.findByRole('link', { name: 'Sign in with Authentik' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument()
    expect(screen.queryByText('or')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Ask your administrator.')
  })

  it('drops the password form when passwords were turned off meanwhile', async () => {
    stubConfig({ enabled: true, name: 'Authentik' })
    renderSignedOut(() => {
      stubConfig({ enabled: true, name: 'Authentik', password_sign_in: false })
      return Promise.reject(new ApiRequestError(403, { detail: { code: 'password_sign_in_off' } }, 'Off'))
    })
    await userEvent.type(await screen.findByLabelText('Username'), 'alice')
    await userEvent.type(screen.getByLabelText('Password'), 'a long enough password')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => {
      expect(screen.queryByLabelText('Password')).not.toBeInTheDocument()
    })
    expect(screen.getByRole('alert')).toHaveTextContent('Passwords are off here')
    expect(screen.getByRole('link', { name: 'Sign in with Authentik' })).toBeInTheDocument()
  })
})
