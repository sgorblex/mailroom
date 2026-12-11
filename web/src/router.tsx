import { createRootRoute, createRoute, createRouter, lazyRouteComponent, redirect } from '@tanstack/react-router'

import { validateActivitySearch } from '@/activity/activity-search.ts'
import { featureRoute, WRITES_MAIL } from '@/auth/feature-route.tsx'
import { HomeRoute } from '@/auth/home-route.tsx'
import { RootLayout } from '@/auth/root-layout.tsx'
import { validateFilterDraftSearch } from '@/filters/draft-search.ts'
import { HealthScreen } from '@/health/health-screen.tsx'
import { validateMailSearch } from '@/mail/route-search.ts'
import { ConnectRoute } from '@/oauth/connect-screen.tsx'
import { profileCategory } from '@/settings/old-urls.ts'
import { AccountRoute, AccountsRoute, CategoryRoute, SettingsIndex, SettingsLayout } from '@/settings/settings-screen.tsx'

const rootRoute = createRootRoute({ component: RootLayout })

// The page the user chose to open on (their appearance's `home`).
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: HomeRoute,
})

// Whether the web reaches the API, linked from the user menu.
const healthRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/health',
  component: HealthScreen,
})

// What admins manage, a tab at a time; loaded when first opened, as the filter screens are.
const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin',
  component: lazyRouteComponent(() => import('@/admin/admin-screen.tsx'), 'AdminLayout'),
})

const adminIndexRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/admin/users', replace: true })
  },
})

const adminUsersRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: '/users',
  component: lazyRouteComponent(() => import('@/admin/admin-screen.tsx'), 'AdminUsers'),
})

const adminHealthRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: '/health',
  component: lazyRouteComponent(() => import('@/admin/admin-screen.tsx'), 'AdminHealth'),
})

const adminSettingsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: '/settings',
  component: lazyRouteComponent(() => import('@/admin/admin-screen.tsx'), 'AdminSettings'),
})

// The admin area's *Users* tab, before it had one.
const usersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/users',
  beforeLoad: () => {
    throw redirect({ to: '/admin/users', replace: true })
  },
})

// The settings, a category at a time; each category's sections load when it is first shown.
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: SettingsLayout,
})

const settingsIndexRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/',
  component: SettingsIndex,
})

// Static, so the nav links to it: it outranks `/settings/$category`.
const settingsAccountsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/accounts',
  component: AccountsRoute,
})

const settingsAccountRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/accounts/$accountId',
  component: AccountRoute,
})

// Static: it outranks `/settings/$category`. Its settings are the admin area's now.
const settingsInstanceRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/instance',
  beforeLoad: () => {
    throw redirect({ to: '/admin/settings', replace: true })
  },
})

const settingsCategoryRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/$category',
  component: CategoryRoute,
})

// The pages the settings replaced. A sign-in link the API sent back to `/profile` (before it sent
// it to Security) may still come with `sso_error` when it failed: the query goes along.
const profileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/profile',
  beforeLoad: ({ location }) => {
    const category = profileCategory(location.hash, 'sso_error' in location.search)
    throw category === null
      ? redirect({ to: '/settings', replace: true })
      : redirect({ to: '/settings/$category', params: { category }, search: location.search, replace: true })
  },
})

const accountsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/accounts',
  beforeLoad: ({ location }) => {
    throw redirect({ to: '/settings/accounts', search: location.search, hash: location.hash, replace: true })
  },
})

// The filter screens load when first opened: they would make the first load much heavier.
const filtersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/filters',
  component: featureRoute(
    'filters',
    lazyRouteComponent(() => import('@/filters/filters-screen.tsx'), 'FiltersScreen'),
  ),
})

// A filter drafted from a message or a search: the static `/filters/new` outranks `/filters/$ruleSetId`.
const filterDraftRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/filters/new',
  validateSearch: validateFilterDraftSearch,
  component: featureRoute(
    'filters',
    lazyRouteComponent(() => import('@/filters/draft-screen.tsx'), 'FilterDraftRoute'),
  ),
})

const ruleSetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/filters/$ruleSetId',
  component: featureRoute(
    'filters',
    lazyRouteComponent(() => import('@/filters/rule-set-screen.tsx'), 'RuleSetRoute'),
  ),
})

// The mail screens load when first opened, as the filter screens do. Where the reader is (account,
// folder, message, search) lives in the query string.
const mailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/mail',
  validateSearch: validateMailSearch,
  component: featureRoute('mail', lazyRouteComponent(() => import('@/mail/mail-screen.tsx'), 'MailScreen')),
})

// What was done to the user's mail: wherever the instance writes it (mail, MCP or filters). The
// list's filters live in the query string.
const activityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/activity',
  validateSearch: validateActivitySearch,
  component: featureRoute(
    WRITES_MAIL,
    lazyRouteComponent(() => import('@/activity/activity-screen.tsx'), 'ActivityScreen'),
  ),
})

// Where the built-in OAuth server sends a user to approve an app (MCP client).
const connectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/connect',
  validateSearch: ({ request }: Record<string, unknown>): { request?: string } =>
    typeof request === 'string' ? { request } : {},
  component: featureRoute('mcp', ConnectRoute),
})

export const routeTree = rootRoute.addChildren([
  indexRoute,
  healthRoute,
  accountsRoute,
  mailRoute,
  filtersRoute,
  filterDraftRoute,
  ruleSetRoute,
  activityRoute,
  adminRoute.addChildren([adminIndexRoute, adminUsersRoute, adminHealthRoute, adminSettingsRoute]),
  usersRoute,
  settingsRoute.addChildren([
    settingsIndexRoute,
    settingsAccountsRoute,
    settingsAccountRoute,
    settingsInstanceRoute,
    settingsCategoryRoute,
  ]),
  profileRoute,
  connectRoute,
])

export const router = createRouter({ routeTree })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
