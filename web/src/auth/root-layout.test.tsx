import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { apiGetJson } from '@/api/http.ts'
import { createQueryClient } from '@/lib/query-client.ts'
import { expectNoAxeViolations } from '@/test/axe.ts'
import { stubEventSource } from '@/test/fake-event-source.ts'

import { AuthProvider } from './auth-provider.tsx'
import { RootLayout } from './root-layout.tsx'

function renderApp(path = '/'): { unmount: () => void } {
  const rootRoute = createRootRoute({ component: RootLayout })
  const homeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => (
      <main>
        <p>Home page</p>
        <button type="button" onClick={() => void apiGetJson('/api/v1/users').catch(() => null)}>
          Load users
        </button>
      </main>
    ),
  })
  const pages = Object.entries({ '/mail': 'Mail page', '/settings': 'Settings page', '/settings/accounts': 'Accounts page', '/filters/$ruleSetId': 'Rule set page' }).map(
    ([at, text]) => createRoute({ getParentRoute: () => rootRoute, path: at, component: () => <p>{text}</p> }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren([homeRoute, ...pages]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  // The router restores scroll positions, which jsdom does not implement.
  vi.stubGlobal('scrollTo', vi.fn())
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  )
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status })
}

/** The header's nav. Phones have ☰ instead: both are rendered, CSS shows one (`md:block`, `md:hidden`). */
const headerNav = (): HTMLElement => screen.getByRole('navigation', { name: 'Main' })

const drawer = (): HTMLElement | null => screen.queryByRole('dialog', { name: 'Menu' })

/** Opens the phone's menu; the pages in it. */
async function openPages(): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole('button', { name: 'Menu' }))
  return within(screen.getByRole('dialog', { name: 'Menu' })).getByRole('navigation', { name: 'Main' })
}

const linkNames = (nav: HTMLElement): string[] => within(nav).queryAllByRole('link').map((link) => link.textContent)

async function openUserMenu(): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole('button', { name: 'User menu' }))
  return screen.getByRole('menu', { name: 'Signed in as alice' })
}

const ALICE = { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }

/**
 * A fake API: `/me` answers from `signedIn`, naming `features` unless left out; login accepts
 * alice / `hunter2hunter2`, whose time zone is `timeZone` until one is saved; `refuseZone` refuses
 * every zone saved.
 */
