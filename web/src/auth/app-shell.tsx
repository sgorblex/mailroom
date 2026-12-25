import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Outlet } from '@tanstack/react-router'
import { LogOut } from 'lucide-react'

import type { Feature } from '@/api/auth.ts'
import { AppCards } from '@/app-cards/app-cards.tsx'
import { AppNavContext } from '@/auth/app-nav-context.ts'
import { AppPages } from '@/auth/app-pages.tsx'
import { useAuth } from '@/auth/auth-context.ts'
import { DrawerButton } from '@/auth/drawer-button.tsx'
import { useMenuButton } from '@/auth/menu-button.ts'
import { navPages, type NavPage } from '@/auth/nav-pages.ts'
import { usePageMenuItems } from '@/auth/page-menu-items.ts'
import { usePreloadScreens } from '@/auth/preload-screens.ts'
import { SuggestionBadge } from '@/auth/suggestion-badge.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Drawer } from '@/components/ui/drawer.tsx'
import { Menu, type MenuItem } from '@/components/ui/menu.tsx'
import { heightVariable } from '@/lib/height-variable.ts'
import { useKeptFocus } from '@/lib/keep-focus.ts'
import { useSuggestionCount } from '@/filters/queries.ts'
import { LiveUpdatesProvider } from '@/mail/live-provider.tsx'
import { PaletteButton, PaletteHost } from '@/palette/palette-host.tsx'

// Measured, as the deploy banner is: the nav wraps on a narrow window, and the header hides where
// Mail has its own.
const measureHeader = heightVariable('--app-header')

/**
 * The signed-in frame: a header with the mark, the nav (from `md` up) and the user menu, staying in
 * view under the deploy banner as the page scrolls, its height `--app-header`; on phones ☰ opens the
 * pages in a drawer instead of the nav. It gives way to the mail screen's own header where that shows
 * (any layout but the desktop's), so one tops the screen, whose folders drawer has the pages too
 * (`AppPages`). The command palette (`PaletteHost`) opens on every page, from the header's button
 * (or the Mail header's, in its place) or Ctrl/⌘+K. The page draws under the notch
 * (`viewport-fit=cover`), so the shell keeps clear of the safe areas itself, but for the bottom one
 * from `md` up and on Mail, whose list scrolls to the edge. Mounted only while signed in, so a
 * sign-out failure shown here goes away with it; once signed in, the screens not opened yet are
 * preloaded (`usePreloadScreens`).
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
      <AppNavContext value={{ pages, signOut: signOutItem, suggestions }}>
        <div className="group/shell flex flex-1 flex-col pr-[env(safe-area-inset-right)] max-md:not-has-[[data-mail-layout]]:pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]">
          <SkipButton />
          {/* Over the page (the mail screen's header z-20), under the deploy banner (z-40). */}
          <header
            ref={measureHeader}
            className="sticky top-[calc(var(--deploy-banner)+var(--app-status))] z-30 flex items-center gap-3 border-b bg-card px-3 py-2 group-has-[[data-mail-layout]:not([data-mail-layout=desktop])]/shell:hidden md:gap-6 md:px-4"
          >
            <PagesMenu />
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
          <AppCards username={username} mail={features.has('mail')} />
        </div>
      </AppNavContext>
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

function UserMenu({ username, pages, signOut }: { username: string; pages: NavPage[]; signOut: MenuItem }): ReactElement {
  const { t } = useTranslation()
  const items = usePageMenuItems(pages, signOut)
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

/** Phones only (below `md`): ☰ in the header, opening every page and Sign out at the foot of a drawer, where Mail's has them. */
function PagesMenu(): ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const close = (): void => {
    setOpen(false)
  }
  return (
    <>
      <DrawerButton
        label={t('nav.menu')}
        open={open}
        onOpen={() => {
          setOpen(true)
        }}
        className="-mx-1 md:hidden"
      />
      {open && (
        <Drawer label={t('nav.menu')} title="Mailroom" closeLabel={t('nav.closeMenu')} onClose={close}>
          <AppPages whole onSignOut={close} />
        </Drawer>
      )}
    </>
  )
}
