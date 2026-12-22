import { useContext, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from '@tanstack/react-router'

import { AppNavContext } from '@/auth/app-nav-context.ts'
import { SuggestionBadge } from '@/auth/suggestion-badge.tsx'
import { cn } from '@/lib/utils.ts'

const ENTRY = 'flex min-h-10 w-full items-center gap-3 rounded-md px-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:shrink-0'
const IDLE = 'text-muted-foreground hover:bg-accent hover:text-foreground'

/**
 * The app's pages and Sign out as a list, for the foot of a drawer: what the app header has, where a
 * screen's own header stands in for it. They stay in view under a longer list, but on a low window,
 * where they would cover it. `onSignOut` as Sign out is chosen, whose failure the app shell shows.
 */
export function AppPages({ className, onSignOut }: { className?: string; onSignOut: () => void }): ReactElement | null {
  const { t } = useTranslation()
  const nav = useContext(AppNavContext)
  if (nav === null) {
    return null
  }
  const { pages, signOut, suggestions } = nav
  const refused = signOut.disabledReason ?? null
  return (
    <nav
      aria-label={t('nav.label')}
      className={cn('mt-auto shrink-0 border-t bg-background p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] [@media(min-height:44rem)]:sticky [@media(min-height:44rem)]:bottom-0', className)}
    >
      <ul className="flex flex-col gap-0.5">
        {pages.map((page) => (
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
          <button
            type="button"
            aria-disabled={refused !== null}
            title={refused ?? undefined}
            className={cn(ENTRY, IDLE)}
            onClick={() => {
              if (refused === null) {
                onSignOut()
                signOut.onSelect()
              }
            }}
          >
            {signOut.icon}
            {signOut.label}
          </button>
        </li>
      </ul>
    </nav>
  )
}
