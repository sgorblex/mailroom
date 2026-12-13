import { Activity, AtSign, HeartPulse, ListFilter, Mail, ServerCog, Settings, type LucideIcon } from 'lucide-react'

import { HOMES, type Appearance, type Feature } from '@/api/auth.ts'
import { WRITES_MAIL } from '@/auth/feature-route.tsx'

export type NavPath = '/mail' | '/settings/accounts' | '/filters' | '/activity' | '/admin' | '/settings' | '/health'

export interface NavPage {
  to: NavPath
  /** Its name's key in the `common` namespace. */
  label: string
  icon: LucideIcon
  /**
   * Where the app shell offers it: `tab` in the header's nav and as a tab on phones, `nav` in the
   * header's nav and under More on phones, `user` in the user menu.
   */
  place: 'tab' | 'nav' | 'user'
}

/** The pages the app shell and its command palette offer: only the instance's features, Admin only to an admin. */
export function navPages(features: ReadonlySet<Feature>, isAdmin: boolean): NavPage[] {
  const pages: (NavPage | false)[] = [
    features.has('mail') && { to: '/mail', label: 'nav.mail', icon: Mail, place: 'tab' },
    { to: '/settings/accounts', label: 'nav.accounts', icon: AtSign, place: 'nav' },
    features.has('filters') && { to: '/filters', label: 'nav.filters', icon: ListFilter, place: 'tab' },
    WRITES_MAIL.some((feature) => features.has(feature)) && { to: '/activity', label: 'nav.activity', icon: Activity, place: 'nav' },
    isAdmin && { to: '/admin', label: 'nav.admin', icon: ServerCog, place: 'nav' },
    { to: '/settings', label: 'nav.settings', icon: Settings, place: 'user' },
    { to: '/health', label: 'health.title', icon: HeartPulse, place: 'user' },
  ]
  return pages.filter((page) => page !== false)
}

/** The page each `home` choice opens: `/mail` with All inboxes, or on the account last shown. */
export const HOME_PAGES: Record<Appearance['home'], NavPath> = {
  all_inboxes: '/mail',
  mail: '/mail',
  filters: '/filters',
  accounts: '/settings/accounts',
  activity: '/activity',
}

/**
 * The choice `/` follows: the user's, or the first of `HOMES` the instance offers when it does not
 * run theirs (Accounts, at the least).
 */
export function offeredHome(home: Appearance['home'], features: ReadonlySet<Feature>): Appearance['home'] {
  const offered = new Set(navPages(features, false).map((page) => page.to))
  return [home, ...HOMES].find((each) => offered.has(HOME_PAGES[each])) ?? 'accounts'
}
