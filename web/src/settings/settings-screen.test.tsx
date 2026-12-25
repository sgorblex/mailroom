import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { expectNoAxeViolations } from '@/test/axe.ts'
import { openRow } from '@/test/setting-rows.ts'
import { ALICE, renderSettings, loadSettingsCode } from '@/test/settings-app.tsx'

await loadSettingsCode()
const CURRENT = 'correct horse battery staple'
const NEXT = 'a brand new passphrase'

const PASSWORD_PATH = '/api/v1/auth/password'
const LIMITS_PATH = '/api/v1/me/limits'
const REMOTE_SENDERS_PATH = '/api/v1/mail/remote-senders'
const SESSIONS_PATH = '/api/v1/auth/sessions'
const TEXT_SENDERS_PATH = '/api/v1/mail/sender-views'

/**
 * Anything but the password change: the default limits, no connected apps (the MCP server off), no API tokens to make,
 * this browser's session alone, any time zone saved, no remote content senders, no accounts to index or notify on, no push devices, and nothing else found (the linked sign-ins section's requests).
 */
function otherSections(path: string): Promise<Response> {
  if (path === LIMITS_PATH) {
    const limits = { send_per_hour: 20, max_recipients: 10, body_chars: 6000, attachment_max_mb: 10, move_max_mb: 25 }
    return Promise.resolve(new Response(JSON.stringify(limits), { status: 200 }))
  }
  if (path === REMOTE_SENDERS_PATH || path === TEXT_SENDERS_PATH) {
    return Promise.resolve(new Response('{"senders":[]}', { status: 200 }))
  }
  if (path === SESSIONS_PATH) {
    const session = {
      id: 1, current: true, device: 'Firefox · Linux', ip: null,
      created_at: '2026-11-20T10:00:00Z', last_seen_at: '2026-11-24T10:00:00Z', expires_at: '2026-12-04T10:00:00Z',
    }
    return Promise.resolve(new Response(JSON.stringify([session]), { status: 200 }))
  }
  if (path === '/api/v1/auth/me/time-zone') {
    return Promise.resolve(new Response(JSON.stringify({ ...ALICE, time_zone: 'Europe/Rome' }), { status: 200 }))
  }
  if (path === '/api/v1/accounts') {
    return Promise.resolve(new Response('[]', { status: 200 }))
  }
  if (path === '/api/v1/me/push/devices') {
    return Promise.resolve(new Response('[]', { status: 200 }))
  }
  if (path === '/api/v1/me/push') {
    return Promise.resolve(new Response('{"available":true,"reason":null,"public_key":"BA"}', { status: 200 }))
  }
  if (path === '/api/v1/mail/notifications') {
    return Promise.resolve(new Response('{"accounts":[]}', { status: 200 }))
  }
  if (path === '/api/v1/oauth/grants') {
    return Promise.resolve(new Response('{"auth":"off","grants":[],"groups":[]}', { status: 200 }))
  }
  if (path === '/api/v1/me/api-tokens') {
    return Promise.resolve(new Response('{"tokens":[],"groups":[],"accounts":[]}', { status: 200 }))
  }
  return Promise.resolve(new Response('{"detail":"Not Found"}', { status: 404 }))
}

