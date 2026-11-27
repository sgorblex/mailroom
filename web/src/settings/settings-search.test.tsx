import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Feature } from '@/api/auth.ts'
import { expectNoAxeViolations } from '@/test/axe.ts'
import { ALICE, renderSettings } from '@/test/settings-app.tsx'

const ACCOUNTS = [
  { id: 1, name: 'work' },
  { id: 2, name: 'home' },
].map(({ id, name }) => ({
  id,
  name,
  display_name: name,
  colour: null,
  authserv_id: null,
  login: `${name}@example.org`,
  send_mode: 'drafts',
  imap: { host: 'imap.example.org', port: 993, tls: 'implicit' },
  smtp: { host: 'smtp.example.org', port: 465, tls: 'implicit' },
  identities: [{ address: `${name}@example.org`, name: null, default: true }],
  auto_approve: [],
  has_password: true,
}))

/** The API with `accounts` and the answers in `more` by path, and nothing else in particular: empty lists, else not found. */
function stubApi(accounts: unknown[] = [], more: Record<string, unknown> = {}): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) => {
      if (path in more) {
        return Promise.resolve(new Response(JSON.stringify(more[path]), { status: 200 }))
      }
      if (path === '/api/v1/accounts') {
        return Promise.resolve(new Response(JSON.stringify(accounts), { status: 200 }))
      }
      if (path === '/api/v1/auth/sessions' || path === '/api/v1/me/push/devices') {
        return Promise.resolve(new Response('[]', { status: 200 }))
      }
      return Promise.resolve(new Response('{"detail":"Not Found"}', { status: 404 }))
    }),
  )
}

