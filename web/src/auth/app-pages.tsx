import { useContext, useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from '@tanstack/react-router'
import { Ellipsis } from 'lucide-react'

import { AppNavContext, type AppNav } from '@/auth/app-nav-context.ts'
import { useMenuButton } from '@/auth/menu-button.ts'
import { usePageMenuItems } from '@/auth/page-menu-items.ts'
import { SuggestionBadge } from '@/auth/suggestion-badge.tsx'
import { Menu } from '@/components/ui/menu.tsx'
import { cn } from '@/lib/utils.ts'

const ENTRY = 'flex min-h-10 w-full items-center gap-3 rounded-md px-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:shrink-0'
const IDLE = 'text-muted-foreground hover:bg-accent hover:text-foreground'

/** The most of the drawer's height the pages take, and the fewest rows whatever its height: a page and More. */
const SHARE = 0.25
const MIN_ROWS = 2

/** How many of `list`'s rows fit in `nav`'s share of the drawer, its parent; all until it is laid out. */
function useRowsThatFit(nav: RefObject<HTMLElement | null>, list: RefObject<HTMLElement | null>): number {
  const [rows, setRows] = useState(Infinity)
  useLayoutEffect(() => {
    const drawer = nav.current?.parentElement
    if (drawer == null || typeof ResizeObserver === 'undefined') {
      return
    }
    const measure = (): void => {
      const [first, second] = list.current?.children ?? []
      if (nav.current === null || list.current === null || !(first instanceof HTMLElement) || !(second instanceof HTMLElement)) {
        return
      }
      // From one row's top to the next's: the gap included. None while hidden.
      const row = second.offsetTop - first.offsetTop
      const around = nav.current.offsetHeight - list.current.offsetHeight
      setRows(row > 0 ? Math.max(MIN_ROWS, Math.floor((drawer.clientHeight * SHARE - around) / row)) : Infinity)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(drawer)
    return () => {
      observer.disconnect()
    }
  }, [nav, list])
  return rows
}

/**
 * The app's pages and Sign out as a list, at the foot of a drawer: what the app header has. Under
 * other content they stay in view and take a quarter of the drawer's height at most, the main ones
 * first and what does not fit under *More*, which then has the count of Filters under it; `whole`,
 * for a drawer with nothing else, lists them all. `onSignOut` as Sign out is chosen, whose failure
 * the app shell shows.
 */
export function AppPages({ whole = false, onSignOut }: { whole?: boolean; onSignOut: () => void }): ReactElement | null {
  const nav = useContext(AppNavContext)
  return nav === null ? null : <PageList {...nav} whole={whole} onSignOut={onSignOut} />
}

function PageList({ pages, signOut, suggestions, whole, onSignOut }: AppNav & { whole: boolean; onSignOut: () => void }): ReactElement {
  const { t } = useTranslation()
  const nav = useRef<HTMLElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const rows = useRowsThatFit(nav, list)
  const { anchor, close, buttonProps } = useMenuButton()
  const ordered = [...pages.filter((page) => page.place === 'main'), ...pages.filter((page) => page.place !== 'main')]
  // Sign out is a row too; one of those shown is More's.
  const all = whole || ordered.length + 1 <= rows
  const shown = all ? ordered : ordered.slice(0, rows - 1)
  const under = ordered.slice(shown.length)
  const leave = {
    ...signOut,
    onSelect: () => {
      onSignOut()
      signOut.onSelect()
    },
  }
  const more = usePageMenuItems(under, leave)
  const refused = signOut.disabledReason ?? null
  return (
    <nav
      ref={nav}
      aria-label={t('nav.label')}
      className={cn('mt-auto shrink-0 border-t bg-background p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]', !whole && 'sticky bottom-0')}
    >
      <ul ref={list} className="flex flex-col gap-0.5">
        {shown.map((page) => (
          <li key={page.to}>
            <Link
              to={page.to}
              // The Settings are not where Accounts, a page under their path, is.
              activeOptions={{ exact: page.to === '/settings' }}
              className={ENTRY}
              inactiveProps={{ className: IDLE }}
              activeProps={{ className: 'bg-accent-soft font-medium text-accent-soft-foreground', 'aria-current': 'page' }}
            >
              <page.icon aria-hidden="true" />
              {t(page.label)}
              {page.to === '/filters' && <SuggestionBadge count={suggestions} className="ml-auto" />}
            </Link>
          </li>
        ))}
        <li>
          {all ? (
            <button
              type="button"
              aria-disabled={refused !== null}
              title={refused ?? undefined}
              className={cn(ENTRY, IDLE)}
              onClick={() => {
                if (refused === null) {
                  leave.onSelect()
                }
              }}
            >
              {signOut.icon}
              {signOut.label}
            </button>
          ) : (
            <button
              type="button"
              {...buttonProps}
              className={cn(ENTRY, IDLE)}
            >
              <Ellipsis aria-hidden="true" />
              {t('nav.more')}
              {under.some((page) => page.to === '/filters') && <SuggestionBadge count={suggestions} className="ml-auto" />}
            </button>
          )}
        </li>
      </ul>
      {anchor !== null && (
        <Menu
          label={t('nav.more')}
          anchor={anchor}
          items={more}
          onClose={close}
        />
      )}
    </nav>
  )
}
