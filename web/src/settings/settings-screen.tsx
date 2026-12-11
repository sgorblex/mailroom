import { createContext, createElement, Suspense, use, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, Outlet, useBlocker, useLocation, useMatch, useParams } from '@tanstack/react-router'
import { ChevronLeft } from 'lucide-react'

import { AccountName } from '@/accounts/account-name.tsx'
import { useAccounts, useAccountsChanged } from '@/accounts/accounts-query.ts'
import { apiErrorMessage } from '@/api/http.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { BuildInfo } from '@/components/build-info.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'
import { MD_QUERY, useMediaQuery } from '@/lib/media-query.ts'
import { usePageTitle } from '@/lib/page-title.ts'
import { cn } from '@/lib/utils.ts'

import {
  CATEGORY_ICONS,
  isSettingsCategory,
  offeredCategories,
  offeredSections,
  type SettingsCategory,
  type SettingsSection,
} from './registry.ts'
import { SettingsSearch } from './settings-search-box.tsx'
import { PANEL } from './setting-row.tsx'
import { UnsavedChanges, UnsavedContext } from './unsaved.ts'

/** The categories and sections offered: by the instance's features, and whether the user is an admin. */
function useOffered(): {
  categories: SettingsCategory[]
  sections: (category?: SettingsCategory) => SettingsSection[]
} {
  const auth = useAuth()
  const isAdmin = auth.status === 'signed-in' && auth.user.is_admin
  return {
    categories: offeredCategories(auth.features, isAdmin),
    sections: (category) => offeredSections(auth.features, isAdmin, category),
  }
}

/** The category `/settings/…` shows, `null` on the menu itself (`/settings`). */
function useCurrentCategory(): string | null {
  const segment = useLocation({ select: (location) => location.pathname.split('/')[2] ?? '' })
  return segment === '' ? null : segment
}

/**
 * The settings, one category at a time: on a desktop the menu stays at the left of the category
 * shown; on a phone the menu is a page of its own (`/settings`), each category opening from it with
 * Back; a search above the menu finds a section and opens it. While a form on the page holds
 * changes not saved, leaving the page (or the category) asks first, the browser's own prompt
 * standing in for a reload or a closed tab.
 */
export function SettingsLayout(): ReactElement {
  const { t } = useTranslation()
  const { categories, sections } = useOffered()
  const current = useCurrentCategory()
  const [searching, setSearching] = useState(false)
  const [unsaved] = useState(() => new UnsavedChanges())
  const content = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLElement>(null)
  const arrival = useArrivalFocus(menu)
  const blocker = useBlocker({
    shouldBlockFn: ({ current: here, next }) => here.pathname !== next.pathname && unsaved.any(),
    enableBeforeUnload: () => unsaved.any(),
    withResolver: true,
  })

  useEffect(() => {
    const element = content.current
    return element === null ? undefined : unsaved.watch(element)
  }, [unsaved])

  // A category and an account's page name themselves.
  usePageTitle(current === null ? t('settings.title') : null)

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 md:p-6 lg:gap-6">
      <h1 className={cn('text-2xl font-semibold tracking-tight', current !== null && 'max-md:sr-only')}>{t('settings.title')}</h1>
      <div className="flex flex-col gap-6 md:grid md:grid-cols-[12rem_minmax(0,1fr)] md:items-start md:gap-10">
        <nav
          ref={menu}
          aria-label={t('settings.menu')}
          className={cn('md:sticky md:top-[calc(var(--sticky-top)+1.5rem)]', current !== null && 'max-md:hidden')}
        >
          <div className="flex flex-col gap-3">
            <SettingsSearch sections={sections()} onSearching={setSearching} />
            {!searching && <SettingsMenu categories={categories} current={current} />}
          </div>
        </nav>
        <div ref={content} className={cn('min-w-0', current === null && 'max-md:hidden')}>
          <UnsavedContext value={unsaved}>
            <ArrivalContext value={arrival}>
              <Outlet />
            </ArrivalContext>
          </UnsavedContext>
        </div>
      </div>
      {blocker.status === 'blocked' && (
        <Dialog label={t('settings.unsaved.title')} onCancel={blocker.reset}>
          <h2 className="font-medium">{t('settings.unsaved.title')}</h2>
          <p className="mt-2 text-sm">{t('settings.unsaved.body')}</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={blocker.reset}>
              {t('settings.unsaved.stay')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="pointer-coarse:h-11"
              onClick={() => {
                unsaved.drop()
                blocker.proceed()
              }}
            >
              {t('settings.unsaved.leave')}
            </Button>
          </div>
        </Dialog>
      )}
    </main>
  )
}

/** The path whose page title takes focus once it shows (`useArrivalFocus`); `null` for none. */
const ArrivalContext = createContext<RefObject<string | null> | null>(null)

/**
 * Where focus goes once another page of the settings shows, so it is not left on a link now hidden
 * (a phone's menu, Back) nor behind on the menu: the page's title (`PageTitle`, which may show only
 * after this ran); back on a phone's menu, the category just left. A link to a section (`#…`)
 * leaves it to the section; the desktop's own step from `/settings` to General moves nothing.
 */
