import { createElement, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Outlet, useMatchRoute, useNavigate } from '@tanstack/react-router'
import { Ellipsis, LogOut } from 'lucide-react'

import type { Feature } from '@/api/auth.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { navPages, type NavPage } from '@/auth/nav-pages.ts'
import { usePreloadScreens } from '@/auth/preload-screens.ts'
import { Button } from '@/components/ui/button.tsx'
import { Menu, type MenuItem } from '@/components/ui/menu.tsx'
import { heightVariable } from '@/lib/height-variable.ts'
import { useKeptFocus } from '@/lib/keep-focus.ts'
import { cn } from '@/lib/utils.ts'
import { useSuggestionCount } from '@/filters/queries.ts'
import { LiveUpdatesProvider } from '@/mail/live-provider.tsx'
import { PaletteButton, PaletteHost } from '@/palette/palette-host.tsx'

// Measured, as the deploy banner is: the nav wraps on a narrow window, and the header hides on a
// phone's mail.
const measureHeader = heightVariable('--app-header')

/**
 * The signed-in frame: a header with the mark, the nav (from `md` up) and the user menu, staying in
 * view under the deploy banner as the page scrolls, its height `--app-header`; on phones a tab bar
 * fixed at the bottom instead of the nav, its height left free by `--tab-bar`. On a phone's mail the
 * header gives way to the mail screen's own, the tab bar reaching the rest (the Settings and
 * Sign out under More), so one header tops the screen. The command palette (`PaletteHost`) opens
 * on every page, from the header's button (the mail screen's own on a phone) or Ctrl/⌘+K. The page
 * draws under the notch (`viewport-fit=cover`), so the shell and the tab bar keep clear of the
 * left and right safe areas themselves. Mounted only while signed in, so a sign-out failure shown
 * here goes away with it; once signed in, the screens not opened yet are preloaded
 * (`usePreloadScreens`).
 */
export function AppShell({
  features,
  username,
  isAdmin,
}: {
  features: ReadonlySet<Feature>
  username: string
  isAdmin: boolean
}): ReactElement {
  const { t } = useTranslation()
  const { signOut } = useAuth()
  const [signOutFailed, setSignOutFailed] = useState(false)
  // Sign out is disabled while its request is out, so a second one cannot follow it.
  const [signingOut, setSigningOut] = useState(false)
  const [paletteFailure, setPaletteFailure] = useState<string | null>(null)
  const pages = navPages(features, isAdmin)
  const suggestions = useSuggestionCount(features.has('filters'))
  // The screens not opened yet, fetched while the app is idle.
  usePreloadScreens(features, isAdmin, username)
  useKeptFocus()
  const onMail = useMatchRoute()({ to: '/mail', fuzzy: true }) !== false

  function onSignOut(): void {
    if (signingOut) {
      return
    }
    setSignOutFailed(false)
    setSigningOut(true)
    signOut().catch(() => {
      setSigningOut(false)
      setSignOutFailed(true)
    })
  }
  const signOutItem: MenuItem = {
    label: t('auth.signOut'),
    icon: <LogOut aria-hidden="true" />,
    onSelect: onSignOut,
    disabledReason: signingOut ? t('auth.signingOut') : null,
  }

  return (
    <PaletteHost
      signOut={{ run: onSignOut, disabledReason: signOutItem.disabledReason ?? null }}
      onFailure={setPaletteFailure}
    >
      <div className="flex flex-1 flex-col pr-[env(safe-area-inset-right)] pb-(--tab-bar) pl-[env(safe-area-inset-left)]">
        <SkipButton />
        {/* Over the page (the mail screen's header z-20), under the deploy banner (z-40). */}
        <header
          ref={measureHeader}
          className={cn(
            'sticky top-[calc(var(--deploy-banner)+var(--app-status))] z-30 flex items-center gap-3 border-b bg-card px-3 py-2 md:gap-6 md:px-4',
            onMail && 'max-md:hidden',
          )}
        >
          <Link to="/" className="flex items-center gap-2 rounded-md font-semibold tracking-tight">
            <span aria-hidden="true" className="grid size-7 place-items-center rounded-lg bg-primary text-sm font-bold text-primary-foreground">
              M
            </span>
            Mailroom
          </Link>
          <nav aria-label={t('nav.label')} className="hidden md:block">
            <ul className="flex items-center gap-1 text-sm">
              {pages
                .filter((page) => page.place !== 'user')
                .map((page) => (
                  <li key={page.to}>
                    <HeaderLink page={page} count={page.to === '/filters' ? suggestions : 0} />
                  </li>
                ))}
            </ul>
          </nav>
          <div className="ml-auto flex items-center gap-1">
            <PaletteButton />
            <UserMenu username={username} pages={pages.filter((page) => page.place === 'user')} signOut={signOutItem} />
          </div>
        </header>
        {/* Under the header, not in it: a full nav leaves the row no width for it. */}
        {signOutFailed && (
          <p role="alert" className="border-b bg-card px-3 py-1.5 text-sm text-destructive md:px-4">
            {t('auth.signOutFailed')}
          </p>
        )}
        {/* What the palette could not do (load, save a setting), until dismissed or it opens again. */}
        {paletteFailure !== null && (
          <div role="alert" className="flex items-center gap-2 border-b bg-card px-3 py-1.5 text-sm text-destructive md:px-4">
            <p className="min-w-0 flex-1">{paletteFailure}</p>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                setPaletteFailure(null)
              }}
            >
              {t('palette.dismissFailure')}
            </Button>
          </div>
        )}
        {/* Its stream closes with the signed-in layout. */}
        {features.has('mail') ? (
          <LiveUpdatesProvider>
            <Outlet />
          </LiveUpdatesProvider>
        ) : (
          <Outlet />
        )}
        <TabBar pages={pages} signOut={signOutItem} suggestions={suggestions} />
      </div>
    </PaletteHost>
  )
}