function stubApi(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((path: string, init?: RequestInit) => {
    if (path !== PASSWORD_PATH) {
      return otherSections(path)
    }
    const { current_password } = JSON.parse(init?.body as string) as { current_password: string }
    if (current_password !== CURRENT) {
      return Promise.resolve(
        new Response('{"detail":{"code":"wrong_password","message":"Wrong password"}}', {
          status: 400,
        }),
      )
    }
    return Promise.resolve(new Response(null, { status: 204 }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** Opens the password's row, unless it is open already. */
async function openPassword(): Promise<void> {
  const change = await screen.findByRole('button', { name: 'Change your password' })
  if (change.getAttribute('aria-expanded') === 'false') {
    await userEvent.click(change)
  }
}

async function fill(current: string, next: string, repeated: string): Promise<void> {
  await openPassword()
  for (const [label, value] of [
    ['Current password', current],
    ['New password', next],
    ['New password again', repeated],
  ] as const) {
    const field = await screen.findByLabelText(label)
    await userEvent.clear(field)
    await userEvent.type(field, value)
  }
  await userEvent.click(screen.getByRole('button', { name: 'Change password' }))
}

/** A phone's window (below `md`) where `phone`, else a desktop's; jsdom has no `matchMedia`. */
function stubWindow(phone: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: !phone,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  )
}

const menuLinks = (): string[] =>
  within(screen.getByRole('navigation', { name: 'Settings menu' }))
    .getAllByRole('link')
    .map((link) => link.textContent)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Settings', () => {
  it('opens General on a desktop, passing axe, the menu marking the category shown', async () => {
    stubApi()
    const router = renderSettings('/settings')
    expect(await screen.findByRole('heading', { name: 'Home time zone' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/settings/general')
    expect(document.title).toBe('General · Settings · Mailroom')
    const menu = screen.getByRole('navigation', { name: 'Settings menu' })
    expect(within(menu).getByRole('link', { name: 'General' })).toHaveAttribute('aria-current', 'page')
    expect(within(menu).getByRole('link', { name: 'Security' })).not.toHaveAttribute('aria-current')
    await expectNoAxeViolations()

    await userEvent.click(within(menu).getByRole('link', { name: 'Security' }))
    // A row each, the password's form folded under Change.
    expect(await screen.findByRole('button', { name: 'Change your password' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('heading', { name: 'Security', level: 2 })).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it.each([
    {
      features: ['mail' as const, 'mcp' as const, 'filters' as const],
      categories: ['General', 'Appearance', 'Reading', 'Writing', 'Notifications', 'Accounts', 'Security', 'Apps and data'],
    },
    {
      features: ['mail' as const, 'mcp' as const],
      categories: ['General', 'Appearance', 'Reading', 'Writing', 'Notifications', 'Accounts', 'Security', 'Apps and data'],
    },
    { features: ['mcp' as const], categories: ['General', 'Appearance', 'Writing', 'Accounts', 'Security', 'Apps and data'] },
    { features: ['filters' as const], categories: ['General', 'Appearance', 'Accounts', 'Security', 'Apps and data'] },
  ])('lists the categories the instance offers ($features)', async ({ features, categories }) => {
    stubApi()
    renderSettings('/settings/general', { features })
    await screen.findByRole('heading', { name: 'Home time zone' })
    expect(menuLinks()).toEqual(categories)
  })

  it.each([
    { path: '/settings/reading', features: ['mcp' as const] },
    { path: '/settings/nowhere', features: undefined },
  ])('says a category is not offered ($path)', async ({ path, features }) => {
    stubApi()
    renderSettings(path, { features })
    expect(await screen.findByRole('alert')).toHaveTextContent('This server has no such settings page.')
  })

  it('opens on a phone on the menu, with an icon each, and a category with Back to it', async () => {
    stubApi()
    stubWindow(true)
    const router = renderSettings('/settings')
    const menu = await screen.findByRole('navigation', { name: 'Settings menu' })
    expect(menu).not.toHaveClass('max-md:hidden')
    expect(screen.getByRole('heading', { name: 'Settings', level: 1 })).not.toHaveClass('max-md:sr-only')
    for (const link of within(menu).getAllByRole('link')) {
      expect(link.querySelector('svg')).not.toBeNull()
      expect(link).toHaveClass('min-h-11')
    }
    expect(router.state.location.pathname).toBe('/settings')

    await userEvent.click(within(menu).getByRole('link', { name: 'Reading' }))
    expect(await screen.findByRole('heading', { name: 'Conversations' })).toBeInTheDocument()
    // The menu gives way to the category, which leads back to it.
    expect(menu).toHaveClass('max-md:hidden')
    expect(screen.getByRole('heading', { name: 'Settings', level: 1 })).toHaveClass('max-md:sr-only')
    await userEvent.click(screen.getByRole('link', { name: 'Settings' }))
    expect(router.state.location.pathname).toBe('/settings')
    expect(menu).not.toHaveClass('max-md:hidden')
  })

  it('asks before leaving a form changed and not saved, and lets go once it is submitted', async () => {
    stubApi()
    const router = renderSettings('/settings/general')
    const zone = await screen.findByRole('combobox', { name: 'Home time zone' })
    const menu = screen.getByRole('navigation', { name: 'Settings menu' })

    // Nothing changed: no question.
    await userEvent.click(within(menu).getByRole('link', { name: 'Appearance' }))
    expect(router.state.location.pathname).toBe('/settings/appearance')
    await userEvent.click(within(menu).getByRole('link', { name: 'General' }))
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Home time zone' }), 'Europe/Rome')

    await userEvent.click(within(menu).getByRole('link', { name: 'Appearance' }))
    const dialog = await screen.findByRole('dialog', { name: 'Leave without saving?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stay' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/settings/general')
    expect(screen.getByRole('combobox', { name: 'Home time zone' })).toHaveValue('Europe/Rome')

    await userEvent.click(within(menu).getByRole('link', { name: 'Security' }))
    await userEvent.click(
      within(await screen.findByRole('dialog', { name: 'Leave without saving?' })).getByRole('button', {
        name: 'Leave without saving',
      }),
    )
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/security')
    })
    await waitFor(() => {
      expect(zone).not.toBeInTheDocument()
    })

    // Submitted, it is no longer unsaved.
    await userEvent.click(within(menu).getByRole('link', { name: 'General' }))
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Home time zone' }), 'Europe/Rome')
    await userEvent.click(screen.getByRole('button', { name: 'Save home time zone' }))
    await userEvent.click(within(menu).getByRole('link', { name: 'Appearance' }))
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/appearance')
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('still asks before leaving a form whose save failed', async () => {
    stubApi()
    const router = renderSettings('/settings/security')
    await fill('wrong password', NEXT, NEXT)
    expect(await screen.findByRole('alert')).toHaveTextContent('Your current password is wrong.')

    await userEvent.click(within(screen.getByRole('navigation', { name: 'Settings menu' })).getByRole('link', { name: 'General' }))
    expect(await screen.findByRole('dialog', { name: 'Leave without saving?' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/settings/security')
  })

  it("moves focus to the page's title on a desktop, and back to the category left on a phone's menu", async () => {
    stubApi()
    renderSettings('/settings/general')
    await screen.findByRole('heading', { name: 'Home time zone' })
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Settings menu' })).getByRole('link', { name: 'Security' }))
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Security', level: 2 })).toHaveFocus()
    })
  })

  it("moves focus off the phone's hidden menu to the category, and back to its link", async () => {
    stubApi()
    stubWindow(true)
    renderSettings('/settings')
    const menu = await screen.findByRole('navigation', { name: 'Settings menu' })
    await userEvent.click(within(menu).getByRole('link', { name: 'Reading' }))
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Reading', level: 2 })).toHaveFocus()
    })
    await userEvent.click(screen.getByRole('link', { name: 'Settings' }))
    await waitFor(() => {
      expect(within(menu).getByRole('link', { name: 'Reading' })).toHaveFocus()
    })
  })

  it('scrolls to the section a link names once its category has loaded', async () => {
    stubApi()
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    renderSettings('/settings/reading#conversations')
    expect(await screen.findByRole('heading', { name: 'Conversations' })).toBeInTheDocument()
    await waitFor(() => {
      expect(scrolled.mock.contexts).toContain(document.getElementById('conversations'))
    })
    // The card is the anchor; the section inside it is named by its own heading.
    expect(screen.getByRole('region', { name: 'Conversations' })).toBe(
      screen.getByRole('heading', { name: 'Conversations' }).closest('section'),
    )
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })

  it('keeps the menu and the sections clear of the deploy banner and the sticky app header', async () => {
    stubApi()
    renderSettings('/settings/reading')
    await screen.findByRole('heading', { name: 'Conversations' })
    // jsdom lays nothing out: the classes are what keep them there.
    expect(screen.getByRole('navigation', { name: 'Settings menu' })).toHaveClass('md:sticky', 'md:top-[calc(var(--sticky-top)+1.5rem)]')
    expect(document.getElementById('conversations')).toHaveClass('scroll-mt-[calc(var(--sticky-top)+1.5rem)]')
  })

  it('hides the password change while passwords are off', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string) =>
        path === '/api/v1/auth/oidc/config'
          ? Promise.resolve(
              new Response('{"enabled":true,"name":"Authentik","password_sign_in":false}'),
            )
          : otherSections(path),
      ),
    )
    renderSettings('/settings/security')
    expect(await screen.findByRole('link', { name: 'Link Authentik' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Password' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument()
  })

  it('hides the password change from one who signed up through the provider and has none', async () => {
    stubApi()
    renderSettings('/settings/security', { user: { ...ALICE, has_password: false } })
    expect(await screen.findByRole('heading', { name: 'Sessions' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Change your password' })).not.toBeInTheDocument()
  })

  it('says when passwords were turned off meanwhile', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string) =>
        path === PASSWORD_PATH
          ? Promise.resolve(
              new Response('{"detail":{"code":"password_sign_in_off","message":"Off"}}', {
                status: 403,
              }),
            )
          : otherSections(path),
      ),
    )
    renderSettings('/settings/security')
    await fill(CURRENT, NEXT, NEXT)
    expect(await screen.findByRole('alert')).toHaveTextContent('Passwords are off here')
  })

  it('asks to wait after too many wrong passwords', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string) =>
        path === PASSWORD_PATH
          ? Promise.resolve(new Response('{"detail":"Too many failed attempts"}', { status: 429 }))
          : otherSections(path),
      ),
    )
    renderSettings('/settings/security')
    await fill(CURRENT, NEXT, NEXT)
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many failed attempts.')
  })

  it('refuses new passwords that differ without asking the API', async () => {
    const fetchMock = stubApi()
    renderSettings('/settings/security')
    await fill(CURRENT, NEXT, `${NEXT}!`)
    expect(screen.getByRole('alert')).toHaveTextContent('The new passwords differ.')
    expect(fetchMock).not.toHaveBeenCalledWith(PASSWORD_PATH, expect.anything())
  })

  it('says when the current password is wrong, then changes it and lists the sessions left', async () => {
    const fetchMock = stubApi()
    renderSettings('/settings/security')
    await fill('not my password', NEXT, NEXT)
    expect(await screen.findByRole('alert')).toHaveTextContent('Your current password is wrong.')
    expect(screen.getByLabelText('Current password')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('New password again')).toHaveAttribute('aria-invalid', 'false')

    await fill(CURRENT, NEXT, NEXT)
    expect(await screen.findByRole('status')).toHaveTextContent('Password changed.')
    expect(screen.getByLabelText('Current password')).toHaveValue('')
    expect(fetchMock).toHaveBeenCalledWith(
      PASSWORD_PATH,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ current_password: CURRENT, new_password: NEXT, revoke_access: false }),
      }),
    )
    // The other sessions were signed out: list what is left.
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([path]) => path === SESSIONS_PATH)).toHaveLength(2)
    })
  })

  it('revokes API tokens and connected apps too when asked', async () => {
    const fetchMock = stubApi()
    renderSettings('/settings/security')
    await openPassword()
    const revoke = await screen.findByRole('checkbox', { name: 'Revoke API tokens and connected apps too' })
    expect(revoke).not.toBeChecked()
    await userEvent.click(revoke)
    await fill(CURRENT, NEXT, NEXT)
    expect(await screen.findByRole('status')).toHaveTextContent('Password changed.')
    expect(fetchMock).toHaveBeenCalledWith(
      PASSWORD_PATH,
      expect.objectContaining({
        body: JSON.stringify({ current_password: CURRENT, new_password: NEXT, revoke_access: true }),
      }),
    )
    expect(revoke).not.toBeChecked()
  })

  it.each([
    { features: ['mcp' as const], asked: true },
    { features: ['mail' as const, 'filters' as const], asked: false },
  ])('asks for connected apps only with mcp ($features)', async ({ features, asked }) => {
    const fetchMock = stubApi()
    renderSettings('/settings/apps', { features })
    expect(await screen.findByRole('heading', { name: 'Your data' })).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fetchMock.mock.calls.some(([path]) => path === '/api/v1/oauth/grants')).toBe(asked)
  })

  it.each([['mail' as const], ['mcp' as const]])('shows the mail limits where the instance sends (%s)', async (feature) => {
    const fetchMock = stubApi()
    renderSettings('/settings/writing', { features: [feature] })
    expect(await screen.findByRole('heading', { name: 'Mail limits' })).toBeInTheDocument()
    // Read once its row is opened.
    expect(fetchMock.mock.calls.some(([path]) => path === LIMITS_PATH)).toBe(false)
    await openRow('Mail limits')
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([path]) => path === LIMITS_PATH)).toBe(true)
    })
  })

  it('offers no Writing, nor asks for the limits, where nothing sends', async () => {
    const fetchMock = stubApi()
    renderSettings('/settings/writing', { features: ['filters'] })
    expect(await screen.findByRole('alert')).toHaveTextContent('This server has no such settings page.')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fetchMock.mock.calls.some(([path]) => path === LIMITS_PATH)).toBe(false)
  })

  it('lists remembered senders with the mail client', async () => {
    const fetchMock = stubApi()
    renderSettings('/settings/reading', { features: ['mail'] })
    expect(await screen.findByRole('heading', { name: 'Remote images' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Read as text' })).toBeInTheDocument()
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([path]) => path === REMOTE_SENDERS_PATH)).toBe(true)
    })
    expect(fetchMock.mock.calls.some(([path]) => path === TEXT_SENDERS_PATH)).toBe(true)
  })
})