/** A phone's window (below `md`) where `phone`, else a desktop's; jsdom has no `matchMedia`. */
function stubWindow(phone: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({ matches: !phone, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  )
}

const box = (): Promise<HTMLElement> => screen.findByRole('combobox', { name: 'Search settings' })
const results = (): string[] =>
  within(screen.getByRole('listbox', { name: 'Settings found' }))
    .getAllByRole('option')
    .map((option) => option.textContent)
const menu = (): HTMLElement => screen.getByRole('navigation', { name: 'Settings menu' })

beforeEach(() => {
  // jsdom lays nothing out.
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

describe('The settings search', () => {
  it('finds a section, says how many, and opens it with the focus on it, the menu back', async () => {
    stubApi()
    const router = renderSettings('/settings/general')
    await userEvent.type(await box(), 'undo')
    expect(results()).toEqual(['Undo send Writing'])
    expect(screen.getByText('1 setting found')).toBeInTheDocument()
    expect(within(menu()).queryByRole('link', { name: 'Security' })).not.toBeInTheDocument()
    await expectNoAxeViolations()

    await userEvent.keyboard('{Enter}')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(document.getElementById('undo-send'))
    })
    expect(router.state.location.pathname).toBe('/settings/writing')
    expect(router.state.location.hash).toBe('undo-send')
    expect(screen.getByRole('combobox', { name: 'Search settings' })).toHaveValue('')
    expect(within(menu()).getByRole('link', { name: 'Writing' })).toHaveAttribute('aria-current', 'page')
  })

  it('brings the section into view again when it is opened while already shown', async () => {
    stubApi()
    const router = renderSettings('/settings/general')
    await userEvent.type(await box(), 'undo')
    await userEvent.keyboard('{Enter}')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(document.getElementById('undo-send'))
    })
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled

    await userEvent.type(await box(), 'undo')
    await userEvent.keyboard('{Enter}')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(document.getElementById('undo-send'))
    })
    expect(scrolled.mock.contexts).toContain(document.getElementById('undo-send'))
    expect(router.state.location.hash).toBe('undo-send')
  })

  it('moves through the results with the arrows, opens the one chosen, and clears with Escape', async () => {
    stubApi()
    const router = renderSettings('/settings/general', { user: { ...ALICE, is_admin: true } })
    const search = await box()
    await userEvent.type(search, 'sessions')
    expect(results()).toEqual(['Sessions Security', 'Instance Instance'])
    expect(search).toHaveAttribute('aria-expanded', 'true')
    // The first is what Enter opens, and is shown so.
    expect(screen.getByRole('option', { name: 'Sessions Security' })).toHaveAttribute('aria-selected', 'true')
    expect(search).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: 'Sessions Security' }).id)

    await userEvent.keyboard('{ArrowDown}')
    expect(screen.getByRole('option', { name: 'Instance Instance' })).toHaveAttribute('aria-selected', 'true')
    expect(search).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: 'Instance Instance' }).id)
    await userEvent.keyboard('{ArrowDown}')
    expect(screen.getByRole('option', { name: 'Sessions Security' })).toHaveAttribute('aria-selected', 'true')

    await userEvent.keyboard('{Escape}')
    expect(search).toHaveValue('')
    expect(screen.queryByRole('listbox', { name: 'Settings found' })).not.toBeInTheDocument()
    expect(within(menu()).getByRole('link', { name: 'Security' })).toBeInTheDocument()

    await userEvent.type(search, 'sessions')
    await userEvent.keyboard('{ArrowUp}{Enter}')
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/instance')
    })
    expect(router.state.location.hash).toBe('instance')
  })

  it('says when nothing matches', async () => {
    stubApi()
    renderSettings('/settings/general')
    const search = await box()
    await userEvent.type(search, 'zebra')
    expect(screen.getByText('No setting matches.')).toBeVisible()
    expect(screen.queryByRole('listbox', { name: 'Settings found' })).not.toBeInTheDocument()
    expect(search).toHaveAttribute('aria-expanded', 'false')
    await userEvent.keyboard('{Enter}')
    expect(search).toHaveValue('zebra')
  })

  it.each([
    { query: 'undo', features: ['filters'] as Feature[], admin: false },
    { query: 'retention', features: undefined, admin: false },
    { query: 'run filters', features: ['mail'] as Feature[], admin: false },
  ])('finds only what is offered ("$query", $features, admin: $admin)', async ({ query, features, admin }) => {
    stubApi()
    renderSettings('/settings/general', { features, user: { ...ALICE, is_admin: admin } })
    await userEvent.type(await box(), query)
    expect(screen.getByText('No setting matches.')).toBeInTheDocument()
  })

  it.each([
    { sso: false, linked: [], passwords: true, found: ['Password Security'] },
    { sso: true, linked: [], passwords: false, found: ['Linked sign-ins Security'] },
    {
      sso: false,
      linked: [{ id: 1, issuer: 'https://id.example.org', subject: 'a', name: null, created_at: '2026-11-20T10:00:00Z', last_used_at: null }],
      passwords: true,
      found: ['Password Security', 'Linked sign-ins Security'],
    },
  ])(
    'finds only the sections that show something (SSO: $sso, $linked.length linked, passwords: $passwords)',
    async ({ sso, linked, passwords, found }) => {
      stubApi([], {
        '/api/v1/auth/oidc/config': { enabled: sso, name: sso ? 'Example ID' : null, password_sign_in: passwords },
        '/api/v1/me/identities': linked,
      })
      renderSettings('/settings/general')
      await userEvent.type(await box(), 'security')
      await vi.waitFor(() => {
        expect(results()).toEqual([...found, 'Sessions Security'])
      })
    },
  )

  it('finds the instance settings for an admin', async () => {
    stubApi()
    renderSettings('/settings/general', { user: { ...ALICE, is_admin: true } })
    await userEvent.type(await box(), 'retention')
    expect(results()).toEqual(['Instance Instance'])
  })

  it('offers an account section for each account, and opens it on that account', async () => {
    stubApi(ACCOUNTS)
    const router = renderSettings('/settings/general')
    await userEvent.type(await box(), 'quota')
    expect(await screen.findByRole('option', { name: 'Mailbox usage Accounts · home' })).toBeInTheDocument()
    expect(results()).toEqual(['Mailbox usage Accounts · work', 'Mailbox usage Accounts · home'])
    await userEvent.click(screen.getByRole('option', { name: 'Mailbox usage Accounts · home' }))
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/accounts/2')
    })
    expect(router.state.location.hash).toBe('account-quota')
  })

  it("opens an account's vacation reply, index or signatures on that account's page, with the focus on it", async () => {
    stubApi(ACCOUNTS)
    const router = renderSettings('/settings/general')
    await userEvent.type(await box(), 'out of office')
    expect(await screen.findByRole('option', { name: 'Vacation reply Accounts · home' })).toBeInTheDocument()
    expect(results()).toEqual(['Vacation reply Accounts · work', 'Vacation reply Accounts · home'])
    await userEvent.click(screen.getByRole('option', { name: 'Vacation reply Accounts · home' }))
    // The account's page, once its category's code is in.
    await vi.waitFor(
      () => {
        expect(document.activeElement).toBe(document.getElementById('vacation'))
      },
      { timeout: 10_000 },
    )
    expect(router.state.location.pathname).toBe('/settings/accounts/2')
    expect(router.state.location.hash).toBe('vacation')
    expect(document.getElementById('vacation')).toContainElement(screen.getByRole('region', { name: 'Vacation reply' }))

    for (const [query, name, id] of [
      ['indexed folders', 'Indexed folders Accounts · work', 'index'],
      ['signature', 'Signatures Accounts · work', 'signatures'],
    ] as const) {
      await userEvent.type(await box(), query)
      await userEvent.click(await screen.findByRole('option', { name }))
      await vi.waitFor(() => {
        expect(document.activeElement).toBe(document.getElementById(id))
      })
      expect(router.state.location.pathname).toBe('/settings/accounts/1')
    }
  })

  it('opens Accounts for an account section while there is no account', async () => {
    stubApi()
    const router = renderSettings('/settings/general')
    await userEvent.type(await box(), 'quota')
    await userEvent.click(await screen.findByRole('option', { name: 'Mailbox usage Accounts' }))
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/accounts')
    })
    expect(router.state.location.hash).toBe('accounts')
  })

  it('sits on the menu page of a phone, a category opening from it', async () => {
    stubApi()
    stubWindow(true)
    const router = renderSettings('/settings')
    await userEvent.type(await box(), 'conversations')
    await userEvent.click(screen.getByRole('option', { name: 'Conversations Reading' }))
    expect(await screen.findByRole('heading', { name: 'Conversations' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/settings/reading')
    expect(menu()).toHaveClass('max-md:hidden')
  })
})
