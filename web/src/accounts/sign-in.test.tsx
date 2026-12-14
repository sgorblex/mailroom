import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { goTo } from '@/accounts/sign-in.ts'
import { renderSettings, loadSettingsCode } from '@/test/settings-app.tsx'

await loadSettingsCode()

vi.mock('@/accounts/sign-in.ts', async (original) => ({
  ...(await original<typeof import('@/accounts/sign-in.ts')>()),
  goTo: vi.fn(),
}))

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status })
}

const GMAIL = {
  id: 1,
  name: null,
  display_name: 'me@gmail.com',
  colour: null,
  authserv_id: 'mx.google.com',
  login: 'me@gmail.com',
  send_mode: 'drafts',
  imap: { host: 'imap.gmail.com', port: 993, tls: 'implicit' },
  smtp: { host: 'smtp.gmail.com', port: 465, tls: 'implicit' },
  identities: [{ address: 'me@gmail.com', name: null, default: true }],
  auto_approve: [],
  has_password: true,
  sign_in: 'google',
}

function suggestion(provider: 'Gmail' | 'Microsoft'): unknown {
  const gmail = provider === 'Gmail'
  return {
    source: 'preset',
    origin: null,
    provider,
    supported: true,
    note: gmail ? 'app_password' : 'oauth_required',
    login: 'address',
    imap: { host: gmail ? 'imap.gmail.com' : 'outlook.office365.com', port: 993, tls: 'implicit', outside_domain: false },
    smtp: { host: gmail ? 'smtp.gmail.com' : 'smtp.office365.com', port: 465, tls: 'implicit', outside_domain: false },
    authserv_id: null,
    sign_in: gmail ? 'google' : 'microsoft',
  }
}

/** A fake API listing `accounts`, answering every lookup with `found`, and starting sign-ins. */
function stubApi(accounts: unknown[], found: unknown = null): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (path.startsWith('/api/v1/accounts/autoconfig?')) {
      return Promise.resolve(json(200, { domain: 'example', suggestion: found }))
    }
    if (path === '/api/v1/accounts/oauth/start' && method === 'POST') {
      return Promise.resolve(json(200, { url: 'https://accounts.example/authorize?state=s' }))
    }
    if (path === '/api/v1/accounts/oauth/providers') {
      return Promise.resolve(json(200, ['google']))
    }
    if (path === '/api/v1/accounts' && method === 'GET') {
      return Promise.resolve(json(200, accounts))
    }
    if (path.endsWith('/quota')) {
      return Promise.resolve(json(200, { account_id: 1, storage: null, messages: null }))
    }
    if (path.endsWith('/handled')) {
      return Promise.resolve(json(200, { mark: 'star', rule_sets: [] }))
    }
    return Promise.resolve(json(404, { detail: 'Not Found' }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function started(fetchMock: ReturnType<typeof vi.fn>): unknown {
  const call = fetchMock.mock.calls.findLast(([path]) => path === '/api/v1/accounts/oauth/start')
  return call === undefined ? undefined : JSON.parse((call[1] as RequestInit).body as string)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(goTo).mockClear()
  window.history.replaceState(null, '', '/')
})

describe('Sign-in through the provider', () => {
  it('offers Google beside the app password for a new Gmail account, and goes there', async () => {
    const fetchMock = stubApi([], suggestion('Gmail'))
    renderSettings('/settings/accounts')
    await userEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
    const form = screen.getByRole('form', { name: 'Add an account' })
    await userEvent.type(within(form).getByLabelText('Email address'), 'me@gmail.com{Enter}')

    const button = await within(form).findByRole('button', { name: 'Sign in with Google' })
    expect(within(form).getByLabelText('Password')).toBeInTheDocument()
    expect(within(form).getByRole('button', { name: 'Add account' })).toBeInTheDocument()
    expect(within(form).getByRole('link', { name: 'How to make an app password at Gmail' })).toHaveAttribute(
      'href',
      'https://myaccount.google.com/apppasswords',
    )
    await userEvent.click(button)

    expect(started(fetchMock)).toEqual({
      provider: 'google',
      account: {
        name: null,
        colour: null,
        login: 'me@gmail.com',
        send_mode: 'drafts',
        identities: [{ address: 'me@gmail.com', name: null }],
      },
    })
    expect(goTo).toHaveBeenCalledWith('https://accounts.example/authorize?state=s')
  })

  it('offers Microsoft alone, as it takes no password', async () => {
    stubApi([], suggestion('Microsoft'))
    renderSettings('/settings/accounts')
    await userEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
    const form = screen.getByRole('form', { name: 'Add an account' })
    await userEvent.type(within(form).getByLabelText('Email address'), 'me@outlook.com{Enter}')

    expect(await within(form).findByRole('button', { name: 'Sign in with Microsoft' })).toBeInTheDocument()
    expect(within(form).queryByLabelText('Password')).not.toBeInTheDocument()
    expect(within(form).queryByRole('button', { name: 'Add account' })).not.toBeInTheDocument()
  })

  it('signs an account in again, and says when its sign-in was lost', async () => {
    const fetchMock = stubApi([{ ...GMAIL, has_password: false }])
    renderSettings('/settings/accounts/1')

    expect(await screen.findByText(/Google no longer accepts this account's sign-in/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Edit the server and password of me@gmail.com' }))
    const form = screen.getByRole('form', { name: 'Edit me@gmail.com' })
    expect(within(form).getByLabelText('Password')).toHaveAccessibleDescription('Leave empty to keep the sign-in.')
    await userEvent.click(within(form).getByRole('button', { name: 'Sign in again' }))

    expect(started(fetchMock)).toEqual({ provider: 'google', account_id: 1 })
    expect(goTo).toHaveBeenCalledOnce()
  })

  it('offers a Gmail account on an app password to sign in through Google instead', async () => {
    const fetchMock = stubApi([{ ...GMAIL, sign_in: undefined }])
    renderSettings('/settings/accounts/1')
    await userEvent.click(await screen.findByRole('button', { name: 'Edit the server and password of me@gmail.com' }))
    const form = screen.getByRole('form', { name: 'Edit me@gmail.com' })
    await userEvent.click(await within(form).findByRole('button', { name: 'Sign in with Google' }))
    expect(started(fetchMock)).toEqual({ provider: 'google', account_id: 1 })
  })

  it('says how the sign-in went, once', async () => {
    stubApi([GMAIL])
    window.history.replaceState(null, '', '/settings/accounts/1?signed_in=google')
    renderSettings('/settings/accounts/1')
    expect(await screen.findByText('Signed in through Google.')).toBeInTheDocument()
    expect(window.location.search).toBe('')
  })

  it('says why a sign-in failed on the accounts', async () => {
    stubApi([])
    window.history.replaceState(null, '', '/settings/accounts?sign_in_error=other_address')
    renderSettings('/settings/accounts')
    expect(
      await screen.findByText("You signed in with another address than this account's: sign in with its own."),
    ).toBeInTheDocument()
  })
})
