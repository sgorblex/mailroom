import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { expectNoAxeViolations } from '@/test/axe.ts'
import { renderSignedIn } from '@/test/signed-in.tsx'
import { inTimeZone } from '@/test/time-zone.ts'

import { UsersScreen } from './users-screen.tsx'

const ROOT = { username: 'root', is_admin: true, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }
const SETTINGS = {
  audit_retention_days: 90,
  session_ip: 'partial',
  external_sign_in_only: false,
  external_sign_in: 'available',
  password_sign_in_forced: false,
}
const CREATED = '2026-10-17T10:00:00Z'

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status })
}

/** A fake API holding root (id 1) and alice (id 2); `refuseRemoval` answers alice's removal.; `passwords`: whether they work. */
function stubApi(
  refuseRemoval?: { status: number; code: string },
  passwords = true,
  blocked?: unknown[],
): ReturnType<typeof vi.fn> {
  let users = [
    { id: 2, username: 'alice', is_admin: false, created_at: CREATED, last_seen_at: null, sign_in: ['external'], accounts: 1 },
    { id: 1, username: 'root', is_admin: true, created_at: CREATED, last_seen_at: '2026-12-11T17:20:00Z', sign_in: ['password', 'external'], accounts: 2 },
  ]
  const fetchMock = vi.fn((path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (path === '/api/v1/admin/settings') {
      return Promise.resolve(json(200, { ...SETTINGS, external_sign_in_only: !passwords }))
    }
    if (path === '/api/v1/auth/oidc/config') {
      return Promise.resolve(json(200, { enabled: true, name: 'Authentik', password_sign_in: passwords }))
    }
    if (path === '/api/v1/users' && method === 'GET') {
      return Promise.resolve(json(200, users))
    }
    if (path === '/api/v1/users' && method === 'POST') {
      const { username, is_admin } = JSON.parse(init?.body as string) as {
        username: string
        is_admin: boolean
      }
      if (users.some((user) => user.username === username)) {
        const detail = { code: 'username_taken', message: `The username '${username}' is taken.` }
        return Promise.resolve(json(400, { detail }))
      }
      const created = { id: 3, username, is_admin, created_at: CREATED, last_seen_at: null, sign_in: [], accounts: 0 }
      users = [...users, created].sort((a, b) => a.username.localeCompare(b.username))
      return Promise.resolve(json(201, created))
    }
    if (path === '/api/v1/users/2' && method === 'DELETE') {
      if (refuseRemoval !== undefined) {
        const detail = { code: refuseRemoval.code, message: 'Refused.' }
        return Promise.resolve(json(refuseRemoval.status, { detail }))
      }
      users = users.filter((user) => user.id !== 2)
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    if (path === '/api/v1/users/blocked-sign-ins' && blocked !== undefined) {
      return Promise.resolve(json(200, blocked))
    }
    if (path === '/api/v1/users/blocked-sign-ins/5' && method === 'DELETE' && blocked !== undefined) {
      blocked = []
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    if (path === '/api/v1/users/2/admin' && method === 'PUT') {
      const { is_admin } = JSON.parse(init?.body as string) as { is_admin: boolean }
      users = users.map((user) => (user.id === 2 ? { ...user, is_admin } : user))
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    if (path === '/api/v1/users/2/sign-out' && method === 'POST') {
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    if (path === '/api/v1/users/2/password' && method === 'POST') {
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    return Promise.resolve(json(404, { detail: 'Not Found' }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('UsersScreen', () => {
  it("says when each user last came, in the device's time zone, how they sign in and their accounts", async () => {
    stubApi()
    inTimeZone('Europe/Rome')
    renderSignedIn(<UsersScreen />, ROOT)
    expect(await screen.findByText('No visit yet · Authentik · 1 mail account')).toBeInTheDocument()
    expect(
      screen.getByText((text) => text.startsWith('Last visit Dec 11, 2026, 6:20') && text.endsWith('· Password, Authentik · 2 mail accounts')),
    ).toBeInTheDocument()
  })

  it('lists the blocked sign-ins, and lets one in again', async () => {
    const fetchMock = stubApi(undefined, true, [{ id: 5, username: 'carol', blocked_at: CREATED }])
    renderSignedIn(<UsersScreen />, ROOT)
    const section = await screen.findByRole('region', { name: 'Blocked sign-ins' })
    expect(within(section).getByText(/Of carol, removed/)).toBeInTheDocument()
    await expectNoAxeViolations()
    await userEvent.click(within(section).getByRole('button', { name: "Let carol's sign-in in" }))
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Blocked sign-ins' })).not.toBeInTheDocument()
    })
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/users/blocked-sign-ins/5', expect.objectContaining({ method: 'DELETE' }))
  })

  it('makes a user an admin after confirming, and takes it away', async () => {
    const fetchMock = stubApi()
    renderSignedIn(<UsersScreen />, ROOT)
    await userEvent.click(await screen.findByRole('button', { name: 'Make alice an admin' }))
    expect(screen.getByText(/They can manage every user and the instance settings/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Make admin' })).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Make admin' }))
    expect(await screen.findByRole('status')).toHaveTextContent('They are now an admin.')

    const take = await screen.findByRole('button', { name: 'Remove admin from alice' })
    expect(take).toHaveFocus()
    await userEvent.click(take)
    await userEvent.click(screen.getByRole('button', { name: 'Remove admin' }))
    expect(await screen.findByRole('button', { name: 'Make alice an admin' })).toBeInTheDocument()
    const sent = fetchMock.mock.calls.filter(([path]) => path === '/api/v1/users/2/admin').map(([, init]) => (init as RequestInit).body)
    expect(sent).toEqual(['{"is_admin":true}', '{"is_admin":false}'])
    expect(screen.queryByRole('button', { name: 'Remove admin from root' })).toBeNull()
  })

  it('says why a change of admin was refused', async () => {
    const api = stubApi() as unknown as (path: string, init?: RequestInit) => Promise<Response>
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string, init?: RequestInit) =>
        path === '/api/v1/users/2/admin'
          ? Promise.resolve(json(400, { detail: { code: 'no_longer_admin', message: 'no longer an admin' } }))
          : api(path, init),
      ),
    )
    renderSignedIn(<UsersScreen />, ROOT)

    await userEvent.click(await screen.findByRole('button', { name: 'Make alice an admin' }))
    await userEvent.click(screen.getByRole('button', { name: 'Make admin' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('You are no longer an admin.')
  })

  it('lists users, adds one and refuses a taken name', async () => {
    stubApi()
    renderSignedIn(<UsersScreen />, ROOT)

    const list = await screen.findByRole('list', { name: 'Users' })
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('alice'),
      expect.stringContaining('root'),
    ])
    // Their own row offers nothing: their password changes in their Settings.
    expect(within(list).queryByRole('button', { name: 'Remove root' })).not.toBeInTheDocument()
    expect(
      within(list).queryByRole('button', { name: 'Reset the password of root' }),
    ).not.toBeInTheDocument()

    const form = screen.getByRole('form', { name: 'Add a user' })
    await userEvent.type(within(form).getByLabelText('Username'), 'alice')
    await userEvent.type(within(form).getByLabelText('Password'), 'a long enough password')
    await userEvent.click(within(form).getByRole('button', { name: 'Add user' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent('That username is taken.')
    await expectNoAxeViolations()

    await userEvent.clear(within(form).getByLabelText('Username'))
    await userEvent.type(within(form).getByLabelText('Username'), 'bob')
    await userEvent.click(within(form).getByLabelText('Admin: may manage users and the instance'))
    await userEvent.click(within(form).getByRole('button', { name: 'Add user' }))
    expect(await within(list).findByText('bob')).toBeInTheDocument()
    expect(within(form).getByLabelText('Username')).toHaveValue('')
  })

  it('offers to try again when the list does not load', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string) =>
        Promise.resolve(
          path === '/api/v1/admin/settings'
            ? json(200, SETTINGS)
            : json(503, { detail: 'Database unavailable' }),
        ),
      ),
    )
    renderSignedIn(<UsersScreen />, ROOT)
    expect(await screen.findByRole('alert')).toHaveTextContent('Database unavailable')
    stubApi()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('list', { name: 'Users' })).toBeInTheDocument()
  })

  it('moves focus into a row action and back to its button', async () => {
    stubApi()
    renderSignedIn(<UsersScreen />, ROOT)

    const reset = await screen.findByRole('button', { name: 'Reset the password of alice' })
    await userEvent.click(reset)
    expect(screen.getByLabelText('New password for alice')).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Reset the password of alice' })).toHaveFocus()

    await userEvent.click(screen.getByRole('button', { name: 'Remove alice' }))
    expect(screen.getByRole('button', { name: 'Remove for good' })).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Remove alice' })).toHaveFocus()
  })

  it('resets a password and removes a user after confirming', async () => {
    const fetchMock = stubApi()
    renderSignedIn(<UsersScreen />, ROOT)

    await userEvent.click(
      await screen.findByRole('button', { name: 'Reset the password of alice' }),
    )
    await userEvent.type(screen.getByLabelText('New password for alice'), 'a brand new passphrase')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Password reset')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/users/2/password',
      expect.objectContaining({
        body: '{"password":"a brand new passphrase","revoke_access":true}',
      }),
    )

    await userEvent.click(screen.getByRole('button', { name: 'Reset the password of alice' }))
    const revoke = screen.getByRole('checkbox', {
      name: 'Revoke API tokens and connected apps too',
    })
    expect(revoke).toBeChecked()
    await userEvent.click(revoke)
    await userEvent.type(screen.getByLabelText('New password for alice'), 'another passphrase')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/users/2/password',
        expect.objectContaining({
          body: '{"password":"another passphrase","revoke_access":false}',
        }),
      )
    })
    await screen.findByRole('status')

    await userEvent.click(screen.getByRole('button', { name: 'Remove alice' }))
    expect(screen.getByText('Remove alice and all their data?')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove for good' }))
    await waitFor(() => {
      expect(screen.queryByText('alice')).not.toBeInTheDocument()
    })
  })

  it.each([true, false])('signs a user out, with passwords on or off (%s)', async (passwords) => {
    const fetchMock = stubApi(undefined, passwords)
    renderSignedIn(<UsersScreen />, ROOT)

    const open = { name: 'Sign alice out everywhere' }
    await userEvent.click(await screen.findByRole('button', open))
    expect(screen.getByRole('button', { name: 'Sign out everywhere' })).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', open)).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Sign root out everywhere' })).toBeNull()

    for (const revoke of [true, false]) {
      await userEvent.click(screen.getByRole('button', open))
      const box = screen.getByRole('checkbox', { name: 'Revoke API tokens and connected apps too' })
      expect(box).toBeChecked()
      if (!revoke) {
        await userEvent.click(box)
      }
      await userEvent.click(screen.getByRole('button', { name: 'Sign out everywhere' }))
      expect(await screen.findByRole('status')).toHaveTextContent('Signed out everywhere.')
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/users/2/sign-out',
        expect.objectContaining({ body: JSON.stringify({ revoke_access: revoke }) }),
      )
    }
  })

  it('words a removal refused while their accounts are being saved', async () => {
    stubApi({ status: 503, code: 'user_accounts_busy' })
    renderSignedIn(<UsersScreen />, ROOT)

    await userEvent.click(await screen.findByRole('button', { name: 'Remove alice' }))
    await userEvent.click(screen.getByRole('button', { name: 'Remove for good' }))
    expect(
      await screen.findByText('Their accounts are being saved. Try again.'),
    ).toBeInTheDocument()
    expect(screen.getByText('alice')).toBeInTheDocument()
  })

  it('offers no password reset while passwords are off, and says what a new one is for', async () => {
    stubApi(undefined, false)
    renderSignedIn(<UsersScreen />, ROOT)
    expect(await screen.findByRole('button', { name: 'Remove alice' })).toBeInTheDocument()
    expect(await screen.findByText(/this one works only if they come back/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Reset the password/ })).not.toBeInTheDocument()
  })
})