/**
 * First in the page and shown only with focus: past the header, and on Mail past the folders and
 * the search too, to the first message of the list (`data-skip-to`), or to the pane in reach with no
 * message to go to (`data-skip-part`). A button, as the address
 * is the router's: an anchor's `#` would be a step in the history.
 */
function SkipButton(): ReactElement {
  const { t } = useTranslation()
  return (
    <Button
      variant="outline"
      size="sm"
      className="fixed top-2 left-2 z-50 not-focus:sr-only"
      onClick={() => {
        const main = document.querySelector('main')
        const first = main?.querySelector<HTMLElement>('[data-skip-to] a')
        first?.focus()
        const part = main?.querySelector<HTMLElement>('[data-skip-part]') ?? main
        if (part != null && (first == null || document.activeElement !== first)) {
          part.tabIndex = -1
          part.focus()
        }
      }}
    >
      {t('nav.skip')}
    </Button>
  )
}

/** Beside Filters: how many filter suggestions are open, said in full to a screen reader. */
function SuggestionBadge({ count, className }: { count: number; className?: string }): ReactElement | null {
  const { t } = useTranslation()
  if (count === 0) {
    return null
  }
  return (
    <span className={cn('rounded-full bg-primary px-1.5 text-xs leading-5 font-medium text-primary-foreground tabular-nums', className)}>
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">{t('nav.suggestions', { count })}</span>
    </span>
  )
}

function HeaderLink({ page, count }: { page: NavPage; count: number }): ReactElement {
  const { t } = useTranslation()
  const Icon = page.icon
  return (
    <Link
      to={page.to}
      className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5"
      inactiveProps={{ className: 'text-muted-foreground hover:bg-accent hover:text-foreground' }}
      activeProps={{ className: 'bg-accent-soft font-medium text-accent-soft-foreground', 'aria-current': 'page' }}
    >
      <Icon aria-hidden="true" className="size-4" />
      {t(page.label)}
      <SuggestionBadge count={count} />
    </Link>
  )
}

/** The menu button pattern: Enter, Space, ↓ or ↑ open it; `Menu` moves, closes and gives focus back. */
function useMenuButton(): {
  anchor: HTMLElement | null
  close: () => void
  buttonProps: {
    'aria-haspopup': 'menu'
    'aria-expanded': boolean
    onClick: (event: MouseEvent<HTMLButtonElement>) => void
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
  }
} {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  return {
    anchor,
    close: () => {
      setAnchor(null)
    },
    buttonProps: {
      'aria-haspopup': 'menu',
      'aria-expanded': anchor !== null,
      onClick: (event) => {
        setAnchor(anchor === null ? event.currentTarget : null)
      },
      onKeyDown: (event) => {
        if (anchor === null && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault()
          setAnchor(event.currentTarget)
        }
      },
    },
  }
}

