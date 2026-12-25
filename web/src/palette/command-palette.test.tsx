import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider, type RouterHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AuthProvider } from '@/auth/auth-provider.tsx'
import { RootLayout } from '@/auth/root-layout.tsx'
import { createQueryClient } from '@/lib/query-client.ts'

// Loaded with the tests: the palette's own chunk is then ready by the time a test opens it.
import './command-palette.tsx'

const ALICE = {
  username: 'alice',
  is_admin: false,
  time_zone: 'Europe/Rome',
  mark_read_subfolders: true,
  index_max_age_days: null,
  conversations: true,
  undo_send_seconds: 10,
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status })
}

/**
 * The API of an instance running `features` (filters only), alice signed in with `accounts` (none), an admin where `admin`: one rule set for every account,
 * her appearance saved as sent; Sign out never answers.
 */
function stubApi({ features = ['filters'], accounts = [], admin = false }: { features?: string[]; accounts?: unknown[]; admin?: boolean } = {}): ReturnType<typeof vi.fn> {
  let appearance: Record<string, unknown> = { theme: 'system', density: 'comfortable' }
  const fetchMock = vi.fn((path: string, init?: RequestInit) => {
    switch (path) {
      case '/api/v1/auth/me':
        return Promise.resolve(json(200, { user: { ...ALICE, is_admin: admin, appearance }, features }))
      case '/api/v1/auth/me/appearance':
        appearance = { ...appearance, ...(JSON.parse(init?.body as string) as object) }
        return Promise.resolve(json(200, { ...ALICE, appearance }))
      case '/api/v1/accounts':
        return Promise.resolve(json(200, accounts))
      case '/api/v1/accounts/all/rule-sets':
        return Promise.resolve(
          json(200, [{ id: 7, account_id: 'all', folder: ['INBOX'], name: 'Newsletters', trigger: 'automatic', marker: 'none', enabled: true, filters: [] }]),
        )
      case '/api/v1/auth/logout':
        return new Promise<Response>(() => undefined)
      default:
        return Promise.resolve(json(404, { detail: 'Not Found' }))
    }
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function renderApp(path = '/'): RouterHistory {
  const rootRoute = createRootRoute({ component: RootLayout })
  const pages = Object.entries({
    '/': 'Home page',
    '/settings': 'Settings page',
    '/settings/$category': 'Settings category page',
    '/settings/accounts': 'Accounts page',
    '/settings/accounts/$accountId': 'Account page',
    '/admin/users': 'Admin users page',
    '/admin/settings': 'Admin settings page',
    '/filters': 'Filters page',
    '/filters/$ruleSetId': 'Rule set page',
  }).map(([at, text]) => createRoute({ getParentRoute: () => rootRoute, path: at, component: () => <main>{text}</main> }))
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createRouter({ routeTree: rootRoute.addChildren(pages), history })
  // The router restores scroll positions, which jsdom does not implement.
  vi.stubGlobal('scrollTo', vi.fn())
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  )
  return history
}

const palette = (): Promise<HTMLElement> => screen.findByRole('dialog', { name: 'Command palette' })

async function openPalette(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await screen.findByText('Home page')
  await user.keyboard('{Control>}k{/Control}')
  return palette()
}

const optionsIn = (dialog: HTMLElement, group: string): string[] =>
  within(within(dialog).getByRole('group', { name: group }))
    .getAllByRole('option')
    .map((option) => option.textContent)

afterEach(() => {
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe('the command palette on any page', () => {
  it('opens from the header too, with the pages, the settings categories, the rule sets, the look and Sign out', async () => {
    const user = userEvent.setup()
    stubApi()
    renderApp()
    await user.click(await screen.findByRole('button', { name: 'Open the command palette' }))
    const dialog = await palette()

    expect(optionsIn(dialog, 'Navigation')).toEqual([
      'Accounts',
      'Filters',
      'Activity',
      'Settings',
      'API status',
      'Settings: General',
      'Settings: Appearance',
      // Accounts once, as the page above.
      'Settings: Security',
      'Settings: Apps and data',
    ])
    // The current choices are not offered.
    expect(optionsIn(dialog, 'Appearance')).toEqual(
      expect.arrayContaining(['Theme: Dark', 'Theme: Light', 'Density: Compact, without the opening of each message']),
    )
    expect(optionsIn(dialog, 'Appearance')).not.toContain('Theme: As the device')
    expect(optionsIn(dialog, 'Account')).toEqual(['Sign out'])
    await waitFor(() => {
      expect(optionsIn(dialog, 'Rule sets')).toEqual(['NewslettersAll accounts · INBOX'])
    })
  })

  it("offers the admin area's tabs to an admin, by what is on them", async () => {
    const user = userEvent.setup()
    stubApi({ admin: true })
    renderApp()
    const dialog = await openPalette(user)
    expect(optionsIn(dialog, 'Navigation')).toEqual(expect.arrayContaining(['Admin', 'Admin: Users', 'Admin: Instance settings']))
    await user.keyboard('retention{Enter}')
    expect(await screen.findByText('Admin settings page')).toBeInTheDocument()
  })

  it('matches keywords, and goes to a rule set and to a settings category', async () => {
    const user = userEvent.setup()
    stubApi()
    const history = renderApp()
    let dialog = await openPalette(user)
    await user.type(within(dialog).getByRole('combobox'), 'filters news')
    await waitFor(() => {
      expect(within(dialog).getAllByRole('option').map((option) => option.textContent)).toEqual(['NewslettersAll accounts · INBOX'])
    })
    // By its folder and its trigger too.
    await user.clear(within(dialog).getByRole('combobox'))
    await user.type(within(dialog).getByRole('combobox'), 'inbox automatic')
    expect(optionsIn(dialog, 'Rule sets')).toEqual(['NewslettersAll accounts · INBOX'])
    await user.clear(within(dialog).getByRole('combobox'))
    await user.type(within(dialog).getByRole('combobox'), 'news')
    await user.keyboard('{Enter}')
    expect(await screen.findByText('Rule set page')).toBeInTheDocument()
    expect(history.location.pathname).toBe('/filters/7')

    await user.keyboard('{Control>}k{/Control}')
    dialog = await palette()
    await user.type(within(dialog).getByRole('combobox'), 'settings appearance')
    await user.keyboard('{Enter}')
    expect(await screen.findByText('Settings category page')).toBeInTheDocument()
    expect(history.location.pathname).toBe('/settings/appearance')
  })

  it('offers each settings section offered and goes to it, an account one to Accounts while there is none', async () => {
    const user = userEvent.setup()
    stubApi()
    const history = renderApp()
    let dialog = await openPalette(user)
    await waitFor(() => {
      expect(optionsIn(dialog, 'Settings sections')).toEqual(
        expect.arrayContaining(['Settings: Home time zoneGeneral', 'Settings: Mailbox usageAccounts', 'Settings: API tokensApps and data']),
      )
    })
    // Only what the instance offers: no mail client here; and only what shows: no SSO, nothing linked.
    expect(optionsIn(dialog, 'Settings sections')).not.toContain('Settings: Vacation replyAccounts')
    expect(optionsIn(dialog, 'Settings sections')).not.toContain('Settings: Linked sign-insSecurity')

    await user.type(within(dialog).getByRole('combobox'), 'command line')
    expect(within(dialog).getAllByRole('option').map((option) => option.textContent)).toEqual(['Settings: API tokensApps and data'])
    await user.keyboard('{Enter}')
    expect(await screen.findByText('Settings category page')).toBeInTheDocument()
    expect(history.location.pathname).toBe('/settings/apps')
    expect(history.location.hash).toBe('#api-tokens')

    await user.keyboard('{Control>}k{/Control}')
    dialog = await palette()
    await user.type(within(dialog).getByRole('combobox'), 'quota')
    await user.keyboard('{Enter}')
    expect(await screen.findByText('Accounts page')).toBeInTheDocument()
    expect(history.location.hash).toBe('#accounts')
  })

  it("offers an account's vacation reply, index and signatures once per account, each opening on its page", async () => {
    const user = userEvent.setup()
    stubApi({
      features: ['mail', 'filters'],
      accounts: [{ id: 3, name: 'work', display_name: 'work', colour: null, authserv_id: null, login: 'work@example.org', send_mode: 'drafts', imap: { host: 'imap.example.org', port: 993, tls: 'implicit' }, smtp: { host: 'smtp.example.org', port: 465, tls: 'implicit' }, identities: [], auto_approve: [], has_password: true }],
    })
    const history = renderApp()
    const dialog = await openPalette(user)
    await waitFor(() => {
      expect(optionsIn(dialog, 'Settings sections')).toEqual(
        expect.arrayContaining([
          'Settings: Vacation replyAccounts · work',
          'Settings: Indexed foldersAccounts · work',
          'Settings: SignaturesAccounts · work',
        ]),
      )
    })
    await user.type(within(dialog).getByRole('combobox'), 'out of office')
    await user.keyboard('{Enter}')
    expect(await screen.findByText('Account page')).toBeInTheDocument()
    expect(history.location.pathname).toBe('/settings/accounts/3')
    expect(history.location.hash).toBe('#vacation')
  })

  it('lists the settings sections after Sign out, which "sign out" still finds first, and a section with its category id as that category', async () => {
    const user = userEvent.setup()
    stubApi()
    renderApp()
    const dialog = await openPalette(user)
    await waitFor(() => {
      expect(optionsIn(dialog, 'Settings sections').length).toBeGreaterThan(0)
    })
    const groups = within(dialog)
      .getAllByRole('group')
      .map((group) => document.getElementById(group.getAttribute('aria-labelledby') ?? '')?.textContent ?? '')
    expect(groups.indexOf('Account')).toBeLessThan(groups.indexOf('Settings sections'))
    // Appearance's own section is the Appearance category.
    expect(optionsIn(dialog, 'Settings sections')).not.toContain('Settings: Look and layoutAppearance')

    await user.type(within(dialog).getByRole('combobox'), 'sign out')
    expect(within(dialog).getAllByRole('option').map((option) => option.textContent)[0]).toBe('Sign out')
  })

  it('saves a theme and a density chosen in it', async () => {
    const user = userEvent.setup()
    const fetchMock = stubApi()
    renderApp()
    let dialog = await openPalette(user)
    await user.type(within(dialog).getByRole('combobox'), 'theme dark')
    await user.keyboard('{Enter}')

    await user.keyboard('{Control>}k{/Control}')
    dialog = await palette()
    await user.type(within(dialog).getByRole('combobox'), 'density compact')
    await user.keyboard('{Enter}')
    await waitFor(() => {
      expect(
        fetchMock.mock.calls
          .filter(([path]) => path === '/api/v1/auth/me/appearance')
          .map(([, init]): unknown => JSON.parse((init as RequestInit).body as string)),
      ).toEqual([{ theme: 'dark' }, { density: 'compact' }])
    })

    // The theme chosen is no longer offered; the one before is.
    await user.keyboard('{Control>}k{/Control}')
    dialog = await palette()
    expect(optionsIn(dialog, 'Appearance')).not.toContain('Theme: Dark')
    expect(optionsIn(dialog, 'Appearance')).toContain('Theme: As the device')
  })

  it('greys out Sign out while it is under way, saying why, and does not run it again', async () => {
    const user = userEvent.setup()
    const fetchMock = stubApi()
    renderApp()
    let dialog = await openPalette(user)
    await user.type(within(dialog).getByRole('combobox'), 'sign out')
    await user.keyboard('{Enter}')
    const signOuts = (): number => fetchMock.mock.calls.filter(([path]) => path === '/api/v1/auth/logout').length
    await waitFor(() => {
      expect(signOuts()).toBe(1)
    })

    await user.keyboard('{Control>}k{/Control}')
    dialog = await palette()
    await user.type(within(dialog).getByRole('combobox'), 'sign out')
    const option = within(dialog).getByRole('option', { name: /Sign out/ })
    expect(option).toHaveAttribute('aria-disabled', 'true')
    expect(option).toHaveAccessibleDescription('Signing out…')
    await user.keyboard('{Enter}')
    await user.click(option)
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument()
    expect(signOuts()).toBe(1)
  })
})
