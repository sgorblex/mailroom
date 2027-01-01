import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ConsentRequest } from '@/api/oauth.ts'
import { AuthContext } from '@/auth/auth-context.ts'
import itCommon from '@/locales/it/common.json'
import { RootLayout } from '@/auth/root-layout.tsx'
import { renderSignedIn } from '@/test/signed-in.tsx'

import { ConnectScreen } from './connect-screen.tsx'

const ALICE = { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }
const REQUEST_PATH = '/api/v1/oauth/requests/req-1'
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback'

const GROUPS: ConsentRequest['groups'] = [
  { name: 'mail_read', description: 'list, search and read mail', requires: [], default: true, reads_only: true },
  {
    name: 'mail_organize',
    description: 'move, trash and flag mail',
    requires: ['mail_read'],
    default: true,
    reads_only: false,
  },
  { name: 'mail_send', description: 'send mail', requires: ['mail_read'], default: false, reads_only: false },
  {
    name: 'mail_receipts',
    description: 'send the read receipts that messages ask for',
    requires: ['mail_read'],
    default: false,
    reads_only: false,
  },
]

const CLAUDE: ConsentRequest = {
  client_name: 'Claude',
  client_host: 'claude.ai',
  redirect_host: 'claude.ai',
  scopes: ['mailroom'],
  groups: GROUPS,
  accounts: [
    { id: 1, name: 'Work' },
    { id: 2, name: 'Home' },
  ],
  expires_at: '2026-10-25T12:10:00Z',
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status })
}

