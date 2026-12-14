import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryHistory, createRouter, RouterProvider, type AnyRouter } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { routeTree } from '@/router.tsx'
import { expectNoAxeViolations } from '@/test/axe.ts'
import { ALICE, loadSettingsCode } from '@/test/settings-app.tsx'
import { renderSignedIn } from '@/test/signed-in.tsx'

await loadSettingsCode()

const USERS = [
  { id: 1, username: 'alice', is_admin: true, created_at: '2026-10-17T10:00:00Z', last_seen_at: null, sign_in: ['password'], accounts: 0 },
]
const SETTINGS = { audit_retention_days: 90, session_ip: 'partial', external_sign_in_only: false }

/** The app at `path`, signed in as alice, an admin unless told otherwise. */
function renderAt(path: string, isAdmin = true): AnyRouter {
  const answers: Record<string, unknown> = {
    '/api/v1/users': USERS,
    '/api/v1/admin/settings': { ...SETTINGS, external_sign_in: 'not_configured', password_sign_in_forced: false },
    '/api/v1/admin/settings/defaults': SETTINGS,
  }
  vi.stubGlobal(
    'fetch',
    vi.fn((asked: string) =>
      Promise.resolve(
        asked in answers ? new Response(JSON.stringify(answers[asked])) : new Response('{"detail":"Not Found"}', { status: 404 }),
      ),
    ),
  )
  vi.stubGlobal('scrollTo', vi.fn())
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) })
  renderSignedIn(<RouterProvider router={router} />, { ...ALICE, is_admin: isAdmin }, [])
  return router
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the admin area', () => {
  it('opens on Users, a tab each, passing axe', async () => {
    const router = renderAt('/admin')
    expect(await screen.findByRole('list', { name: 'Users' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/admin/users')
    expect(document.title).toBe('Users · Admin · Mailroom')
    const tabs = within(screen.getByRole('navigation', { name: 'Admin pages' }))
    expect(tabs.getByRole('link', { name: 'Users' })).toHaveAttribute('aria-current', 'page')
    await expectNoAxeViolations(screen.getByRole('main'))

    expect(tabs.getAllByRole('link').map((link) => link.textContent)).toEqual(['Users', 'Health', 'Instance settings'])
    await userEvent.click(tabs.getByRole('link', { name: 'Instance settings' }))
    expect(await screen.findByLabelText('Days the activity is kept')).toBeInTheDocument()
    expect(document.title).toBe('Instance settings · Admin · Mailroom')
    await expectNoAxeViolations(screen.getByRole('main'))
  })

  it('asks before leaving settings changed and not saved', async () => {
    const router = renderAt('/admin/settings')
    await userEvent.type(await screen.findByLabelText('Days the activity is kept'), '1')
    await userEvent.click(screen.getByRole('link', { name: 'Users' }))
    const dialog = await screen.findByRole('dialog', { name: 'Leave without saving?' })
    expect(router.state.location.pathname).toBe('/admin/settings')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Leave without saving' }))
    expect(await screen.findByRole('list', { name: 'Users' })).toBeInTheDocument()
  })

  it.each([
    { old: '/users', now: '/admin/users' },
    { old: '/settings/instance', now: '/admin/settings' },
  ])('is where $old leads', async ({ old, now }) => {
    const router = renderAt(old)
    expect(await screen.findByRole('navigation', { name: 'Admin pages' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe(now)
  })

  it('tells a user who is not an admin so, and asks the API nothing of it', async () => {
    renderAt('/admin/users', false)
    expect(await screen.findByRole('alert')).toHaveTextContent('Only admins see this page.')
    expect(screen.queryByRole('navigation', { name: 'Admin pages' })).not.toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.map(([path]) => path)).not.toContain('/api/v1/users')
  })
})