function stubApi(
  initiallySignedIn: boolean,
  features?: string[],
  timeZone: string | null = null,
  refuseZone = false,
  { admin = false, failSignOut = false } = {},
): ReturnType<typeof vi.fn> {
  let signedIn = initiallySignedIn
  let user: { username: string; is_admin: boolean; time_zone: string | null; mark_read_subfolders: boolean; index_max_age_days: number | null; conversations: boolean } = { ...ALICE, is_admin: admin, time_zone: timeZone }
  const fetchMock = vi.fn((path: string, init?: RequestInit) => {
      if (path === '/api/v1/auth/me') {
        return Promise.resolve(json(200, { user: signedIn ? user : null, features }))
      }
      if (path === '/api/v1/auth/me/time-zone') {
        if (refuseZone) {
          return Promise.resolve(json(422, { detail: [{ loc: ['body', 'time_zone'], msg: 'Unknown time zone' }] }))
        }
        user = { ...user, time_zone: (JSON.parse(init?.body as string) as { time_zone: string }).time_zone }
        return Promise.resolve(json(200, user))
      }
      if (path === '/api/v1/auth/login') {
        const { username, password } = JSON.parse(init?.body as string) as {
          username: string
          password: string
        }
        if (username !== 'alice' || password !== 'hunter2hunter2') {
          return Promise.resolve(json(401, { detail: 'Wrong username or password' }))
        }
        signedIn = true
        return Promise.resolve(json(200, user))
      }
      if (path === '/api/v1/auth/logout') {
        if (failSignOut) {
          return Promise.resolve(json(500, { detail: 'Internal Server Error' }))
        }
        signedIn = false
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      if (path === '/api/v1/users') {
        return Promise.resolve(json(401, { detail: 'Not authenticated' }))
      }
      return Promise.resolve(json(404, { detail: 'Not Found' }))
    })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const zoneSaves = (fetchMock: ReturnType<typeof vi.fn>): unknown[] =>
  fetchMock.mock.calls
    .filter(([path]) => path === '/api/v1/auth/me/time-zone')
    .map(([, init]): unknown => JSON.parse((init as RequestInit).body as string))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('RootLayout', () => {
  it('asks who you are, refuses a wrong password, and shows the page after signing in', async () => {
    stubApi(false)
    renderApp()

    await userEvent.type(await screen.findByLabelText('Username'), 'alice')
    const password = screen.getByLabelText('Password')
    expect(screen.queryByText('Home page')).not.toBeInTheDocument()

    await userEvent.type(password, 'wrong')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong username or password.')

    await userEvent.clear(password)
    await userEvent.type(password, 'hunter2hunter2')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Home page')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'User menu' })).toHaveAttribute('title', 'Signed in as alice')
  })

  it('shows the page to a signed-in browser and signs out', async () => {
    stubApi(true)
    renderApp()

    expect(await screen.findByText('Home page')).toBeInTheDocument()
    expect(linkNames(headerNav())).toEqual(['Mail', 'Accounts', 'Filters', 'Activity'])
    const menu = await openUserMenu()
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Settings', 'API status', 'Sign out'])
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Sign out' }))
    expect(await screen.findByLabelText('Password')).toBeInTheDocument()
  })

  it('passes axe signed out and in, the user menu open', async () => {
    stubApi(false)
    renderApp()
    await screen.findByLabelText('Username')
    await expectNoAxeViolations(document.body, { page: true })

    await userEvent.type(screen.getByLabelText('Username'), 'alice')
    await userEvent.type(screen.getByLabelText('Password'), 'hunter2hunter2')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await screen.findByText('Home page')
    await expectNoAxeViolations(document.body, { page: true })
    // jsdom has no stylesheet: hide the nav a phone does not show, as `hidden md:block` does.
    const nav = headerNav()
    nav.style.display = 'none'
    await openPages()
    await expectNoAxeViolations()
    await userEvent.click(screen.getByRole('button', { name: 'Close the menu' }))
    nav.style.display = ''
    // The menu sits over the page, outside its landmarks.
    await openUserMenu()
    await expectNoAxeViolations()
  })

  it("opens the user's live updates stream while signed in to the mail client, and closes it on signing out", async () => {
    const sources = stubEventSource()
    stubApi(true, ['mail'])
    renderApp()

    expect(await screen.findByText('Home page')).toBeInTheDocument()
    expect(sources.instances.map((source) => [source.url.replace(/name=[0-9a-f]{32}/, 'name=…'), source.withCredentials])).toEqual([
      ['/api/v1/mail/events?name=…', true],
    ])
    await userEvent.click(within(await openUserMenu()).getByRole('menuitem', { name: 'Sign out' }))
    expect(await screen.findByLabelText('Password')).toBeInTheDocument()
    expect(sources.current()).toBeUndefined()
  })

  it('opens no stream on an instance without the mail client', async () => {
    const sources = stubEventSource()
    stubApi(true, ['filters'])
    renderApp()

    expect(await screen.findByText('Home page')).toBeInTheDocument()
    expect(sources.instances).toHaveLength(0)
  })

  it.each([
    { features: [], mail: false, filters: false, activity: false },
    { features: ['mcp'], mail: false, filters: false, activity: true },
    { features: ['mail'], mail: true, filters: false, activity: true },
    { features: ['filters'], mail: false, filters: true, activity: true },
  ])('links only to the features the instance runs ($features)', async ({ features, mail, filters, activity }) => {
    stubApi(true, features)
    renderApp()

    expect(await screen.findByRole('link', { name: 'Accounts' })).toBeInTheDocument()
    const header = headerNav()
    expect(linkNames(header).includes('Mail')).toBe(mail)
    expect(linkNames(header).includes('Filters')).toBe(filters)
    expect(linkNames(header).includes('Activity')).toBe(activity)
    expect(linkNames(header)).not.toContain('Settings')
    // On phones, under ☰: the same, Mail and Filters first, and the user menu's.
    expect(linkNames(await openPages())).toEqual([
      ...(mail ? ['Mail'] : []),
      ...(filters ? ['Filters'] : []),
      'Accounts',
      ...(activity ? ['Activity'] : []),
      'Settings',
      'API status',
    ])
  })

  it('keeps the features it learned while signed out once signed in', async () => {
    stubApi(false, ['filters'])
    renderApp()

    await userEvent.type(await screen.findByLabelText('Username'), 'alice')
    await userEvent.type(screen.getByLabelText('Password'), 'hunter2hunter2')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('link', { name: 'Filters' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Mail' })).not.toBeInTheDocument()
  })

  it('signs out and says why when a request finds the session ended', async () => {
    stubApi(true)
    renderApp()

    await userEvent.click(await screen.findByRole('button', { name: 'Load users' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Your session has ended.')
    expect(screen.getByLabelText('Password')).toBeInTheDocument()
    expect(screen.queryByText('Home page')).not.toBeInTheDocument()
  })

  it('saves the browser\'s time zone once for a user who has none', async () => {
    const fetchMock = stubApi(false)
    renderApp()

    await userEvent.type(await screen.findByLabelText('Username'), 'alice')
    await userEvent.type(screen.getByLabelText('Password'), 'hunter2hunter2')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Home page')).toBeInTheDocument()
    await waitFor(() => {
      expect(zoneSaves(fetchMock)).toEqual([{ time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone }])
    })
  })

  it('shows the app and tries no more when the browser\'s time zone is refused', async () => {
    const fetchMock = stubApi(true, undefined, null, true)
    renderApp()

    expect(await screen.findByText('Home page')).toBeInTheDocument()
    await waitFor(() => {
      expect(zoneSaves(fetchMock)).toHaveLength(1)
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.getByText('Home page')).toBeInTheDocument()
    expect(zoneSaves(fetchMock)).toHaveLength(1)
  })

  it('leaves a saved time zone alone', async () => {
    const fetchMock = stubApi(true, undefined, 'Asia/Tokyo')
    renderApp()

    expect(await screen.findByText('Home page')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(zoneSaves(fetchMock)).toEqual([])
  })

  it('names the page to sign in on, and skips from the top of the page to its content', async () => {
    stubApi(false)
    const { unmount } = renderApp()
    await screen.findByLabelText('Username')
    expect(document.title).toBe('Sign in · Mailroom')
    unmount()

    stubApi(true)
    renderApp()
    await screen.findByText('Home page')
    await userEvent.tab()
    expect(screen.getByRole('button', { name: 'Skip to content' })).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    expect(screen.getByRole('main')).toHaveFocus()
  })

  it('marks the page you are on, and a rule set as under Filters', async () => {
    stubApi(true)
    renderApp('/filters/7')

    expect(await screen.findByText('Rule set page')).toBeInTheDocument()
    const header = headerNav()
    const current = within(header).getByRole('link', { name: 'Filters' })
    expect(current).toHaveAttribute('aria-current', 'page')
    expect(current).toHaveClass('bg-accent-soft', 'text-accent-soft-foreground')
    expect(within(header).getByRole('link', { name: 'Accounts' })).not.toHaveAttribute('aria-current')
    expect(within(await openPages()).getByRole('link', { name: 'Filters' })).toHaveAttribute('aria-current', 'page')
  })

  it('keeps the header in view under the deploy banner, its measured height in --app-header', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(57)
    stubApi(true)
    const { unmount } = renderApp()

    expect(await screen.findByText('Home page')).toBeInTheDocument()
    // jsdom lays nothing out: the classes are what keep it there.
    const header = screen.getByRole('banner')
    expect(header).toHaveClass('sticky', 'top-[calc(var(--deploy-banner)+var(--app-status))]', 'z-30')
    expect(document.documentElement.style.getPropertyValue('--app-header')).toBe('57px')
    unmount()
    expect(document.documentElement.style.getPropertyValue('--app-header')).toBe('')
  })

  it("gives way to the mail screen's own header, at any width, only while that shows", async () => {
    stubApi(true, ['mail'])
    renderApp('/mail')

    expect(await screen.findByText('Mail page')).toBeInTheDocument()
    // Mail's empty states have no header of their own: they keep this one, and with it the way to the other pages.
    expect(screen.getByRole('banner')).toHaveClass('sticky', 'group-has-[[data-mail-layout]:not([data-mail-layout=desktop])]/shell:hidden')
    expect(screen.getByRole('banner')).not.toHaveClass('max-md:hidden')
  })

  it('opens the user menu from the keyboard, goes to the Settings, and gives focus back on Escape', async () => {
    stubApi(true)
    renderApp()

    const button = await screen.findByRole('button', { name: 'User menu' })
    expect(button).toHaveTextContent('A')
    button.focus()
    await userEvent.keyboard('{ArrowDown}')
    const menu = screen.getByRole('menu', { name: 'Signed in as alice' })
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(within(menu).getByRole('menuitem', { name: 'Settings' })).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(button).toHaveFocus()

    await userEvent.keyboard('{Enter}')
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByText('Settings page')).toBeInTheDocument()
  })

  it('says so when signing out fails', async () => {
    stubApi(true, undefined, null, false, { failSignOut: true })
    renderApp()

    await userEvent.click(within(await openUserMenu()).getByRole('menuitem', { name: 'Sign out' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not sign out.')
    expect(screen.getByText('Home page')).toBeInTheDocument()
  })

  it('disables Sign out while its request is out, and gives it back when it fails', async () => {
    const api = stubApi(true, undefined, null, false, { failSignOut: true })
    let answer = (): void => undefined
    const answerOf = api as unknown as (path: string, init?: RequestInit) => Promise<Response>
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      path === '/api/v1/auth/logout'
        ? new Promise<Response>((resolve) => {
            answer = () => {
              resolve(answerOf(path, init))
            }
          })
        : answerOf(path, init),
    )
    renderApp()

    await userEvent.click(within(await openUserMenu()).getByRole('menuitem', { name: 'Sign out' }))
    const pending = within(await openUserMenu()).getByRole('menuitem', { name: /^Sign out/ })
    expect(pending).toHaveAttribute('aria-disabled', 'true')
    expect(pending).toHaveTextContent('Signing out…')
    await userEvent.click(pending)
    answer()
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not sign out.')
    expect(api.mock.calls.filter(([path]) => path === '/api/v1/auth/logout')).toHaveLength(1)
    // The menu stays open on a disabled item; its Sign out is back.
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).not.toHaveAttribute('aria-disabled')
  })

  it('lists every page and Sign out under ☰ on a phone, Admin to an admin, with nothing under More', async () => {
    stubApi(true, ['mail'], null, false, { admin: true })
    renderApp('/settings/accounts')

    expect(await screen.findByText('Accounts page')).toBeInTheDocument()
    const button = screen.getByRole('button', { name: 'Menu' })
    expect(button).toHaveClass('md:hidden')
    const pages = await openPages()
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(within(pages).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Mail',
      'Accounts',
      'Activity',
      'Admin',
      'Settings',
      'API status',
      'Sign out',
    ])
    // At the foot of the drawer, where Mail's has them.
    expect(pages).toHaveClass('mt-auto')
    expect(within(pages).getByRole('link', { name: 'Accounts' })).toHaveAttribute('aria-current', 'page')
    await userEvent.click(within(pages).getByRole('link', { name: 'Settings' }))
    expect(await screen.findByText('Settings page')).toBeInTheDocument()
    expect(drawer()).not.toBeInTheDocument()
  })

  it('closes the phone menu on Escape, focus going back to ☰, and on Sign out', async () => {
    stubApi(true)
    renderApp()

    await openPages()
    fireEvent(drawer() ?? document.body, new Event('cancel', { cancelable: true }))
    expect(drawer()).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Menu' })).toHaveFocus()

    await userEvent.click(within(await openPages()).getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByLabelText('Password')).toBeInTheDocument()
  })

  it('offers to try again when the API cannot be reached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    )
    renderApp()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Mailroom could not reach its API.',
    )
    stubApi(true)
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Home page')).toBeInTheDocument()
  })
})
