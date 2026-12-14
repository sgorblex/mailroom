import type { QueryClient } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  type AnyRouter,
} from '@tanstack/react-router'
import { vi } from 'vitest'

import { ALL_FEATURES, type Feature, type UserJson } from '@/api/auth.ts'
import { createQueryClient } from '@/lib/query-client.ts'
import { CATEGORY_CODE } from '@/settings/registry.ts'
import { AccountRoute, AccountsRoute, CategoryRoute, SettingsIndex, SettingsLayout } from '@/settings/settings-screen.tsx'

import { renderSignedIn } from './signed-in.tsx'

/**
 * Every Settings category's code, for a test file to load as it starts (a top-level await) rather
 * than in its first test: the first load, compiled on the spot, takes seconds, many times that on
 * a busy CI agent, and inside a test's wait it ran out (`asyncUtilTimeout`, `src/test/setup.ts`).
 * Not for a file that holds a category's code back on purpose.
 */
export async function loadSettingsCode(): Promise<void> {
  await Promise.all(Object.values(CATEGORY_CODE).map((load) => load()))
}

export const ALICE: UserJson = {
  username: 'alice',
  is_admin: false,
  time_zone: null,
  mark_read_subfolders: true,
  index_max_age_days: null,
  conversations: true,
  undo_send_seconds: 10,
}

/**
 * The settings at `path` (`/settings…`), as the app routes them, signed in as `user`; Home and Mail
 * are a line of text each. Its router.
 */
export function renderSettings(
  path: string,
  { user = ALICE, features = ALL_FEATURES, queryClient = createQueryClient() }: {
    user?: UserJson
    features?: Iterable<Feature>
    queryClient?: QueryClient
  } = {},
): AnyRouter {
  const rootRoute = createRootRoute({ component: Outlet })
  const pages = Object.entries({ '/': 'Home page', '/mail': 'Mail page' }).map(([at, text]) =>
    createRoute({ getParentRoute: () => rootRoute, path: at, component: () => <p>{text}</p> }),
  )
  const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings', component: SettingsLayout })
  const routeTree = rootRoute.addChildren([
    ...pages,
    settingsRoute.addChildren([
      createRoute({ getParentRoute: () => settingsRoute, path: '/', component: SettingsIndex }),
      createRoute({ getParentRoute: () => settingsRoute, path: '/accounts', component: AccountsRoute }),
      createRoute({ getParentRoute: () => settingsRoute, path: '/accounts/$accountId', component: AccountRoute }),
      createRoute({ getParentRoute: () => settingsRoute, path: '/$category', component: CategoryRoute }),
    ]),
  ])
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) })
  // The router restores scroll positions, which jsdom does not implement.
  vi.stubGlobal('scrollTo', vi.fn())
  renderSignedIn(<RouterProvider router={router} />, user, features, queryClient)
  return router
}