function useArrivalFocus(menu: RefObject<HTMLElement | null>): RefObject<string | null> {
  const pathname = useLocation({ select: (location) => location.pathname })
  const hash = useLocation({ select: (location) => location.hash })
  const desktop = useMediaQuery(MD_QUERY, true)
  const previous = useRef(pathname)
  const arrival = useRef<string | null>(null)
  // Before the passive effects: the title of the page shown in this same commit looks for it in its own.
  useLayoutEffect(() => {
    const before = previous.current
    previous.current = pathname
    if (before === pathname || hash !== '' || (desktop && before === '/settings')) {
      return
    }
    if (pathname === '/settings') {
      arrival.current = null
      const left = before.split('/')[2] ?? ''
      menu.current?.querySelector<HTMLElement>(`[data-category="${left}"]`)?.focus()
    } else {
      arrival.current = pathname
    }
  }, [pathname, hash, desktop, menu])
  return arrival
}

/**
 * A settings page's title, taking focus when its page was just opened. Its page's own path, not the
 * location's: while the next page loads, the router still shows the one before at the new location.
 */
function PageTitle({ children }: { children: ReactNode }): ReactElement {
  const arrivalRef = use(ArrivalContext)
  const pathname = useMatch({ strict: false, select: (match) => match.pathname })
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (arrivalRef !== null && arrivalRef.current === pathname) {
      arrivalRef.current = null
      title.current?.focus()
    }
  }, [arrivalRef, pathname])
  return (
    <h2 ref={title} tabIndex={-1} className="text-xl font-semibold tracking-tight outline-none">
      {children}
    </h2>
  )
}

const MENU_LINK = 'flex items-center gap-3 rounded-md px-3 outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** The categories, each with its icon on a phone, and under Accounts each account while it is shown. */
function SettingsMenu({ categories, current }: { categories: SettingsCategory[]; current: string | null }): ReactElement {
  const { t } = useTranslation()
  const accountOpen = useLocation({ select: (location) => (location.pathname.split('/')[3] ?? '') !== '' })
  return (
    <ul className="flex flex-col gap-0.5 text-sm max-md:text-base">
      {categories.map((category) => (
        <li key={category}>
          <Link
            // Accounts has a route of its own, which outranks `$category`.
            {...(category === 'accounts' ? { to: '/settings/accounts' } : { to: '/settings/$category', params: { category } })}
            // Not active on an account's page below it, so as not to claim to be that page.
            activeOptions={{ exact: true }}
            data-category={category}
            className={cn(
              MENU_LINK,
              'min-h-11 md:min-h-0 md:py-1.5',
              category === current
                ? 'bg-accent-soft font-medium text-accent-soft-foreground'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground max-md:text-foreground',
            )}
            // On an account's page, it leads to the page above it.
            aria-current={category === current ? (accountOpen ? 'true' : 'page') : undefined}
          >
            {createElement(CATEGORY_ICONS[category], { 'aria-hidden': true, className: 'size-5 shrink-0 md:hidden' })}
            {t(`settings.categories.${category}`)}
          </Link>
          {category === 'accounts' && current === 'accounts' && <AccountsMenu />}
        </li>
      ))}
    </ul>
  )
}

