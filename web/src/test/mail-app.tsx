import { StrictMode } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  type RouterHistory,
} from '@tanstack/react-router'
import { vi } from 'vitest'

import { userSchema, type Feature, type UserJson } from '@/api/auth.ts'
import { validateFilterDraftSearch } from '@/filters/draft-search.ts'
import { createQueryClient } from '@/lib/query-client.ts'
import { LiveUpdatesProvider } from '@/mail/live-provider.tsx'
import { MailScreen } from '@/mail/mail-screen.tsx'
import { validateMailSearch } from '@/mail/route-search.ts'
import { PaletteHost } from '@/palette/palette-host.tsx'
// Loaded with the tests: the palette's own chunk is then ready by the time a test opens it.
import '@/palette/command-palette.tsx'
import { SignedIn } from '@/test/signed-in-user.tsx'

/**
 * The mail screen at `path`, in a router of its own, with Accounts and a filter draft as
 * placeholders, under the command palette and the live updates (a stream only where `stubEventSource` gave one); its
 * history to inspect. `strict` as `main.tsx` renders it; with `user`, signed in
 * as them (else no `AuthProvider`) on an instance with `features`. A cache of its own, never retrying.
 */
export function renderMailApp(
  path: string,
  { strict = false, user, features = ['mail'] }: { strict?: boolean; user?: UserJson; features?: Feature[] } = {},
): RouterHistory {
  const rootRoute = createRootRoute({
    component: () => (
      <PaletteHost>
        <LiveUpdatesProvider>
          <Outlet />
        </LiveUpdatesProvider>
      </PaletteHost>
    ),
  })
  const accountsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings/accounts',
    component: () => <p>Accounts page</p>,
  })
  const filterDraftRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/filters/new',
    validateSearch: validateFilterDraftSearch,
    component: () => <p>Filter draft page</p>,
  })
  const mailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/mail',
    validateSearch: validateMailSearch,
    component: MailScreen,
  })
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createRouter({ routeTree: rootRoute.addChildren([accountsRoute, filterDraftRoute, mailRoute]), history })
  // The router restores scroll positions, which jsdom does not implement.
  vi.stubGlobal('scrollTo', vi.fn())
  const app = (
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  const ui =
    user === undefined ? (
      app
    ) : (
      <SignedIn user={userSchema.parse(user)} features={new Set(features)}>
        {app}
      </SignedIn>
    )
  render(ui, { wrapper: strict ? StrictMode : undefined })
  return history
}

/** Opens the open message's More menu (print, download, filter, mute, snooze) and answers it. */
export async function openMessageMenu(): Promise<HTMLElement> {
  const bar = await screen.findByRole('group', { name: 'Message actions' })
  await userEvent.click(within(bar).getByRole('button', { name: 'More actions' }))
  return screen.findByRole('menu', { name: 'More actions' })
}

/** The open message's action bar's button `name`, once there. */
export async function messageAction(name: string): Promise<HTMLElement> {
  const bar = await screen.findByRole('group', { name: 'Message actions' })
  return within(bar).findByRole('button', { name })
}

/** The list's Select all, select mode started first from its Select button where it was not. */
export async function selectAllBox(): Promise<HTMLElement> {
  const start = screen.queryByRole('button', { name: 'Select' })
  if (start !== null) {
    await userEvent.click(start)
  }
  return screen.getByRole('checkbox', { name: 'Select all' })
}