/** The menu items for `pages`, then Sign out. */
function useMenuItems(pages: NavPage[], signOut: MenuItem): MenuItem[] {
  const { t } = useTranslation()
  const navigate = useNavigate()
  return [
    ...pages.map((page) => ({
      label: t(page.label),
      icon: createElement(page.icon, { 'aria-hidden': true }),
      onSelect: () => {
        void navigate({ to: page.to })
      },
    })),
    signOut,
  ]
}

function UserMenu({ username, pages, signOut }: { username: string; pages: NavPage[]; signOut: MenuItem }): ReactElement {
  const { t } = useTranslation()
  const items = useMenuItems(pages, signOut)
  const { anchor, close, buttonProps } = useMenuButton()
  const signedInAs = t('auth.signedInAs', { username })
  return (
    <>
      <button
        type="button"
        aria-label={t('nav.userMenu')}
        title={signedInAs}
        {...buttonProps}
        className="relative grid size-8 place-items-center rounded-full bg-accent-soft text-sm font-semibold text-accent-soft-foreground outline-none hover:ring-2 hover:ring-ring/30 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:after:absolute pointer-coarse:after:-inset-1.5"
      >
        <span aria-hidden="true">{Array.from(username)[0]?.toUpperCase()}</span>
      </button>
      {anchor !== null && (
        <Menu
          label={signedInAs}
          heading={signedInAs}
          anchor={anchor}
          items={items}
          onClose={close}
        />
      )}
    </>
  )
}

const TAB = 'flex flex-1 flex-col items-center gap-0.5 py-1.5 text-[0.6875rem] font-medium'

function TabIcon({ icon: Icon, active }: { icon: NavPage['icon']; active: boolean }): ReactElement {
  return (
    <span
      className={cn('flex rounded-full px-4 py-1', active ? 'bg-accent-soft text-accent-soft-foreground' : 'text-muted-foreground')}
    >
      <Icon aria-hidden="true" className="size-5" />
    </span>
  )
}

/**
 * Phones only (below `md`): Mail and Filters as the instance has them, then More with the
 * other pages, Profile and Sign out. Over the home indicator's and the side safe areas.
 */
function TabBar({ pages, signOut, suggestions }: { pages: NavPage[]; signOut: MenuItem; suggestions: number }): ReactElement {
  const { t } = useTranslation()
  const matchRoute = useMatchRoute()
  const { anchor, close, buttonProps } = useMenuButton()
  const tabs = pages.filter((page) => page.place === 'tab')
  const more = pages.filter((page) => page.place !== 'tab')
  const items = useMenuItems(more, signOut)
  // As the links match: a page's subpaths count (a rule set's, /filters/…, under Filters).
  const onMorePage = more.some((page) => matchRoute({ to: page.to, fuzzy: true }) !== false)
  return (
    <nav
      aria-label={t('nav.label')}
      className="fixed inset-x-0 bottom-0 z-40 border-t bg-card pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:hidden"
    >
      <ul className="flex">
        {tabs.map((page) => (
          <li key={page.to} className="flex flex-1">
            <Link
              to={page.to}
              className={TAB}
              activeProps={{ className: 'text-foreground', 'aria-current': 'page' }}
              inactiveProps={{ className: 'text-muted-foreground' }}
            >
              {({ isActive }) => (
                <>
                  <span className="relative flex">
                    <TabIcon icon={page.icon} active={isActive} />
                    {page.to === '/filters' && <SuggestionBadge count={suggestions} className="absolute -top-1 right-1" />}
                  </span>
                  {t(page.label)}
                </>
              )}
            </Link>
          </li>
        ))}
        <li className="flex flex-1">
          <button type="button" {...buttonProps} className={cn(TAB, onMorePage ? 'text-foreground' : 'text-muted-foreground')}>
            <TabIcon icon={Ellipsis} active={onMorePage} />
            {t('nav.more')}
          </button>
          {anchor !== null && (
            <Menu
              label={t('nav.more')}
              anchor={anchor}
              items={items}
              onClose={close}
            />
          )}
        </li>
      </ul>
    </nav>
  )
}