function AccountsMenu(): ReactElement | null {
  const { t } = useTranslation()
  const accounts = useAccounts().data
  const open = useParams({ strict: false, select: (params) => params.accountId })
  if (accounts === undefined || accounts.length === 0) {
    return null
  }
  return (
    <ul aria-label={t('settings.categories.accounts')} className="mt-0.5 flex flex-col gap-0.5">
      {accounts.map((account) => {
        const here = open === String(account.id)
        return (
          <li key={account.id}>
            <Link
              to="/settings/accounts/$accountId"
              params={{ accountId: String(account.id) }}
              aria-current={here ? 'page' : undefined}
              className={cn(
                MENU_LINK,
                'py-1.5 pl-6',
                here ? 'font-semibold text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              <AccountName account={account} className="min-w-0 truncate" />
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

/** `/settings`: the menu alone on a phone; a desktop, which shows it beside a category, opens General. */
export function SettingsIndex(): ReactElement | null {
  const desktop = useMediaQuery(MD_QUERY, true)
  return desktop ? <Navigate to="/settings/$category" params={{ category: 'general' }} replace /> : null
}

/** Back to the menu, on a phone. */
function BackToMenu(): ReactElement {
  const { t } = useTranslation()
  return (
    <Link
      to="/settings"
      className="-ml-2 flex min-h-11 items-center gap-1 self-start rounded-md px-2 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:hidden"
    >
      <ChevronLeft aria-hidden="true" className="size-5" />
      {t('settings.back')}
    </Link>
  )
}

/** `/settings/$category`: a category the instance offers this user, or a note that it has none such. */
export function CategoryRoute(): ReactElement {
  const { category } = useParams({ from: '/settings/$category' })
  return <CategoryScreen category={category} />
}

/** `/settings/accounts`. */
export function AccountsRoute(): ReactElement {
  return <CategoryScreen category="accounts" />
}

function CategoryScreen({ category }: { category: string }): ReactElement {
  const { t } = useTranslation()
  const { categories, sections } = useOffered()
  const offered = isSettingsCategory(category) && categories.includes(category)
  usePageTitle(...(offered ? [t(`settings.categories.${category}`)] : []), t('settings.title'))
  if (!offered) {
    return (
      <div className="flex flex-col gap-3">
        <BackToMenu />
        <p role="alert">{t('settings.notOffered')}</p>
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      <BackToMenu />
      <PageTitle>{t(`settings.categories.${category}`)}</PageTitle>
      <Sections>
        {sections(category)
          .flatMap((section) => (section.scope === 'account' ? [] : [section]))
          .map((section) => (
            <SectionCard key={section.id} id={section.id}>
              {createElement(section.node)}
            </SectionCard>
          ))}
      </Sections>
      {category === 'general' && <BuildInfo />}
    </div>
  )
}

/** A category's sections, once its code is in: one panel, a row each, as the mockup draws them. */
function Sections({ children }: { children: ReactNode }): ReactElement {
  const { t } = useTranslation()
  return (
    <Suspense
      fallback={
        <p role="status" className="text-sm text-muted-foreground">
          {t('settings.loading')}
        </p>
      }
    >
      {/* Each section's top border divides it from the one above; the first one's is drawn under the panel's. */}
      <div className={PANEL}>
        <div className="-mt-px flex flex-col">{children}</div>
      </div>
    </Suspense>
  )
}

/**
 * One section's place in the panel, its anchor its id; one whose section renders nothing is left out. Each
 * visit naming it (a link, the search) brings it into view and gives it the focus.
 */
function SectionCard({ id, children }: { id: string; children: ReactNode }): ReactElement {
  const card = useRef<HTMLDivElement>(null)
  const visit = useLocation({
    select: (location) => (location.hash === id ? (location.state.sectionVisit ?? location.href) : null),
  })
  useEffect(() => {
    // Done here too, the router having looked for it before its category's code came in.
    if (visit !== null) {
      card.current?.scrollIntoView()
      card.current?.focus({ preventScroll: true })
    }
  }, [visit])
  return (
    <div
      ref={card}
      id={id}
      tabIndex={-1}
      className="min-w-0 scroll-mt-[calc(var(--sticky-top)+1.5rem)] border-t outline-none empty:hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {children}
    </div>
  )
}

/** `/settings/accounts/$accountId`: the settings of one of the user's accounts. */
export function AccountRoute(): ReactElement {
  const { accountId } = useParams({ from: '/settings/accounts/$accountId' })
  // Another account's page starts afresh: no section keeps what it held of the account before.
  return <AccountScreen key={accountId} accountId={accountId} />
}

function AccountScreen({ accountId }: { accountId: string }): ReactElement {
  const { t } = useTranslation()
  const { sections } = useOffered()
  const accounts = useAccounts()
  const changed = useAccountsChanged()
  const account = accounts.data?.find((each) => String(each.id) === accountId)
  usePageTitle(account?.display_name ?? t('settings.categories.accounts'), t('settings.title'))

  return (
    <div className="flex flex-col gap-4">
      <nav aria-label={t('settings.breadcrumb')} className="text-sm text-muted-foreground">
        <ol className="flex min-w-0 items-center gap-1.5">
          <li className="shrink-0">
            <Link
              to="/settings/accounts"
              className="-ml-2 flex min-h-11 items-center gap-1 rounded-md px-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:ml-0 md:min-h-0 md:px-0"
            >
              <ChevronLeft aria-hidden="true" className="size-5 md:hidden" />
              {t('settings.categories.accounts')}
            </Link>
          </li>
          {account !== undefined && (
            <li aria-current="page" className="flex min-w-0 items-center gap-1.5 max-md:hidden">
              <span aria-hidden="true">/</span>
              <span className="truncate">{account.display_name}</span>
            </li>
          )}
        </ol>
      </nav>
      {accounts.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('accounts.loading')}
        </p>
      )}
      {accounts.isError && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert">{apiErrorMessage(accounts.error, t('accounts.loadFailed'))}</p>
          <Button variant="outline" size="sm" onClick={() => void accounts.refetch()}>
            {t('auth.retry')}
          </Button>
        </div>
      )}
      {accounts.isSuccess && account === undefined && <p role="alert">{t('settings.accountMissing')}</p>}
      {account !== undefined && (
        <>
          <PageTitle>
            <AccountName account={account} />
          </PageTitle>
          <Sections>
            {sections('accounts').map(
              (section) =>
                section.scope === 'account' && (
                  <SectionCard key={section.id} id={section.id}>
                    {createElement(section.node, { account, onChange: changed })}
                  </SectionCard>
                ),
            )}
          </Sections>
        </>
      )}
    </div>
  )
}