/** A fake API holding one request, `req-1`, until it is decided. */
function stubApi(request: ConsentRequest | null = CLAUDE) {
  let held = request
  const fetchMock = vi.fn((path: string, init?: RequestInit) => {
    if (path === '/api/v1/auth/oidc/config') {
      return Promise.resolve(json(200, { enabled: true, name: 'Authentik' }))
    }
    if (path === REQUEST_PATH && held !== null) {
      if (init?.method === 'POST') {
        const { decision } = JSON.parse(init.body as string) as { decision: string }
        held = null
        const query = decision === 'approve' ? 'code=c0de&state=s' : 'error=access_denied&state=s'
        return Promise.resolve(json(200, { redirect_to: `${CALLBACK}?${query}` }))
      }
      return Promise.resolve(json(200, held))
    }
    return Promise.resolve(json(404, { detail: 'No such authorization request' }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('ConnectScreen', () => {
  it('sends the user through SSO when only a sign-in that way may answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string) =>
        Promise.resolve(
          path === '/api/v1/auth/oidc/config'
            ? json(200, { enabled: true, name: 'Authentik' })
            : json(409, { detail: { code: 'sso_required', message: 'Sign in through SSO' } }),
        ),
      ),
    )
    renderSignedIn(<ConnectScreen requestId="req-1" leave={vi.fn()} />, ALICE)
    const link = await screen.findByRole('link', { name: 'Sign in with Authentik' })
    expect(link).toHaveAttribute('href', '/api/v1/auth/oidc/start?intent=mcp&request=req-1')
    expect(screen.getByText(/sign in through its identity provider/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
  })

  it('says why an SSO sign-in for the request came back without one', async () => {
    stubApi()
    window.history.replaceState(null, '', '/connect?request=req-1&sso_error=not_linked')
    renderSignedIn(<ConnectScreen requestId="req-1" leave={vi.fn()} />, ALICE)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That sign-in is not linked to a Mailroom user.',
    )
    expect(window.location.search).toBe('?request=req-1')
  })

  it('shows who asks and where approving goes back to, then approves', async () => {
    const fetchMock = stubApi()
    const leave = vi.fn()
    renderSignedIn(<ConnectScreen requestId="req-1" leave={leave} />, ALICE)
    expect(
      await screen.findByRole('heading', { name: 'Claude wants to use Mailroom as alice' }),
    ).toBeInTheDocument()
    expect(screen.getByText('The app is described by claude.ai.')).toBeInTheDocument()
    expect(screen.getByText('claude.ai', { selector: 'strong' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(fetchMock).toHaveBeenCalledWith(
      REQUEST_PATH,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ decision: 'approve', groups: ['mail_read', 'mail_organize'], account_ids: null, send_ceiling: null }),
      }),
    )
    expect(leave).toHaveBeenCalledWith(`${CALLBACK}?code=c0de&state=s`)
    expect(await screen.findByRole('status')).toHaveTextContent('Taking you back to claude.ai')
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
  })

  it('offers the tool groups, those that send or delete for good unchecked', async () => {
    stubApi()
    renderSignedIn(<ConnectScreen requestId="req-1" leave={vi.fn()} />, ALICE)
    const read = await screen.findByRole('checkbox', { name: 'Read mail' })
    const organize = screen.getByRole('checkbox', { name: 'Organize mail' })
    const send = screen.getByRole('checkbox', { name: 'Send mail' })
    expect(read).toBeChecked()
    expect(organize).toBeChecked()
    expect(send).not.toBeChecked()
    expect(organize).toHaveAccessibleDescription('Move, trash, flag, snooze and tag messages, everything a search finds included, make tags, and mark folders read.')
    expect(screen.getByRole('group', { name: 'To tick one by one' })).toContainElement(send)
  })

  it('unchecks and disables what needs a group unchecked, and approves the choice', async () => {
    const fetchMock = stubApi()
    renderSignedIn(<ConnectScreen requestId="req-1" leave={vi.fn()} />, ALICE)
    const read = await screen.findByRole('checkbox', { name: 'Read mail' })
    await userEvent.click(screen.getByRole('checkbox', { name: 'Send mail' }))
    await userEvent.click(read)
    const organize = screen.getByRole('checkbox', { name: 'Organize mail' })
    expect(organize).not.toBeChecked()
    expect(organize).toBeDisabled()
    expect(organize).toHaveAccessibleDescription('Move, trash, flag, snooze and tag messages, everything a search finds included, make tags, and mark folders read. Needs Read mail.')
    expect(screen.getByRole('checkbox', { name: 'Send mail' })).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()

    await userEvent.click(read)
    await userEvent.click(screen.getByRole('checkbox', { name: 'Send mail' }))
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(fetchMock).toHaveBeenCalledWith(
      REQUEST_PATH,
      expect.objectContaining({
        body: JSON.stringify({ decision: 'approve', groups: ['mail_read', 'mail_send'], account_ids: null, send_ceiling: null }),
      }),
    )
  })

  it('ticks all that read or all that change at once, never what asks first', async () => {
    stubApi()
    renderSignedIn(<ConnectScreen requestId="req-1" leave={vi.fn()} />, ALICE)
    const reading = await screen.findByRole('checkbox', { name: 'All that only read' })
    const changes = screen.getByRole('checkbox', { name: 'All that make changes' })
    const send = screen.getByRole('checkbox', { name: 'Send mail' })
    expect(reading).toBeChecked()
    expect(changes).toBeChecked()

    await userEvent.click(reading)
    expect(screen.getByRole('checkbox', { name: 'Read mail' })).not.toBeChecked()
    expect(changes).not.toBeChecked()

    // What the changes need comes with them.
    await userEvent.click(changes)
    expect(changes).toBeChecked()
    expect(reading).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Organize mail' })).toBeChecked()
    expect(send).not.toBeChecked()
    expect(send).toBeEnabled()
    expect(screen.getByRole('checkbox', { name: 'Send read receipts' })).not.toBeChecked()

    await userEvent.click(send)
    await userEvent.click(changes)
    expect(screen.getByRole('checkbox', { name: 'Organize mail' })).not.toBeChecked()
    expect(send).toBeChecked()
  })

  it('approves within the limits chosen', async () => {
    const fetchMock = stubApi()
    renderSignedIn(<ConnectScreen requestId="req-1" leave={vi.fn()} />, ALICE)
    const every = await screen.findByRole('radio', { name: /All of them/ })
    expect(every).toBeChecked()
    // A ceiling limits nothing while the app may not write or send.
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Send mail' }))
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Sending, at most' }),
      'Drafts only',
    )
    await userEvent.click(screen.getByRole('radio', { name: 'Only these' }))
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Home' }))
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    const [, init] = fetchMock.mock.calls.find(([, each]) => each?.method === 'POST') ?? []
    expect(JSON.parse(init?.body as string)).toEqual({
      decision: 'approve',
      groups: ['mail_read', 'mail_organize', 'mail_send'],
      account_ids: [2],
      send_ceiling: 'drafts',
    })
  })

  it('asks for no accounts when there are none to choose from', async () => {
    stubApi({ ...CLAUDE, accounts: [] })
    renderSignedIn(<ConnectScreen requestId="req-1" leave={vi.fn()} />, ALICE)
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeEnabled()
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
  })

  it('names every tool group in Italian too', () => {
    const groups = Object.keys(itCommon.toolGroups).filter((key) => key.includes('_'))
    expect(groups.sort()).toEqual(
      [
        'audit_read',
        'filters_read',
        'filters_run',
        'filters_write',
        'mail_draft',
        'mail_folders',
        'mail_organize',
        'mail_read',
        'mail_receipts',
        'mail_send',
        'mail_signatures',
        'mail_transfer',
      ].sort(),
    )
  })

  it('denies, going back with the refusal', async () => {
    stubApi({ ...CLAUDE, client_name: null, client_host: null, redirect_host: '127.0.0.1:6274' })
    const leave = vi.fn()
    renderSignedIn(<ConnectScreen requestId="req-1" leave={leave} />, ALICE)
    expect(
      await screen.findByRole('heading', { name: 'An app with no name wants to use Mailroom as alice' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/registered itself/)).toBeInTheDocument()
    expect(screen.getByText('127.0.0.1:6274')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Deny' }))
    expect(leave).toHaveBeenCalledWith(`${CALLBACK}?error=access_denied&state=s`)
  })

  it.each([
    ['an unknown or expired request', 'req-2'],
    ['no request at all', null],
  ])('says so for %s', async (_case, requestId) => {
    stubApi()
    renderSignedIn(<ConnectScreen requestId={requestId} leave={vi.fn()} />, ALICE)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This request is unknown, has expired or was already answered.',
    )
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
  })

  it('says so when the request went away before the answer', async () => {
    const fetchMock = stubApi()
    const leave = vi.fn()
    renderSignedIn(<ConnectScreen requestId="req-1" leave={leave} />, ALICE)
    await screen.findByRole('button', { name: 'Approve' })
    fetchMock.mockImplementation(() =>
      Promise.resolve(json(404, { detail: 'No such authorization request' })),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('was already answered')
    expect(leave).not.toHaveBeenCalled()
    // Nothing left to decide.
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Deny' })).not.toBeInTheDocument()
  })

  it('keeps the buttons when the answer did not reach the API', async () => {
    const fetchMock = stubApi()
    renderSignedIn(<ConnectScreen requestId="req-1" leave={vi.fn()} />, ALICE)
    await screen.findByRole('button', { name: 'Deny' })
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')))
    await userEvent.click(screen.getByRole('button', { name: 'Deny' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Deny' })).toBeEnabled()
  })

  it('signed out, offers the password and the provider, coming back to the request', async () => {
    window.history.replaceState(null, '', '/connect?request=req-1')
    stubApi()
    const reject = (): Promise<void> => Promise.reject(new Error('not in this test'))
    render(
      <AuthContext
        value={{
          status: 'signed-out',
          features: new Set(),
          signIn: reject,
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
        <RootLayout />
      </AuthContext>,
    )
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument()
    const button = await screen.findByRole('link', { name: 'Sign in with Authentik' })
    const target = new URL(button.getAttribute('href') ?? '', 'https://mailroom.test')
    expect(target.searchParams.get('intent')).toBe('login')
    expect(target.searchParams.get('return_to')).toBe('/connect?request=req-1')
  })
})
